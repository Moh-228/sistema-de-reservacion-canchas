// Prueba de CARGA con k6 (F4 · SLO #6): 50 usuarios concurrentes (~20 req/s) y
// verificación de los SLOs de latencia. Sirve como evidencia para el autoescalado:
// con la etapa "pico" la CPU de las instancias sube y el Auto Scaling Group agrega réplicas.
//
// Instalar k6: https://grafana.com/docs/k6/latest/set-up/install-k6/  (winget install k6)
// Ejecutar:
//   k6 run -e BASE_URL=http://<dns-del-alb> loadtest/k6-carga.js
//   k6 run -e BASE_URL=http://<dns-del-alb> -e PICO=200 loadtest/k6-carga.js     (forzar escalado)
//   k6 run --out json=resultados.json ...                                       (guardar evidencia)
//
// NOTA: para la prueba sube RATE_LIMIT_PER_MIN y AUTH_RATE_LIMIT en la API, porque todo
// el tráfico de k6 sale de una sola IP.
import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:8080';
const PICO = parseInt(__ENV.PICO || '50', 10);

const latDisponibilidad = new Trend('latencia_disponibilidad', true);
const latReserva = new Trend('latencia_reserva', true);
const reservasCreadas = new Counter('reservas_creadas');
const reservasConflicto = new Counter('reservas_409');
const instancias = new Counter('respuestas_por_instancia');

export const options = {
  scenarios: {
    usuarios: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '1m', target: 50 },    // subida a la carga nominal (SLO #6)
        { duration: '3m', target: 50 },    // sostenida
        { duration: '2m', target: PICO },  // pico (viernes por la tarde)
        { duration: '4m', target: PICO },
        { duration: '1m', target: 0 },     // bajada (el ASG debería reducir instancias)
      ],
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],                       // SLO #1: < 1 % de errores
    latencia_disponibilidad: ['p(95)<300'],               // SLO #2
    latencia_reserva: ['p(95)<800', 'p(99)<1500'],        // SLO #3
  },
};

const JSON_H = { headers: { 'Content-Type': 'application/json' } };

export function setup() {
  // Un usuario por VU máximo para no chocar en el límite de registro
  const tokens = [];
  const run = Date.now().toString(36);
  const n = Math.max(PICO, 50);
  for (let i = 0; i < n; i++) {
    const r = http.post(`${BASE}/api/auth/registro`, JSON.stringify({
      nombre: `k6 ${i}`, email: `k6-${run}-${i}@test.local`, password: 'Prueba1234',
    }), JSON_H);
    if (r.status === 201) tokens.push(r.json('token'));
  }
  const canchas = http.get(`${BASE}/api/canchas`).json().map((c) => c.id);
  return { tokens, canchas };
}

function fechaAleatoria() {
  const d = new Date(Date.now() + (1 + Math.floor(Math.random() * 50)) * 864e5);
  return d.toISOString().slice(0, 10);
}

export default function (data) {
  const fecha = fechaAleatoria();

  // 80 % del tráfico: consultar disponibilidad (lectura → réplica)
  const r1 = http.get(`${BASE}/api/disponibilidad?fecha=${fecha}`, { tags: { ruta: 'GET /disponibilidad' } });
  latDisponibilidad.add(r1.timings.duration);
  check(r1, { 'disponibilidad 200': (r) => r.status === 200 });
  instancias.add(1, { instancia: r1.headers['X-Instance-Id'] || 'desconocida' });

  // 20 % del tráfico: intentar reservar (escritura → primaria)
  if (Math.random() < 0.2 && data.tokens.length) {
    const token = data.tokens[(__VU - 1) % data.tokens.length];
    const cancha = data.canchas[Math.floor(Math.random() * data.canchas.length)];
    const hora = 7 + Math.floor(Math.random() * 16);
    const r2 = http.post(`${BASE}/api/reservas`, JSON.stringify({ cancha_id: cancha, fecha, hora_inicio: hora }), {
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      tags: { ruta: 'POST /reservas' },
      responseCallback: http.expectedStatuses(201, 409),   // 409 es un resultado válido (bloque tomado)
    });
    latReserva.add(r2.timings.duration);
    check(r2, { 'reserva 201 o 409': (r) => r.status === 201 || r.status === 409 });
    if (r2.status === 201) reservasCreadas.add(1);
    if (r2.status === 409) reservasConflicto.add(1);
  }

  sleep(1 + Math.random() * 1.5); // ~20 req/s con 50 VUs
}
