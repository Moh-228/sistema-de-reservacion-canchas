// Lambda consumidora de SQS → envía el correo de confirmación con Amazon SES.
// Runtime: Node.js 20.x (el SDK v3 ya viene incluido, no hay que empaquetar dependencias).
// Variables de entorno: SES_FROM (remitente verificado en SES).
// Disparador: la cola SQS de CanchaYa (batch size 10, con "report batch item failures").
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';

const ses = new SESv2Client({});
const FROM = process.env.SES_FROM;

const hh = (h) => `${String(h).padStart(2, '0')}:00`;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function plantilla(evento) {
  const r = evento.reserva;
  const confirmada = evento.tipo === 'reserva_confirmada';
  const asunto = confirmada
    ? `✅ Reserva confirmada · ${r.cancha} · ${r.fecha} ${hh(r.hora_inicio)}`
    : `Reserva cancelada · ${r.cancha} · ${r.fecha} ${hh(r.hora_inicio)}`;
  const html = `
  <div style="font-family:Arial,sans-serif;max-width:520px;margin:auto">
    <h2 style="color:#127a4a">CanchaYa</h2>
    <p>Hola ${esc(evento.nombre)},</p>
    <p>${confirmada ? 'Tu reserva quedó <b>confirmada</b>:' : 'Tu reserva fue <b>cancelada</b>:'}</p>
    <table style="border-collapse:collapse">
      <tr><td style="padding:4px 12px 4px 0;color:#666">Cancha</td><td><b>${esc(r.cancha)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Fecha</td><td><b>${esc(r.fecha)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Horario</td><td><b>${hh(r.hora_inicio)} – ${hh(r.hora_inicio + 1)}</b></td></tr>
      <tr><td style="padding:4px 12px 4px 0;color:#666">Folio</td><td>#${esc(r.id)}</td></tr>
    </table>
    ${confirmada ? '<p>Paga en recepción al llegar. Si no puedes asistir, cancela desde la app.</p>' : ''}
  </div>`;
  return { asunto, html };
}

export const handler = async (event) => {
  const fallidos = [];
  for (const record of event.Records) {
    try {
      const evento = JSON.parse(record.body);
      const { asunto, html } = plantilla(evento);
      await ses.send(new SendEmailCommand({
        FromEmailAddress: FROM,
        Destination: { ToAddresses: [evento.email] },
        Content: { Simple: { Subject: { Data: asunto, Charset: 'UTF-8' }, Body: { Html: { Data: html, Charset: 'UTF-8' } } } },
      }));
      // SLO #5: tiempo entre la reserva y el envío del correo
      const retrasoMs = Date.now() - Date.parse(evento.emitido_en);
      console.log(JSON.stringify({ msg: 'correo enviado', tipo: evento.tipo, reserva: evento.reserva.id, retraso_ms: retrasoMs }));
    } catch (err) {
      console.error(JSON.stringify({ msg: 'error enviando correo', messageId: record.messageId, error: err.message }));
      fallidos.push({ itemIdentifier: record.messageId }); // SQS lo reintenta (y luego a la DLQ)
    }
  }
  return { batchItemFailures: fallidos };
};
