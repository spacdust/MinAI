import fs from "node:fs";
import path from "node:path";
import type { Server as SocketIOServer } from "socket.io";
import { evaluateLeadPolicy } from "../automation/policyGate.js";
import { env } from "../config/env.js";
import { accountRepo, automationLogRepo, crmRepo, labelRepo, leadRepo, messageRepo, orderRepo, settingsRepo } from "../database/repositories.js";
import { fetchLabelsMapByLeadIds, renderCustomerGreetingTemplate } from "../database/repos/shared.js";
import { generateCrmMessage } from "../llm/deepseek.js";
import { formatUsdCost } from "../llm/pricing.js";
import { resolveAccountCsName } from "../utils/csName.js";
import { formatCustomerCallName } from "../utils/customerName.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { notifyAccountAdmins } from "./adminNotify.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { getWaState, sendWhatsAppImage, sendWhatsAppText, syncAssignChatLabel } from "./client.js";
import { enqueueCrm, getEffectiveBackgroundBatchSize } from "./sendQueue.js";
import { isWithinPostConnectWarmup } from "./waRuntime.js";

export interface CrmLayerRule {
  id: string;
  delayDays: number;
  mode: "manual" | "ai";
  message: string;
  imageUrl?: string;
}

function parseSqliteUtcMs(isoLike: string | null | undefined): number | null {
  if (!isoLike) return null;
  const normalized = isoLike.includes("T") ? isoLike : `${isoLike.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

export function parseCrmRules(raw: string | undefined): CrmLayerRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx) => {
        const obj = item as Partial<CrmLayerRule>;
        const delayDays = Math.min(365, Math.max(1, Number(obj.delayDays ?? 1) || 1));
        const mode: "manual" | "ai" = obj.mode === "ai" ? "ai" : "manual";
        const message = String(obj.message ?? "").trim();
        const imageUrl = typeof obj.imageUrl === "string" ? obj.imageUrl.trim() : "";
        return {
          id: String(obj.id ?? `crm-${idx + 1}`),
          delayDays,
          mode,
          message,
          ...(imageUrl ? { imageUrl } : {}),
        };
      })
      .filter((r) => r.mode === "ai" || r.message.length > 0 || Boolean(r.imageUrl))
      .sort((a, b) => a.delayDays - b.delayDays);
  } catch {
    return [];
  }
}

function resolveLinkedLeadForCrm(
  contact: { lead_id?: number | null; phone: string },
  accountId: number,
  requireLabel?: string
) {
  const cleanPhone = contact.phone.replace(/\D/g, "");
  const byId = contact.lead_id ? leadRepo.findById(contact.lead_id) : undefined;
  const validById = byId && (byId.account_id ?? 1) === accountId ? byId : undefined;
  const byPhone = cleanPhone ? leadRepo.findByPhone(cleanPhone, accountId) : undefined;
  if (requireLabel && validById && byPhone && validById.id !== byPhone.id) {
    const reqLower = requireLabel.toLowerCase();
    const byIdHasTrigger = labelRepo
      .getForLead(validById.id)
      .some((lb) => lb.name.trim().toLowerCase() === reqLower);
    if (!byIdHasTrigger) {
      const byPhoneHasTrigger = labelRepo
        .getForLead(byPhone.id)
        .some((lb) => lb.name.trim().toLowerCase() === reqLower);
      if (byPhoneHasTrigger) return byPhone;
    }
  }
  return validById ?? byPhone;
}

export async function sendCrmLayerToContact(
  contactId: number,
  layerIndex: number,
  rule: CrmLayerRule,
  io: SocketIOServer,
  opts?: { manual?: boolean }
): Promise<void> {
  const fresh = crmRepo.findById(contactId);
  if (!fresh || (!opts?.manual && !fresh.crm_enabled)) return;
  const accountId = fresh.account_id ?? 1;

  const cleanPhone = fresh.phone.replace(/\D/g, "");
  if (!cleanPhone) return;

  const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
  const linkedLead = resolveLinkedLeadForCrm(fresh, accountId, requireLabel);

  if (linkedLead) {
    const initialPolicy = evaluateLeadPolicy(accountId, linkedLead, { crmContact: fresh });
    if (opts?.manual ? initialPolicy.isWhitelisted || initialPolicy.isGroup : !initialPolicy.canSendCrmLayer) {
      return;
    }
  } else {
    if (!opts?.manual && requireLabel && fresh.source === "order") {
      return;
    }
  }

  const displayName =
    fresh.name?.trim() || linkedLead?.custom_name?.trim() || linkedLead?.push_name?.trim() || "Kak";
  const allowWaProfileName = settingsRepo.get("ai_greet_with_wa_name", accountId) === "true";
  const nameCallMode =
    settingsRepo.get("ai_name_call_mode", accountId) === "first" ? "first" : "full";
  const latestOrder = linkedLead
    ? orderRepo.findLatestForLead(linkedLead.id, cleanPhone, accountId)
    : undefined;
  const crmRecordName = fresh.name?.trim() || "";
  const isCrmNameFromPushOrPhone =
    !crmRecordName ||
    crmRecordName === cleanPhone ||
    (linkedLead?.push_name?.trim() ? crmRecordName === linkedLead.push_name.trim() : false);
  const rawGreetingName =
    linkedLead?.custom_name?.trim() ||
    latestOrder?.customer_name?.trim() ||
    (!isCrmNameFromPushOrPhone ? crmRecordName : "") ||
    (allowWaProfileName ? linkedLead?.push_name?.trim() || crmRecordName : "") ||
    "";
  const greetingName = rawGreetingName
    ? formatCustomerCallName(rawGreetingName, nameCallMode)
    : "";
  const csName = resolveAccountCsName(accountId);
  let text = "";
  let tokensUsed = 0;
  let costUsd = 0;

  if (rule.mode === "ai") {
    try {
      const generated = await generateCrmMessage(
        greetingName,
        cleanPhone,
        rule.delayDays,
        rule.message,
        linkedLead,
        accountId,
        layerIndex + 1
      );
      text = generated.text;
      tokensUsed = generated.tokensUsed;
      costUsd = generated.costUsd;
    } catch (aiErr) {
      const errorAction = settingsRepo.get("crm_ai_error_action", accountId) || "crm_need_human";
      if (errorAction === "crm_need_human") {
        logger.warn(
          { aiErr, accountId, contactId: fresh.id, day: rule.delayDays },
          "AI CRM failed, escalating to CRM_NEED_HUMAN without sending template"
        );
        if (linkedLead) {
          leadRepo.updateStatus(linkedLead.id, "CRM_NEED_HUMAN");
          const pausedLead =
            leadRepo.setPaused(linkedLead.id, true) ?? leadRepo.findById(linkedLead.id);
          if (pausedLead) {
            io.emit("lead:updated", {
              accountId,
              lead: { ...pausedLead, labels: labelRepo.getForLead(pausedLead.id) },
            });
          }
          io.emit("bot:escalation", {
            accountId,
            leadId: linkedLead.id,
            phone: cleanPhone,
            reason: "AI CRM gagal menghasilkan pesan (dialihkan ke CRM Butuh Admin).",
          });
        } else {
          const pausedCrm = crmRepo.update(fresh.id, { crm_enabled: false });
          if (pausedCrm) {
            io.emit("crm:updated", { accountId, contact: pausedCrm });
          }
        }
        notifyAccountAdmins(
          accountId,
          "admin_notify_template_crm_escalation",
          {
            nama: displayName,
            phone: cleanPhone,
            alasan: "AI CRM gagal menghasilkan pesan (otomatis masuk CRM Butuh Admin).",
          },
          "crm ai error"
        );
        logActivity({
          accountId,
          actor: "bot",
          category: "crm",
          action: "crm_ai_error_escalate",
          summary: `Bot mengalihkan ${displayName} ke CRM Butuh Admin karena AI CRM error`,
          target: cleanPhone,
        });
        return;
      }
      logger.warn({ aiErr, contactId: fresh.id, day: rule.delayDays }, "AI CRM message failed, using template fallback");
      const fallbackTpl = settingsRepo.get("crm_ai_fallback_message", accountId);
      text = renderCustomerGreetingTemplate(
        fallbackTpl || "Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?",
        greetingName,
        csName
      );
    }
  } else {
    text = renderCustomerGreetingTemplate(rule.message, greetingName, csName);
  }

  const imgUrl = rule.imageUrl?.trim();
  if (!text && !imgUrl) return;

  // Re-check CRM & lead state right before sending to prevent race condition during AI call
  const latestCrm = crmRepo.findById(fresh.id);
  if (!latestCrm || (!opts?.manual && !latestCrm.crm_enabled) || (latestCrm.crm_step ?? 0) !== (fresh.crm_step ?? layerIndex)) {
    return;
  }
  const latestLead = linkedLead ? leadRepo.findById(linkedLead.id) : undefined;
  const latestPolicy = latestLead
    ? evaluateLeadPolicy(accountId, latestLead, { crmContact: latestCrm })
    : null;
  if (
    latestLead &&
    ((opts?.manual ? latestPolicy?.isWhitelisted || latestPolicy?.isGroup : !latestPolicy?.canSendCrmLayer) ||
      (linkedLead?.last_message_at && latestLead.last_message_at !== linkedLead.last_message_at))
  ) {
    logger.info(
      { accountId, contactId: fresh.id, leadId: latestLead.id, reason: latestPolicy?.crmLayerBlockReason ?? "state_changed" },
      "Aborted CRM send because lead status or message changed during generation"
    );
    return;
  }

  const guardContext = {
    channel: opts?.manual ? ("crm_manual" as const) : ("crm_scheduled" as const),
    leadId: latestLead?.id ?? linkedLead?.id,
    crmContactId: fresh.id,
  };
  const targetJid = linkedLead?.jid ?? `${cleanPhone}@s.whatsapp.net`;
  let waMessageId: string | null = null;
  let savedType: "text" | "image" = "text";
  let savedMediaUrl: string | null = null;
  let savedMediaMime: string | null = null;

  if (imgUrl) {
    const fileName = path.basename(imgUrl);
    const fullPath = path.join(env.rootDir, "data", "media", fileName);
    if (fs.existsSync(fullPath)) {
      const buffer = fs.readFileSync(fullPath);
      const ext = path.extname(fileName).toLowerCase();
      const mimeMap: Record<string, string> = {
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".png": "image/png",
        ".webp": "image/webp",
        ".gif": "image/gif",
      };
      waMessageId = await sendWhatsAppImage(targetJid, buffer, text || undefined, accountId, undefined, guardContext);
      savedType = "image";
      savedMediaUrl = imgUrl;
      savedMediaMime = mimeMap[ext] ?? "image/jpeg";
    }
  }

  if (!waMessageId) {
    if (!text) return;
    waMessageId = await sendWhatsAppText(targetJid, text, false, accountId, undefined, guardContext);
  }

  let savedMsgId: number | null = null;
  let savedMsg: ReturnType<typeof messageRepo.create> | null = null;
  if (linkedLead) {
    savedMsg = messageRepo.create({
      accountId,
      leadId: linkedLead.id,
      waMessageId,
      senderType: "bot",
      messageType: savedType,
      content: text || "📷 Foto",
      mediaUrl: savedMediaUrl,
      mediaMime: savedMediaMime,
      tokensUsed,
      costUsd,
    });
    savedMsgId = savedMsg.id;
  }

  const updated = crmRepo.markCrmSent(fresh.id, layerIndex + 1);
  automationLogRepo.recordSent({
    accountId,
    channel: "crm",
    leadId: linkedLead?.id ?? null,
    crmContactId: fresh.id,
    phone: cleanPhone,
    layer: layerIndex + 1,
    mode: rule.mode,
    messageId: savedMsgId,
  });
  if (linkedLead && savedMsg) {
    io.emit("chat:message", {
      accountId,
      leadId: linkedLead.id,
      message: {
        ...savedMsg,
        automation_channel: "crm",
        automation_layer: layerIndex + 1,
      },
    });
  }
  if (updated) {
    io.emit("crm:updated", { accountId, contact: updated });
  }

  if (linkedLead) {
    await applyAutoLabelRules(linkedLead.id, "on_crm_layer", { layerNumber: layerIndex + 1 });
    const postSendLead = leadRepo.findById(linkedLead.id) ?? linkedLead;
    if (evaluateLeadPolicy(accountId, postSendLead).canUnpauseCrmAfterLayer) {
      const resumedLead = leadRepo.setPaused(linkedLead.id, false);
      if (resumedLead) {
        io.emit("lead:updated", {
          accountId,
          lead: { ...resumedLead, labels: labelRepo.getForLead(resumedLead.id) },
        });
      }
    }
  }

  const labelLead = linkedLead ?? leadRepo.findByPhone(cleanPhone, accountId);
  if (layerIndex === 0 && labelLead) {
    const applyLabelName = settingsRepo.get("auto_crm_apply_label_name", accountId)?.trim();
    if (applyLabelName) {
      const targetLabel = labelRepo.findByName(applyLabelName, accountId);
      if (targetLabel) {
        try {
          await syncAssignChatLabel(labelLead.jid, labelLead.id, targetLabel.id, true, false, accountId);
        } catch (err) {
          logger.warn(
            { err, accountId, contactId: fresh.id, labelName: applyLabelName },
            "Failed to sync CRM label to WhatsApp, attaching locally"
          );
          labelRepo.attachToLead(labelLead.id, targetLabel.id, accountId);
          const refreshed = leadRepo.findById(labelLead.id);
          if (refreshed) {
            io.emit("lead:updated", {
              accountId,
              lead: { ...refreshed, labels: labelRepo.getForLead(refreshed.id) },
            });
          }
        }
      } else {
        logger.warn(
          { accountId, contactId: fresh.id, applyLabelName },
          "CRM Layer #1 apply label not found in wa_labels"
        );
      }
    }
  }

  logger.info(
    { accountId, contactId: fresh.id, phone: cleanPhone, layer: layerIndex + 1, delayDays: rule.delayDays },
    "CRM repeat-order message sent"
  );
  logActivity({
    accountId,
    actor: "bot",
    category: "crm",
    action: "send_crm_layer",
    summary: `Bot mengirim CRM Layer #${layerIndex + 1} (${rule.mode.toUpperCase()}) ke ${displayName}${
      tokensUsed > 0 ? ` (${tokensUsed} token • ${formatUsdCost(costUsd)})` : ""
    }`,
    target: cleanPhone,
    detail: text ? text.slice(0, 120) : "(gambar)",
  });
}

let isCrmTickRunning = false;
let crmTimer: NodeJS.Timeout | null = null;
const inFlightCrmIds = new Set<number>();

function parseTimeMinutes(hhmm: string | undefined, fallbackMinutes: number): number {
  if (!hhmm) return fallbackMinutes;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
  return h * 60 + m;
}

function getCurrentLocalMinutes(accountId = 1): number {
  const offsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const local = new Date(Date.now() + offsetHours * 3_600_000);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

function getLocalDayEpoch(ms: number, offsetHours: number): number {
  return Math.floor((ms + offsetHours * 3_600_000) / 86_400_000);
}

function isSundayLocal(ms: number, offsetHours: number): boolean {
  const local = new Date(ms + offsetHours * 3_600_000);
  return local.getUTCDay() === 0;
}

function isWithinCrmWibWindow(accountId = 1): boolean {
  if (settingsRepo.get("auto_crm_hours_enabled", accountId) === "false") {
    return true;
  }
  const startMin = parseTimeMinutes(settingsRepo.get("auto_crm_start_time", accountId), 8 * 60);
  const endMin = parseTimeMinutes(settingsRepo.get("auto_crm_end_time", accountId), 21 * 60);
  const nowMin = getCurrentLocalMinutes(accountId);

  if (startMin === endMin) return true;
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Overnight window (e.g. 20:00 - 06:00)
  return nowMin >= startMin || nowMin < endMin;
}

async function runCrmTick(io: SocketIOServer): Promise<void> {
  if (isCrmTickRunning) return;
  isCrmTickRunning = true;

  try {
    const accounts = accountRepo.list();
    const nowMs = Date.now();

    for (const account of accounts) {
      const accountId = account.id;
      if (settingsRepo.get("auto_crm_enabled", accountId) !== "true") continue;
      if (getWaState(accountId).status !== "connected") continue;
      if (isWithinPostConnectWarmup(accountId, undefined, nowMs)) continue;
      const offsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
      const todayLocalDay = getLocalDayEpoch(nowMs, offsetHours);
      if (settingsRepo.get("auto_crm_skip_sunday", accountId) === "true" && isSundayLocal(nowMs, offsetHours)) {
        continue;
      }
      if (!isWithinCrmWibWindow(accountId)) continue;

      const rules = parseCrmRules(settingsRepo.get("auto_crm_rules", accountId));
      if (rules.length === 0) continue;

      const maxRuleDay = rules.reduce((mx, r) => Math.max(mx, r.delayDays), 0);
      const rawMaxAge = Number(settingsRepo.get("auto_crm_max_days_age", accountId) ?? 35);
      const maxDaysAge =
        rawMaxAge === 0
          ? Infinity
          : Math.max(
              Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? rawMaxAge : 35,
              maxRuleDay + 5
            );

      const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
      const contacts = crmRepo.listActiveForScheduler(accountId, rules.length);
      const batchLabelsMap = requireLabel
        ? fetchLabelsMapByLeadIds(
            contacts
              .map((c) => c.resolved_lead_id)
              .filter((id): id is number => typeof id === "number" && id > 0)
          )
        : null;
      const dueContacts: Array<{
        contact: (typeof contacts)[number];
        step: number;
        rule: (typeof rules)[number];
        dueLocalDay: number;
        baseMs: number;
      }> = [];

      let scannedCrmCount = 0;
      let activeCrmInFlightForAccount = 0;
      for (const contact of contacts) {
        scannedCrmCount += 1;
        if (scannedCrmCount % 20 === 0) {
          await new Promise<void>((r) => setImmediate(r));
        }
        if (inFlightCrmIds.has(contact.id)) {
          activeCrmInFlightForAccount += 1;
          continue;
        }
        const step = contact.crm_step ?? 0;
        if (step < 0 || step >= rules.length) continue;

        const rule = rules[step];
        const baseMs = parseSqliteUtcMs(contact.last_order_at);
        if (baseMs === null) continue;

        const orderLocalDay = getLocalDayEpoch(baseMs, offsetHours);
        const daysElapsedLocal = todayLocalDay - orderLocalDay;
        if (daysElapsedLocal < rule.delayDays) continue;

        // Skip contacts older than configured maxDaysAge since last_order_at
        if (daysElapsedLocal > maxDaysAge) continue;

        if (requireLabel && contact.source === "order") {
          const reqLower = requireLabel.toLowerCase();
          const resolvedId = contact.resolved_lead_id;
          const batchHasTrigger =
            typeof resolvedId === "number" &&
            resolvedId > 0 &&
            (batchLabelsMap?.get(resolvedId) ?? []).some(
              (lb) => lb.name.trim().toLowerCase() === reqLower
            );
          if (!batchHasTrigger) {
            const linkedLead = resolveLinkedLeadForCrm(contact, accountId, requireLabel);
            if (!linkedLead) continue;
            const hasTrigger = (
              batchLabelsMap?.get(linkedLead.id) ?? labelRepo.getForLead(linkedLead.id)
            ).some((lb) => lb.name.trim().toLowerCase() === reqLower);
            if (!hasTrigger) continue;
          }
        }

        dueContacts.push({
          contact,
          step,
          rule,
          dueLocalDay: orderLocalDay + rule.delayDays,
          baseMs,
        });
      }

      const crmQueueCap = Math.max(15, getEffectiveBackgroundBatchSize(accountId));
      const availableCrmSlots = Math.max(0, crmQueueCap - activeCrmInFlightForAccount);
      if (availableCrmSlots === 0) continue;

      // FIFO: prioritize CRM contacts whose due day/order timestamp is oldest
      dueContacts.sort(
        (a, b) => a.dueLocalDay - b.dueLocalDay || a.baseMs - b.baseMs || a.contact.id - b.contact.id
      );

      for (const { contact, step, rule } of dueContacts.slice(0, availableCrmSlots)) {
        inFlightCrmIds.add(contact.id);
        void enqueueCrm(async () => {
          if (settingsRepo.get("auto_crm_enabled", accountId) !== "true") return;
          if (getWaState(accountId).status !== "connected") return;
          if (settingsRepo.get("auto_crm_skip_sunday", accountId) === "true" && isSundayLocal(Date.now(), offsetHours)) {
            return;
          }
          if (!isWithinCrmWibWindow(accountId)) return;
          const latest = crmRepo.findById(contact.id);
          if (!latest || !latest.crm_enabled || (latest.crm_step ?? 0) !== step) return;
          await sendCrmLayerToContact(latest.id, step, rule, io);
        }, accountId, {
          phone: contact.phone,
          label: contact.name || contact.phone,
          detail: `CRM Layer #${step + 1}`,
        })
          .catch((err) => {
            logger.warn({ err, accountId, contactId: contact.id }, "CRM queue item failed");
          })
          .finally(() => {
            inFlightCrmIds.delete(contact.id);
          });
      }
    }
  } finally {
    isCrmTickRunning = false;
  }
}

