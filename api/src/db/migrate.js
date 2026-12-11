// Migración + datos iniciales. Usa un advisory lock para que, si arrancan
// varias réplicas de la API al mismo tiempo (autoescalado), solo una migre.
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const db = require('../db');
const config = require('../config');

const LOCK_ID = 727274; // arbitrario, identifica el lock de migración

const CANCHAS_INICIALES = [
  ['Fútbol 7 · Cancha 1', 'futbol7', 'Pasto sintético, iluminación LED', 650],
  ['Fútbol 7 · Cancha 2', 'futbol7', 'Pasto sintético, iluminación LED', 650],
  ['Fútbol 7 · Cancha 3', 'futbol7', 'Pasto sintético, gradas', 700],
  ['Fútbol 7 · Cancha 4', 'futbol7', 'Pasto sintético, techada', 750],
  ['Básquetbol · Cancha A', 'basquetbol', 'Duela, techada', 400],
  ['Básquetbol · Cancha B', 'basquetbol', 'Exterior, tableros de cristal', 350],
];

const USUARIOS_DEMO = [
  ['Administrador', 'admin@canchaya.mx', 'Admin123!', 'admin'],
  ['Recepción', 'recepcion@canchaya.mx', 'Recepcion123!', 'recepcionista'],
  ['Jugador Demo', 'jugador@canchaya.mx', 'Jugador123!', 'cliente'],
];

async function migrate() {
  const { primary } = db.pools();
  const client = await primary.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_ID]);
    const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
    await client.query(sql);
    const { rows } = await client.query('SELECT crear_particiones_reservas(1, 12) AS n');
    console.log(JSON.stringify({ msg: 'Esquema aplicado', particiones_nuevas: rows[0].n }));

    const { rows: c } = await client.query('SELECT count(*)::int AS n FROM canchas');
    if (c[0].n === 0) {
      for (const [nombre, tipo, desc, precio] of CANCHAS_INICIALES) {
        await client.query(
          'INSERT INTO canchas (nombre, tipo, descripcion, precio_hora) VALUES ($1,$2,$3,$4)',
          [nombre, tipo, desc, precio],
        );
      }
      console.log(JSON.stringify({ msg: 'Canchas iniciales creadas' }));
    }

    // Usuario administrador inicial desde variables de entorno (recomendado en AWS)
    if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD) {
      await upsertUser(client, 'Administrador', process.env.ADMIN_EMAIL, process.env.ADMIN_PASSWORD, 'admin');
    }
    if (config.seedDemo) {
      for (const u of USUARIOS_DEMO) await upsertUser(client, ...u);
      console.log(JSON.stringify({ msg: 'Usuarios demo listos' }));
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => {});
    client.release();
  }
}

async function upsertUser(client, nombre, email, password, rol) {
  const hash = await bcrypt.hash(password, 10);
  await client.query(
    `INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1, lower($2), $3, $4)
     ON CONFLICT (email) DO NOTHING`,
    [nombre, email, hash, rol],
  );
}

module.exports = { migrate };
