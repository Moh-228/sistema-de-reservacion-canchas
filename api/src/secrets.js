// Lectura de secretos desde AWS Secrets Manager (F5).
// En local no se usa: basta con DATABASE_URL / JWT_SECRET en el entorno.
const config = require('./config');

let client;
async function getSecret(arn) {
  if (!client) {
    const { SecretsManagerClient } = require('@aws-sdk/client-secrets-manager');
    client = new SecretsManagerClient({ region: config.awsRegion });
  }
  const { GetSecretValueCommand } = require('@aws-sdk/client-secrets-manager');
  const res = await client.send(new GetSecretValueCommand({ SecretId: arn }));
  const raw = res.SecretString || '';
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

// Construye la URL de conexión con las credenciales que RDS guarda en Secrets Manager
// (formato estándar: {username, password, host, port, dbname}).
function urlWithSecret(baseUrl, secret) {
  const u = new URL(baseUrl);
  if (secret.username) u.username = encodeURIComponent(secret.username);
  if (secret.password) u.password = encodeURIComponent(secret.password);
  if (secret.dbname) u.pathname = '/' + secret.dbname;
  return u.toString();
}

async function loadSecrets() {
  if (config.db.secretArn) {
    const s = await getSecret(config.db.secretArn);
    config.db.url = urlWithSecret(config.db.url, s);
    if (config.db.readUrl) config.db.readUrl = urlWithSecret(config.db.readUrl, s);
    console.log(JSON.stringify({ msg: 'Credenciales de BD cargadas desde Secrets Manager' }));
  }
  if (config.jwt.secretArn) {
    const s = await getSecret(config.jwt.secretArn);
    config.jwt.secret = typeof s === 'string' ? s : s.JWT_SECRET || s.secret;
    console.log(JSON.stringify({ msg: 'Secreto JWT cargado desde Secrets Manager' }));
  }
  if (!config.jwt.secret) {
    if (config.env === 'production') {
      throw new Error('JWT_SECRET o JWT_SECRET_ARN es obligatorio en producción');
    }
    config.jwt.secret = 'solo-para-desarrollo-cambiar';
    console.warn(JSON.stringify({ level: 'warn', msg: 'Usando JWT_SECRET de desarrollo' }));
  }
}

module.exports = { loadSecrets };