export function getCrmQueueBacklogSummary(accountId = 1): {
  dueTotal: number;
  inWindow: boolean;
  skipSundayActive: boolean;
  hoursEnabled: boolean;
  startTime: string;
  endTime: string;
} {
  const nowMs = Date.now();
  const offsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const hoursEnabled = settingsRepo.get("auto_crm_hours_enabled", accountId) !== "false";
  const startTime = settingsRepo.get("auto_crm_start_time", accountId) || "08:00";
  const endTime = settingsRepo.get("auto_crm_end_time", accountId) || "21:00";
  const skipSundayActive =
    settingsRepo.get("auto_crm_skip_sunday", accountId) === "true" &&
    isSundayLocal(nowMs, offsetHours);
  const inWindow = !skipSundayActive && isWithinCrmWibWindow(accountId);

  const rules = parseCrmRules(settingsRepo.get("auto_crm_rules", accountId));
  if (rules.length === 0) {
    return { dueTotal: 0, inWindow, skipSundayActive, hoursEnabled, startTime, endTime };
  }

  const todayLocalDay = getLocalDayEpoch(nowMs, offsetHours);
  const maxRuleDay = rules.reduce((mx, r) => Math.max(mx, r.delayDays), 0);
  const rawMaxAge = Number(settingsRepo.get("auto_crm_max_days_age", accountId) ?? 35);
  const maxDaysAge =
    rawMaxAge === 0
      ? Infinity
      : Math.max(
          Number.isFinite(rawMaxAge) && rawMaxAge > 0 ? rawMaxAge : 35,
          maxRuleDay + 5
        );

  const requireLabel = settingsRepo.get("auto_crm_require_label", accountId)?.trim();
  const contacts = crmRepo.listActiveForScheduler(accountId, rules.length);
  const batchLabelsMap = requireLabel
    ? fetchLabelsMapByLeadIds(
        contacts
          .map((c) => c.resolved_lead_id)
          .filter((id): id is number => typeof id === "number" && id > 0)
      )
    : null;

  let dueTotal = 0;
  for (const contact of contacts) {
    const step = contact.crm_step ?? 0;
    if (step < 0 || step >= rules.length) continue;
    const rule = rules[step];
    const baseMs = parseSqliteUtcMs(contact.last_order_at);
    if (baseMs === null) continue;
    const orderLocalDay = getLocalDayEpoch(baseMs, offsetHours);
    const daysElapsedLocal = todayLocalDay - orderLocalDay;
    if (daysElapsedLocal < rule.delayDays || daysElapsedLocal > maxDaysAge) continue;

    if (requireLabel && contact.source === "order") {
      const reqLower = requireLabel.toLowerCase();
      const resolvedId = contact.resolved_lead_id;
      const batchHasTrigger =
        typeof resolvedId === "number" &&
        resolvedId > 0 &&
        (batchLabelsMap?.get(resolvedId) ?? []).some(
          (lb) => lb.name.trim().toLowerCase() === reqLower
        );
      if (!batchHasTrigger) {
        const linkedLead = resolveLinkedLeadForCrm(contact, accountId, requireLabel);
        if (!linkedLead) continue;
        const hasTrigger = (
          batchLabelsMap?.get(linkedLead.id) ?? labelRepo.getForLead(linkedLead.id)
        ).some((lb) => lb.name.trim().toLowerCase() === reqLower);
        if (!hasTrigger) continue;
      }
    }
    dueTotal += 1;
  }

  return { dueTotal, inWindow, skipSundayActive, hoursEnabled, startTime, endTime };
}

export function startCrmScheduler(io: SocketIOServer): void {
  if (crmTimer) {
    clearInterval(crmTimer);
  }
  crmTimer = setInterval(() => {
    void runCrmTick(io);
  }, 60_000);
  setTimeout(() => {
    void runCrmTick(io);
  }, 20_000);
  logger.info("Scheduled CRM Repeat Order checker started (60s interval)");
}
