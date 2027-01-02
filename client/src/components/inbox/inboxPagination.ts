import type { Lead, Message } from "@/types";

export function sortLeadsStable(list: Lead[]): Lead[] {
  return [...list].sort((a, b) => {
    const pinDiff = (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    const timeDiff = (b.last_message_at || b.created_at || "").localeCompare(
      a.last_message_at || a.created_at || ""
    );
    if (timeDiff !== 0) return timeDiff;
    return b.id - a.id;
  });
}

function mergeLeadFields(existing: Lead, fetched: Lead): Lead {
  const existingTs = existing.last_message_at || "";
  const fetchedTs = fetched.last_message_at || "";
  if (existingTs > fetchedTs) {
    return {
      ...fetched,
      last_message_at: existing.last_message_at,
      last_message_preview: existing.last_message_preview ?? fetched.last_message_preview,
      last_sender: existing.last_sender ?? fetched.last_sender,
    };
  }
  return {
    ...fetched,
    last_message_preview: fetched.last_message_preview ?? existing.last_message_preview ?? null,
    last_sender: fetched.last_sender ?? existing.last_sender ?? null,
  };
}

/**
 * Merges a fresh head-page fetch (newest N leads) into existing state while preserving
 * older leads already loaded via "Muat chat lebih lama".
 */
export function mergeFetchedLeads(prev: Lead[], fetched: Lead[]): Lead[] {
  if (prev.length === 0) return sortLeadsStable(fetched);
  const prevById = new Map<number, Lead>();
  for (const p of prev) prevById.set(p.id, p);

  const fetchedIds = new Set<number>();
  let oldestUnpinnedTs = "";
  const merged = fetched.map((fl) => {
    fetchedIds.add(fl.id);
    if (!fl.is_pinned) {
      const ts = fl.last_message_at || fl.created_at || "";
      if (!oldestUnpinnedTs || (ts && ts < oldestUnpinnedTs)) {
        oldestUnpinnedTs = ts;
      }
    }
    const existing = prevById.get(fl.id);
    return existing ? mergeLeadFields(existing, fl) : fl;
  });

  if (prev.length > fetched.length && oldestUnpinnedTs) {
    for (const p of prev) {
      if (fetchedIds.has(p.id) || p.is_pinned) continue;
      const pTs = p.last_message_at || p.created_at || "";
      if (pTs <= oldestUnpinnedTs) {
        merged.push(p);
      }
    }
  }

  return sortLeadsStable(merged);
}

/** Appends a page of older leads into the currently loaded list without duplicates. */
export function appendOlderLeads(prev: Lead[], olderBatch: Lead[]): Lead[] {
  if (olderBatch.length === 0) return prev;
  const byId = new Map<number, Lead>();
  for (const p of prev) byId.set(p.id, p);
  for (const item of olderBatch) {
    const existing = byId.get(item.id);
    byId.set(item.id, existing ? mergeLeadFields(existing, item) : item);
  }
  return sortLeadsStable(Array.from(byId.values()));
}

export function getNextLoadMorePage(loadedCount: number, pageSize = 200): number {
  return Math.max(2, Math.floor(loadedCount / pageSize) + 1);
}

/**
 * Merges messages into chronological ascending order (created_at ASC, id ASC) while deduplicating by id,
 * preserving older loaded history when live/head refreshes arrive.
 */
export function mergeSortedMessages(prev: Message[], incoming: Message[]): Message[] {
  if (prev.length === 0) return incoming;
  if (incoming.length === 0) return prev;
  const byId = new Map<number, Message>();
  for (const m of prev) byId.set(m.id, m);
  for (const m of incoming) byId.set(m.id, m);
  return Array.from(byId.values()).sort((a, b) => {
    const timeDiff = (a.created_at || "").localeCompare(b.created_at || "");
    if (timeDiff !== 0) return timeDiff;
    return a.id - b.id;
  });
}
