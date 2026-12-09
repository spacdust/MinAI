import { settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { getWaState, sendWhatsAppText } from "./client.js";

/**
 * Render template notifikasi admin dengan mengganti placeholder `{key}`.
 */
export function renderAdminNotifyTemplate(
  template: string,
  vars: Record<string, string>
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in vars ? vars[key] : match
  );
}

/**
 * Mengirim notifikasi WhatsApp ke seluruh nomor admin yang dikonfigurasi
 * untuk akun terkait menggunakan template per-akun.
 */
export function notifyAccountAdmins(
  accountId: number,
  settingKey:
    | "admin_notify_template_order"
    | "admin_notify_template_escalation"
    | "admin_notify_template_nontext",
  vars: Record<string, string>,
  contextLabel: string
): void {
  if (getWaState(accountId).status !== "connected") return;
  const adminPhones = settingsRepo.getAdminNotifyPhones(accountId);
  if (adminPhones.length === 0) return;

  const template = settingsRepo.get(settingKey, accountId) ?? "";
  const notifText = renderAdminNotifyTemplate(template, vars);

  for (const adminPhone of adminPhones) {
    const adminJid = `${adminPhone}@s.whatsapp.net`;
    void sendWhatsAppText(adminJid, notifText, false, accountId).catch((err) =>
      logger.warn(
        { err, accountId, adminPhone },
        `Failed to notify admin WhatsApp (${contextLabel})`
      )
    );
  }
}
