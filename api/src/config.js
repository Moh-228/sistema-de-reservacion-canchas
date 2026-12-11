// Configuración centralizada. Todo sale de variables de entorno (12-factor),
// de modo que el mismo contenedor corre igual en local, en EC2 o en Kubernetes.
const os = require('os');

function bool(v, def = false) {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'si'].includes(String(v).toLowerCase());
}

const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '3000', 10),
  timezone: process.env.APP_TZ || 'America/Mexico_City',

  // Base de datos: primaria (escrituras) y réplica de lectura (F3).
  // Si DB_SECRET_ARN está definido, usuario/contraseña se leen de AWS Secrets Manager (F5).
  db: {
    url: process.env.DATABASE_URL || 'postgres://canchaya:canchaya@localhost:5432/canchaya',
    readUrl: process.env.DATABASE_READ_URL || '',
    secretArn: process.env.DB_SECRET_ARN || '',
    ssl: bool(process.env.DB_SSL, false),
    sslCaPath: process.env.DB_SSL_CA || '',
    poolMax: parseInt(process.env.DB_POOL_MAX || '10', 10),
  },

  // Autenticación: el secreto JWT también puede venir de Secrets Manager (JWT_SECRET_ARN).
  jwt: {
    secret: process.env.JWT_SECRET || '',
    secretArn: process.env.JWT_SECRET_ARN || '',
    expiresIn: process.env.JWT_EXPIRES_IN || '8h',
  },

  awsRegion: process.env.AWS_REGION || 'us-east-1',
  sqsQueueUrl: process.env.SQS_QUEUE_URL || '',

  corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  serveFrontend: bool(process.env.SERVE_FRONTEND, false),
  seedDemo: bool(process.env.SEED_DEMO, false),
  emitMetrics: bool(process.env.EMIT_METRICS, true),
  trustProxy: process.env.TRUST_PROXY || '1',

  // Límite de peticiones por IP (F5). Se puede subir para la prueba de carga.
  rateLimitPerMin: parseInt(process.env.RATE_LIMIT_PER_MIN || '600', 10),

  instanceId: process.env.INSTANCE_ID || os.hostname(),
};

module.exports = config;
