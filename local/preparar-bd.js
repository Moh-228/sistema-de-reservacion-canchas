// Prepara tu PostgreSQL local (solo se corre una vez):
//   * crea el usuario y la base de datos `canchaya`
//   * genera el archivo .env.local con la conexión y un secreto JWT aleatorio
// Uso:  node local/preparar-bd.js
// Pide la contraseña del superusuario `postgres` (la que pusiste al instalar PostgreSQL).
// Esa contraseña no se guarda en ningún archivo.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

let Client;
try {
  ({ Client } = require('../api/node_modules/pg'));
} catch {
  console.error('Faltan las dependencias. Ejecuta primero:  cd api; npm install');
  process.exit(1);
}

const ENV_FILE = path.join(__dirname, '..', '.env.local');
const HOST = process.env.PGHOST || 'localhost';
const PORT = process.env.PGPORT || '5432';
const SUPERUSER = process.env.PGUSER || 'postgres';

function preguntarOculto(texto) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let ocultar = false;
    rl._writeToOutput = (s) => { if (!ocultar) rl.output.write(s); };
    rl.question(texto, (r) => { rl.close(); process.stdout.write('\n'); resolve(r); });
    ocultar = true;
  });
}

async function main() {
  const password = process.env.PGPASSWORD
    ?? await preguntarOculto(`Contraseña del usuario "${SUPERUSER}" de PostgreSQL (no se muestra): `);

  const conectar = async (database) => {
    const c = new Client({ host: HOST, port: Number(PORT), user: SUPERUSER, password, database });
    await c.connect();
    return c;
  };

  const admin = await conectar('postgres');
  // La clave es hexadecimal, así que es segura dentro del SQL (CREATE ROLE no admite parámetros).
  const claveApp = crypto.randomBytes(18).toString('hex');

  const { rowCount: hayRol } = await admin.query("SELECT 1 FROM pg_roles WHERE rolname = 'canchaya'");
  await admin.query(`${hayRol ? 'ALTER' : 'CREATE'} ROLE canchaya LOGIN PASSWORD '${claveApp}'`);
  console.log(hayRol ? '✓ Usuario "canchaya" actualizado' : '✓ Usuario "canchaya" creado');

  const { rowCount: hayBd } = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'canchaya'");
  if (!hayBd) await admin.query('CREATE DATABASE canchaya OWNER canchaya');
  console.log(hayBd ? '✓ La base "canchaya" ya existía (se conserva)' : '✓ Base de datos "canchaya" creada');
  await admin.end();

  const env = [
    '# Generado por local/preparar-bd.js — no subir al repositorio',
    `DATABASE_URL=postgres://canchaya:${claveApp}@${HOST}:${PORT}/canchaya`,
    `JWT_SECRET=${crypto.randomBytes(32).toString('hex')}`,
    'SEED_DEMO=true',
    'SERVE_FRONTEND=true',
    'EMIT_METRICS=false',
    '# Límites altos para poder correr las pruebas de carga desde tu propia máquina',
    'RATE_LIMIT_PER_MIN=100000',
    'AUTH_RATE_LIMIT=2000',
    '',
  ].join('\n');
  fs.writeFileSync(ENV_FILE, env, 'utf8');
  console.log(`✓ Configuración guardada en ${ENV_FILE}`);
  console.log('\nListo. Ahora ejecuta:  node local/iniciar.js');
}

main().catch((err) => {
  if (err.code === '28P01') console.error('✗ Contraseña incorrecta.');
  else if (err.code === 'ECONNREFUSED') console.error(`✗ PostgreSQL no responde en ${HOST}:${PORT}. Revisa que el servicio esté iniciado.`);
  else console.error('✗ Error:', err.message);
  process.exit(1);
});
