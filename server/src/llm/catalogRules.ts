import type {
  BroadcastPromoCatalogProfile,
  BroadcastPromoValidityMode,
  CatalogLabelMode,
  CrmCatalogRule,
  WaLabel,
} from "../database/repos/types.js";
import { settingsRepo } from "../database/repositories.js";

const VALID_LABEL_MODES = new Set<CatalogLabelMode>([
  "all",
  "no_label",
  "has_any_label",
  "exclude_labels",
]);

const VALID_VALIDITY_MODES = new Set<BroadcastPromoValidityMode>([
  "always",
  "until_datetime",
  "duration_hours",
]);

export function parseFlexibleDateTimeMs(
  raw: string | null | undefined,
  tzOffsetHours = 7
): number | null {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (/(?:Z|[+-]\d{2}:\d{2})$/i.test(trimmed)) {
    const ms = Date.parse(trimmed);
    return Number.isFinite(ms) ? ms : null;
  }

  // Interpret local strings like `2026-12-31T23:59` or `2026-12-31 23:59:00` in account timezone
  const m = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2}))?)?$/
  );
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    const hour = m[4] !== undefined ? Number(m[4]) : 0;
    const minute = m[5] !== undefined ? Number(m[5]) : 0;
    const second = m[6] !== undefined ? Number(m[6]) : 0;
    const utcMs = Date.UTC(year, month, day, hour, minute, second) - tzOffsetHours * 3_600_000;
    return Number.isFinite(utcMs) ? utcMs : null;
  }

  const fallback = Date.parse(trimmed);
  return Number.isFinite(fallback) ? fallback : null;
}

export function formatAccountDateTimeLabel(ms: number, tzOffsetHours = 7): string {
  const shifted = new Date(ms + tzOffsetHours * 3_600_000);
  const months = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Ags", "Sep", "Okt", "Nov", "Des"];
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  const month = months[shifted.getUTCMonth()] ?? "Jan";
  const year = shifted.getUTCFullYear();
  const hh = String(shifted.getUTCHours()).padStart(2, "0");
  const mm = String(shifted.getUTCMinutes()).padStart(2, "0");
  const tzLabel = tzOffsetHours === 7 ? "WIB" : tzOffsetHours === 8 ? "WITA" : tzOffsetHours === 9 ? "WIT" : `UTC+${tzOffsetHours}`;
  return `${day} ${month} ${year} ${hh}:${mm} ${tzLabel}`;
}

export function normalizeLabelIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return Array.from(
    new Set(
      input
        .map((v) => String(v ?? "").trim())
        .filter((v) => v.length > 0)
    )
  );
}

export function isLabelConditionMatched(
  leadLabels: Array<Pick<WaLabel, "id" | "name">>,
  labelMode: CatalogLabelMode,
  targetLabelIds: string[]
): boolean {
  if (labelMode === "all") return true;
  if (labelMode === "no_label") {
    return leadLabels.length === 0;
  }

  const targetsLower = new Set(targetLabelIds.map((v) => v.trim().toLowerCase()).filter(Boolean));
  const matchesTarget = (lb: Pick<WaLabel, "id" | "name">) =>
    targetsLower.has(String(lb.id).trim().toLowerCase()) ||
    targetsLower.has(String(lb.name ?? "").trim().toLowerCase());

  if (labelMode === "has_any_label") {
    if (targetsLower.size === 0) return leadLabels.length > 0;
    return leadLabels.some(matchesTarget);
  }
  if (labelMode === "exclude_labels") {
    if (targetsLower.size === 0) return true;
    return !leadLabels.some(matchesTarget);
  }
  return true;
}

export function isScheduleWindowActive(
  scheduleMode: "always" | "window",
  startAt: string | null | undefined,
  endAt: string | null | undefined,
  nowMs: number,
  tzOffsetHours = 7
): boolean {
  if (scheduleMode !== "window") return true;
  const startMs = parseFlexibleDateTimeMs(startAt, tzOffsetHours);
  const endMs = parseFlexibleDateTimeMs(endAt, tzOffsetHours);
  if (startMs !== null && nowMs < startMs) return false;
  if (endMs !== null && nowMs > endMs) return false;
  return true;
}

