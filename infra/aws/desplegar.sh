#!/bin/bash
# Despliegue de CanchaYa (etapas 3 a 8) desde AWS CloudShell, en us-east-1.
# Requiere lo creado en las etapas 1 y 2: VPC, grupos de seguridad, llave KMS, cola,
# base de datos, secretos, endpoints, target group y balanceador.
#
# Uso (en la carpeta donde se descomprimió el proyecto):
#   REMITENTE=correo@ejemplo.com bash infra/aws/desplegar.sh
# Se puede ejecutar varias veces: lo que ya existe se reutiliza.
set -euo pipefail
export AWS_PAGER="" AWS_DEFAULT_REGION=us-east-1

: "${REMITENTE:?Falta REMITENTE=correo que enviará las confirmaciones}"
REGION=us-east-1
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
REPO=$ACCOUNT.dkr.ecr.$REGION.amazonaws.com
TAG="Key=Proyecto,Value=CanchaYa"
paso() { echo; echo "=== $* ==="; }
sg() { aws ec2 describe-security-groups --filters Name=group-name,Values="$1" --query 'SecurityGroups[0].GroupId' --output text; }
sn() { aws ec2 describe-subnets --filters Name=tag:Name,Values="canchaya-subnet-$1" --query 'Subnets[0].SubnetId' --output text; }
param() { aws ssm put-parameter --name "/canchaya/$1" --type String --value "$2" --overwrite >/dev/null; }
endpoint_bd() { aws rds describe-db-instances --db-instance-identifier "$1" --query 'DBInstances[0].Endpoint.Address' --output text; }

paso "1/8 Rol IAM de la API"
KMS_ID=$(aws kms describe-key --key-id alias/canchaya --query KeyMetadata.KeyId --output text)
sed "s/ACCOUNT_ID/$ACCOUNT/g; s/KMS_KEY_ID/$KMS_ID/g" infra/iam/rol-ec2-api.json > /tmp/pol-api.json
POL=arn:aws:iam::$ACCOUNT:policy/canchaya-api
aws iam get-policy --policy-arn $POL >/dev/null 2>&1 ||
  aws iam create-policy --policy-name canchaya-api --policy-document file:///tmp/pol-api.json --tags $TAG >/dev/null
if ! aws iam get-role --role-name canchaya-ec2 >/dev/null 2>&1; then
  aws iam create-role --role-name canchaya-ec2 --tags $TAG --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"ec2.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
fi
aws iam attach-role-policy --role-name canchaya-ec2 --policy-arn $POL
aws iam attach-role-policy --role-name canchaya-ec2 --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
if ! aws iam get-instance-profile --instance-profile-name canchaya-ec2 >/dev/null 2>&1; then
  aws iam create-instance-profile --instance-profile-name canchaya-ec2 >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name canchaya-ec2 --role-name canchaya-ec2
  sleep 15
fi
echo ok

paso "2/8 Imagen de la API en ECR"
aws ecr describe-repositories --repository-names canchaya-api >/dev/null 2>&1 ||
  aws ecr create-repository --repository-name canchaya-api --image-scanning-configuration scanOnPush=true --tags $TAG >/dev/null
aws ecr get-login-password | docker login --username AWS --password-stdin $REPO
docker build -q -t $REPO/canchaya-api:latest ./api
docker push -q $REPO/canchaya-api:latest

paso "3/8 Esperando la base de datos"
aws rds wait db-instance-available --db-instance-identifier canchaya-db
PRIMARIA=$(endpoint_bd canchaya-db)
if aws rds wait db-instance-available --db-instance-identifier canchaya-replica; then
  REPLICA=$(endpoint_bd canchaya-replica)
else
  echo "AVISO: no hay réplica; las lecturas irán a la primaria"
  REPLICA=$PRIMARIA
fi
param database_url "postgres://$PRIMARIA:5432/canchaya"
param database_read_url "postgres://$REPLICA:5432/canchaya"
echo "primaria=$PRIMARIA"
echo "replica=$REPLICA"

paso "4/8 Frontend en S3 y CloudFront"
BUCKET=canchaya-frontend-$ACCOUNT
if ! aws s3api head-bucket --bucket $BUCKET 2>/dev/null; then
  aws s3api create-bucket --bucket $BUCKET >/dev/null
  aws s3api put-bucket-tagging --bucket $BUCKET --tagging "TagSet=[{$TAG}]"
fi
aws s3api put-public-access-block --bucket $BUCKET --public-access-block-configuration \
  BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
aws s3 sync frontend/ s3://$BUCKET/ --delete --only-show-errors

