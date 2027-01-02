import fs from "node:fs";
import path from "node:path";
import type { Server as SocketIOServer } from "socket.io";
import { evaluateLeadPolicy } from "../automation/policyGate.js";
import { env } from "../config/env.js";
import {
  accountRepo,
  automationLogRepo,
  crmRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type Lead,
} from "../database/repositories.js";
import { renderCustomerGreetingTemplate } from "../database/repos/shared.js";
import { generateFollowUpMessage } from "../llm/deepseek.js";
import { formatUsdCost } from "../llm/pricing.js";
import { resolveAccountCsName } from "../utils/csName.js";
import { formatCustomerCallName } from "../utils/customerName.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import {
  getWaState,
  isWaLabelSyncReady,
  resolveLeadChatKeys,
  resyncWaLabels,
  sendWhatsAppImage,
  sendWhatsAppText,
} from "./client.js";
import { enqueueFollowUp, getEffectiveBackgroundBatchSize } from "./sendQueue.js";
import { isWithinPostConnectWarmup } from "./waRuntime.js";

function getPendingHoldMs(accountId = 1): number {
  const raw = Number(settingsRepo.get("followup_pending_hold_seconds", accountId));
  const sec = Number.isFinite(raw) ? Math.min(300, Math.max(0, Math.round(raw))) : 10;
  return sec * 1_000;
}

export interface FollowUpLayerRule {
  id: string;
  delayMinutes: number;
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

export const MAX_FOLLOWUP_DELAY_MINUTES = 43_200; // 30 hari (1 bulan)

export function parseFollowUpRules(raw: string | undefined): FollowUpLayerRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx) => {
        const obj = item as Partial<FollowUpLayerRule>;
        const delay = Math.min(
          MAX_FOLLOWUP_DELAY_MINUTES,
          Math.max(1, Number(obj.delayMinutes ?? 30) || 30)
        );
        const mode: "manual" | "ai" = obj.mode === "ai" ? "ai" : "manual";
        const message = String(obj.message ?? "").trim();
        const imageUrl = typeof obj.imageUrl === "string" ? obj.imageUrl.trim() : "";
        return {
          id: String(obj.id ?? `layer-${idx + 1}`),
          delayMinutes: delay,
          mode,
          message,
          ...(imageUrl ? { imageUrl } : {}),
        };
      })
      .filter((r) => r.mode === "ai" || r.message.length > 0 || Boolean(r.imageUrl));
  } catch {
    return [];
  }
}

