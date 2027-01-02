import { crmRepo, leadRepo, orderRepo, settingsRepo } from "../database/repositories.js";
import type { CrmContact, Lead } from "../database/repos/types.js";
import { hasActiveTimedBroadcastPromo } from "../llm/catalogRules.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { isGroupJid } from "../utils/phone.js";

export type OutboundAutomationChannel =
  | "ai_reply"
  | "followup_scheduled"
  | "followup_manual"
  | "crm_scheduled"
  | "crm_manual"
  | "broadcast"
  | "manual_admin"
  | "system_notify";

export interface OutboundGuardContext {
  channel: OutboundAutomationChannel;
  leadId?: number;
  crmContactId?: number;
  bypassPaused?: boolean;
  wasCrmAtStart?: boolean;
  toolSavedOrderThisTurn?: boolean;
}

export interface LeadAutomationPolicy {
  accountId: number;
  leadId: number;
  isGroup: boolean;
  isWhitelisted: boolean;
  isCrm: boolean;
  crmContact: CrmContact | undefined;
  aiSwitchKey: "crm_ai_enabled" | "bot_enabled";
  aiSwitchEnabled: boolean;
  isPaused: boolean;
  followUpPaused: boolean;
  allowFollowUpWhenPaused: boolean;
  canAutoReplyAi: boolean;
  aiBlockReason: string | null;
  shouldEscalateCrmOnReply: boolean;
  canSendScheduledFollowUp: boolean;
  followUpBlockReason: string | null;
  canSendCrmLayer: boolean;
  crmLayerBlockReason: string | null;
  canUnpauseCrmAfterLayer: boolean;
}

export class PolicyBlockedError extends Error {
  readonly channel: OutboundAutomationChannel;
  readonly reason: string;

  constructor(channel: OutboundAutomationChannel, reason: string) {
    super(`Pengiriman otomatis (${channel}) diblokir Policy Gate: ${reason}`);
    this.name = "PolicyBlockedError";
    this.channel = channel;
    this.reason = reason;
  }
}

const NON_FOLLOWUP_STATUSES = new Set([
  "ORDERED",
  "SCHEDULED",
  "NEED_HUMAN",
  "CRM_NEED_HUMAN",
  "WHITELIST",
]);

const HUMAN_ESCALATED_STATUSES = new Set(["NEED_HUMAN", "CRM_NEED_HUMAN"]);

/**
 * Satu-satunya sumber kebenaran (*Single Source of Truth*) untuk kelayakan
 * AI Auto-Reply (Akuisisi vs CRM), Follow-Up terjadwal, CRM layer, dan eskalasi.
 * Semua handler, scheduler, dan Fail-Safe outbound gate wajib melewati fungsi ini.
 */
