#!/bin/bash
# User data para la Launch Template del Auto Scaling Group (Amazon Linux 2023).
# Cada instancia nueva arranca la API sola: así el ASG puede crear y destruir
# réplicas sin intervención (F4) y reemplazar instancias caídas (SLO #7).
# Sustituye ACCOUNT_ID y los valores de /canchaya/* en Parameter Store antes de usarlo.
set -euo pipefail

REGION=us-east-1
# Límites por IP. Para la prueba de carga súbelos (100000 y 2000), crea una nueva versión
# de la Launch Template y haz "Instance refresh" en el ASG; después regrésalos.
RATE_LIMIT_PER_MIN=600
AUTH_RATE_LIMIT=50
ACCOUNT_ID=ACCOUNT_ID
IMAGE="$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com/canchaya-api:latest"

dnf install -y docker
systemctl enable --now docker

# Hardening básico del host (F5)
dnf update -y --security
sed -i 's/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config
systemctl restart sshd

# IMDSv2 da identidad de la instancia (el rol IAM entrega credenciales temporales; nada de llaves en disco)
TOKEN=$(curl -sX PUT http://169.254.169.254/latest/api/token -H "X-aws-ec2-metadata-token-ttl-seconds: 300")
INSTANCE_ID=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/instance-id)
AZ=$(curl -s -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/placement/availability-zone)

param() { aws ssm get-parameter --region $REGION --name "$1" --query Parameter.Value --output text; }

aws ecr get-login-password --region $REGION | docker login --username AWS --password-stdin "$ACCOUNT_ID.dkr.ecr.$REGION.amazonaws.com"
docker pull "$IMAGE"

docker run -d --name canchaya-api --restart always \
  -p 3000:3000 \
  --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges:true \
  --log-driver awslogs --log-opt awslogs-region=$REGION --log-opt awslogs-group=/canchaya/api \
  --log-opt awslogs-stream="$INSTANCE_ID" \
  -e NODE_ENV=production \
  -e AWS_REGION=$REGION \
  -e INSTANCE_ID="$INSTANCE_ID" \
  -e AVAILABILITY_ZONE="$AZ" \
  -e DATABASE_URL="$(param /canchaya/database_url)" \
  -e DATABASE_READ_URL="$(param /canchaya/database_read_url)" \
  -e DB_SECRET_ARN="$(param /canchaya/db_secret_arn)" \
  -e JWT_SECRET_ARN="$(param /canchaya/jwt_secret_arn)" \
  -e DB_SSL=true \
  -e TRUST_PROXY=2 \
  -e RATE_LIMIT_PER_MIN="$RATE_LIMIT_PER_MIN" \
  -e AUTH_RATE_LIMIT="$AUTH_RATE_LIMIT" \
  -e SQS_QUEUE_URL="$(param /canchaya/sqs_queue_url)" \
  -e CORS_ORIGINS="$(param /canchaya/cors_origins)" \
  "$IMAGE"