function parseFollowUpTimeMinutes(hhmm: string | undefined, fallbackMinutes: number): number {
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

function isWithinFollowUpWibWindow(accountId = 1): boolean {
  if (settingsRepo.get("auto_followup_hours_enabled", accountId) === "false") {
    return true;
  }
  const startMin = parseFollowUpTimeMinutes(
    settingsRepo.get("auto_followup_start_time", accountId),
    8 * 60
  );
  const endMin = parseFollowUpTimeMinutes(
    settingsRepo.get("auto_followup_end_time", accountId),
    21 * 60
  );
  const nowMin = getCurrentLocalMinutes(accountId);
  if (startMin === endMin) return true;
  if (startMin < endMin) return nowMin >= startMin && nowMin < endMin;
  return nowMin >= startMin || nowMin < endMin;
}

export async function sendFollowUpToLead(
  freshLead: Lead,
  step: number,
  rule: FollowUpLayerRule,
  io: SocketIOServer,
  opts?: { manual?: boolean }
): Promise<Lead> {
  const accountId = freshLead.account_id ?? 1;
  const initialLastMsgAt = freshLead.last_message_at;
  const allowWaProfileName = settingsRepo.get("ai_greet_with_wa_name", accountId) === "true";
  const nameCallMode =
    settingsRepo.get("ai_name_call_mode", accountId) === "first" ? "first" : "full";
  const latestOrder = orderRepo.findLatestForLead(freshLead.id, freshLead.phone, accountId);
  const rawGreetingName =
    freshLead.custom_name?.trim() ||
    latestOrder?.customer_name?.trim() ||
    (allowWaProfileName ? freshLead.push_name?.trim() : "") ||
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
      const generated = await generateFollowUpMessage(freshLead, step, rule.message);
      text = generated.text;
      tokensUsed = generated.tokensUsed;
      costUsd = generated.costUsd;
    } catch (aiErr) {
      logger.warn(
        { aiErr, accountId, leadId: freshLead.id, layer: step + 1 },
        "AI follow-up failed, using fallback"
      );
      const fallbackTpl = settingsRepo.get("followup_ai_fallback_message", accountId);
      text = renderCustomerGreetingTemplate(
        fallbackTpl ||
          "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
        greetingName,
        csName
      );
    }
  } else {
    text = renderCustomerGreetingTemplate(rule.message, greetingName, csName);
  }

  const imgUrl = rule.imageUrl?.trim();
  if (!text && !imgUrl) return freshLead;

  // Re-check lead state right before sending to prevent race condition if customer replied during AI call
  const latestLead = leadRepo.findById(freshLead.id);
  const latestPolicy = latestLead ? evaluateLeadPolicy(accountId, latestLead) : null;
  const blockedManual =
    !latestLead ||
    latestLead.status === "WHITELIST" ||
    Boolean(latestLead.followup_paused);
  const blockedScheduled = !latestPolicy?.canSendScheduledFollowUp;
  if (
    !latestLead ||
    (opts?.manual ? blockedManual : blockedScheduled) ||
    (latestLead.followup_step ?? 0) !== step ||
    latestLead.last_message_at !== initialLastMsgAt
  ) {
    logger.info(
      { accountId, leadId: freshLead.id, reason: latestPolicy?.followUpBlockReason ?? "state_changed" },
      "Aborted follow-up send because lead state or message changed during generation"
    );
    return latestLead ?? freshLead;
  }

  const guardContext = {
    channel: opts?.manual ? ("followup_manual" as const) : ("followup_scheduled" as const),
    leadId: freshLead.id,
  };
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
      waMessageId = await sendWhatsAppImage(freshLead.jid, buffer, text || undefined, accountId, undefined, guardContext);
      savedType = "image";
      savedMediaUrl = imgUrl;
      savedMediaMime = mimeMap[ext] ?? "image/jpeg";
    }
  }

  if (!waMessageId) {
    if (!text) return freshLead;
    waMessageId = await sendWhatsAppText(freshLead.jid, text, false, accountId, undefined, guardContext);
  }

  const savedMsg = messageRepo.create({
    accountId,
    leadId: freshLead.id,
    waMessageId,
    senderType: "bot",
    messageType: savedType,
    content: text || "📷 Foto",
    mediaUrl: savedMediaUrl,
    mediaMime: savedMediaMime,
    tokensUsed,
    costUsd,
  });
  const updatedLead = leadRepo.markFollowUpSent(freshLead.id, step + 1) ?? freshLead;
  automationLogRepo.recordSent({
    accountId,
    channel: "followup",
    leadId: freshLead.id,
    phone: freshLead.phone,
    layer: step + 1,
    mode: rule.mode,
    messageId: savedMsg.id,
  });
  await applyAutoLabelRules(freshLead.id, "on_followup_layer", { layerNumber: step + 1 });

  io.emit("chat:message", {
    accountId,
    leadId: freshLead.id,
    message: {
      ...savedMsg,
      automation_channel: "followup",
      automation_layer: step + 1,
    },
  });
  io.emit("lead:updated", {
    accountId,
    lead: { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) },
  });

  logger.info(
    {
      accountId,
      leadId: freshLead.id,
      phone: freshLead.phone,
      layer: step + 1,
      delayMinutes: rule.delayMinutes,
    },
    "Scheduled follow-up sent"
  );
  logActivity({
    accountId,
    actor: "bot",
    category: "followup",
    action: "send_followup",
    summary: `Bot mengirim Follow-Up Layer #${step + 1} (${rule.mode.toUpperCase()}) ke ${freshLead.custom_name || freshLead.push_name || freshLead.phone}${
      tokensUsed > 0 ? ` (${tokensUsed} token • ${formatUsdCost(costUsd)})` : ""
    }`,
    target: freshLead.phone,
    detail: text ? text.slice(0, 120) : "(gambar)",
  });
  return updatedLead;
}

