const express = require('express');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const db = require('../db');
const { firmar, requiereAuth } = require('../auth');
const { ah, HttpError, validar } = require('../util');

const router = express.Router();

// Límite estricto contra fuerza bruta en login/registro (F5).
const limiteAuth = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: parseInt(process.env.AUTH_RATE_LIMIT || '50', 10),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Demasiados intentos, espera unos minutos' },
});

const registroSchema = z.object({
  nombre: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(160),
  password: z.string().min(8, 'Mínimo 8 caracteres').max(72)
    .regex(/[A-Za-z]/, 'Debe incluir letras').regex(/[0-9]/, 'Debe incluir números'),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(72),
});

// Hash ficticio para comparar cuando el usuario no existe (tiempo constante).
const HASH_FICTICIO = bcrypt.hashSync('no-existe', 10);

const publico = (u) => ({ id: u.id, nombre: u.nombre, email: u.email, rol: u.rol });

router.post('/registro', limiteAuth, ah(async (req, res) => {
  const d = validar(registroSchema, req.body);
  const hash = await bcrypt.hash(d.password, 10);
  try {
    const { rows } = await db.write(
      `INSERT INTO usuarios (nombre, email, password_hash, rol)
       VALUES ($1, $2, $3, 'cliente') RETURNING id, nombre, email, rol`,
      [d.nombre, d.email, hash],
    );
    res.status(201).json({ token: firmar(rows[0]), usuario: publico(rows[0]) });
  } catch (err) {
    if (err.code === '23505') throw new HttpError(409, 'Ese correo ya está registrado');
    throw err;
  }
}));

router.post('/login', limiteAuth, ah(async (req, res) => {
  const d = validar(loginSchema, req.body);
  const { rows } = await db.write('SELECT * FROM usuarios WHERE email = $1', [d.email]);
  const u = rows[0];
  // Se compara siempre (incluso si no existe) para no filtrar qué correos existen por tiempo.
  const ok = await bcrypt.compare(d.password, u ? u.password_hash : HASH_FICTICIO);
  if (!u || !ok) throw new HttpError(401, 'Correo o contraseña incorrectos');
  res.json({ token: firmar(u), usuario: publico(u) });
}));

router.get('/yo', requiereAuth, (req, res) => res.json(req.user));

module.exports = router;
