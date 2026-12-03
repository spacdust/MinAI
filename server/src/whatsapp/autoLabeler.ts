import { labelRepo, leadRepo, settingsRepo } from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { syncAssignChatLabel } from "./client.js";

export type AutoLabelTrigger =
  | "on_new_chat"
  | "on_keyword"
  | "on_status"
  | "on_order"
  | "on_followup_layer"
  | "on_crm_layer";

export interface AutoLabelRule {
  id: string;
  enabled: boolean;
  trigger: AutoLabelTrigger;
  triggerValue: string;
  labelName: string;
  removeLabelName?: string;
}

function parseAutoLabelRules(raw: string | undefined): AutoLabelRule[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item, idx) => {
        const obj = item as Partial<AutoLabelRule>;
        return {
          id: String(obj.id ?? `rule-${idx + 1}`),
          enabled: obj.enabled !== false,
          trigger: (obj.trigger ?? "on_keyword") as AutoLabelTrigger,
          triggerValue: String(obj.triggerValue ?? "").trim(),
          labelName: String(obj.labelName ?? "").trim(),
          removeLabelName: obj.removeLabelName ? String(obj.removeLabelName).trim() : "",
        };
      })
      .filter((r) => r.enabled && r.labelName.length > 0);
  } catch {
    return [];
  }
}

function matchesRule(
  rule: AutoLabelRule,
  context?: { text?: string; status?: string; layerNumber?: number }
): boolean {
  if (rule.trigger === "on_new_chat" || rule.trigger === "on_order") {
    return true;
  }
  if (rule.trigger === "on_keyword") {
    const text = (context?.text ?? "").toLowerCase();
    if (!text || !rule.triggerValue) return false;
    const keywords = rule.triggerValue
      .split(",")
      .map((k) => k.trim().toLowerCase())
      .filter(Boolean);
    return keywords.some((kw) => text.includes(kw));
  }
  if (rule.trigger === "on_status") {
    return Boolean(context?.status && rule.triggerValue === context.status);
  }
  if (rule.trigger === "on_followup_layer" || rule.trigger === "on_crm_layer") {
    if (!rule.triggerValue) return true;
    const targetLayer = Number(rule.triggerValue);
    return Number.isFinite(targetLayer) && targetLayer === context?.layerNumber;
  }
  return false;
}

export async function applyAutoLabelRules(
  leadId: number,
  trigger: AutoLabelTrigger,
  context?: { text?: string; status?: string; layerNumber?: number }
): Promise<void> {
  try {
    const rules = parseAutoLabelRules(settingsRepo.get("auto_labeling_rules")).filter(
      (r) => r.trigger === trigger
    );
    if (rules.length === 0) return;

    const lead = leadRepo.findById(leadId);
    if (!lead) return;

    for (const rule of rules) {
      if (!matchesRule(rule, context)) continue;

      const targetLabel = labelRepo.findByName(rule.labelName);
      if (targetLabel) {
        await syncAssignChatLabel(lead.jid, lead.id, targetLabel.id, true);
      }

      if (rule.removeLabelName) {
        const removeLabel = labelRepo.findByName(rule.removeLabelName);
        if (removeLabel) {
          await syncAssignChatLabel(lead.jid, lead.id, removeLabel.id, false);
        }
      }

      logger.info(
        { leadId: lead.id, trigger, labelName: rule.labelName, removeLabelName: rule.removeLabelName },
        "Applied auto-label rule"
      );
    }
  } catch (err) {
    logger.warn({ err, leadId, trigger }, "Failed to apply auto-label rules");
  }
}