let isTickRunning = false;
let schedulerTimer: NodeJS.Timeout | null = null;
const inFlightLeadIds = new Set<number>();

export function isEligibleForScheduledFollowUp(
  lead: Lead | undefined,
  accountId: number,
  allowWhenPaused: boolean
): lead is Lead {
  if (!lead) return false;
  return evaluateLeadPolicy(accountId, lead, {
    allowFollowUpWhenPaused: allowWhenPaused,
  }).canSendScheduledFollowUp;
}

const MIN_INFLIGHT_FOLLOWUP_PER_ACCOUNT = 15;

export async function runFollowUpTick(io: SocketIOServer): Promise<void> {
  if (isTickRunning) return;
  isTickRunning = true;

  try {
    const accounts = accountRepo.list();
    const nowMs = Date.now();

    for (const account of accounts) {
      const accountId = account.id;
      const allowWhenPaused = settingsRepo.get("followup_allow_when_paused", accountId) === "true";
      if (!allowWhenPaused && settingsRepo.get("bot_enabled", accountId) === "false") continue;
      if (settingsRepo.get("auto_followup_enabled", accountId) !== "true") continue;
      if (getWaState(accountId).status !== "connected") continue;
      if (isWithinPostConnectWarmup(accountId, undefined, nowMs)) continue;
      if (!isWithinFollowUpWibWindow(accountId)) continue;

      const skipLabeled = settingsRepo.get("followup_skip_labeled_leads", accountId) === "true";
      if (skipLabeled) {
        if (!isWaLabelSyncReady(accountId)) continue;
        // Throttle live incremental verification against WhatsApp app-state (outside sendQueue so AI replies never block)
        const nowLabelSync = Date.now();
        const lastSync = lastFollowUpLabelSyncByAccount.get(accountId) ?? 0;
        if (nowLabelSync - lastSync >= 15 * 60_000) {
          lastFollowUpLabelSyncByAccount.set(accountId, nowLabelSync);
          await resyncWaLabels(accountId, false).catch(() => {});
        }
        const newlyLabeledIds = labelRepo.sweepPendingChatLabelsForAccount(accountId);
        for (const leadId of newlyLabeledIds) {
          const updated = leadRepo.findById(leadId);
          if (updated) {
            io.emit("lead:updated", { accountId, lead: { ...updated, labels: labelRepo.getForLead(updated.id) } });
          }
        }
      }
      const rules = parseFollowUpRules(settingsRepo.get("auto_followup_rules", accountId));
      if (rules.length === 0) continue;

      const sendAfterAdminReply = settingsRepo.get("followup_send_after_admin_reply", accountId) === "true";
      const pendingHoldMs = getPendingHoldMs(accountId);
      const maxRuleDelayMinutes = rules.reduce((mx, r) => Math.max(mx, r.delayMinutes), 0);
      const lookbackDays = Math.max(7, Math.ceil(maxRuleDelayMinutes / 1440) + 7);
      const candidates = leadRepo.listFollowUpCandidates(accountId, lookbackDays, rules.length, {
        allowWhenPaused,
        sendAfterAdminReply,
      });
      const dueCandidates: Array<{
        lead: Lead;
        step: number;
        rule: (typeof rules)[number];
        dueAtMs: number;
      }> = [];

      let scannedFuCount = 0;
      let activeInFlightForAccount = 0;
      for (const lead of candidates) {
        scannedFuCount += 1;
        if (scannedFuCount % 20 === 0) {
          await new Promise<void>((r) => setImmediate(r));
        }
        if (inFlightLeadIds.has(lead.id)) {
          activeInFlightForAccount += 1;
          continue;
        }
        if (!isEligibleForScheduledFollowUp(lead, accountId, allowWhenPaused)) continue;
        const step = lead.followup_step ?? 0;
        if (step < 0 || step >= rules.length) continue;

        const createdMs = parseSqliteUtcMs(lead.created_at);
        if (createdMs !== null && nowMs - createdMs < pendingHoldMs) continue;

        const rule = rules[step];
        const lastMsgMs = parseSqliteUtcMs(lead.last_message_at);
        const lastFuMs = parseSqliteUtcMs(lead.last_followup_at);
        const refMs =
          step === 0
            ? lastMsgMs
            : lastMsgMs !== null && lastFuMs !== null
              ? Math.max(lastMsgMs, lastFuMs)
              : (lastFuMs ?? lastMsgMs);
        if (refMs === null) continue;

        const dueAtMs = refMs + Math.max(pendingHoldMs, rule.delayMinutes * 60_000);
        if (nowMs < dueAtMs) continue;

        if (skipLabeled) {
          const chatKeys = [lead.jid, lead.phone].filter(Boolean);
          if (
            labelRepo.getForLead(lead.id).length > 0 ||
            labelRepo.hasChatLabelForKeys(accountId, chatKeys)
          ) {
            labelRepo.syncLabelsForLead(accountId, lead.id, chatKeys);
            continue;
          }
        }

        dueCandidates.push({ lead, step, rule, dueAtMs });
      }

      const followUpQueueCap = Math.max(
        MIN_INFLIGHT_FOLLOWUP_PER_ACCOUNT,
        getEffectiveBackgroundBatchSize(accountId)
      );
      const availableSlots = Math.max(0, followUpQueueCap - activeInFlightForAccount);
      if (availableSlots === 0) continue;

      // Prioritize shortest layer delay & earliest layer first (e.g. Layer #1 30m before Layer #4-10 24h),
      // then FIFO by oldest dueAtMs within the same delay/layer so hot leads are never buried under cold backlog.
      dueCandidates.sort(
        (a, b) =>
          a.rule.delayMinutes - b.rule.delayMinutes ||
          a.step - b.step ||
          a.dueAtMs - b.dueAtMs ||
          a.lead.id - b.lead.id
      );

      for (const { lead, step, rule } of dueCandidates.slice(0, availableSlots)) {
        inFlightLeadIds.add(lead.id);
        void enqueueFollowUp(async () => {
          if (!allowWhenPaused && settingsRepo.get("bot_enabled", accountId) === "false") return;
          if (settingsRepo.get("auto_followup_enabled", accountId) !== "true") return;
          if (getWaState(accountId).status !== "connected") return;
          if (!isWithinFollowUpWibWindow(accountId)) return;

          if (skipLabeled && !isWaLabelSyncReady(accountId)) return;
          const freshLead = leadRepo.findById(lead.id);
          if (!isEligibleForScheduledFollowUp(freshLead, accountId, allowWhenPaused)) {
            return;
          }
          if ((freshLead.followup_step ?? 0) !== step) return;

          if (skipLabeled) {
            const chatKeys = await resolveLeadChatKeys(accountId, freshLead.jid, freshLead.phone, {
              allowNetworkUsync: false,
            });
            if (
              labelRepo.getForLead(freshLead.id).length > 0 ||
              labelRepo.hasChatLabelForKeys(accountId, chatKeys)
            ) {
              labelRepo.syncLabelsForLead(accountId, freshLead.id, chatKeys);
              io.emit("lead:updated", {
                accountId,
                lead: { ...freshLead, labels: labelRepo.getForLead(freshLead.id) },
              });
              return;
            }
          }

          try {
            await sendFollowUpToLead(freshLead, step, rule, io);
          } catch (err) {
            logger.warn(
              { err, accountId, leadId: freshLead.id, layer: step + 1 },
              "Failed to send scheduled follow-up"
            );
          }
        }, accountId, {
          phone: lead.phone,
          label: lead.custom_name || lead.push_name || lead.phone,
          detail: `Follow-Up Layer #${step + 1}`,
        })
          .catch((err) => {
            logger.warn({ err, accountId, leadId: lead.id }, "Follow-up queue item failed");
          })
          .finally(() => {
            inFlightLeadIds.delete(lead.id);
          });
      }
    }
  } finally {
    isTickRunning = false;
  }
}

