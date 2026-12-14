# CanchaYa · Sistema de Reservas de Canchas

Proyecto Integrador de **Sistemas Distribuidos** (ESCOM · IPN · 7CV1).
Permite consultar la disponibilidad en tiempo real y reservar canchas de **fútbol 7** y **básquetbol** en bloques de 1 hora, **garantizando que dos personas nunca reserven el mismo horario**, aunque la API corra en varias réplicas detrás de un balanceador.

| Rol | Puede |
|---|---|
| Jugador | Ver horarios libres, reservar, cancelar, ver su historial (y recibir correo de confirmación) |
| Recepcionista | Agenda del día, reservas presenciales (con nombre del cliente), marcar asistencia, cancelar |
| Administrador | Alta y edición de canchas y horarios, bloqueos (mantenimiento/torneos), reporte de ocupación |

## Estructura

```
api/                    API REST (Node.js 20 + Express + PostgreSQL)
  src/db/schema.sql     Esquema: tabla de reservas PARTICIONADA por mes + UNIQUE anti doble reserva
  src/routes/           auth, canchas, disponibilidad/reservas, admin (bloqueos, reportes), sistema
  openapi.yaml          Especificación OpenAPI 3 (servida en /api/docs)
  Dockerfile            Imagen de producción (no-root, solo lectura, CA de RDS)
frontend/               SPA estática (HTML/CSS/JS sin dependencias) → S3 + CloudFront
lambda/notificaciones/  Lambda SQS → SES (correo de confirmación/cancelación)
local/                  Ejecución local sin Docker (preparar BD, balanceador + réplicas)
loadtest/               k6 (carga y SLOs) + prueba de concurrencia (cero dobles reservas)
infra/                  nginx local (simula ALB), políticas IAM de mínimo privilegio, user-data EC2
docs/                   Guía de despliegue en AWS y evidencia de seguridad
docker-compose.yml      Entorno local: nginx → 3 réplicas de la API → PostgreSQL
```

## Ejecutar en local

### Opción A · Sin Docker, con PostgreSQL instalado (Windows)

Requiere Node.js 20.12+ y PostgreSQL 14+ con el servicio iniciado.

Instala las dependencias (una sola vez):

```powershell
cd api; npm install; cd ..
```

Crea la base de datos y el archivo `.env.local` (una sola vez; pide la contraseña del usuario `postgres`, que no se guarda):

```powershell
node local/preparar-bd.js
```

Arranca el balanceador y 3 réplicas de la API (`node local/iniciar.js 5` para usar 5):

```powershell
node local/iniciar.js
```

- App: http://localhost:8080 — Documentación de la API: http://localhost:8080/api/docs
- `local/iniciar.js` hace de ALB: reparte en round-robin, revisa `/ready` y reemplaza las réplicas caídas (como el Auto Scaling Group). El pie de página muestra qué réplica respondió.
- **Demo de failover:** cierra un proceso `node` de una réplica desde el Administrador de tareas (o con `Stop-Process`); el servicio sigue respondiendo y la réplica vuelve sola en unos segundos.
- **Demo de consistencia** (en otra terminal): `node loadtest/concurrencia.mjs http://localhost:8080`

### Opción B · Docker (en una máquina compatible)

```powershell
docker compose up --build
```

Abre http://localhost:8080. Para más réplicas: `docker compose up --build --scale api=5`.

**Cuentas demo** (solo con `SEED_DEMO=true`, ya activado en ambas opciones): `jugador@canchaya.mx / Jugador123!`, `recepcion@canchaya.mx / Recepcion123!`, `admin@canchaya.mx / Admin123!`. En AWS no actives `SEED_DEMO`; crea al administrador con `npm run crear-usuario -- <email> <clave> admin`.

## Cómo cubre cada fase

