const express = require('express');
const { z } = require('zod');
const db = require('../db');
const notifier = require('../notifier');
const { requiereAuth, authOpcional, requiereRol, esStaff } = require('../auth');
const { ah, HttpError, validar, yaPaso, ahora, parseId } = require('../util');

const router = express.Router();

const DIAS_MAX_ANTICIPACION = parseInt(process.env.DIAS_MAX_ANTICIPACION || '60', 10);
const fechaSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato YYYY-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(f)), 'Fecha inválida');

function sumarDias(fecha, dias) {
  const d = new Date(fecha + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------
// GET /disponibilidad  (lectura desde la réplica, F3; SLO #2 p95 ≤ 300 ms)
// ---------------------------------------------------------------------
router.get('/disponibilidad', authOpcional, ah(async (req, res) => {
  const q = validar(z.object({
    fecha: fechaSchema.optional(),
    tipo: z.enum(['futbol7', 'basquetbol']).optional(),
  }), req.query);
  const fecha = q.fecha || ahora().fecha;

  const filtroTipo = q.tipo ? 'AND tipo = $1' : '';
  const [canchas, reservas, bloqueos] = await Promise.all([
    db.read(`SELECT id, nombre, tipo, descripcion, precio_hora::float AS precio_hora, hora_apertura, hora_cierre
             FROM canchas WHERE activa ${filtroTipo} ORDER BY tipo DESC, nombre`, q.tipo ? [q.tipo] : []),
    db.read(`SELECT id, cancha_id, hora_inicio, usuario_id FROM reservas
             WHERE fecha = $1 AND estado <> 'cancelada'`, [fecha]),
    db.read('SELECT cancha_id, hora_inicio, hora_fin, motivo FROM bloqueos WHERE fecha = $1', [fecha]),
  ]);

  const resPorBloque = new Map(reservas.rows.map((r) => [`${r.cancha_id}-${r.hora_inicio}`, r]));
  const userId = req.user?.id;

  const resultado = canchas.rows.map((c) => {
    const bloques = [];
    for (let h = c.hora_apertura; h < c.hora_cierre; h++) {
      const bloqueo = bloqueos.rows.find((b) => b.cancha_id === c.id && h >= b.hora_inicio && h < b.hora_fin);
      const r = resPorBloque.get(`${c.id}-${h}`);
      let estado = 'libre';
      if (bloqueo) estado = 'bloqueada';
      else if (r) estado = 'ocupada';
      else if (yaPaso(fecha, h)) estado = 'pasada';
      const b = { hora: h, estado };
      if (bloqueo) b.motivo = bloqueo.motivo;
      if (r && userId && r.usuario_id === userId) { b.propia = true; b.reserva_id = Number(r.id); }
      bloques.push(b);
    }
    return { ...c, bloques };
  });

  res.set('Cache-Control', 'no-store');
  res.json({ fecha, canchas: resultado });
}));

// ---------------------------------------------------------------------
// POST /reservas  (escritura en primaria, transacción + UNIQUE → 409)
// ---------------------------------------------------------------------
const reservaSchema = z.object({
  cancha_id: z.coerce.number().int().positive(),
  fecha: fechaSchema,
  hora_inicio: z.coerce.number().int().min(0).max(23),
  nombre_cliente: z.string().trim().min(2).max(100).optional(),
});

router.post('/reservas', requiereAuth, ah(async (req, res) => {
  const d = validar(reservaSchema, req.body);
  const staff = esStaff(req.user);

  if (yaPaso(d.fecha, d.hora_inicio)) throw new HttpError(422, 'Ese horario ya pasó');
  if (d.fecha > sumarDias(ahora().fecha, DIAS_MAX_ANTICIPACION)) {
    throw new HttpError(422, `Solo se puede reservar con ${DIAS_MAX_ANTICIPACION} días de anticipación`);
  }

  const reserva = await db.tx(async (c) => {
    const { rows: cs } = await c.query('SELECT * FROM canchas WHERE id = $1 AND activa', [d.cancha_id]);
    const cancha = cs[0];
    if (!cancha) throw new HttpError(404, 'Cancha no encontrada o inactiva');
    if (d.hora_inicio < cancha.hora_apertura || d.hora_inicio >= cancha.hora_cierre) {
      throw new HttpError(422, `La cancha abre de ${cancha.hora_apertura}:00 a ${cancha.hora_cierre}:00`);
    }
    const { rows: bl } = await c.query(
      `SELECT motivo FROM bloqueos WHERE cancha_id=$1 AND fecha=$2 AND $3 >= hora_inicio AND $3 < hora_fin`,
      [d.cancha_id, d.fecha, d.hora_inicio],
    );
    if (bl[0]) throw new HttpError(409, `Horario bloqueado: ${bl[0].motivo}`);

    // Si la recepción registra una reserva presencial, puede indicar el nombre del cliente.
    const presencial = staff && d.nombre_cliente;
    try {
      const { rows } = await c.query(
        `INSERT INTO reservas (cancha_id, usuario_id, nombre_cliente, fecha, hora_inicio, origen)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, cancha_id, nombre_cliente, to_char(fecha,'YYYY-MM-DD') AS fecha, hora_inicio, estado, origen, creado_en`,
        [d.cancha_id, presencial ? null : req.user.id, presencial ? d.nombre_cliente : req.user.nombre,
          d.fecha, d.hora_inicio, presencial ? 'recepcion' : 'web'],
      );
      return { ...rows[0], id: Number(rows[0].id), cancha: cancha.nombre, precio_hora: Number(cancha.precio_hora) };
    } catch (err) {
      if (err.code === '23505') throw new HttpError(409, 'Ese horario acaba de ser reservado por alguien más');
      throw err;
    }
  });

  // Publicación asíncrona (SQS → Lambda → SES). No bloquea la respuesta.
  if (reserva.origen === 'web') {
    notifier.publicar({ tipo: 'reserva_confirmada', email: req.user.email, nombre: req.user.nombre, reserva });
  }
  res.status(201).json(reserva);
}));

const SELECT_RESERVA = `
  SELECT r.id::int AS id, r.cancha_id, c.nombre AS cancha, c.tipo, r.nombre_cliente,
         to_char(r.fecha,'YYYY-MM-DD') AS fecha, r.hora_inicio, r.estado, r.origen,
         c.precio_hora::float AS precio_hora, r.creado_en, r.usuario_id, u.email AS email_usuario
  FROM reservas r JOIN canchas c ON c.id = r.cancha_id
  LEFT JOIN usuarios u ON u.id = r.usuario_id`;

router.get('/reservas/mias', requiereAuth, ah(async (req, res) => {
  const { rows } = await db.write(
    `${SELECT_RESERVA} WHERE r.usuario_id = $1 ORDER BY r.fecha DESC, r.hora_inicio DESC LIMIT 100`,
    [req.user.id],
  );
  res.json(rows);
}));

// DELETE /reservas/:id → cancela (libera el bloque y conserva historial)
router.delete('/reservas/:id', requiereAuth, ah(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows } = await db.write(`${SELECT_RESERVA} WHERE r.id = $1`, [id]);
  const r = rows[0];
  if (!r) throw new HttpError(404, 'Reserva no encontrada');
  if (!esStaff(req.user) && r.usuario_id !== req.user.id) throw new HttpError(404, 'Reserva no encontrada');
  if (r.estado !== 'confirmada') throw new HttpError(409, 'La reserva ya no se puede cancelar');
  if (!esStaff(req.user) && yaPaso(r.fecha, r.hora_inicio)) throw new HttpError(422, 'No se puede cancelar una reserva que ya empezó');

  await db.write(
    `UPDATE reservas SET estado='cancelada', cancel_seq=id, cancelado_en=now()
     WHERE id=$1 AND fecha=$2 AND estado='confirmada'`,
    [id, r.fecha],
  );
  if (r.email_usuario) {
    notifier.publicar({ tipo: 'reserva_cancelada', email: r.email_usuario, nombre: r.nombre_cliente, reserva: { ...r, estado: 'cancelada' } });
  }
  res.json({ ...r, estado: 'cancelada' });
}));

