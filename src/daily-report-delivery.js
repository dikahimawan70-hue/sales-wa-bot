import { createHash } from 'node:crypto';

export function dailyReportMessageId(date, signature) {
  return '3EB0' + createHash('sha256').update(String(date) + '\n' + String(signature))
    .digest('hex').slice(0, 20).toUpperCase();
}

// A failed send or status update can have succeeded remotely. Keep the claim
// until its lease expires rather than immediately marking it failed.
export async function deliverDailyReport({ date, report, send, finish }) {
  const messageId = dailyReportMessageId(date, report.signature);
  const text = (report.update ? '🔄 Pembaruan rekap\n' : '') + report.text;
  await send({ text }, { messageId });
  await finish({ date, signature: report.signature, success: true, whatsapp_message_id: messageId });
}
