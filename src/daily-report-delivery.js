// A failed send or status update can have succeeded remotely. Keep the claim
// until its lease expires rather than immediately marking it failed.
export async function deliverDailyReport({ date, report, send, finish }) {
  const text = (report.update ? '🔄 Pembaruan rekap\n' : '') + report.text;
  const sent = await send({ text });
  await finish({ date, signature: report.signature, success: true, whatsapp_message_id: sent?.key?.id || '' });
}
