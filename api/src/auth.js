// Autenticación con JWT (stateless): cualquier réplica de la API puede validar
// el token sin compartir sesiones, requisito para escalar horizontalmente (F4).
const jwt = require('jsonwebtoken');
const config = require('./config');
const { HttpError } = require('./util');

function firmar(usuario) {
  return jwt.sign(
    { sub: String(usuario.id), nombre: usuario.nombre, email: usuario.email, rol: usuario.rol },
    config.jwt.secret,
    { expiresIn: config.jwt.expiresIn, issuer: 'canchaya', algorithm: 'HS256' },
  );
}

function requiereAuth(req, _res, next) {
  const h = req.headers.authorization || '';
  const [tipo, token] = h.split(' ');
  if (tipo !== 'Bearer' || !token) return next(new HttpError(401, 'Se requiere iniciar sesión'));
  try {
    const p = jwt.verify(token, config.jwt.secret, { issuer: 'canchaya', algorithms: ['HS256'] });
    req.user = { id: parseInt(p.sub, 10), nombre: p.nombre, email: p.email, rol: p.rol };
    next();
  } catch {
    next(new HttpError(401, 'Sesión inválida o expirada'));
  }
}

// Si viene un token válido llena req.user; si no, sigue como anónimo.
function authOpcional(req, res, next) {
  if (!req.headers.authorization) return next();
  requiereAuth(req, res, () => next());
}

// Autorización por rol (menor privilegio también dentro de la aplicación).
const requiereRol = (...roles) => (req, _res, next) => {
  if (!req.user || !roles.includes(req.user.rol)) {
    return next(new HttpError(403, 'No tienes permiso para esta acción'));
  }
  next();
};

const esStaff = (user) => user && (user.rol === 'admin' || user.rol === 'recepcionista');

module.exports = { firmar, requiereAuth, authOpcional, requiereRol, esStaff };