### F3 · Partición y elasticidad
- **Particionado**: `reservas` está particionada por **rango mensual** (`PARTITION BY RANGE (fecha)`). La API crea al arrancar las particiones del mes anterior a +12 meses (`crear_particiones_reservas`), y hay una partición `DEFAULT` de respaldo. Las consultas por fecha solo tocan la partición del mes (*partition pruning*).
- **Replicación**: dos pools de conexión. Las escrituras van a la primaria (`DATABASE_URL`) y las lecturas pesadas (`GET /disponibilidad`, catálogo, reportes) a la **réplica de lectura** (`DATABASE_READ_URL`). RDS Multi-AZ da el failover de la primaria.
- **Elasticidad**: la API no guarda estado (JWT), así que se pueden agregar o quitar réplicas libremente. Incluye apagado ordenado con `SIGTERM` (deja de estar *ready*, drena conexiones) y migraciones protegidas con *advisory lock* para que varias réplicas puedan arrancar al mismo tiempo.

### F4 · Balanceo
- `GET /ready` es el health check del ALB (revisa la BD); `GET /health` es el *liveness*.
- Cada respuesta trae `X-Instance-Id`, y `GET /api/info` devuelve la instancia y la zona de disponibilidad; así se ve el reparto de carga.
- `loadtest/k6-carga.js`: 50 usuarios (~20 req/s) y luego un pico configurable; valida los SLO 1–3 con *thresholds*.
- `loadtest/concurrencia.mjs`: N usuarios reservan **el mismo bloque al mismo tiempo** en varias réplicas. Resultado esperado y verificado: `1 × 201` y `N-1 × 409`.

### F5 · Seguridad
Ver [docs/seguridad.md](docs/seguridad.md): IAM de mínimo privilegio ([infra/iam](infra/iam)), segmentación de red, cifrado (KMS en reposo y TLS hacia RDS), secretos en Secrets Manager, *hardening* del contenedor y de la aplicación.

### F6 · Servicio web / API
- API REST documentada con **OpenAPI 3** ([api/openapi.yaml](api/openapi.yaml)), con Swagger UI en `/api/docs` y JSON en `/api/openapi.json`.
- Empaquetada en contenedor ([api/Dockerfile](api/Dockerfile)), lista para EC2/ASG, ECS o Kubernetes (F7).

## Endpoints principales

| Método | Ruta | Acceso |
|---|---|---|
| POST | `/api/auth/registro`, `/api/auth/login` | Público |
| GET | `/api/canchas`, `/api/disponibilidad?fecha=&tipo=` | Público |
| POST | `/api/reservas` | Usuario (staff puede enviar `nombre_cliente`) |
| GET | `/api/reservas/mias` | Usuario |
| DELETE | `/api/reservas/{id}` | Dueño o staff |
| PATCH | `/api/reservas/{id}/asistencia` | Recepción/Admin |
| GET | `/api/agenda?fecha=` | Recepción/Admin |
| POST/PATCH | `/api/canchas`, `/api/canchas/{id}` | Admin |
| GET/POST/DELETE | `/api/bloqueos` | Admin |
| GET | `/api/reportes/ocupacion?desde=&hasta=` | Admin |

## Variables de entorno de la API

| Variable | Descripción |
|---|---|
| `DATABASE_URL` | Conexión a la primaria (escrituras) |
| `DATABASE_READ_URL` | Conexión a la réplica de lectura (opcional) |
| `DB_SECRET_ARN` | ARN del secreto de RDS en Secrets Manager (reemplaza usuario/clave de la URL) |
| `DB_SSL`, `DB_SSL_CA` | TLS hacia RDS (`true`; la imagen ya trae el bundle de CA de RDS) |
| `JWT_SECRET` / `JWT_SECRET_ARN` | Secreto para firmar tokens (directo o desde Secrets Manager) |
| `SQS_QUEUE_URL` | Cola de notificaciones (sin ella solo se registra en el log) |
| `CORS_ORIGINS` | Orígenes permitidos, separados por coma |
| `RATE_LIMIT_PER_MIN`, `AUTH_RATE_LIMIT` | Límites por IP (súbelos durante la prueba de carga) |
| `SEED_DEMO` | Crea usuarios de demostración (solo en desarrollo) |
| `SERVE_FRONTEND` | La API sirve también el frontend (solo en desarrollo) |
| `APP_TZ` | Zona horaria del complejo (por defecto `America/Mexico_City`) |

Despliegue en AWS paso a paso: [docs/despliegue-aws.md](docs/despliegue-aws.md).
