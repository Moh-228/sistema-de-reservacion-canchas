# F5 · Seguridad y evidencia de hardening

Checklist para el checkpoint. Cada punto dice **dónde está implementado** y **qué evidencia capturar**.

## 1. IAM con menor privilegio

| Identidad | Permisos | Archivo |
|---|---|---|
| Rol de instancia EC2 (API) | Leer solo `canchaya/db-*` y `canchaya/jwt-*` en Secrets Manager, `kms:Decrypt` solo vía Secrets Manager, `sqs:SendMessage` a una cola, leer `/canchaya/*` en Parameter Store, descargar una imagen de ECR, escribir en un log group | [infra/iam/rol-ec2-api.json](../infra/iam/rol-ec2-api.json) |
| Rol de la Lambda de notificaciones | Consumir solo la cola de CanchaYa y `ses:SendEmail` solo desde el remitente verificado | [infra/iam/rol-lambda-notificaciones.json](../infra/iam/rol-lambda-notificaciones.json) |
| Integrantes del equipo | Un usuario IAM por persona con MFA; la cuenta raíz no se usa | Consola IAM |

- Sin llaves de acceso en el código ni en las instancias: la API usa las **credenciales temporales del rol** (IMDSv2).
- Para administrar instancias se usa **Session Manager** (política administrada `AmazonSSMManagedInstanceCore`); el puerto 22 queda cerrado.
- Dentro de la aplicación también hay menor privilegio: los roles `cliente`, `recepcionista` y `admin` se validan en cada ruta (`requiereRol`).

**Evidencia:** captura de las políticas adjuntas a cada rol y del *IAM Access Analyzer* sin hallazgos críticos.

## 2. Segmentación de red

```
VPC 10.0.0.0/16 (us-east-1a, us-east-1b)
├─ Subredes públicas   10.0.0.0/20,   10.0.16.0/20  → solo el ALB
├─ Subredes privadas   10.0.128.0/20, 10.0.144.0/20 → EC2 de la API (Auto Scaling Group)
└─ Subredes de datos   10.0.160.0/20, 10.0.176.0/20 → RDS (primaria, standby y réplica), sin ruta a Internet
```

| Grupo de seguridad | Entrada permitida | Origen |
|---|---|---|
| `sg-alb` | 80 (el HTTPS lo pone CloudFront) | **solo** los rangos de CloudFront (lista de prefijos) |
| `sg-api` | 3000 | **solo** `sg-alb` |
| `sg-rds` | 5432 | **solo** `sg-api` |
| `sg-endpoints` | 443 | **solo** `sg-api` |

- Las instancias de la API no tienen IP pública; salen a AWS por **VPC endpoints** (Secrets Manager, SSM, SQS, ECR, CloudWatch Logs, S3 gateway) en lugar de un NAT Gateway, que es más barato.
- RDS: `Publicly accessible = No`.
- En local, `docker-compose.yml` reproduce esto: la red `datos` es `internal` y solo la API la ve.

**Evidencia:** captura de las reglas de los 4 SG y un intento fallido de conectarse a RDS desde Internet o al puerto 3000 de una instancia sin pasar por el ALB.

## 3. Cifrado

| Dónde | Cómo |
|---|---|
| En tránsito: cliente → CloudFront/ALB | HTTPS con certificado de ACM; HSTS activado en producción |
| En tránsito: API → RDS | `DB_SSL=true` con validación del certificado (la imagen incluye el *bundle* de CA de RDS). Parámetro `rds.force_ssl=1` en RDS |
| En reposo: RDS, snapshots y réplica | Almacenamiento cifrado con una llave **KMS administrada por el cliente** (`alias/canchaya`) |
| En reposo: secretos | Secrets Manager cifra con la misma llave KMS |
| En reposo: S3 (frontend) y SQS | SSE-S3 / SSE-SQS (o SSE-KMS) |
| Contraseñas de usuarios | `bcrypt` con costo 10; nunca se guardan ni se registran en claro |

**Evidencia:** captura de RDS con "Encryption: Enabled" y la llave KMS, y la consulta `SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid();` devolviendo `t`.

## 4. Secretos administrados

- Credenciales de la BD: secreto `canchaya/db` en Secrets Manager (se crea a mano: RDS no permite réplicas de lectura con la contraseña administrada por él). La API recibe solo el ARN (`DB_SECRET_ARN`) y lee usuario y clave al arrancar ([api/src/secrets.js](../api/src/secrets.js)).
- Secreto JWT: `canchaya/jwt` en Secrets Manager (`JWT_SECRET_ARN`).
- Configuración no sensible (URLs, orígenes CORS): Parameter Store, bajo `/canchaya/*`.
- En producción la API **se niega a arrancar** sin un secreto JWT.
- `.env` y secretos están en `.gitignore`; el repositorio solo tiene `.env.example`.

## 5. Hardening

**Contenedor** ([api/Dockerfile](../api/Dockerfile), [infra/ec2/user-data.sh](../infra/ec2/user-data.sh))
- Imagen `node:20-alpine` mínima, multi-stage, solo dependencias de producción.
- Corre como usuario `node` (no root), con sistema de archivos de solo lectura (`--read-only`), `--cap-drop ALL` y `no-new-privileges`.
- Logs a CloudWatch con el driver `awslogs`.

**Host EC2**
- Amazon Linux 2023 con parches de seguridad al arrancar, IMDSv2 obligatorio (*hop limit* 2, para que el contenedor obtenga las credenciales del rol), sin SSH (Session Manager), sin login de root ni por contraseña.

**Aplicación** ([api/src/app.js](../api/src/app.js))
- Cabeceras de seguridad con `helmet` (CSP, X-Frame-Options, nosniff, HSTS).
- CORS restringido a los orígenes configurados.
- *Rate limiting* global por IP y uno más estricto en login y registro (contra fuerza bruta).
- Validación de toda la entrada con `zod`; SQL siempre parametrizado (sin inyección).
- Tamaño máximo del cuerpo: 20 KB. Los errores 5xx no exponen trazas al cliente.
- El login compara siempre contra un hash, exista o no el usuario, para no revelar qué correos están registrados.
- Los tokens JWT expiran (8 h), con algoritmo fijo `HS256` y emisor verificado.

**Comprobaciones sugeridas para la evidencia**
```powershell
# Cabeceras de seguridad
curl.exe -I https://TU_DOMINIO/api/info
# Escaneo de vulnerabilidades de la imagen (ECR "scan on push" o Trivy)
trivy image canchaya-api:latest
# Dependencias
cd api; npm audit --omit=dev
```
Activa también **AWS Security Hub** o **Inspector** y captura el resumen.
