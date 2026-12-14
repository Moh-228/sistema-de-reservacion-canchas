// Carga de SOLO LECTURA (no crea cuentas ni reservas), sin dependencias (Node 20+).
// Sirve para disparar el autoescalado y medir latencia y reparto entre instancias.
//
//   node loadtest/carga-lectura.mjs https://mi-sitio.cloudfront.net
//   CONCURRENCIA=300 SEGUNDOS=600 node loadtest/carga-lectura.mjs https://...
//
// Antes, sube RATE_LIMIT_PER_MIN en la API: todo el tráfico sale de una sola IP.

const BASE = process.argv[2] || 'http://localhost:8080';
const N = parseInt(process.env.CONCURRENCIA || '200', 10);
const SEG = parseInt(process.env.SEGUNDOS || '600', 10);

const hoy = new Date().toISOString().slice(0, 10);
const rutas = [`/api/disponibilidad?fecha=${hoy}`, '/api/canchas'];

const estados = {};
const instancias = {};
let latencias = [];
let total = 0;
const inicio = Date.now();
const fin = inicio + SEG * 1000;

async function usuario(i) {
  while (Date.now() < fin) {
    const t0 = performance.now();
    let estado = 'error_red';
    try {
      const r = await fetch(BASE + rutas[(i + total) % rutas.length], { signal: AbortSignal.timeout(10000) });
      await r.arrayBuffer();
      estado = r.status;
      const id = r.headers.get('x-instance-id');
      if (id) instancias[id] = (instancias[id] || 0) + 1;
    } catch { /* se cuenta como error_red */ }
    total++;
    estados[estado] = (estados[estado] || 0) + 1;
    latencias.push(performance.now() - t0);
  }
}

const p = (arr, q) => Math.round(arr[Math.floor((arr.length - 1) * q)] || 0);
let previo = 0;
const reporte = setInterval(() => {
  const l = latencias.sort((a, b) => a - b);
  latencias = [];
  const s = Math.round((Date.now() - inicio) / 1000);
  console.log(`t=${s}s  ${Math.round((total - previo) / 30)} req/s  p95=${p(l, 0.95)}ms  estados=${JSON.stringify(estados)}  instancias=${Object.keys(instancias).length}`);
  previo = total;
}, 30000);

console.log(`▶ ${N} usuarios concurrentes durante ${SEG}s contra ${BASE}`);
await Promise.all(Array.from({ length: N }, (_, i) => usuario(i)));
clearInterval(reporte);

console.log('\nTotal de peticiones:', total);
console.log('Respuestas por código:', estados);
console.log('Peticiones por instancia:', instancias);