const lastFollowUpLabelSyncByAccount = new Map<number, number>();

export function getFollowUpQueueBacklogSummary(accountId = 1): {
  dueTotal: number;
  inWindow: boolean;
  hoursEnabled: boolean;
  startTime: string;
  endTime: string;
} {
  const hoursEnabled = settingsRepo.get("auto_followup_hours_enabled", accountId) !== "false";
  const startTime = settingsRepo.get("auto_followup_start_time", accountId) || "08:00";
  const endTime = settingsRepo.get("auto_followup_end_time", accountId) || "21:00";
  const inWindow = isWithinFollowUpWibWindow(accountId);

  const rules = parseFollowUpRules(settingsRepo.get("auto_followup_rules", accountId));
  if (rules.length === 0) {
    return { dueTotal: 0, inWindow, hoursEnabled, startTime, endTime };
  }

  const allowWhenPaused = settingsRepo.get("followup_allow_when_paused", accountId) === "true";
  const sendAfterAdminReply = settingsRepo.get("followup_send_after_admin_reply", accountId) === "true";
  const skipLabeled = settingsRepo.get("followup_skip_labeled_leads", accountId) === "true";
  const pendingHoldMs = getPendingHoldMs(accountId);
  const maxRuleDelayMinutes = rules.reduce((mx, r) => Math.max(mx, r.delayMinutes), 0);
  const lookbackDays = Math.max(7, Math.ceil(maxRuleDelayMinutes / 1440) + 7);
  const candidates = leadRepo.listFollowUpCandidates(accountId, lookbackDays, rules.length, {
    allowWhenPaused,
    sendAfterAdminReply,
  });

  const nowMs = Date.now();
  let dueTotal = 0;
  for (const lead of candidates) {
    if (!isEligibleForScheduledFollowUp(lead, accountId, allowWhenPaused)) continue;
    const step = lead.followup_step ?? 0;
    if (step < 0 || step >= rules.length) continue;

    const createdMs = parseSqliteUtcMs(lead.created_at);
    if (createdMs !== null && nowMs - createdMs < pendingHoldMs) continue;

    const rule = rules[step];
    const lastMsgMs = parseSqliteUtcMs(lead.last_message_at);
    const lastFuMs = parseSqliteUtcMs(lead.last_followup_at);
    const refMs =
      step === 0
        ? lastMsgMs
        : lastMsgMs !== null && lastFuMs !== null
          ? Math.max(lastMsgMs, lastFuMs)
          : (lastFuMs ?? lastMsgMs);
    if (refMs === null) continue;

    const dueAtMs = refMs + Math.max(pendingHoldMs, rule.delayMinutes * 60_000);
    if (nowMs < dueAtMs) continue;

    if (skipLabeled) {
      const chatKeys = [lead.jid, lead.phone].filter(Boolean);
      if (
        labelRepo.getForLead(lead.id).length > 0 ||
        labelRepo.hasChatLabelForKeys(accountId, chatKeys)
      ) {
        continue;
      }
    }
    dueTotal += 1;
  }

  return { dueTotal, inWindow, hoursEnabled, startTime, endTime };
}

export function startFollowUpScheduler(io: SocketIOServer): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
  }
  schedulerTimer = setInterval(() => {
    void runFollowUpTick(io);
  }, 30_000);
  logger.info("Scheduled follow-up checker started (30s interval)");
}
