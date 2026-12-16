import type { FollowUpMetrics } from "@/types";

export interface FollowUpLayer {
  id: string;
  delayMinutes: number;
  mode: "manual" | "ai";
  message: string;
  imageUrl?: string;
}

export const DEFAULT_FOLLOWUP_LAYERS: FollowUpLayer[] = [
  {
    id: "layer-1",
    delayMinutes: 30,
    mode: "ai",
    message:
      "Tanyakan dengan ramah apakah ada yang ingin ditanyakan sesuai pertanyaan terakhir customer.",
  },
  {
    id: "layer-2",
    delayMinutes: 180,
    mode: "manual",
    message:
      "Halo Kak {nama}, stoknya hari ini masih ready ya. Kalau mau dikirim hari ini boleh kabari aja 🙏🏻",
  },
];

export function parseSqliteUtcMs(isoLike: string | null | undefined): number | null {
  if (!isoLike) return null;
  const normalized = isoLike.includes("T") ? isoLike : `${isoLike.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

export function formatDurationMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} mnt`;
  if (minutes >= 1440) {
    const d = Math.floor(minutes / 1440);
    const h = Math.floor((minutes % 1440) / 60);
    return h > 0 ? `${d} hr ${h} j` : `${d} hari`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}j ${m}m` : `${h} jam`;
}

export type QueueItem = FollowUpMetrics["queue"][number];

export function getNextDueMs(
  item: QueueItem,
  layers: FollowUpLayer[],
  allowWhenPaused = false
): number {
  if (item.followup_paused) return Number.MAX_SAFE_INTEGER;
  if (item.is_paused && !allowWhenPaused) return Number.MAX_SAFE_INTEGER;
  if (item.followup_step >= layers.length) return Number.MAX_SAFE_INTEGER;
  const rule = layers[item.followup_step];
  const lastMsgMs = parseSqliteUtcMs(item.last_message_at);
  const lastFuMs = parseSqliteUtcMs(item.last_followup_at);
  const refMs =
    item.followup_step === 0
      ? lastMsgMs
      : lastMsgMs !== null && lastFuMs !== null
        ? Math.max(lastMsgMs, lastFuMs)
        : (lastFuMs ?? lastMsgMs);
  if (refMs === null) return Number.MAX_SAFE_INTEGER;
  return refMs + rule.delayMinutes * 60_000;
}

export function getNextScheduleInfo(
  item: QueueItem,
  layers: FollowUpLayer[],
  nowMs: number,
  skipLabeled = false,
  waLabelSyncReady = true,
  allowWhenPaused = false,
  sendAfterAdminReply = false
): { label: string; tone: "pending" | "ready" | "waiting" | "paused" | "done" } {
  if (item.followup_paused) return { label: "Follow-Up Dijeda", tone: "paused" };
  if (item.is_paused && !allowWhenPaused) return { label: "AI Dijeda", tone: "paused" };
  if (skipLabeled && (item.labels?.length ?? 0) > 0) {
    return { label: "Dilewati (Berlabel)", tone: "paused" };
  }
  if (layers.length === 0) return { label: "Belum ada layer", tone: "waiting" };
  if (item.followup_step >= layers.length) return { label: "Selesai", tone: "done" };
  if (skipLabeled && !waLabelSyncReady) {
    return { label: "Sinkron Label...", tone: "pending" };
  }
  if (item.last_sender === "customer") {
    return { label: "Menunggu balasan", tone: "waiting" };
  }
  if (item.last_sender === "admin" && !sendAfterAdminReply) {
    return { label: "Dibalas Admin", tone: "waiting" };
  }
  const dueMs = getNextDueMs(item, layers, allowWhenPaused);
  if (dueMs === Number.MAX_SAFE_INTEGER) return { label: "—", tone: "waiting" };
  const diffMin = Math.ceil((dueMs - nowMs) / 60_000);
  if (diffMin <= 0) return { label: "Siap kirim", tone: "ready" };
  return { label: `~${formatDurationMinutes(diffMin)} lagi`, tone: "waiting" };
}
