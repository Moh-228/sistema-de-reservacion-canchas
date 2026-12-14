# Despliegue en AWS, paso a paso

Región **us-east-1** en todo. Etiqueta los recursos con `Proyecto=CanchaYa`.
Los nombres de la consola pueden variar un poco.

```
Usuarios ─HTTPS─► CloudFront ─┬─ /*      ─► S3 (frontend/)
                              └─ /api/*  ─HTTP─► ALB (2 AZ) ─► EC2 en Auto Scaling (2–4)
                                                                  ├─► RDS PostgreSQL Multi-AZ + réplica
                                                                  └─► SQS ─► Lambda ─► SES
```

> **Costo encendido:** aproximadamente 0.20 USD por hora. Al terminar cada sesión sigue la sección «Apagar».
> Si el plan Free no permite Multi-AZ o la réplica, hay que pasar la cuenta a plan Paid (los créditos se conservan).

## Etapa 0 · Cuenta y presupuesto
- [ ] Activa MFA en la cuenta raíz y no la uses para trabajar.
- [ ] IAM → Users: un usuario por integrante, con acceso a consola y MFA.
- [ ] Billing → Budgets → Create budget → Cost budget, mensual, 25 USD. Alertas por correo a los 3: real 50 %, 80 %, 100 % y pronosticado 100 %.
- [ ] 📸 Captura de las alertas.

## Etapa 1 · Red (F5)
- [x] VPC → Create VPC → **VPC and more**: nombre `canchaya`, CIDR `10.0.0.0/16`, 2 AZ, 2 subredes públicas, **4 privadas**, NAT gateways **None**, VPC endpoints **S3 Gateway**.
- [x] Subredes de la API: `private1` (1a) y `private2` (1b). De datos: `private3` (1a) y `private4` (1b).
- [x] Crea los grupos de seguridad en esa VPC. AWS no permite nombres que empiecen con `sg-`, así que el nombre del grupo es `canchaya-alb`, `canchaya-api`, etc. y la etiqueta `Name` es la de la tabla:

| Grupo | Regla de entrada |
|---|---|
| `sg-alb` | HTTP 80 desde la lista de prefijos `com.amazonaws.global.cloudfront.origin-facing` |
| `sg-api` | TCP 3000 desde `sg-alb` |
| `sg-rds` | TCP 5432 desde `sg-api` |
| `sg-endpoints` | HTTPS 443 desde `sg-api` |

## Etapa 2 · Llave, cola y base de datos (F3, F5)
- [x] KMS → Create key, simétrica, alias `canchaya`. Anota el Key ID.
- [x] SQS: crea `canchaya-notificaciones-dlq` y después `canchaya-notificaciones` (Standard) con esa DLQ y 3 reintentos. Anota la URL.
- [x] RDS → Subnet groups: `canchaya-datos` con las 2 subredes de datos.
- [x] RDS → Create database → PostgreSQL 16:
  - Multi-AZ DB **instance**, `db.t4g.micro`, 20 GB gp3.
  - Identificador `canchaya-db`, usuario maestro `canchaya`, contraseña **Self managed** (larga y aleatoria).
  - VPC `canchaya`, subnet group `canchaya-datos`, **Public access: No**, grupo `sg-rds`.
  - Additional configuration: **Initial database name `canchaya`**, cifrado con la llave `canchaya`, respaldos 1 día (el plan Free rechaza 7).
- [x] Cuando esté disponible: Actions → **Create read replica** (`canchaya-replica`, mismo `sg-rds`). Anota los dos endpoints.
- [ ] 📸 Multi-AZ, cifrado y réplica.

## Etapa 3 · Secretos, parámetros y logs (F5)
- [x] Secrets Manager → Other type of secret, cifrado con `canchaya`:
  - `canchaya/db` con las claves `username` = `canchaya` y `password` = la de RDS.
  - `canchaya/jwt` con la clave `JWT_SECRET` = una cadena aleatoria de 48 caracteres o más.
- [x] Systems Manager → Parameter Store (tipo String). **Los 6 deben existir**:

| Nombre | Valor |
|---|---|
| `/canchaya/database_url` | `postgres://ENDPOINT_PRIMARIA:5432/canchaya` |
| `/canchaya/database_read_url` | `postgres://ENDPOINT_REPLICA:5432/canchaya` (sin réplica: el de la primaria) |
| `/canchaya/db_secret_arn` | ARN de `canchaya/db` |
| `/canchaya/jwt_secret_arn` | ARN de `canchaya/jwt` |
| `/canchaya/sqs_queue_url` | URL de la cola |
| `/canchaya/cors_origins` | `https://pendiente` (se cambia en la etapa 7) |

- [x] CloudWatch → Log groups → Create: `/canchaya/api`.

## Etapa 4 · Rol e imagen (F5, F6)
- [x] IAM → Policies → Create → JSON: pega `infra/iam/rol-ec2-api.json` cambiando `ACCOUNT_ID` y `KMS_KEY_ID`. Nombre `canchaya-api`.
- [x] IAM → Roles → Create, para EC2: adjunta `canchaya-api` y `AmazonSSMManagedInstanceCore`. Nombre `canchaya-ec2`.
- [ ] En tu computadora, con los cambios ya en commit:
```powershell
git archive --format=zip -o api.zip HEAD api
```
- [ ] AWS CloudShell (ícono `>_`) → Actions → Upload file → `api.zip`. Cambia `ACCOUNT_ID` y ejecuta:
```bash
unzip -o api.zip
REG=ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com
aws ecr create-repository --repository-name canchaya-api --image-scanning-configuration scanOnPush=true
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin $REG
docker build -t $REG/canchaya-api:latest ./api
docker push $REG/canchaya-api:latest
```

