const fs = require('fs');
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const swaggerUi = require('swagger-ui-express');
const YAML = require('yaml');
const config = require('./config');
const metrics = require('./metrics');
const { HttpError } = require('./util');
const sistema = require('./routes/sistema');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', /^\d+$/.test(config.trustProxy) ? parseInt(config.trustProxy, 10) : config.trustProxy);

// --- Seguridad (F5) --------------------------------------------------
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
    },
  },
  hsts: config.env === 'production' ? { maxAge: 31536000, includeSubDomains: true } : false,
}));
app.use(cors({
  origin: config.corsOrigins.includes('*') ? true : config.corsOrigins,
  methods: ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['X-Instance-Id'],
  maxAge: 600,
}));
app.use(express.json({ limit: '20kb' }));

// Cada respuesta indica qué réplica la atendió: evidencia directa del balanceo (F4).
app.use((_req, res, next) => { res.set('X-Instance-Id', config.instanceId); next(); });
app.use(metrics.middleware);

app.use(sistema.router);

app.use('/api', rateLimit({
  windowMs: 60 * 1000,
  limit: config.rateLimitPerMin,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demasiadas peticiones, intenta más tarde' },
}));

// --- Documentación OpenAPI (F6) --------------------------------------
const spec = YAML.parse(fs.readFileSync(path.join(__dirname, '..', 'openapi.yaml'), 'utf8'));
app.get('/api/openapi.json', (_req, res) => res.json(spec));
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(spec, {
  customSiteTitle: 'CanchaYa API',
  customCss: '.swagger-ui .topbar { display: none }',
}));

// --- Rutas de negocio --------------------------------------------------
app.use('/api/auth', require('./routes/auth'));
app.use('/api/canchas', require('./routes/canchas'));
app.use('/api', require('./routes/reservas'));
app.use('/api', require('./routes/admin'));

// Frontend estático (solo para desarrollo local; en AWS lo sirve S3 + CloudFront)
if (config.serveFrontend) {
  const dir = process.env.FRONTEND_DIR || path.join(__dirname, '..', '..', 'frontend');
  app.use(express.static(dir, { index: 'index.html', maxAge: '1h' }));
}

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Ruta no encontrada')));

// Manejador de errores: nunca expone trazas internas al cliente.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') err = new HttpError(400, 'JSON inválido');
  const status = err.status || 500;
  if (status >= 500) {
    console.error(JSON.stringify({ level: 'error', msg: err.message, stack: err.stack, path: req.path }));
  }
  res.status(status).json({
    error: status >= 500 ? 'Error interno del servidor' : err.message,
    ...(err.details ? { detalles: err.details } : {}),
  });
});

module.exports = app;