// PATCH /reservas/:id/asistencia  (recepción)
router.patch('/reservas/:id/asistencia', requiereAuth, requiereRol('recepcionista', 'admin'), ah(async (req, res) => {
  const id = parseId(req.params.id);
  const { asistio } = validar(z.object({ asistio: z.boolean() }), req.body);
  const { rows } = await db.write(
    `UPDATE reservas SET estado = $2 WHERE id = $1 AND estado IN ('confirmada','asistio','no_asistio')
     RETURNING id::int AS id, estado`,
    [id, asistio ? 'asistio' : 'no_asistio'],
  );
  if (!rows[0]) throw new HttpError(404, 'Reserva no encontrada o cancelada');
  res.json(rows[0]);
}));

// GET /agenda?fecha=  (recepción: agenda completa del día con nombres)
router.get('/agenda', requiereAuth, requiereRol('recepcionista', 'admin'), ah(async (req, res) => {
  const { fecha } = validar(z.object({ fecha: fechaSchema.optional() }), req.query);
  const f = fecha || ahora().fecha;
  const [reservas, bloqueos] = await Promise.all([
    db.write(`${SELECT_RESERVA} WHERE r.fecha = $1 AND r.estado <> 'cancelada' ORDER BY r.hora_inicio, c.nombre`, [f]),
    db.write(`SELECT b.id, b.cancha_id, c.nombre AS cancha, b.hora_inicio, b.hora_fin, b.motivo
              FROM bloqueos b JOIN canchas c ON c.id=b.cancha_id WHERE b.fecha=$1 ORDER BY b.hora_inicio`, [f]),
  ]);
  res.json({ fecha: f, reservas: reservas.rows, bloqueos: bloqueos.rows });
}));

module.exports = router;