## Etapa 5 · Endpoints y balanceador (F4)

> Las etapas 3 a 8 también se pueden hacer de una vez con [`infra/aws/desplegar.sh`](../infra/aws/desplegar.sh) desde CloudShell (después de crear endpoints y balanceador).

- [x] VPC → Endpoints → crea 8 de tipo **Interface**, con `sg-endpoints`, DNS privado y **una sola** subred de la API (cuesta la mitad): `secretsmanager`, `ssm`, `ssmmessages`, `ec2messages`, `sqs`, `ecr.api`, `ecr.dkr`, `logs`.
- [x] Comprueba que el endpoint gateway de S3 esté asociado a las tablas de rutas de las subredes de la API.
- [x] EC2 → Target Groups: tipo Instances, HTTP **3000**, health check `/ready`, intervalo 10 s, umbral 2, *deregistration delay* 20 s. No registres instancias.
- [x] EC2 → Load Balancers → Application, internet-facing, 2 subredes públicas, `sg-alb`, listener HTTP 80 → el target group.

No tienen dominio propio, así que HTTPS lo pone CloudFront y el tramo CloudFront → ALB va en HTTP. Decláralo como limitación.

## Etapa 6 · Auto Scaling (F4)
- [x] EC2 → Launch Templates: Amazon Linux 2023 (x86), `t3.micro`, sin key pair, `sg-api`, perfil `canchaya-ec2`.
  - Advanced: Metadata version **V2 only**, **hop limit 2**.
  - User data: pega `infra/ec2/user-data.sh` cambiando `ACCOUNT_ID`.
- [x] Auto Scaling Groups → Create: esa plantilla, las 2 subredes de la API, el target group, **health check ELB** (gracia 180 s), deseado 2, mínimo 2, máximo 4, política de seguimiento CPU promedio **50 %**.
- [x] Espera a que el target group muestre **2 healthy**.

Si no llegan a healthy: EC2 → instancia → Connect → Session Manager, y revisa:
```bash
sudo tail -n 50 /var/log/cloud-init-output.log
sudo docker ps -a
```
y el log group `/canchaya/api`.

## Etapa 7 · Frontend y HTTPS
- [x] S3 → Create bucket (privado). Sube **el contenido** de `frontend/`, conservando las carpetas `css/` y `js/`.
- [x] CloudFront → Create distribution: origen el bucket con **OAC** (copia al bucket la política que te ofrece), *default root object* `index.html`, redirigir HTTP a HTTPS.
- [x] Origins → Create: el DNS del ALB, protocolo **HTTP only**.
- [x] Behaviors → Create: `/api/*` → origen ALB, todos los métodos, cache policy **CachingDisabled**, origin request policy **AllViewer**.
- [x] Cambia `/canchaya/cors_origins` por `https://TU_ID.cloudfront.net` y haz *Instance refresh* en el ASG.
- [x] Abre `https://TU_ID.cloudfront.net` y `/api/docs`.
- [ ] Crea el administrador (Session Manager en una instancia):
```bash
sudo docker exec -it canchaya-api node src/scripts/crear-usuario.js admin@tu-correo.com 'UnaClaveLarga123' admin
```

## Etapa 8 · Correos
- [x] SES → Identities: verifica el correo remitente y, mientras la cuenta esté en sandbox, también cada correo que vaya a recibir.
- [x] IAM: rol para Lambda con `infra/iam/rol-lambda-notificaciones.json` (cambia `ACCOUNT_ID` y el remitente).
- [x] Lambda → Create, **Node.js 22**, ese rol; pega `lambda/notificaciones/index.mjs`, variable `SES_FROM`, timeout 30 s.
- [x] Add trigger → SQS `canchaya-notificaciones`, batch 10, **Report batch item failures**.
- [ ] Haz una reserva y confirma que llega el correo (revisa spam).

## Etapa 9 · Evidencia
- [ ] Sube los límites en el user data (ver comentario del script) e *Instance refresh*.
- [ ] Consistencia:
```powershell
node loadtest/concurrencia.mjs https://TU_ID.cloudfront.net
```
- [ ] Carga:
```powershell
k6 run -e BASE_URL=https://TU_ID.cloudfront.net -e PICO=200 --out json=docs/evidencia/k6.json loadtest/k6-carga.js
```
- [ ] 📸 Resumen de k6, CPU del ASG, actividad del ASG y `RequestCount` por target. Como la API es ligera, si la CPU no pasa de 50 %, sube `PICO` o baja temporalmente el objetivo y anótalo.
- [ ] Failover: termina una instancia a mano y mide cuánto tarda en volver a haber 2 healthy (SLO ≤ 5 min).
- [ ] Integridad: el resumen de `concurrencia.mjs` debe mostrar un solo 201.
- [ ] Seguridad: capturas indicadas en [seguridad.md](seguridad.md).
- [ ] Regresa los límites a 600 y 50.

**Métricas para los SLOs:** ALB (`HTTPCode_Target_5XX_Count`, `RequestCount`, `TargetResponseTime` p95); latencia por ruta en el namespace `CanchaYa/API`; `retraso_ms` en los logs de la Lambda.

## Apagar (al terminar cada sesión)
- [ ] ASG: mínimo y deseado en 0.
- [ ] Borra el ALB y los 8 endpoints de interfaz (se vuelven a crear en minutos).
- [ ] RDS: borra la réplica y después *Stop temporarily* a la primaria (AWS la vuelve a encender a los 7 días).
- [ ] Al volver: enciende RDS, recrea réplica, endpoints y ALB, actualiza `/canchaya/database_read_url` y el origen de CloudFront, y sube el ASG a 2.