ALB_DNS=$(aws elbv2 describe-load-balancers --names canchaya-alb --query 'LoadBalancers[0].DNSName' --output text)
OAC=$(aws cloudfront list-origin-access-controls --query "OriginAccessControlList.Items[?Name=='canchaya'].Id | [0]" --output text)
if [ "$OAC" = None ]; then
  OAC=$(aws cloudfront create-origin-access-control --origin-access-control-config \
    Name=canchaya,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3 \
    --query OriginAccessControl.Id --output text)
fi
DIST=$(aws cloudfront list-distributions --query "DistributionList.Items[?Comment=='canchaya'].Id | [0]" --output text)
if [ "$DIST" = None ]; then
  cat > /tmp/dist.json <<JSON
{
  "DistributionConfig": {
    "CallerReference": "canchaya-1", "Comment": "canchaya", "Enabled": true,
    "DefaultRootObject": "index.html", "PriceClass": "PriceClass_100",
    "Origins": { "Quantity": 2, "Items": [
      { "Id": "web", "DomainName": "$BUCKET.s3.us-east-1.amazonaws.com",
        "OriginAccessControlId": "$OAC", "S3OriginConfig": { "OriginAccessIdentity": "" } },
      { "Id": "api", "DomainName": "$ALB_DNS",
        "CustomOriginConfig": { "HTTPPort": 80, "HTTPSPort": 443, "OriginProtocolPolicy": "http-only" } }
    ] },
    "DefaultCacheBehavior": {
      "TargetOriginId": "web", "ViewerProtocolPolicy": "redirect-to-https", "Compress": true,
      "CachePolicyId": "658327ea-f89d-4fab-a63d-7e88639e58f6"
    },
    "CacheBehaviors": { "Quantity": 1, "Items": [ {
      "PathPattern": "/api/*", "TargetOriginId": "api", "ViewerProtocolPolicy": "redirect-to-https", "Compress": true,
      "AllowedMethods": { "Quantity": 7, "Items": ["GET","HEAD","OPTIONS","PUT","POST","PATCH","DELETE"],
        "CachedMethods": { "Quantity": 2, "Items": ["GET","HEAD"] } },
      "CachePolicyId": "4135ea2d-6df8-44a3-9df3-4b5a84be39ad",
      "OriginRequestPolicyId": "216adef6-5c7f-47e4-b989-5492eafa07d3"
    } ] }
  },
  "Tags": { "Items": [ { "Key": "Proyecto", "Value": "CanchaYa" } ] }
}
JSON
  DIST=$(aws cloudfront create-distribution-with-tags --distribution-config-with-tags file:///tmp/dist.json \
    --query Distribution.Id --output text)
fi
DOMINIO=$(aws cloudfront get-distribution --id $DIST --query Distribution.DomainName --output text)
aws s3api put-bucket-policy --bucket $BUCKET --policy "{\"Version\":\"2012-10-17\",\"Statement\":[{\"Effect\":\"Allow\",\"Principal\":{\"Service\":\"cloudfront.amazonaws.com\"},\"Action\":\"s3:GetObject\",\"Resource\":\"arn:aws:s3:::$BUCKET/*\",\"Condition\":{\"StringEquals\":{\"AWS:SourceArn\":\"arn:aws:cloudfront::$ACCOUNT:distribution/$DIST\"}}}]}"
param cors_origins "https://$DOMINIO"
echo "https://$DOMINIO"

paso "5/8 Launch Template y Auto Scaling (2 a 4 instancias)"
UD=$(tr -d '\r' < infra/ec2/user-data.sh | sed "s/^ACCOUNT_ID=ACCOUNT_ID$/ACCOUNT_ID=$ACCOUNT/" | base64 -w0)
cat > /tmp/lt.json <<JSON
{
  "ImageId": "resolve:ssm:/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64",
  "InstanceType": "t3.micro",
  "IamInstanceProfile": { "Name": "canchaya-ec2" },
  "SecurityGroupIds": ["$(sg canchaya-api)"],
  "MetadataOptions": { "HttpEndpoint": "enabled", "HttpTokens": "required", "HttpPutResponseHopLimit": 2 },
  "BlockDeviceMappings": [ { "DeviceName": "/dev/xvda",
    "Ebs": { "VolumeSize": 8, "VolumeType": "gp3", "Encrypted": true, "DeleteOnTermination": true } } ],
  "TagSpecifications": [ { "ResourceType": "instance",
    "Tags": [ { "Key": "Name", "Value": "canchaya-api" }, { "Key": "Proyecto", "Value": "CanchaYa" } ] } ],
  "UserData": "$UD"
}
JSON
if aws ec2 describe-launch-templates --launch-template-names canchaya-api >/dev/null 2>&1; then
  aws ec2 create-launch-template-version --launch-template-name canchaya-api --launch-template-data file:///tmp/lt.json >/dev/null
