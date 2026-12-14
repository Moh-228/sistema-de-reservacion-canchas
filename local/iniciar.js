// Arranca CanchaYa en tu máquina SIN Docker, imitando la arquitectura de AWS:
//
//   navegador → balanceador (:8080, ≈ ALB) → N réplicas de la API (:3001…) → tu PostgreSQL
//
//   node local/iniciar.js          3 réplicas
//   node local/iniciar.js 5        5 réplicas
//
// El balanceador reparte en round-robin, revisa /ready cada 2 s (health check) y, si una
// réplica se cae, deja de enviarle tráfico y la vuelve a levantar (≈ Auto Scaling Group).
const fs = require('fs');
const http = require('http');
const path = require('path');
const { spawn } = require('child_process');

const RAIZ = path.join(__dirname, '..');
const ENV_FILE = path.join(RAIZ, '.env.local');
if (!fs.existsSync(ENV_FILE)) {
  console.error('No existe .env.local. Ejecuta primero:  node local/preparar-bd.js');
  process.exit(1);
}
process.loadEnvFile(ENV_FILE);

const N = Math.min(Math.max(parseInt(process.argv[2] || '3', 10) || 3, 1), 8);
const PUERTO_LB = parseInt(process.env.LB_PORT || '8080', 10);
const replicas = Array.from({ length: N }, (_, i) => ({
  nombre: `api-${i + 1}`, puerto: 3001 + i, sana: false, proceso: null,
}));
let cerrando = false;

function lanzar(r) {
  r.proceso = spawn(process.execPath, [path.join(RAIZ, 'api', 'src', 'server.js')], {
    env: { ...process.env, PORT: String(r.puerto), INSTANCE_ID: r.nombre },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const reenviar = (flujo) => flujo.on('data', (d) => {
    for (const linea of String(d).split('\n')) {
      // Se omite el log de cada petición exitosa para que la consola sea legible.
      if (linea && !linea.includes('"level":"info"')) console.log(`[${r.nombre}] ${linea}`);
    }
  });
  reenviar(r.proceso.stdout);
  reenviar(r.proceso.stderr);
  r.proceso.on('exit', () => {
    r.sana = false;
    if (cerrando) return;
    console.log(`[balanceador] ✗ ${r.nombre} se cayó; se reemplaza en 5 s`);
    setTimeout(() => { if (!cerrando) lanzar(r); }, 5000);
  });
}

function revisarSalud() {
  for (const r of replicas) {
    const marcar = (ok) => {
      if (ok !== r.sana) console.log(`[balanceador] ${ok ? '✓' : '✗'} ${r.nombre} (:${r.puerto}) ${ok ? 'en servicio' : 'fuera de servicio'}`);
      r.sana = ok;
    };
    const req = http.get({ host: '127.0.0.1', port: r.puerto, path: '/ready', timeout: 1500 }, (res) => {
      res.resume();
      marcar(res.statusCode === 200);
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => marcar(false));
  }
}

let turno = 0;
function siguienteSana(excluir) {
  for (let i = 0; i < replicas.length; i++) {
    const r = replicas[turno++ % replicas.length];
    if (r.sana && !excluir.has(r)) return r;
  }
  return null;
}

function reenviarPeticion(req, res, intentadas = new Set()) {
  const r = siguienteSana(intentadas);
  if (!r) {
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'No hay réplicas disponibles, intenta en unos segundos' }));
    return;
  }
  intentadas.add(r);
  const proxy = http.request({
    host: '127.0.0.1',
    port: r.puerto,
    method: req.method,
    path: req.url,
    headers: { ...req.headers, 'x-forwarded-for': req.socket.remoteAddress },
  }, (respuesta) => {
    res.writeHead(respuesta.statusCode, respuesta.headers);
    respuesta.pipe(res);
  });
  proxy.on('error', () => {
    r.sana = false;
    // Solo se reintenta en otra réplica si repetir la petición no cambia datos.
    if (!res.headersSent && req.method === 'GET') return reenviarPeticion(req, res, intentadas);
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'La réplica dejó de responder, intenta de nuevo' }));
  });
  if (req.method === 'GET' || req.method === 'HEAD') proxy.end();
  else req.pipe(proxy);
}

replicas.forEach(lanzar);
setInterval(revisarSalud, 2000);

http.createServer((req, res) => reenviarPeticion(req, res))
  .on('error', (err) => {
    console.error(err.code === 'EADDRINUSE' ? `El puerto ${PUERTO_LB} está ocupado. Usa otro con la variable LB_PORT.` : err.message);
    salir(1);
  })
  .listen(PUERTO_LB, () => {
    console.log(`\nCanchaYa en http://localhost:${PUERTO_LB}  (API docs: /api/docs)`);
    console.log(`Balanceando ${N} réplicas. Ctrl+C para detener.\n`);
  });

function salir(codigo = 0) {
  cerrando = true;
  replicas.forEach((r) => r.proceso?.kill());
  process.exit(codigo);
}
process.on('SIGINT', () => salir());
process.on('SIGTERM', () => salir());
