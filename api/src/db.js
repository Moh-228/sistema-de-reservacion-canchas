// Pools de conexión: `primary` para escrituras y `replica` para lecturas (F3).
// Si no hay réplica configurada, las lecturas usan la primaria.
const fs = require('fs');
const { Pool } = require('pg');
const config = require('./config');

let primary;
let replica;

function sslOptions() {
  if (!config.db.ssl) return false;
  // Cifrado en tránsito hacia RDS (F5). Con el bundle de CA de RDS se valida el certificado.
  if (config.db.sslCaPath && fs.existsSync(config.db.sslCaPath)) {
    return { ca: fs.readFileSync(config.db.sslCaPath, 'utf8'), rejectUnauthorized: true };
  }
  return { rejectUnauthorized: false };
}

function makePool(url, name) {
  const pool = new Pool({
    connectionString: url,
    max: config.db.poolMax,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl: sslOptions(),
    application_name: `canchaya-api-${name}`,
  });
  pool.on('error', (err) => {
    console.error(JSON.stringify({ level: 'error', msg: `Error en pool ${name}`, error: err.message }));
  });
  return pool;
}

function init() {
  primary = makePool(config.db.url, 'primary');
  replica = config.db.readUrl ? makePool(config.db.readUrl, 'replica') : primary;
}

// Ejecuta `fn(client)` dentro de una transacción en la primaria.
async function tx(fn) {
  const client = await primary.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function close() {
  await primary?.end();
  if (replica && replica !== primary) await replica.end();
}

module.exports = {
  init,
  tx,
  close,
  write: (text, params) => primary.query(text, params),
  read: (text, params) => replica.query(text, params),
  hasReplica: () => replica !== primary,
  pools: () => ({ primary, replica }),
};
