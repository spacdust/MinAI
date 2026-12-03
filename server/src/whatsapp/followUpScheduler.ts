import type { Server as SocketIOServer } from "socket.io";
import { leadRepo, messageRepo, settingsRepo } from "../database/repositories.js";
import { generateFollowUpMessage } from "../llm/deepseek.js";
import { logger } from "../utils/logger.js";
import { applyAutoLabelRules } from "./autoLabeler.js";
import { getWaState, sendWhatsAppText } from "./client.js";
import { enqueueFollowUp } from "./sendQueue.js";

export interface FollowUpLayerRule {
  id: string;
  delayMinutes: number;
  mode: "manual" | "ai";
  message: string;
}

function parseSqliteUtcMs(isoLike: string | null | undefined): number | null {
  if (!isoLike) return null;
  const normalized = isoLike.includes("T") ? isoLike : `${isoLike.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function parseFollowUpRules(raw: string | undefined): FollowUpLayerRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx) => {
        const obj = item as Partial<FollowUpLayerRule>;
        const delay = Math.min(1440, Math.max(1, Number(obj.delayMinutes ?? 30) || 30));
        const mode: "manual" | "ai" = obj.mode === "ai" ? "ai" : "manual";
        const message = String(obj.message ?? "").trim();
        return {
          id: String(obj.id ?? `layer-${idx + 1}`),
          delayMinutes: delay,
          mode,
          message,
        };
      })
      .filter((r) => r.mode === "ai" || r.message.length > 0);
  } catch {
    return [];
  }
}

let isTickRunning = false;
let schedulerTimer: NodeJS.Timeout | null = null;

async function runFollowUpTick(io: SocketIOServer): Promise<void> {
  if (isTickRunning) return;
  isTickRunning = true;

  try {
    if (settingsRepo.get("bot_enabled") === "false") return;
    if (settingsRepo.get("auto_followup_enabled") !== "true") return;
    if (getWaState().status !== "connected") return;

    const rules = parseFollowUpRules(settingsRepo.get("auto_followup_rules"));
    if (rules.length === 0) return;

    const candidates = leadRepo.listFollowUpCandidates();
    const nowMs = Date.now();

    for (const lead of candidates) {
      if (leadRepo.isCurrentlyPaused(lead)) continue;
      const step = lead.followup_step ?? 0;
      if (step < 0 || step >= rules.length) continue;

      const rule = rules[step];
      const refIso = step === 0 ? lead.last_message_at : (lead.last_followup_at ?? lead.last_message_at);
      const refMs = parseSqliteUtcMs(refIso);
      if (refMs === null) continue;

      const elapsedMs = nowMs - refMs;
      if (elapsedMs < rule.delayMinutes * 60_000) continue;

      await enqueueFollowUp(async () => {
        if (settingsRepo.get("bot_enabled") === "false") return;
        if (settingsRepo.get("auto_followup_enabled") !== "true") return;
        if (getWaState().status !== "connected") return;

        const freshLead = leadRepo.findById(lead.id);
        if (!freshLead || leadRepo.isCurrentlyPaused(freshLead)) return;
        if (freshLead.status === "ORDERED" || freshLead.status === "NEED_HUMAN") return;
        if ((freshLead.followup_step ?? 0) !== step) return;

        const customerName =
          freshLead.custom_name?.trim() || freshLead.push_name?.trim() || "Kak";
        let text = "";
        let tokensUsed = 0;

        if (rule.mode === "ai") {
          try {
            const generated = await generateFollowUpMessage(freshLead, step, rule.message);
            text = generated.text;
            tokensUsed = generated.tokensUsed;
          } catch (aiErr) {
            logger.warn(
              { aiErr, leadId: freshLead.id, layer: step + 1 },
              "AI follow-up failed, using fallback"
            );
            text = `Halo Kak ${customerName} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?`;
          }
        } else {
          text = rule.message.replace(/\{nama\}/gi, customerName).trim();
        }

        if (!text) return;

        try {
          const waMessageId = await sendWhatsAppText(freshLead.jid, text, false);
          const savedMsg = messageRepo.create({
            leadId: freshLead.id,
            waMessageId,
            senderType: "bot",
            messageType: "text",
            content: text,
            tokensUsed,
          });
          const updatedLead = leadRepo.markFollowUpSent(freshLead.id, step + 1) ?? freshLead;
        void applyAutoLabelRules(freshLead.id, "on_followup_layer", { layerNumber: step + 1 });

          io.emit("chat:message", { leadId: freshLead.id, message: savedMsg });
          io.emit("lead:updated", { lead: updatedLead });

          logger.info(
            {
              leadId: freshLead.id,
              phone: freshLead.phone,
              layer: step + 1,
              delayMinutes: rule.delayMinutes,
            },
            "Scheduled follow-up sent"
          );
        } catch (err) {
          logger.warn(
            { err, leadId: freshLead.id, layer: step + 1 },
            "Failed to send scheduled follow-up"
          );
        }
      });
    }
  } finally {
    isTickRunning = false;
  }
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
