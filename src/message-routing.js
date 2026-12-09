export function isPrivateWhatsAppChat(jid) {
  return typeof jid === "string" &&
    (jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid"));
}

export function isCommandChat(jid, groupJid) {
  return jid === groupJid || isPrivateWhatsAppChat(jid);
}

export function canRunInChat(jid, groupJid, role) {
  return jid === groupJid || (isPrivateWhatsAppChat(jid) && role === "SUPERVISOR");
}