export function parseCrmCatalogRulesJson(
  rawJson: string | null | undefined,
  legacy?: { enabled?: boolean; minLayer?: number; catalogMarkdown?: string }
): CrmCatalogRule[] {
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((r, idx) => {
            const rawMode = String(r.labelMode ?? "all") as CatalogLabelMode;
            const rawMaxLayer =
              r.maxLayer !== null && r.maxLayer !== undefined && String(r.maxLayer).trim() !== ""
                ? Math.max(1, Math.floor(Number(r.maxLayer) || 0))
                : null;
            return {
              id: String(r.id ?? `crm-cat-${idx + 1}`).trim() || `crm-cat-${idx + 1}`,
              name: String(r.name ?? `Katalog CRM #${idx + 1}`).trim() || `Katalog CRM #${idx + 1}`,
              enabled: r.enabled !== false,
              minLayer: Math.max(1, Math.floor(Number(r.minLayer ?? 1) || 1)),
              maxLayer: rawMaxLayer && rawMaxLayer > 0 ? rawMaxLayer : null,
              labelMode: VALID_LABEL_MODES.has(rawMode) ? rawMode : "all",
              labelIds: normalizeLabelIds(r.labelIds),
              scheduleMode: r.scheduleMode === "window" ? "window" : "always",
              startAt: typeof r.startAt === "string" && r.startAt.trim() ? r.startAt.trim() : null,
              endAt: typeof r.endAt === "string" && r.endAt.trim() ? r.endAt.trim() : null,
              catalogMarkdown: String(r.catalogMarkdown ?? ""),
              aiGuideline: typeof r.aiGuideline === "string" ? r.aiGuideline : "",
            };
          });
      }
    } catch {
      // fall through to legacy synthesis
    }
  }

  const hasLegacyContent = Boolean(legacy?.enabled) || Boolean(legacy?.catalogMarkdown?.trim());
  if (!hasLegacyContent) return [];
  return [
    {
      id: "crm-cat-legacy",
      name: "Katalog Khusus CRM",
      enabled: Boolean(legacy?.enabled),
      minLayer: Math.max(1, Math.floor(Number(legacy?.minLayer ?? 1) || 1)),
      maxLayer: null,
      labelMode: "all",
      labelIds: [],
      scheduleMode: "always",
      startAt: null,
      endAt: null,
      catalogMarkdown: legacy?.catalogMarkdown ?? "",
      aiGuideline: "",
    },
  ];
}

