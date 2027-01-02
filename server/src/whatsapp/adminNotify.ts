import { settingsRepo } from "../database/repositories.js";
import { resolveAccountCsName } from "../utils/csName.js";
import { logger } from "../utils/logger.js";
import { getWaState, sendWhatsAppText } from "./client.js";

/**
 * Render template notifikasi admin dengan mengganti placeholder `{key}`.
 */
export function renderAdminNotifyTemplate(
  template: string,
  vars: Record<string, string>
): string {
  return template.replace(/\{\{\s*(\w+)\s*\}\}|\{(\w+)\}/g, (match, doubleKey?: string, singleKey?: string) => {
    const key = doubleKey ?? singleKey ?? "";
    if (key in vars) return vars[key];
    const lower = key.toLowerCase();
    if (lower in vars) return vars[lower];
    return match;
  });
}

export type AdminNotifyTemplateKey =
  | "admin_notify_template_order"
  | "admin_notify_template_crm_order"
  | "admin_notify_template_escalation"
  | "admin_notify_template_crm_escalation"
  | "admin_notify_template_nontext"
  | "admin_notify_template_crm_nontext";

const ADMIN_NOTIFY_ENABLED_KEY_MAP: Record<AdminNotifyTemplateKey, string> = {
  admin_notify_template_order: "admin_notify_order_enabled",
  admin_notify_template_crm_order: "admin_notify_crm_order_enabled",
  admin_notify_template_escalation: "admin_notify_escalation_enabled",
  admin_notify_template_crm_escalation: "admin_notify_crm_escalation_enabled",
  admin_notify_template_nontext: "admin_notify_nontext_enabled",
  admin_notify_template_crm_nontext: "admin_notify_crm_nontext_enabled",
};

export function isAdminNotifyTypeEnabled(
  accountId: number,
  settingKey: AdminNotifyTemplateKey
): boolean {
  const enabledKey = ADMIN_NOTIFY_ENABLED_KEY_MAP[settingKey];
  return settingsRepo.get(enabledKey, accountId) !== "false";
}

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
    settingKey === "admin_notify_template_order"
      ? "order"
      : settingKey === "admin_notify_template_crm_order"
        ? "crm_order"
        : settingKey === "admin_notify_template_crm_escalation" ||
            settingKey === "admin_notify_template_crm_nontext"
          ? "crm_alert"
          : "alert";
  const cooldownMs =
    bucket === "alert" || bucket === "crm_alert"
      ? ESCALATION_COOLDOWN_MS
      : ORDER_DEDUP_COOLDOWN_MS;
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
  if (!isAdminNotifyTypeEnabled(accountId, settingKey)) {
    logger.debug(
      { accountId, settingKey, phone: vars.phone, contextLabel },
      "Skipped admin WhatsApp notification (disabled in settings)"
    );
    return;
  }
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
  const resolvedVars = { cs: resolveAccountCsName(accountId), ...vars };
  const notifText = renderAdminNotifyTemplate(template, resolvedVars);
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
