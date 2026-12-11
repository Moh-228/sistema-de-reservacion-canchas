// Bloqueos (mantenimiento/torneos) y reporte de ocupación: solo administrador.
const express = require('express');
const { z } = require('zod');
const db = require('../db');
const { requiereAuth, requiereRol } = require('../auth');
const { ah, HttpError, validar, ahora, parseId } = require('../util');

const router = express.Router();
const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato YYYY-MM-DD');

router.get('/bloqueos', requiereAuth, requiereRol('admin', 'recepcionista'), ah(async (req, res) => {
  const q = validar(z.object({ desde: fecha.optional(), hasta: fecha.optional() }), req.query);
  const desde = q.desde || ahora().fecha;
  const hasta = q.hasta || '9999-12-31';
  const { rows } = await db.read(
    `SELECT b.id, b.cancha_id, c.nombre AS cancha, to_char(b.fecha,'YYYY-MM-DD') AS fecha,
            b.hora_inicio, b.hora_fin, b.motivo
     FROM bloqueos b JOIN canchas c ON c.id = b.cancha_id
     WHERE b.fecha BETWEEN $1 AND $2 ORDER BY b.fecha, b.hora_inicio LIMIT 500`,
    [desde, hasta],
  );
  res.json(rows);
}));

const bloqueoSchema = z.object({
  cancha_id: z.coerce.number().int().positive(),
  fecha,
  hora_inicio: z.coerce.number().int().min(0).max(23),
  hora_fin: z.coerce.number().int().min(1).max(24),
  motivo: z.string().trim().min(3).max(200),
}).refine((b) => b.hora_fin > b.hora_inicio, { message: 'hora_fin debe ser mayor a hora_inicio', path: ['hora_fin'] });

router.post('/bloqueos', requiereAuth, requiereRol('admin'), ah(async (req, res) => {
  const d = validar(bloqueoSchema, req.body);
  const bloqueo = await db.tx(async (c) => {
    const { rows: cs } = await c.query('SELECT id FROM canchas WHERE id=$1', [d.cancha_id]);
    if (!cs[0]) throw new HttpError(404, 'Cancha no encontrada');
    // No se bloquea encima de reservas vigentes: primero hay que cancelarlas.
    const { rows: conflicto } = await c.query(
      `SELECT count(*)::int AS n FROM reservas
       WHERE cancha_id=$1 AND fecha=$2 AND hora_inicio >= $3 AND hora_inicio < $4 AND estado='confirmada'`,
      [d.cancha_id, d.fecha, d.hora_inicio, d.hora_fin],
    );
    if (conflicto[0].n > 0) {
      throw new HttpError(409, `Hay ${conflicto[0].n} reserva(s) confirmada(s) en ese horario; cancélalas primero`);
    }
    const { rows } = await c.query(
      `INSERT INTO bloqueos (cancha_id, fecha, hora_inicio, hora_fin, motivo, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id, cancha_id, to_char(fecha,'YYYY-MM-DD') AS fecha, hora_inicio, hora_fin, motivo`,
      [d.cancha_id, d.fecha, d.hora_inicio, d.hora_fin, d.motivo, req.user.id],
    );
    return rows[0];
  });
  res.status(201).json(bloqueo);
}));

router.delete('/bloqueos/:id', requiereAuth, requiereRol('admin'), ah(async (req, res) => {
  const { rowCount } = await db.write('DELETE FROM bloqueos WHERE id=$1', [parseId(req.params.id)]);
  if (!rowCount) throw new HttpError(404, 'Bloqueo no encontrado');
  res.status(204).end();
}));

// GET /reportes/ocupacion?desde&hasta → % de bloques ocupados por cancha, por hora y por día
router.get('/reportes/ocupacion', requiereAuth, requiereRol('admin'), ah(async (req, res) => {
  const hoy = ahora().fecha;
  const q = validar(z.object({ desde: fecha.optional(), hasta: fecha.optional() }), req.query);
  const hasta = q.hasta || hoy;
  const desde = q.desde || new Date(Date.parse(hasta + 'T12:00:00Z') - 29 * 864e5).toISOString().slice(0, 10);
  if (desde > hasta) throw new HttpError(400, '"desde" debe ser anterior a "hasta"');

  const dias = Math.round((Date.parse(hasta) - Date.parse(desde)) / 864e5) + 1;

  const [porCancha, porHora, porDia, totales] = await Promise.all([
    db.read(
      `SELECT c.id, c.nombre, c.tipo, (c.hora_cierre - c.hora_apertura) * $3::int AS bloques_disponibles,
              count(r.id)::int AS reservas,
              coalesce(sum(c.precio_hora) FILTER (WHERE r.id IS NOT NULL), 0)::float AS ingresos_estimados
       FROM canchas c
       LEFT JOIN reservas r ON r.cancha_id = c.id AND r.fecha BETWEEN $1 AND $2 AND r.estado <> 'cancelada'
       WHERE c.activa GROUP BY c.id ORDER BY c.tipo DESC, c.nombre`,
      [desde, hasta, dias],
    ),
    db.read(
      `SELECT hora_inicio AS hora, count(*)::int AS reservas FROM reservas
       WHERE fecha BETWEEN $1 AND $2 AND estado <> 'cancelada' GROUP BY hora_inicio ORDER BY hora_inicio`,
      [desde, hasta],
    ),
    db.read(
      `SELECT to_char(fecha,'YYYY-MM-DD') AS fecha, count(*)::int AS reservas FROM reservas
       WHERE fecha BETWEEN $1 AND $2 AND estado <> 'cancelada' GROUP BY fecha ORDER BY fecha`,
      [desde, hasta],
    ),
    db.read(
      `SELECT count(*) FILTER (WHERE estado <> 'cancelada')::int AS reservas,
              count(*) FILTER (WHERE estado = 'cancelada')::int AS canceladas,
              count(*) FILTER (WHERE estado = 'asistio')::int AS asistencias,
              count(*) FILTER (WHERE estado = 'no_asistio')::int AS inasistencias
       FROM reservas WHERE fecha BETWEEN $1 AND $2`,
      [desde, hasta],
    ),
  ]);

  const canchas = porCancha.rows.map((c) => ({
    ...c,
    ocupacion_pct: c.bloques_disponibles ? Math.round((c.reservas / c.bloques_disponibles) * 1000) / 10 : 0,
  }));
  const disponibles = canchas.reduce((a, c) => a + c.bloques_disponibles, 0);
  const t = totales.rows[0];
  res.json({
    desde, hasta, dias,
    resumen: {
      ...t,
      ocupacion_pct: disponibles ? Math.round((t.reservas / disponibles) * 1000) / 10 : 0,
      ingresos_estimados: canchas.reduce((a, c) => a + c.ingresos_estimados, 0),
    },
    por_cancha: canchas,
    por_hora: porHora.rows,
    por_dia: porDia.rows,
  });
}));

module.exports = router;
