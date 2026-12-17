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

export type AdminNotifyTemplateKey =
  | "admin_notify_template_order"
  | "admin_notify_template_escalation"
  | "admin_notify_template_nontext";

const ESCALATION_COOLDOWN_MS = 15 * 60_000;
const ORDER_DEDUP_COOLDOWN_MS = 60_000;
const recentAdminNotifyAt = new Map<string, number>();

export function resetAdminNotifyCooldownForTests(): void {
  recentAdminNotifyAt.clear();
}

export function shouldSendAdminNotify(
  accountId: number,
  settingKey: AdminNotifyTemplateKey,
  targetPhone: string,
  adminPhones: string[],
  nowMs = Date.now()
): boolean {
  const cleanTarget = targetPhone.replace(/\D/g, "");
  if (cleanTarget && adminPhones.includes(cleanTarget)) {
    return false;
  }

  const bucket =
    settingKey === "admin_notify_template_order" ? "order" : "alert";
  const cooldownMs =
    bucket === "order" ? ORDER_DEDUP_COOLDOWN_MS : ESCALATION_COOLDOWN_MS;
  const key = `${accountId}:${bucket}:${cleanTarget || "unknown"}`;
  const lastAt = recentAdminNotifyAt.get(key) ?? 0;
  if (nowMs - lastAt < cooldownMs) {
    return false;
  }
  recentAdminNotifyAt.set(key, nowMs);

  // Prevent unbounded growth
  if (recentAdminNotifyAt.size > 2000) {
    for (const [k, ts] of recentAdminNotifyAt.entries()) {
      if (nowMs - ts > ESCALATION_COOLDOWN_MS) {
        recentAdminNotifyAt.delete(k);
      }
    }
  }
  return true;
}

/**
 * Mengirim notifikasi WhatsApp ke seluruh nomor admin yang dikonfigurasi
 * untuk akun terkait menggunakan template per-akun.
 */
export function notifyAccountAdmins(
  accountId: number,
  settingKey: AdminNotifyTemplateKey,
  vars: Record<string, string>,
  contextLabel: string
): void {
  if (getWaState(accountId).status !== "connected") return;
  const adminPhones = settingsRepo.getAdminNotifyPhones(accountId);
  if (adminPhones.length === 0) return;
  if (!shouldSendAdminNotify(accountId, settingKey, vars.phone ?? "", adminPhones)) {
    logger.debug(
      { accountId, settingKey, phone: vars.phone, contextLabel },
      "Skipped duplicate/cooldown admin WhatsApp notification"
    );
    return;
  }

  const template = settingsRepo.get(settingKey, accountId) ?? "";
  const notifText = renderAdminNotifyTemplate(template, vars);
  if (!notifText.trim()) return;

  for (const adminPhone of adminPhones) {
    const adminJid = `${adminPhone}@s.whatsapp.net`;
    void sendWhatsAppText(adminJid, notifText, false, accountId, undefined, {
      channel: "system_notify",
    }).catch((err) =>
      logger.warn(
        { err, accountId, adminPhone },
        `Failed to notify admin WhatsApp (${contextLabel})`
      )
    );
  }
}