export function evaluateLeadPolicy(
  accountId: number,
  lead: Lead,
  opts?: { crmContact?: CrmContact; allowFollowUpWhenPaused?: boolean }
): LeadAutomationPolicy {
  const isGroup = isGroupJid(lead.jid);
  const isWhitelisted = lead.status === "WHITELIST";
  const crmContact =
    opts?.crmContact ?? crmRepo.findForLead(lead.id, lead.phone, accountId);
  const isCrm = !isGroup && !isWhitelisted && crmRepo.isCrmLead(lead.id, lead.phone, accountId);

  const aiSwitchKey: "crm_ai_enabled" | "bot_enabled" = isCrm ? "crm_ai_enabled" : "bot_enabled";
  const aiSwitchEnabled = settingsRepo.get(aiSwitchKey, accountId) !== "false";
  const isPaused = leadRepo.isCurrentlyPaused(lead);
  const followUpPaused = Boolean(lead.followup_paused);
  const allowFollowUpWhenPaused =
    opts?.allowFollowUpWhenPaused ??
    settingsRepo.get("followup_allow_when_paused", accountId) === "true";

  // 1. AI Auto-Reply decision
  let aiBlockReason: string | null = null;
  if (isGroup) aiBlockReason = "chat_grup";
  else if (isWhitelisted) aiBlockReason = "status_whitelist";
  else if (!aiSwitchEnabled) aiBlockReason = `${aiSwitchKey}_off`;
  else if (isPaused) aiBlockReason = "lead_paused";
  const canAutoReplyAi = aiBlockReason === null;

  // 2. Auto escalate CRM customer reply when AI CRM cannot reply
  const shouldEscalateCrmOnReply =
    !canAutoReplyAi &&
    !isGroup &&
    !isWhitelisted &&
    isCrm &&
    settingsRepo.get("auto_crm_escalate_on_reply", accountId) !== "false" &&
    !HUMAN_ESCALATED_STATUSES.has(lead.status);

  // 3. Scheduled Follow-Up (Acquisition only — CRM, leads with active orders, & active timed broadcast promo excluded)
  const effectivePromoLead =
    !isGroup && !isWhitelisted && !lead.broadcast_promo_active && lead.phone
      ? leadRepo.findActiveBroadcastPromoSibling(accountId, lead.phone) ?? lead
      : lead;
  const activeTimedBroadcastPromo = hasActiveTimedBroadcastPromo(accountId, effectivePromoLead);
  let followUpBlockReason: string | null = null;
  if (isGroup) followUpBlockReason = "chat_grup";
  else if (isWhitelisted) followUpBlockReason = "status_whitelist";
  else if (isCrm) followUpBlockReason = "crm_contact_excluded";
  else if (followUpPaused) followUpBlockReason = "followup_paused";
  else if (NON_FOLLOWUP_STATUSES.has(lead.status)) followUpBlockReason = `status_${lead.status}`;
  else if (orderRepo.countForLead(lead.id) > 0) followUpBlockReason = "has_active_order";
  else if (activeTimedBroadcastPromo) followUpBlockReason = "broadcast_promo_active";
  else if (!allowFollowUpWhenPaused && settingsRepo.get("bot_enabled", accountId) === "false") {
    followUpBlockReason = "bot_enabled_off";
  } else if (!allowFollowUpWhenPaused && isPaused) {
    followUpBlockReason = "lead_paused";
  }
  const canSendScheduledFollowUp = followUpBlockReason === null;

  // 4. CRM Layer eligibility (optionally paused on NEED_HUMAN/CRM_NEED_HUMAN when auto_crm_skip_need_human is enabled)
  const skipNeedHumanForCrm = settingsRepo.get("auto_crm_skip_need_human", accountId) === "true";
  let crmLayerBlockReason: string | null = null;
  if (isGroup) crmLayerBlockReason = "chat_grup";
  else if (isWhitelisted) crmLayerBlockReason = "status_whitelist";
  else if (!crmContact || !isCrm) crmLayerBlockReason = "not_crm_contact";
  else if (!crmContact.crm_enabled || Boolean(lead.crm_paused)) crmLayerBlockReason = "crm_contact_paused";
  else if (skipNeedHumanForCrm && HUMAN_ESCALATED_STATUSES.has(lead.status)) {
    crmLayerBlockReason = `status_${lead.status}`;
  }
  const canSendCrmLayer = crmLayerBlockReason === null;

  // 5. Unpause AI only if auto_crm_resume_ai ON, AI CRM switch ON, and lead not escalated/blocked
  const canUnpauseCrmAfterLayer =
    !isGroup &&
    !isWhitelisted &&
    settingsRepo.get("auto_crm_resume_ai", accountId) === "true" &&
    settingsRepo.get("crm_ai_enabled", accountId) !== "false" &&
    !HUMAN_ESCALATED_STATUSES.has(lead.status);

  return {
    accountId,
    leadId: lead.id,
    isGroup,
    isWhitelisted,
    isCrm,
    crmContact,
    aiSwitchKey,
    aiSwitchEnabled,
    isPaused,
    followUpPaused,
    allowFollowUpWhenPaused,
    canAutoReplyAi,
    aiBlockReason,
    shouldEscalateCrmOnReply,
    canSendScheduledFollowUp,
    followUpBlockReason,
    canSendCrmLayer,
    crmLayerBlockReason,
    canUnpauseCrmAfterLayer,
  };
}

/**
 * Evaluasi akhir tepat sebelum balasan AI dikirim setelah LLM selesai berjalan.
 * Mendukung konfirmasi penutup `save_order` pada giliran transisi Akuisisi -> CRM
 * selama `bot_enabled` sendiri tetap aktif.
 */
