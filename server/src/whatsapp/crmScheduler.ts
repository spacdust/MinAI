import type { Server as SocketIOServer } from "socket.io";
import { crmRepo, labelRepo, leadRepo, messageRepo, settingsRepo } from "../database/repositories.js";
import { generateCrmMessage } from "../llm/deepseek.js";
import { logger } from "../utils/logger.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { getWaState, sendWhatsAppText, syncAssignChatLabel } from "./client.js";
import { enqueueCrm } from "./sendQueue.js";

export interface CrmLayerRule {
  id: string;
  delayDays: number;
  mode: "manual" | "ai";
  message: string;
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
        const delayDays = Math.min(30, Math.max(1, Number(obj.delayDays ?? 1) || 1));
        const mode: "manual" | "ai" = obj.mode === "ai" ? "ai" : "manual";
        const message = String(obj.message ?? "").trim();
        return {
          id: String(obj.id ?? `crm-${idx + 1}`),
          delayDays,
          mode,
          message,
        };
      })
      .filter((r) => r.mode === "ai" || r.message.length > 0)
      .sort((a, b) => a.delayDays - b.delayDays);
  } catch {
    return [];
  }
}

export async function sendCrmLayerToContact(
  contactId: number,
  layerIndex: number,
  rule: CrmLayerRule,
  io: SocketIOServer
): Promise<void> {
  const fresh = crmRepo.findById(contactId);
  if (!fresh || !fresh.crm_enabled) return;

  const cleanPhone = fresh.phone.replace(/\D/g, "");
  if (!cleanPhone) return;

  const linkedLead =
    (fresh.lead_id ? leadRepo.findById(fresh.lead_id) : undefined) ??
    leadRepo.findByPhone(cleanPhone);

  if (linkedLead && (leadRepo.isCurrentlyPaused(linkedLead) || linkedLead.status === "NEED_HUMAN")) {
    return;
  }

  const requireLabel = settingsRepo.get("auto_crm_require_label")?.trim();
  if (requireLabel && fresh.source === "order") {
    if (!linkedLead) return;
    const leadLabels = labelRepo.getForLead(linkedLead.id);
    const hasTrigger = leadLabels.some(
      (lb) => lb.name.trim().toLowerCase() === requireLabel.toLowerCase()
    );
    if (!hasTrigger) return;
  }

  const displayName =
    fresh.name?.trim() || linkedLead?.custom_name?.trim() || linkedLead?.push_name?.trim() || "Kak";
  let text = "";
  let tokensUsed = 0;

  if (rule.mode === "ai") {
    try {
      const generated = await generateCrmMessage(
        displayName,
        cleanPhone,
        rule.delayDays,
        rule.message,
        linkedLead
      );
      text = generated.text;
      tokensUsed = generated.tokensUsed;
    } catch (aiErr) {
      logger.warn({ aiErr, contactId: fresh.id, day: rule.delayDays }, "AI CRM message failed, using fallback");
      text = `Halo Kak ${displayName} 😊 Apa kabar? Kalau lagi ingin durian kupas Super Montong, kabari aja ya Kak 🍈`;
    }
  } else {
    text = rule.message.replace(/\{nama\}/gi, displayName).trim();
  }

  if (!text) return;

  const targetJid = linkedLead?.jid ?? `${cleanPhone}@s.whatsapp.net`;
  const waMessageId = await sendWhatsAppText(targetJid, text, false);

  if (linkedLead) {
    const savedMsg = messageRepo.create({
      leadId: linkedLead.id,
      waMessageId,
      senderType: "bot",
      messageType: "text",
      content: text,
      tokensUsed,
    });
    io.emit("chat:message", { leadId: linkedLead.id, message: savedMsg });
  }

  const updated = crmRepo.markCrmSent(fresh.id, layerIndex + 1);
  if (updated) {
    io.emit("crm:updated", { contact: updated });
  }

  if (linkedLead) {
    void applyAutoLabelRules(linkedLead.id, "on_crm_layer", { layerNumber: layerIndex + 1 });
  }

  if (layerIndex === 0 && linkedLead) {
    const applyLabelName = settingsRepo.get("auto_crm_apply_label_name")?.trim();
    if (applyLabelName) {
      const targetLabel = labelRepo.findByName(applyLabelName);
      if (targetLabel) {
        await syncAssignChatLabel(linkedLead.jid, linkedLead.id, targetLabel.id, true).catch(
          (err) => logger.warn({ err, contactId: fresh.id }, "Failed to apply CRM label")
        );
      }
    }
  }

  logger.info(
    { contactId: fresh.id, phone: cleanPhone, layer: layerIndex + 1, delayDays: rule.delayDays },
    "CRM repeat-order message sent"
  );
}

let isCrmTickRunning = false;
let crmTimer: NodeJS.Timeout | null = null;

function parseTimeMinutes(hhmm: string | undefined, fallbackMinutes: number): number {
  if (!hhmm) return fallbackMinutes;
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return fallbackMinutes;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallbackMinutes;
  return h * 60 + m;
}

function getCurrentWibMinutes(): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function isWithinCrmWibWindow(): boolean {
  if (settingsRepo.get("auto_crm_hours_enabled") === "false") {
    return true;
  }
  const startMin = parseTimeMinutes(settingsRepo.get("auto_crm_start_time"), 8 * 60);
  const endMin = parseTimeMinutes(settingsRepo.get("auto_crm_end_time"), 21 * 60);
  const nowMin = getCurrentWibMinutes();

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
    if (settingsRepo.get("auto_crm_enabled") !== "true") return;
    if (getWaState().status !== "connected") return;
    if (!isWithinCrmWibWindow()) return;

    const rules = parseCrmRules(settingsRepo.get("auto_crm_rules"));
    if (rules.length === 0) return;

    const contacts = crmRepo.listActiveForScheduler();
    const nowMs = Date.now();

    for (const contact of contacts) {
      const step = contact.crm_step ?? 0;
      if (step < 0 || step >= rules.length) continue;

      const rule = rules[step];
      const baseMs = parseSqliteUtcMs(contact.last_order_at);
      if (baseMs === null) continue;

      const dueMs = baseMs + rule.delayDays * 86_400_000;
      if (nowMs < dueMs) continue;

      // Skip contacts older than 35 days since last_order_at to avoid blasting ancient imports
      if (nowMs - baseMs > 35 * 86_400_000) continue;

      await enqueueCrm(async () => {
        if (settingsRepo.get("auto_crm_enabled") !== "true") return;
        if (getWaState().status !== "connected") return;
        if (!isWithinCrmWibWindow()) return;
        const latest = crmRepo.findById(contact.id);
        if (!latest || !latest.crm_enabled || (latest.crm_step ?? 0) !== step) return;
        await sendCrmLayerToContact(latest.id, step, rule, io);
      });
    }
  } finally {
    isCrmTickRunning = false;
  }
}

export function startCrmScheduler(io: SocketIOServer): void {
  if (crmTimer) {
    clearInterval(crmTimer);
  }
  crmTimer = setInterval(() => {
    void runCrmTick(io);
  }, 60_000);
  logger.info("Scheduled CRM Repeat Order checker started (60s interval)");
}
