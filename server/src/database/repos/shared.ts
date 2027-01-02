import { getDb } from "../db.js";
import type { Lead, MetricsDateRange, WaLabel } from "./types.js";
export * from "./types.js";

export function sanitizeIsoDate(value?: string): string | null {
  const s = String(value ?? "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

export function formatSqlTzOffset(offsetHours: number): string {
  const clamped = Math.max(-12, Math.min(14, Math.round(offsetHours)));
  return clamped >= 0 ? `+${clamped} hours` : `${clamped} hours`;
}

export function buildDateClause(
  column: string,
  dateRange?: string,
  startDate?: string,
  endDate?: string,
  tzOffsetHours = 7
): string {
  const tzMod = formatSqlTzOffset(tzOffsetHours);
  if (dateRange === "today") {
    return `date(${column}, '${tzMod}') = date('now', '${tzMod}')`;
  }
  if (dateRange === "7d") {
    return `${column} >= datetime('now', '-7 days')`;
  }
  if (dateRange === "30d") {
    return `${column} >= datetime('now', '-30 days')`;
  }
  if (dateRange === "custom") {
    const start = sanitizeIsoDate(startDate);
    const end = sanitizeIsoDate(endDate);
    const parts: string[] = [];
    if (start) parts.push(`date(${column}, '${tzMod}') >= '${start}'`);
    if (end) parts.push(`date(${column}, '${tzMod}') <= '${end}'`);
    return parts.join(" AND ");
  }
  return "";
}

export function escapeCsvCell(value: unknown): string {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatCsvPhone(phone: string | null | undefined): string {
  const clean = String(phone ?? "").trim();
  if (!clean) return "";
  return `="${clean.replace(/"/g, "")}"`;
}

export function fetchLabelsMapByLeadIds(leadIds: number[]): Map<number, WaLabel[]> {
  const map = new Map<number, WaLabel[]>();
  const uniqueIds = Array.from(new Set(leadIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (uniqueIds.length === 0) return map;

  const db = getDb();
  const chunkSize = 500;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => "?").join(",");
    const rows = db
      .prepare(
        `SELECT ll.lead_id,
                ll.account_id,
                ll.label_id AS id,
                w.name AS name,
                w.color AS color,
                w.deleted AS deleted,
                w.updated_at AS updated_at
         FROM lead_labels ll
         JOIN wa_labels w ON w.id = ll.label_id AND w.account_id = ll.account_id
         WHERE ll.lead_id IN (${placeholders}) AND w.deleted = 0
         ORDER BY name COLLATE NOCASE ASC`
      )
      .all(...chunk) as unknown as Array<WaLabel & { lead_id: number }>;

    for (const row of rows) {
      const { lead_id, ...label } = row;
      const list = map.get(lead_id) ?? [];
      list.push(label);
      map.set(lead_id, list);
    }
  }
  return map;
}

export function attachLabelsToLeads<T extends { id: number }>(
  leads: T[]
): Array<T & { labels: WaLabel[] }> {
  if (leads.length === 0) return [];
  const map = fetchLabelsMapByLeadIds(leads.map((l) => l.id));
  return leads.map((l) => ({ ...l, labels: map.get(l.id) ?? [] }));
}

export function normalizeIndoPhone(raw: string): string {
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("0")) return `62${digits.slice(1)}`;
  if (digits.startsWith("8")) return `62${digits}`;
  return digits;
}

export function syncCrmNameFromLead(lead: {
  id: number;
  phone: string;
  custom_name: string | null;
  push_name: string | null;
}): void {
  const displayName = lead.custom_name?.trim() || lead.push_name?.trim();
  if (!displayName) return;
  const normalizedPhone = normalizeIndoPhone(lead.phone);
  getDb()
    .prepare(
      `UPDATE crm_contacts
       SET name = ?, lead_id = COALESCE(lead_id, ?)
       WHERE lead_id = ? OR (? != '' AND phone = ?)`
    )
    .run(displayName, lead.id, lead.id, normalizedPhone, normalizedPhone);
}

export function renderCustomerGreetingTemplate(
  template: string,
  confirmedName: string,
  csName?: string
): string {
  const cleanCs = csName?.trim() || "";
  const withCs = cleanCs
    ? template.replace(/\{\{\s*cs\s*\}\}|\{\s*cs\s*\}/gi, cleanCs)
    : template;
  const cleanName = confirmedName.trim();
  if (cleanName) {
    return withCs.replace(/\{\{\s*nama\s*\}\}|\{\s*nama\s*\}/gi, cleanName).trim();
  }
  return withCs
    .replace(/\b(kakak|kak)\s+(?:\{\{\s*nama\s*\}\}|\{\s*nama\s*\})/gi, "$1")
    .replace(/\{\{\s*nama\s*\}\}|\{\s*nama\s*\}/gi, "Kak")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,!.?])/g, "$1")
    .trim();
}

export function buildSentAtCondition(
  dateRange: MetricsDateRange,
  startDate?: string,
  endDate?: string,
  tzOffsetHours = 7
): string {
  const tzMod = formatSqlTzOffset(tzOffsetHours);
  if (dateRange === "today") {
    return `date(sent_at, '${tzMod}') = date('now', '${tzMod}')`;
  }
  if (dateRange === "7d") {
    return `sent_at >= datetime('now', '-7 days')`;
  }
  if (dateRange === "30d") {
    return `sent_at >= datetime('now', '-30 days')`;
  }
  if (dateRange === "custom") {
    const start = sanitizeIsoDate(startDate);
    const end = sanitizeIsoDate(endDate);
    const parts: string[] = [];
    if (start) parts.push(`date(sent_at, '${tzMod}') >= '${start}'`);
    if (end) parts.push(`date(sent_at, '${tzMod}') <= '${end}'`);
    return parts.length > 0 ? parts.join(" AND ") : `1 = 1`;
  }
  return `1 = 1`;
}