export function evaluatePostTurnAiDelivery(
  accountId: number,
  latestLead: Lead,
  turn: {
    wasCrmAtStart: boolean;
    toolPausedThisTurn: boolean;
    toolSavedOrderThisTurn: boolean;
  }
): { allowed: boolean; policy: LeadAutomationPolicy; reason: string | null } {
  const policy = evaluateLeadPolicy(accountId, latestLead);
  if (policy.isGroup) return { allowed: false, policy, reason: "chat_grup" };
  if (policy.isWhitelisted) return { allowed: false, policy, reason: "status_whitelist" };

  const allowOrderClosingConfirmation =
    !turn.wasCrmAtStart &&
    turn.toolSavedOrderThisTurn &&
    settingsRepo.get("bot_enabled", accountId) !== "false";

  if (!policy.aiSwitchEnabled && !allowOrderClosingConfirmation) {
    return { allowed: false, policy, reason: policy.aiBlockReason ?? `${policy.aiSwitchKey}_off` };
  }
  if (!turn.toolPausedThisTurn && policy.isPaused) {
    return { allowed: false, policy, reason: "lead_paused" };
  }
  return { allowed: true, policy, reason: null };
}

/**
 * Fail-Safe Last-Mile Guard di pintu keluar WhatsApp (`sendWhatsAppText` / `sendWhatsAppImage`).
 * Jika jalur pengiriman otomatis mencoba mengirim padahal Policy Gate menolak, blokir pengiriman
 * sebelum menyentuh soket WA dan catat ke Activity Log.
 */
export function assertOutboundAutomationAllowed(
  accountId: number,
  jid: string,
  guardContext?: OutboundGuardContext
): void {
  if (!guardContext) return;
  const { channel } = guardContext;
  if (channel === "manual_admin" || channel === "system_notify") return;

  const targetLead =
    (guardContext.leadId ? leadRepo.findById(guardContext.leadId) : undefined) ??
    leadRepo.findByJid(jid, accountId);

  const reject = (reason: string): never => {
    logger.warn({ accountId, jid, channel, reason, leadId: targetLead?.id }, "Fail-safe Policy Gate blocked outbound WA send");
    logActivity({
      accountId,
      actor: "system",
      category: channel.startsWith("crm") ? "crm" : channel.startsWith("followup") ? "followup" : "chat",
      action: "policy_blocked",
      summary: `Policy Gate memblokir pengiriman (${channel}): ${reason}`,
      target: targetLead?.phone ?? jid.split("@")[0],
      detail: `jid=${jid}`,
    });
    throw new PolicyBlockedError(channel, reason);
  };

  if (isGroupJid(jid)) {
    reject("chat_grup");
  }

  if (channel === "ai_reply") {
    if (!targetLead) reject("lead_not_found");
    const decision = evaluatePostTurnAiDelivery(accountId, targetLead!, {
      wasCrmAtStart: Boolean(guardContext.wasCrmAtStart),
      toolPausedThisTurn: Boolean(guardContext.bypassPaused),
      toolSavedOrderThisTurn: Boolean(guardContext.toolSavedOrderThisTurn),
    });
    if (!decision.allowed) {
      reject(decision.reason ?? "ai_reply_blocked");
    }
    return;
  }

  if (channel === "followup_scheduled") {
    if (!targetLead) reject("lead_not_found");
    const policy = evaluateLeadPolicy(accountId, targetLead!);
    if (!policy.canSendScheduledFollowUp) {
      reject(policy.followUpBlockReason ?? "followup_blocked");
    }
    return;
  }

  if (channel === "followup_manual") {
    if (targetLead?.status === "WHITELIST") reject("status_whitelist");
    return;
  }

  if (channel === "crm_scheduled") {
    const crmContact = guardContext.crmContactId
      ? crmRepo.findById(guardContext.crmContactId)
      : undefined;
    if (targetLead) {
      const policy = evaluateLeadPolicy(accountId, targetLead, { crmContact });
      if (!policy.canSendCrmLayer) {
        reject(policy.crmLayerBlockReason ?? "crm_blocked");
      }
    } else if (!crmContact || !crmContact.crm_enabled) {
      reject("crm_contact_inactive");
    }
    return;
  }

  if (channel === "crm_manual" || channel === "broadcast") {
    if (targetLead?.status === "WHITELIST") reject("status_whitelist");
  }
}
