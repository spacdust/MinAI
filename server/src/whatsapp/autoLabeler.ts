import type { Server as SocketIOServer } from "socket.io";
import { labelRepo, leadRepo, settingsRepo } from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { syncAssignChatLabel } from "./client.js";

let ioRef: SocketIOServer | null = null;

export function setAutoLabelerIo(io: SocketIOServer): void {
  ioRef = io;
}

export type AutoLabelTrigger =
  | "on_new_chat"
  | "on_keyword"
  | "on_status"
  | "on_order"
  | "on_followup_layer"
  | "on_crm_layer"
  | "on_label_assigned";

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
      .filter((r) => r.enabled && (r.labelName.length > 0 || (r.removeLabelName ?? "").length > 0));
  } catch {
    return [];
  }
}

function matchesRule(
  rule: AutoLabelRule,
  context?: {
    text?: string;
    status?: string;
    layerNumber?: number;
    orderCount?: number;
    labelName?: string;
  }
): boolean {
  if (rule.trigger === "on_new_chat") {
    return true;
  }
  if (rule.trigger === "on_label_assigned") {
    const expected = rule.triggerValue.trim().toLowerCase();
    const actual = (context?.labelName ?? "").trim().toLowerCase();
    return Boolean(expected && actual && expected === actual);
  }
  if (rule.trigger === "on_order") {
    const raw = rule.triggerValue.trim();
    if (!raw) return true;
    const count = context?.orderCount ?? 0;
    if (raw.endsWith("+")) {
      const min = Number(raw.slice(0, -1).trim());
      return Number.isFinite(min) && count >= min;
    }
    const target = Number(raw);
    return Number.isFinite(target) && count === target;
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

const activeLabelRuleLeads = new Set<number>();

export async function applyAutoLabelRules(
  leadId: number,
  trigger: AutoLabelTrigger,
  context?: {
    text?: string;
    status?: string;
    layerNumber?: number;
    orderCount?: number;
    labelName?: string;
  }
): Promise<void> {
  if (activeLabelRuleLeads.has(leadId)) return;
  activeLabelRuleLeads.add(leadId);
  try {
    const lead = leadRepo.findById(leadId);
    if (!lead || lead.status === "WHITELIST" || lead.jid.endsWith("@g.us")) return;
    const accountId = lead.account_id ?? 1;

    const rules = parseAutoLabelRules(settingsRepo.get("auto_labeling_rules", accountId)).filter(
      (r) => r.trigger === trigger
    );
    if (rules.length === 0) return;

    const currentLabelIds = new Set(labelRepo.getForLead(lead.id).map((l) => l.id));
    let changed = false;
    for (const rule of rules) {
      if (!matchesRule(rule, context)) continue;

      let ruleChanged = false;
      let addedName = "";
      let removedName = "";

      if (rule.labelName) {
        const targetLabel = labelRepo.findByName(rule.labelName, accountId);
        if (targetLabel && !currentLabelIds.has(targetLabel.id)) {
          await syncAssignChatLabel(lead.jid, lead.id, targetLabel.id, true, true, accountId);
          currentLabelIds.add(targetLabel.id);
          addedName = rule.labelName;
          ruleChanged = true;
        }
      }

      if (rule.removeLabelName) {
        const removeLabel = labelRepo.findByName(rule.removeLabelName, accountId);
        if (removeLabel && currentLabelIds.has(removeLabel.id)) {
          await syncAssignChatLabel(lead.jid, lead.id, removeLabel.id, false, true, accountId);
          currentLabelIds.delete(removeLabel.id);
          removedName = rule.removeLabelName;
          ruleChanged = true;
        }
      }

      if (!ruleChanged) continue;
      changed = true;

      logger.info(
        { accountId, leadId: lead.id, trigger, labelName: addedName, removeLabelName: removedName },
        "Applied auto-label rule"
      );
      logActivity({
        accountId,
        actor: "bot",
        category: "label",
        action: "auto_label",
        summary: `Auto-Label (${trigger}): ${addedName ? `+${addedName}` : ""}${addedName && removedName ? " / " : ""}${removedName ? `-${removedName}` : ""} ke ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
      });
    }

    if (changed && ioRef) {
      const freshLead = leadRepo.findById(lead.id);
      if (freshLead) {
        const labels = labelRepo.getForLead(lead.id);
        ioRef.emit("lead:updated", { accountId, lead: { ...freshLead, labels } });
      }
      ioRef.emit("crm:updated", { accountId, leadId: lead.id });
    }
  } catch (err) {
    logger.warn({ err, leadId, trigger }, "Failed to apply auto-label rules");
  } finally {
    activeLabelRuleLeads.delete(leadId);
  }
}
