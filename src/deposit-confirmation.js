// The claim supplies a stable outbound ID. Retrying confirmation must never save a deposit.
export async function sendDepositConfirmation({ saved, send, callApi, formatAmount, log }) {
  try {
    await send({ text: "✅ Setoran " + saved.sales_name + " tersimpan: " + formatAmount(saved.amount) },
      { messageId: saved.outbound_message_id });
  } catch {
    // A transport error can occur after WhatsApp accepted the message. Keep the
    // claim until its lease expires; recovery reuses the same outbound ID.
    log("Pengiriman konfirmasi setoran belum pasti. Menunggu pemulihan klaim.");
    return false;
  }
  try {
    await callApi("finishTransactionConfirmation", {
      message_id: saved.message_id, outbound_message_id: saved.outbound_message_id,
      success: true, whatsapp_message_id: saved.outbound_message_id
    });
  } catch {
    // WhatsApp accepted the send. Leave the claim intact for recovery using the same ID.
    log("Konfirmasi terkirim, pencatatan status belum terverifikasi.");
  }
  return true;
}
