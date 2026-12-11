const express = require('express');
const { z } = require('zod');
const db = require('../db');
const { requiereAuth, requiereRol } = require('../auth');
const { ah, HttpError, validar, parseId } = require('../util');

const router = express.Router();

const COLS = 'id, nombre, tipo, descripcion, precio_hora::float AS precio_hora, hora_apertura, hora_cierre, activa';

const canchaSchema = z.object({
  nombre: z.string().trim().min(2).max(80),
  tipo: z.enum(['futbol7', 'basquetbol']),
  descripcion: z.string().trim().max(300).default(''),
  precio_hora: z.coerce.number().min(0).max(100000).default(0),
  hora_apertura: z.coerce.number().int().min(0).max(23).default(7),
  hora_cierre: z.coerce.number().int().min(1).max(24).default(23),
  activa: z.boolean().default(true),
}).refine((c) => c.hora_cierre > c.hora_apertura, { message: 'La hora de cierre debe ser mayor a la de apertura', path: ['hora_cierre'] });

// Catálogo público (lectura desde réplica)
router.get('/', ah(async (req, res) => {
  const incluirInactivas = req.query.todas === 'true';
  const { rows } = await db.read(
    `SELECT ${COLS} FROM canchas ${incluirInactivas ? '' : 'WHERE activa'} ORDER BY tipo DESC, nombre`,
  );
  res.json(rows);
}));

router.post('/', requiereAuth, requiereRol('admin'), ah(async (req, res) => {
  const d = validar(canchaSchema, req.body);
  try {
    const { rows } = await db.write(
      `INSERT INTO canchas (nombre, tipo, descripcion, precio_hora, hora_apertura, hora_cierre, activa)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING ${COLS}`,
      [d.nombre, d.tipo, d.descripcion, d.precio_hora, d.hora_apertura, d.hora_cierre, d.activa],
    );
    res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Ya existe una cancha con ese nombre');
    throw err;
  }
}));

router.patch('/:id', requiereAuth, requiereRol('admin'), ah(async (req, res) => {
  const id = parseId(req.params.id);
  const { rows: actual } = await db.write(`SELECT ${COLS} FROM canchas WHERE id = $1`, [id]);
  if (!actual[0]) throw new HttpError(404, 'Cancha no encontrada');
  const d = validar(canchaSchema, { ...actual[0], ...req.body });
  try {
    const { rows } = await db.write(
      `UPDATE canchas SET nombre=$2, tipo=$3, descripcion=$4, precio_hora=$5,
         hora_apertura=$6, hora_cierre=$7, activa=$8
       WHERE id=$1 RETURNING ${COLS}`,
      [id, d.nombre, d.tipo, d.descripcion, d.precio_hora, d.hora_apertura, d.hora_cierre, d.activa],
    );
    res.json(rows[0]);
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Ya existe una cancha con ese nombre');
    throw err;
  }
}));

module.exports = router;
