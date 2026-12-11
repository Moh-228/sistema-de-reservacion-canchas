const config = require('./config');

class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Envuelve handlers async para que los errores lleguen al middleware de errores.
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// Fecha y hora actuales en la zona horaria del complejo (por defecto CDMX).
function ahora() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: config.timezone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const get = (t) => parts.find((p) => p.type === t).value;
  return { fecha: `${get('year')}-${get('month')}-${get('day')}`, hora: parseInt(get('hour'), 10) % 24 };
}

// ¿El bloque (fecha, hora) ya empezó?
function yaPaso(fecha, hora) {
  const now = ahora();
  return fecha < now.fecha || (fecha === now.fecha && hora <= now.hora);
}

// Valida body/query con un esquema zod y lanza 400 legible.
function validar(schema, data) {
  const r = schema.safeParse(data);
  if (!r.success) {
    throw new HttpError(400, 'Datos inválidos', r.error.issues.map((i) => ({
      campo: i.path.join('.'), mensaje: i.message,
    })));
  }
  return r.data;
}

// Id numérico de la URL; si no es válido responde 400 en lugar de llegar a la BD.
function parseId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0 || n > 2147483647) throw new HttpError(400, 'Id inválido');
  return n;
}

module.exports = { HttpError, ah, ahora, yaPaso, validar, parseId };
