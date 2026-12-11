// Crea o promueve un usuario con rol de staff (admin o recepcionista).
// Uso:  node src/scripts/crear-usuario.js <email> <password> <admin|recepcionista> ["Nombre"]
// En AWS se corre una sola vez dentro de una instancia (Session Manager):
//   docker exec -it canchaya-api node src/scripts/crear-usuario.js admin@x.mx 'Clave123!' admin
const bcrypt = require('bcryptjs');
const db = require('../db');
const { loadSecrets } = require('../secrets');

(async () => {
  const [email, password, rol = 'admin', nombre = 'Administrador'] = process.argv.slice(2);
  if (!email || !password || !['admin', 'recepcionista', 'cliente'].includes(rol)) {
    console.error('Uso: node src/scripts/crear-usuario.js <email> <password> <admin|recepcionista|cliente> ["Nombre"]');
    process.exit(1);
  }
  await loadSecrets();
  db.init();
  const hash = await bcrypt.hash(password, 10);
  await db.write(
    `INSERT INTO usuarios (nombre, email, password_hash, rol) VALUES ($1, lower($2), $3, $4)
     ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, rol = EXCLUDED.rol`,
    [nombre, email, hash, rol],
  );
  console.log(`Usuario ${email} listo con rol ${rol}`);
  await db.close();
})().catch((e) => { console.error(e.message); process.exit(1); });