export function parseBroadcastPromoProfilesJson(
  rawJson: string | null | undefined,
  legacy?: { enabled?: boolean; catalogMarkdown?: string }
): BroadcastPromoCatalogProfile[] {
  if (rawJson && rawJson.trim()) {
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed
          .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          .map((r, idx) => {
            const rawLabelMode = String(r.labelMode ?? "all") as CatalogLabelMode;
            const rawValidity = String(r.validityMode ?? "always") as BroadcastPromoValidityMode;
            const crmFilter: "all" | "only" | "exclude" =
              r.crmFilter === "only" || r.crmFilter === "exclude" ? r.crmFilter : "all";
            const durRaw =
              r.defaultDurationHours !== null &&
              r.defaultDurationHours !== undefined &&
              String(r.defaultDurationHours).trim() !== ""
                ? Math.max(1, Math.min(720, Math.floor(Number(r.defaultDurationHours) || 0)))
                : null;
            return {
              id: String(r.id ?? `promo-cat-${idx + 1}`).trim() || `promo-cat-${idx + 1}`,
              name: String(r.name ?? `Katalog Promo #${idx + 1}`).trim() || `Katalog Promo #${idx + 1}`,
              enabled: r.enabled !== false,
              labelMode: VALID_LABEL_MODES.has(rawLabelMode) ? rawLabelMode : "all",
              labelIds: normalizeLabelIds(r.labelIds),
              crmFilter,
              minCrmLayer: Math.max(0, Math.floor(Number(r.minCrmLayer ?? 0) || 0)),
              validityMode: VALID_VALIDITY_MODES.has(rawValidity) ? rawValidity : "always",
              defaultUntilAt:
                typeof r.defaultUntilAt === "string" && r.defaultUntilAt.trim()
                  ? r.defaultUntilAt.trim()
                  : null,
              defaultDurationHours: durRaw,
              catalogMarkdown: String(r.catalogMarkdown ?? ""),
              aiGuideline: typeof r.aiGuideline === "string" ? r.aiGuideline : "",
              broadcastCaption:
                typeof r.broadcastCaption === "string" ? r.broadcastCaption : "",
              broadcastMediaUrl:
                typeof r.broadcastMediaUrl === "string" && r.broadcastMediaUrl.trim()
                  ? r.broadcastMediaUrl.trim()
                  : null,
              broadcastMediaMime:
                typeof r.broadcastMediaMime === "string" && r.broadcastMediaMime.trim()
                  ? r.broadcastMediaMime.trim()
                  : null,
              broadcastMediaName:
                typeof r.broadcastMediaName === "string" && r.broadcastMediaName.trim()
                  ? r.broadcastMediaName.trim()
                  : null,
            };
          });
      }
    } catch {
      // fall through to legacy
    }
  }

  const hasLegacyContent = Boolean(legacy?.enabled) || Boolean(legacy?.catalogMarkdown?.trim());
  if (!hasLegacyContent) return [];
  return [
    {
      id: "promo-legacy",
      name: "Katalog Promo Broadcast",
      enabled: Boolean(legacy?.enabled),
      labelMode: "all",
      labelIds: [],
      crmFilter: "all",
      minCrmLayer: 0,
      validityMode: "always",
      defaultUntilAt: null,
      defaultDurationHours: null,
      catalogMarkdown: legacy?.catalogMarkdown ?? "",
      aiGuideline: "",
      broadcastCaption: "",
      broadcastMediaUrl: null,
      broadcastMediaMime: null,
      broadcastMediaName: null,
    },
  ];
}

export function getAccountCrmCatalogRules(accountId: number): CrmCatalogRule[] {
  return parseCrmCatalogRulesJson(
    settingsRepo.get("auto_crm_custom_catalog_rules_json", accountId),
    {
      enabled: settingsRepo.get("auto_crm_custom_catalog_enabled", accountId) === "true",
      minLayer: Number(settingsRepo.get("auto_crm_custom_catalog_min_layer", accountId) ?? "1") || 1,
      catalogMarkdown: settingsRepo.get("auto_crm_custom_catalog", accountId) ?? "",
    }
  );
}

export function getAccountBroadcastPromoProfiles(accountId: number): BroadcastPromoCatalogProfile[] {
  return parseBroadcastPromoProfilesJson(
    settingsRepo.get("broadcast_promo_catalog_rules_json", accountId),
    {
      enabled: settingsRepo.get("broadcast_promo_catalog_enabled", accountId) === "true",
      catalogMarkdown: settingsRepo.get("broadcast_promo_catalog", accountId) ?? "",
    }
  );
}

export function matchCrmCatalogRule(params: {
  rules: CrmCatalogRule[];
  isCrmCustomer: boolean;
  activeCrmLayer: number;
  leadLabels: Array<Pick<WaLabel, "id" | "name">>;
  nowMs?: number;
  tzOffsetHours?: number;
}): CrmCatalogRule | null {
  if (!params.isCrmCustomer) return null;
  const nowMs = params.nowMs ?? Date.now();
  const tzOffsetHours = params.tzOffsetHours ?? 7;

  for (const rule of params.rules) {
    if (!rule.enabled) continue;
    // minLayer === 1 ("Langsung aktif") applies even at crm_step = 0 (enrolled, awaiting Layer #1)
    if (rule.minLayer > 1 && params.activeCrmLayer < rule.minLayer) continue;
    if (rule.maxLayer && params.activeCrmLayer > rule.maxLayer) continue;
    if (!isLabelConditionMatched(params.leadLabels, rule.labelMode, rule.labelIds)) continue;
    if (!isScheduleWindowActive(rule.scheduleMode, rule.startAt, rule.endAt, nowMs, tzOffsetHours)) {
      continue;
    }
    return rule;
  }
  return null;
}

