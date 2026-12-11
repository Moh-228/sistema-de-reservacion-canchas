const config = require('./config');
const db = require('./db');
const { loadSecrets } = require('./secrets');
const { migrate } = require('./db/migrate');
const sistema = require('./routes/sistema');

async function main() {
  await loadSecrets();
  db.init();

  // Reintenta la migración: al escalar, la BD puede tardar en aceptar conexiones.
  for (let intento = 1; ; intento++) {
    try {
      await migrate();
      break;
    } catch (err) {
      if (intento >= 10) throw err;
      console.warn(JSON.stringify({ level: 'warn', msg: 'BD no disponible, reintentando', intento, error: err.message }));
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  await sistema.detectarZona();

  const app = require('./app');
  const server = app.listen(config.port, () => {
    console.log(JSON.stringify({ msg: 'CanchaYa API escuchando', port: config.port, instancia: config.instanceId }));
  });
  server.keepAliveTimeout = 65000; // mayor que el idle timeout del ALB (60 s)
  server.headersTimeout = 66000;

  // Apagado ordenado: el Auto Scaling / Kubernetes manda SIGTERM al reducir réplicas.
  // Se marca "no listo" para que el balanceador deje de enviar tráfico y se drenan conexiones.
  const apagar = (signal) => {
    console.log(JSON.stringify({ msg: 'Apagando', signal }));
    sistema.marcarApagando();
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 15000).unref();
  };
  process.on('SIGTERM', apagar);
  process.on('SIGINT', apagar);
}

main().catch((err) => {
  console.error(JSON.stringify({ level: 'fatal', msg: 'No se pudo iniciar', error: err.message }));
  process.exit(1);
});
