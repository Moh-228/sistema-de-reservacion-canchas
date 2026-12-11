// Endpoints operativos: health checks del ALB / Kubernetes y datos de la instancia,
// útiles como evidencia de balanceo (cada respuesta dice qué réplica la atendió).
const express = require('express');
const db = require('../db');
const config = require('../config');

const router = express.Router();
const inicio = Date.now();
let zona = process.env.AVAILABILITY_ZONE || null;
let apagando = false;

// Intenta leer la zona de disponibilidad de EC2 con IMDSv2 (si no estamos en EC2, se ignora).
async function detectarZona() {
  if (zona) return;
  try {
    const t = await fetch('http://169.254.169.254/latest/api/token', {
      method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '60' }, signal: AbortSignal.timeout(500),
    }).then((r) => r.text());
    const h = { 'X-aws-ec2-metadata-token': t };
    zona = await fetch('http://169.254.169.254/latest/meta-data/placement/availability-zone', { headers: h, signal: AbortSignal.timeout(500) }).then((r) => r.text());
    const id = await fetch('http://169.254.169.254/latest/meta-data/instance-id', { headers: h, signal: AbortSignal.timeout(500) }).then((r) => r.text());
    if (id && !process.env.INSTANCE_ID) config.instanceId = id;
  } catch {
    zona = 'local';
  }
}

// Liveness: el proceso está vivo.
router.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Readiness: la instancia puede atender (BD accesible). El ALB debería apuntar aquí.
router.get('/ready', async (_req, res) => {
  if (apagando) return res.status(503).json({ status: 'apagando' });
  try {
    await db.write('SELECT 1');
    res.json({ status: 'ready' });
  } catch (err) {
    res.status(503).json({ status: 'bd_no_disponible', error: err.message });
  }
});

router.get('/api/info', (_req, res) => {
  res.json({
    servicio: 'canchaya-api',
    version: process.env.APP_VERSION || '1.0.0',
    instancia: config.instanceId,
    zona: zona || 'desconocida',
    replica_lectura: db.hasReplica(),
    uptime_s: Math.round((Date.now() - inicio) / 1000),
  });
});

module.exports = { router, detectarZona, marcarApagando: () => { apagando = true; } };