export function evaluateBroadcastPromoForLead(params: {
  profiles: BroadcastPromoCatalogProfile[];
  lead: {
    broadcast_promo_active?: number | null;
    broadcast_promo_catalog_id?: string | null;
    broadcast_promo_expires_at?: string | null;
    broadcast_promo_ai_guideline?: string | null;
  } | undefined;
  isCrmCustomer: boolean;
  activeCrmLayer: number;
  leadLabels: Array<Pick<WaLabel, "id" | "name">>;
  nowMs?: number;
  tzOffsetHours?: number;
}): {
  activeProfile: BroadcastPromoCatalogProfile | null;
  expiresAtMs: number | null;
  aiGuideline: string;
  expiredAtMs: number | null;
} {
  const { lead, profiles } = params;
  if (!lead) {
    return { activeProfile: null, expiresAtMs: null, aiGuideline: "", expiredAtMs: null };
  }
  const nowMs = params.nowMs ?? Date.now();
  const tzOffsetHours = params.tzOffsetHours ?? 7;

  const expiresAtMs = parseFlexibleDateTimeMs(lead.broadcast_promo_expires_at, tzOffsetHours);
  const promoActiveFlag = Boolean(lead.broadcast_promo_active);

  if (promoActiveFlag && expiresAtMs !== null && nowMs > expiresAtMs) {
    return {
      activeProfile: null,
      expiresAtMs,
      aiGuideline: "",
      expiredAtMs: expiresAtMs,
    };
  }

  if (!promoActiveFlag) {
    return { activeProfile: null, expiresAtMs: null, aiGuideline: "", expiredAtMs: null };
  }

  const targetId = lead.broadcast_promo_catalog_id?.trim() || "";
  if (targetId === "__none__") {
    return { activeProfile: null, expiresAtMs, aiGuideline: "", expiredAtMs: null };
  }
  let matched: BroadcastPromoCatalogProfile | undefined;
  if (targetId && targetId !== "__legacy__") {
    matched = profiles.find((p) => p.id === targetId);
  }
  if (!matched && (!targetId || targetId === "__legacy__" || targetId === "promo-legacy")) {
    matched = profiles.find((p) => p.enabled);
  }
  if (!matched || !matched.enabled) {
    return { activeProfile: null, expiresAtMs, aiGuideline: "", expiredAtMs: null };
  }

  const mergedGuideline =
    lead.broadcast_promo_ai_guideline?.trim() ||
    matched.aiGuideline?.trim() ||
    "";

  return {
    activeProfile: matched,
    expiresAtMs,
    aiGuideline: mergedGuideline,
    expiredAtMs: null,
  };
}

/**
 * Checks whether a lead currently has an active, non-expired timed broadcast promo deadline.
 * Uses `parseFlexibleDateTimeMs` with the account timezone offset so both ISO timestamps and
 * naive local strings evaluate identically across policyGate, messageHandler, and tools.
 */
export function hasActiveTimedBroadcastPromo(
  accountId: number,
  lead:
    | {
        broadcast_promo_active?: number | null;
        broadcast_promo_expires_at?: string | null;
      }
    | undefined,
  nowMs = Date.now()
): boolean {
  if (!lead?.broadcast_promo_active || !lead.broadcast_promo_expires_at) {
    return false;
  }
  const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const expMs = parseFlexibleDateTimeMs(lead.broadcast_promo_expires_at, tzOffsetHours);
  return expMs !== null && expMs > nowMs;
}
