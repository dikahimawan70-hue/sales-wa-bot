export const roster = ["Satria", "Masruri", "Marlinto", "Yayan"];
export function dutyDate(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {timeZone:"Asia/Jakarta", year:"numeric", month:"2-digit", day:"2-digit", hour:"2-digit", minute:"2-digit", hourCycle:"h23"}).formatToParts(now).map(x=>[x.type,x.value]));
  return {date:p.year+"-"+p.month+"-"+p.day, time:p.hour+":"+p.minute};
}
export function dutySlot(time) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const m=Number(time.slice(0,2))*60+Number(time.slice(3));
  if(m<855 || m>1020) return null;
  return 855+Math.floor((m-855)/15)*15;
}

export function dutyMessage(job) {
  const phone = String(job.phone || "").replace(/\D/g, "");
  const name = String(job.name || "").toUpperCase();
  const mention = phone ? " @" + phone : "";
  const text = job.kind === "followup"
    ? "⚠️ PIKET BELUM DIKONFIRMASI\n\n" + name + mention +
      "\n\nBalas HADIR di grup ini untuk mencatat konfirmasi terlambat. Status akhir tetap tercatat."
    : "📦 PIKET LOADING HARI INI\n\n" + name + mention + "\n\n" +
      (job.kind === "replacement" ? job.old_name + " tidak hadir.\n" : "") +
      "Balas HADIR di grup ini untuk konfirmasi piket.";
  return { text, ...(phone ? { mentions: [phone + "@s.whatsapp.net"] } : {}) };
}

export async function handleDutyConfirmation({ message, senderPhone, callApi, reply }) {
  const quoted = message.message?.extendedTextMessage?.contextInfo?.stanzaId;
  const result = await callApi("confirmDuty", {
    actor_phone: senderPhone, message_id: message.key.id, ...(quoted ? { quoted_id: quoted } : {})
  });
  const responses = {
    NOT_ASSIGNED: "HADIR belum dicatat. Anda tidak terjadwal untuk piket ini.",
    ALREADY_CONFIRMED: "Konfirmasi piket Anda sudah tercatat.",
    ALREADY_CONFIRMED_LATE: "Konfirmasi terlambat Anda sudah tercatat. Status akhir tetap tercatat.",
    CLOSED: "Piket ini sudah ditutup. Hubungi supervisor untuk pemeriksaan."
  };
  await reply(result.confirmed
    ? result.late ? "✅ Konfirmasi terlambat dicatat. Status akhir piket tetap tercatat." : "✅ OK Terima kasih!"
    : "ℹ️ " + (responses[result.reason] || "Konfirmasi piket belum dapat dicatat. Hubungi supervisor."));
}
