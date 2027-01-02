export interface CourierGroupTarget {
  jid: string;
  name: string;
}

/**
 * Parses `courier_groups` JSON setting with fallback to legacy `courier_group_jid` / `courier_group_name`.
 */
export function parseCourierGroupsFromSettings(
  settings?: Record<string, string | undefined> | null
): CourierGroupTarget[] {
  if (!settings) return [];
  const rawGroups = settings.courier_groups;
  if (typeof rawGroups === "string" && rawGroups.trim() !== "") {
    try {
      const parsed = JSON.parse(rawGroups) as unknown;
      if (Array.isArray(parsed)) {
        const seen = new Set<string>();
        const result: CourierGroupTarget[] = [];
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const jid =
            typeof (item as { jid?: unknown }).jid === "string"
              ? (item as { jid: string }).jid.trim()
              : "";
          if (!jid || !jid.endsWith("@g.us") || seen.has(jid)) continue;
          seen.add(jid);
          const name =
            typeof (item as { name?: unknown }).name === "string"
              ? (item as { name: string }).name.trim()
              : "";
          result.push({ jid, name: name || jid });
        }
        return result;
      }
    } catch {
      // Fallback to legacy single-group setting
    }
  }

  const legacyJid = (settings.courier_group_jid ?? "").trim();
  if (legacyJid && legacyJid.endsWith("@g.us")) {
    return [
      {
        jid: legacyJid,
        name: (settings.courier_group_name ?? "").trim() || legacyJid,
      },
    ];
  }
  return [];
}
