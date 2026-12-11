# Despliegue en AWS (us-east-1, 2 zonas de disponibilidad)

Guía de referencia para montar F3–F6 sobre el código de este repositorio. Etiqueta todo con `Proyecto=CanchaYa` y apaga EC2/RDS al terminar cada sesión.

```
Usuarios ─HTTPS─► CloudFront ─┬─ /*      ─► S3 (frontend/)
                              └─ /api/*  ─► ALB (subredes públicas, 2 AZ)
                                              │ health check: GET /ready
                                     ┌────────┴────────┐
                                EC2 API (AZ-a)     EC2 API (AZ-b)      ← Auto Scaling Group 2–4, CPU 50 %
                                     │  escrituras        │  lecturas
                               RDS PostgreSQL primaria ──► réplica de lectura
                               (Multi-AZ, cifrado KMS)
                                     │
                               SQS ─► Lambda ─► SES (correos)
```

## 1. Red (F5)
1. VPC `10.0.0.0/16` con subredes públicas, privadas y de datos en `us-east-1a` y `us-east-1b` (ver [seguridad.md](seguridad.md)).
2. VPC endpoints en las subredes privadas: `secretsmanager`, `ssm`, `ssmmessages`, `ec2messages`, `sqs`, `ecr.api`, `ecr.dkr`, `logs` (interface) y `s3` (gateway). El gateway de S3 también permite a Amazon Linux descargar paquetes con `dnf`.
3. Grupos de seguridad `sg-alb`, `sg-api` (3000 solo desde `sg-alb`) y `sg-rds` (5432 solo desde `sg-api`).

## 2. KMS y secretos (F5)
1. Llave KMS `alias/canchaya`.
2. Secreto `canchaya/jwt` con un valor aleatorio largo (por ejemplo, `openssl rand -base64 48`).
3. Parámetros en Parameter Store:
   - `/canchaya/database_url` = `postgres://rds-endpoint-primaria:5432/canchaya` (sin usuario ni clave; salen del secreto)
   - `/canchaya/database_read_url` = `postgres://rds-endpoint-replica:5432/canchaya`
   - `/canchaya/db_secret_arn`, `/canchaya/jwt_secret_arn`, `/canchaya/sqs_queue_url`, `/canchaya/cors_origins`

## 3. Base de datos (F3)
1. RDS for PostgreSQL 16, `db.t4g.micro`, **Multi-AZ**, subredes de datos, `sg-rds`, sin acceso público.
2. Cifrado con `alias/canchaya` y **credenciales administradas en Secrets Manager** (crea `canchaya/db-…`).
3. Grupo de parámetros con `rds.force_ssl = 1`. Respaldos automáticos de 7 días (RPO ≤ 5 min con PITR).
4. Crea una **réplica de lectura** y pon su endpoint en `/canchaya/database_read_url`.
5. El esquema y las particiones se crean solos cuando arranca la primera instancia de la API.

> Particiones: la API crea al arrancar las de los próximos 12 meses. Como cada arranque del ASG vuelve a ejecutarlo, en la práctica siempre hay particiones por delante.

## 4. Imagen de la API (F6)
```powershell
aws ecr create-repository --repository-name canchaya-api --image-scanning-configuration scanOnPush=true
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com
docker build -t canchaya-api ./api
docker tag canchaya-api:latest ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/canchaya-api:latest
docker push ACCOUNT_ID.dkr.ecr.us-east-1.amazonaws.com/canchaya-api:latest
```

## 5. Cómputo y balanceo (F4)
1. Rol de instancia con [infra/iam/rol-ec2-api.json](../infra/iam/rol-ec2-api.json) + `AmazonSSMManagedInstanceCore`.
2. Launch Template: Amazon Linux 2023, `t3.micro`, **IMDSv2 obligatorio**, sin key pair, `sg-api`, user data = [infra/ec2/user-data.sh](../infra/ec2/user-data.sh) (reemplaza `ACCOUNT_ID`).
3. Target group HTTP:3000, health check `GET /ready` (intervalo 10 s, 2 sanos / 2 no sanos), *deregistration delay* de 20 s.
4. ALB público en 2 AZ, listener 443 con certificado ACM (y 80 → 443).
5. Auto Scaling Group en subredes privadas de 2 AZ: mín. 2, deseado 2, máx. 4, *health check type* = ELB, política de seguimiento **CPU promedio 50 %**.
6. Crea al administrador una vez (Session Manager en una instancia):
   ```bash
   docker exec -it canchaya-api node src/scripts/crear-usuario.js admin@tu-dominio.mx 'ClaveSegura123!' admin
   ```

## 6. Frontend
1. Bucket S3 privado; sube el contenido de `frontend/`.
2. Distribución de CloudFront con OAC hacia S3 (comportamiento por defecto) y un segundo comportamiento `/api/*` hacia el ALB (sin caché, reenviando el header `Authorization` y todos los query strings).
3. Con ese esquema, `frontend/js/config.js` se queda con `API_URL: ''` (mismo origen, sin problemas de CORS ni de contenido mixto).

## 7. Notificaciones
1. Cola SQS `canchaya-notificaciones` + DLQ (3 reintentos).
2. Verifica el remitente en SES (en sandbox, verifica también los correos de prueba).
3. Lambda Node.js 20 con [lambda/notificaciones/index.mjs](../lambda/notificaciones/index.mjs), variable `SES_FROM`, rol [infra/iam/rol-lambda-notificaciones.json](../infra/iam/rol-lambda-notificaciones.json), disparador SQS con *report batch item failures*.

## 8. Observabilidad y SLOs
- **SLO 1 y 2**: métricas del ALB (`HTTPCode_Target_5XX_Count`, `RequestCount`, `TargetResponseTime` p95).
- **SLO 3**: la API escribe métricas en formato EMF; aparecen solas en CloudWatch, en el namespace `CanchaYa/API`, métrica `Latency` con dimensiones `Route` y `Method`.
- **SLO 4**: `SELECT * FROM v_reservas_duplicadas;` debe devolver 0 filas.
- **SLO 5**: logs de la Lambda (`retraso_ms`).

## 9. Evidencia de la prueba de carga (F4)
```powershell
# 1) Consistencia: 50 reservas simultáneas al mismo bloque a través del ALB
node loadtest/concurrencia.mjs https://TU_DOMINIO
# 2) Carga y autoescalado (sube antes RATE_LIMIT_PER_MIN y AUTH_RATE_LIMIT)
k6 run -e BASE_URL=https://TU_DOMINIO -e PICO=200 --out json=docs/evidencia/k6.json loadtest/k6-carga.js
```
Captura: el resumen de k6 con los *thresholds* en verde, la gráfica de CPU del ASG, la actividad del ASG (instancias lanzadas y terminadas) y el `RequestCount` por target del ALB. Para el SLO 7, termina una instancia a mano y mide en cuánto tiempo el ASG la reemplaza.
