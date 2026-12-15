export function extractPhoneFromJid(jid: string): string {
  const userPart = jid.split("@")[0] ?? jid;
  const withoutDevice = userPart.split(":")[0] ?? userPart;
  return withoutDevice.replace(/\D/g, "");
}

export function isPrivateUserJid(jid: string | null | undefined): jid is string {
  if (!jid) return false;
  if (jid === "status@broadcast") return false;
  if (jid.endsWith("@g.us")) return false;
  if (jid.endsWith("@newsletter")) return false;
  return jid.endsWith("@s.whatsapp.net") || jid.endsWith("@lid");
}

export function isGroupJid(jid: string | null | undefined): jid is string {
  if (!jid) return false;
  return jid.endsWith("@g.us");
}
