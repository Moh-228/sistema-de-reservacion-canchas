// Notificaciones asíncronas: la API publica en SQS y una Lambda envía el correo con SES.
// Así el correo nunca frena ni hace fallar la reserva. Sin SQS_QUEUE_URL solo se registra en log.
const config = require('./config');

let sqs;
async function publicar(evento) {
  const msg = { ...evento, emitido_en: new Date().toISOString() };
  if (!config.sqsQueueUrl) {
    console.log(JSON.stringify({ msg: 'notificacion (sin SQS, solo log)', evento: msg }));
    return;
  }
  try {
    const { SQSClient, SendMessageCommand } = require('@aws-sdk/client-sqs');
    sqs = sqs || new SQSClient({ region: config.awsRegion });
    await sqs.send(new SendMessageCommand({ QueueUrl: config.sqsQueueUrl, MessageBody: JSON.stringify(msg) }));
  } catch (err) {
    // No se propaga: la reserva ya quedó guardada.
    console.error(JSON.stringify({ level: 'error', msg: 'No se pudo publicar en SQS', error: err.message }));
  }
}

module.exports = { publicar };
