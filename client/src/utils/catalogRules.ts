import type {
  BroadcastLastConfig,
  BroadcastPreset,
  BroadcastPromoCatalogProfile,
  BroadcastPromoValidityMode,
  CatalogLabelMode,
  CrmCatalogRule,
} from "@/types";

export function toLocalDateTimeInput(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return "";
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)) return trimmed;
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function fromLocalDateTimeInputToIso(val: string | null | undefined): string | null {
  if (!val || !val.trim()) return null;
  const d = new Date(val.trim());
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function describeLabelCondition(mode: CatalogLabelMode, labelIds: string[]): string {
  if (mode === "no_label") return "Tanpa Label";
  if (mode === "has_any_label") {
    return labelIds.length > 0 ? `Punya ${labelIds.length} Label` : "Berlabel";
  }
  if (mode === "exclude_labels") {
    return labelIds.length > 0 ? `Kecuali ${labelIds.length} Label` : "Semua Label";
  }
  return "Semua Label";
}

function parseOptionalNonEmptyString(val: unknown): string | null {
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function parseBroadcastMediaFields(r: {
  broadcastCaption?: unknown;
  broadcastMediaUrl?: unknown;
  broadcastMediaMime?: unknown;
  broadcastMediaName?: unknown;
}) {
  return {
    broadcastCaption: typeof r.broadcastCaption === "string" ? r.broadcastCaption : "",
    broadcastMediaUrl: parseOptionalNonEmptyString(r.broadcastMediaUrl),
    broadcastMediaMime: parseOptionalNonEmptyString(r.broadcastMediaMime),
    broadcastMediaName: parseOptionalNonEmptyString(r.broadcastMediaName),
  };
}

export function parseCrmCatalogRulesFromSettings(
  settings: Record<string, string | undefined>
): CrmCatalogRule[] {
  const raw = settings.auto_crm_custom_catalog_rules_json;
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((r: Partial<CrmCatalogRule>, idx: number) => ({
          id: String(r.id ?? `crm-cat-${idx + 1}`),
          name: String(r.name ?? `Katalog CRM #${idx + 1}`),
          enabled: r.enabled !== false,
          minLayer: Math.max(1, Math.floor(Number(r.minLayer ?? 1) || 1)),
          maxLayer:
            r.maxLayer !== null && r.maxLayer !== undefined && Number(r.maxLayer) > 0
              ? Math.floor(Number(r.maxLayer))
              : null,
          labelMode: r.labelMode ?? "all",
          labelIds: Array.isArray(r.labelIds) ? r.labelIds.map(String) : [],
          scheduleMode: r.scheduleMode === "window" ? "window" : "always",
          startAt: r.startAt ?? null,
          endAt: r.endAt ?? null,
          catalogMarkdown: String(r.catalogMarkdown ?? ""),
          aiGuideline: String(r.aiGuideline ?? ""),
          ...parseBroadcastMediaFields(r),
        }));
      }
    } catch {
      // fall through
    }
  }

  const legacyMd = settings.auto_crm_custom_catalog ?? "";
  const legacyEnabled = settings.auto_crm_custom_catalog_enabled === "true";
  const legacyMinLayer = Math.max(
    1,
    Math.floor(Number(settings.auto_crm_custom_catalog_min_layer ?? 1) || 1)
  );
  return [
    {
      id: "crm-cat-legacy",
      name: "Katalog Khusus CRM #1",
      enabled: legacyEnabled,
      minLayer: legacyMinLayer,
      maxLayer: null,
      labelMode: "all",
      labelIds: [],
      scheduleMode: "always",
      startAt: null,
      endAt: null,
      catalogMarkdown: legacyMd,
      aiGuideline: "",
    },
  ];
}

export function parseBroadcastPromoProfilesFromSettings(
  settings: Record<string, string | undefined>
): BroadcastPromoCatalogProfile[] {
  const raw = settings.broadcast_promo_catalog_rules_json;
  if (raw && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.map((r: Partial<BroadcastPromoCatalogProfile>, idx: number) => ({
          id: String(r.id ?? `promo-cat-${idx + 1}`),
          name: String(r.name ?? `Katalog Promo #${idx + 1}`),
          enabled: r.enabled !== false,
          labelMode: r.labelMode ?? "all",
          labelIds: Array.isArray(r.labelIds) ? r.labelIds.map(String) : [],
          crmFilter:
            r.crmFilter === "only" || r.crmFilter === "exclude" ? r.crmFilter : "all",
          minCrmLayer: Math.max(0, Math.floor(Number(r.minCrmLayer ?? 0) || 0)),
          validityMode:
            r.validityMode === "until_datetime" || r.validityMode === "duration_hours"
              ? r.validityMode
              : ("always" as BroadcastPromoValidityMode),
          defaultUntilAt: r.defaultUntilAt ?? null,
          defaultDurationHours:
            r.defaultDurationHours !== null &&
            r.defaultDurationHours !== undefined &&
            Number(r.defaultDurationHours) > 0
              ? Math.floor(Number(r.defaultDurationHours))
              : null,
          catalogMarkdown: String(r.catalogMarkdown ?? ""),
          aiGuideline: String(r.aiGuideline ?? ""),
          ...parseBroadcastMediaFields(r),
        }));
      }
    } catch {
      // fall through
    }
  }

  const legacyMd = settings.broadcast_promo_catalog ?? "";
  const legacyEnabled = settings.broadcast_promo_catalog_enabled === "true";
  return [
    {
      id: "promo-legacy",
      name: "Katalog Promo Broadcast #1",
      enabled: legacyEnabled,
      labelMode: "all",
      labelIds: [],
      crmFilter: "all",
      minCrmLayer: 0,
      validityMode: "always",
      defaultUntilAt: null,
      defaultDurationHours: 24,
      catalogMarkdown: legacyMd,
      aiGuideline: "",
      broadcastCaption: "",
      broadcastMediaUrl: null,
      broadcastMediaMime: null,
      broadcastMediaName: null,
    },
  ];
}

export function parseBroadcastPresetsFromSettings(
  settings: Record<string, string | undefined>
): BroadcastPreset[] {
  const raw = settings.broadcast_presets_json;
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is BroadcastPreset =>
        Boolean(item && typeof item === "object" && typeof item.id === "string" && typeof item.name === "string")
    );
  } catch {
    return [];
  }
}

export function parseBroadcastLastConfigFromSettings(
  settings: Record<string, string | undefined>
): BroadcastLastConfig | null {
  const raw = settings.broadcast_last_config_json;
  if (!raw || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as BroadcastLastConfig;
  } catch {
    return null;
  }
}
