// Prueba de CONSISTENCIA bajo concurrencia (SLO #4: cero dobles reservas).
// N usuarios distintos intentan reservar EXACTAMENTE el mismo bloque al mismo tiempo,
// repartidos entre varias réplicas (o a través del balanceador).
// Resultado esperado: 1 × 201 y (N-1) × 409.
//
// Uso (Node 20+, sin dependencias):
//   node loadtest/concurrencia.mjs http://mi-alb.us-east-1.elb.amazonaws.com
//   node loadtest/concurrencia.mjs http://localhost:3001,http://localhost:3002   (varias réplicas directas)
//   USUARIOS=100 node loadtest/concurrencia.mjs http://localhost:8080

const bases = (process.argv[2] || 'http://localhost:8080').split(',');
const N = parseInt(process.env.USUARIOS || '50', 10);
const CANCHA = parseInt(process.env.CANCHA_ID || '1', 10);
const HORA = parseInt(process.env.HORA || '20', 10);

const fecha = (() => {
  const d = new Date(Date.now() + (5 + Math.floor(Math.random() * 40)) * 864e5);
  return d.toISOString().slice(0, 10);
})();

const base = (i) => bases[i % bases.length];
const run = Date.now().toString(36);

async function registrar(i) {
  const r = await fetch(`${base(i)}/api/auth/registro`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ nombre: `Carga ${i}`, email: `carga-${run}-${i}@test.local`, password: 'Prueba1234' }),
  });
  if (!r.ok) throw new Error(`registro ${i}: ${r.status} ${await r.text()}`);
  return (await r.json()).token;
}

console.log(`▶ ${N} usuarios → cancha ${CANCHA}, ${fecha} ${HORA}:00, réplicas/destinos: ${bases.join(', ')}`);
const tokens = [];
for (let i = 0; i < N; i += 10) {
  tokens.push(...(await Promise.all(Array.from({ length: Math.min(10, N - i) }, (_, k) => registrar(i + k)))));
}

console.log('▶ Disparando todas las reservas simultáneamente…');
const t0 = performance.now();
const resultados = await Promise.all(tokens.map(async (token, i) => {
  const r = await fetch(`${base(i)}/api/reservas`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ cancha_id: CANCHA, fecha, hora_inicio: HORA }),
  });
  return { status: r.status, instancia: r.headers.get('x-instance-id') };
}));
const ms = Math.round(performance.now() - t0);

const porStatus = {};
const porInstancia = {};
for (const r of resultados) {
  porStatus[r.status] = (porStatus[r.status] || 0) + 1;
  porInstancia[r.instancia] = (porInstancia[r.instancia] || 0) + 1;
}

console.log(`\nTiempo total: ${ms} ms`);
console.log('Respuestas por código HTTP:', porStatus);
console.log('Peticiones atendidas por instancia:', porInstancia);

const ok = porStatus[201] === 1 && porStatus[409] === N - 1;
console.log(ok
  ? '\n✅ CORRECTO: exactamente 1 reserva creada; las demás recibieron 409 (sin dobles reservas).'
  : '\n❌ FALLÓ: se esperaba 1×201 y el resto 409.');
process.exit(ok ? 0 : 1);
