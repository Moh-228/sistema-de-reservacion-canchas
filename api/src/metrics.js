// Métricas por ruta en formato CloudWatch Embedded Metric Format (EMF).
// Basta con que el agente de CloudWatch (o awslogs de Docker/ECS) envíe stdout a
// CloudWatch Logs: las líneas `_aws` se convierten automáticamente en métricas
// personalizadas (latencia de POST /reservas, SLO #3) sin llamar a ninguna API.
const config = require('./config');

function middleware(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    // Ruta normalizada (ids → :id) para no generar una métrica por cada reserva.
    const route = req.route ? req.originalUrl.split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id') : 'otro';
    if (req.path === '/health' || req.path === '/ready') return;
    const line = {
      level: res.statusCode >= 500 ? 'error' : 'info',
      method: req.method,
      route,
      status: res.statusCode,
      latency_ms: Math.round(ms * 10) / 10,
      instance: config.instanceId,
    };
    if (config.emitMetrics) {
      line._aws = {
        Timestamp: Date.now(),
        CloudWatchMetrics: [{
          Namespace: 'CanchaYa/API',
          Dimensions: [['Route', 'Method']],
          Metrics: [{ Name: 'Latency', Unit: 'Milliseconds' }, { Name: 'Errors5xx', Unit: 'Count' }],
        }],
      };
      line.Route = route;
      line.Method = req.method;
      line.Latency = line.latency_ms;
      line.Errors5xx = res.statusCode >= 500 ? 1 : 0;
    }
    console.log(JSON.stringify(line));
  });
  next();
}

module.exports = { middleware };