else
  aws ec2 create-launch-template --launch-template-name canchaya-api --launch-template-data file:///tmp/lt.json >/dev/null
fi
TG=$(aws elbv2 describe-target-groups --names canchaya-tg --query 'TargetGroups[0].TargetGroupArn' --output text)
EXISTE=$(aws autoscaling describe-auto-scaling-groups --auto-scaling-group-names canchaya-asg --query 'length(AutoScalingGroups)')
if [ "$EXISTE" = 0 ]; then
  aws autoscaling create-auto-scaling-group --auto-scaling-group-name canchaya-asg \
    --launch-template 'LaunchTemplateName=canchaya-api,Version=$Latest' \
    --min-size 2 --max-size 4 --desired-capacity 2 \
    --vpc-zone-identifier "$(sn private1-us-east-1a),$(sn private2-us-east-1b)" \
    --target-group-arns $TG --health-check-type ELB --health-check-grace-period 300 \
    --tags "Key=Proyecto,Value=CanchaYa,PropagateAtLaunch=true"
  aws autoscaling enable-metrics-collection --auto-scaling-group-name canchaya-asg --granularity 1Minute
else
  aws autoscaling start-instance-refresh --auto-scaling-group-name canchaya-asg >/dev/null || true
fi
# La primera vez, el rol de servicio de Auto Scaling tarda unos segundos en estar listo
for i in 1 2 3 4 5 6; do
  aws autoscaling put-scaling-policy --auto-scaling-group-name canchaya-asg --policy-name cpu-50 \
    --policy-type TargetTrackingScaling --target-tracking-configuration \
    '{"PredefinedMetricSpecification":{"PredefinedMetricType":"ASGAverageCPUUtilization"},"TargetValue":50.0}' >/dev/null && break
  [ $i = 6 ] && exit 1
  sleep 20
done
echo ok

paso "6/8 Remitente de correo en SES"
if ! aws sesv2 get-email-identity --email-identity "$REMITENTE" >/dev/null 2>&1; then
  aws sesv2 create-email-identity --email-identity "$REMITENTE" >/dev/null
  echo "AWS envió un correo de verificación a $REMITENTE: ábrelo y confirma."
fi

paso "7/8 Lambda de notificaciones"
if ! aws iam get-role --role-name canchaya-lambda >/dev/null 2>&1; then
  aws iam create-role --role-name canchaya-lambda --tags $TAG --assume-role-policy-document \
    '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"Service":"lambda.amazonaws.com"},"Action":"sts:AssumeRole"}]}' >/dev/null
fi
sed "s/ACCOUNT_ID/$ACCOUNT/g; s/no-responder@TU_DOMINIO/$REMITENTE/" infra/iam/rol-lambda-notificaciones.json > /tmp/pol-lambda.json
aws iam put-role-policy --role-name canchaya-lambda --policy-name canchaya-notificaciones --policy-document file:///tmp/pol-lambda.json
if ! aws lambda get-function --function-name canchaya-notificaciones >/dev/null 2>&1; then
  python3 -c "import zipfile; zipfile.ZipFile('/tmp/lambda.zip','w').write('lambda/notificaciones/index.mjs','index.mjs')"
  for i in 1 2 3 4 5 6; do
    sleep 10
    aws lambda create-function --function-name canchaya-notificaciones --runtime nodejs22.x --handler index.handler \
      --role arn:aws:iam::$ACCOUNT:role/canchaya-lambda --timeout 30 --zip-file fileb:///tmp/lambda.zip \
      --environment "Variables={SES_FROM=$REMITENTE}" --tags Proyecto=CanchaYa >/dev/null && break
  done
  aws lambda wait function-active-v2 --function-name canchaya-notificaciones
fi
COLA=arn:aws:sqs:$REGION:$ACCOUNT:canchaya-notificaciones
MAPEO=$(aws lambda list-event-source-mappings --function-name canchaya-notificaciones --query 'length(EventSourceMappings)')
if [ "$MAPEO" = 0 ]; then
  aws lambda create-event-source-mapping --function-name canchaya-notificaciones --event-source-arn $COLA \
    --batch-size 10 --function-response-types ReportBatchItemFailures >/dev/null
fi
echo ok

paso "8/8 Esperando 2 instancias sanas (puede tardar 5 minutos)"
for i in $(seq 1 40); do
  SANAS=$(aws elbv2 describe-target-health --target-group-arn $TG \
    --query "length(TargetHealthDescriptions[?TargetHealth.State=='healthy'])")
  echo "sanas: $SANAS"
  [ "$SANAS" -ge 2 ] && break
  sleep 15
done
echo
echo "SITIO: https://$DOMINIO"
echo "DOCS:  https://$DOMINIO/api/docs"
echo FIN_DESPLIEGUE
