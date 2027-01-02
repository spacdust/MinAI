import type { LeadStatus, OrderStatus, SenderType, WaConnectionStatus } from "@/types";

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  HISTORY_CHAT: "Arsip Chat",
  NEW_LEAD: "Chat Baru",
  ASKING: "Bertanya",
  INTERESTED: "Tertarik",
  CLOSING: "Proses Pesan",
  ORDERED: "Sudah Pesan",
  SCHEDULED: "Order Pending",
  NEED_HUMAN: "Butuh Admin",
  CRM_NEED_HUMAN: "CRM Butuh Admin",
  WHITELIST: "Whitelist",
};

export const LEAD_STATUS_BADGE_STYLES: Record<LeadStatus, string> = {
  HISTORY_CHAT: "border-border/60 bg-muted/50 text-muted-foreground",
  NEW_LEAD: "border-border/70 bg-secondary/40 text-muted-foreground",
  ASKING: "border-border/70 bg-secondary/40 text-foreground",
  INTERESTED: "border-border/70 bg-secondary/40 text-foreground",
  CLOSING: "border-border/70 bg-secondary/40 text-amber-700 dark:text-amber-300",
  ORDERED: "border-border/70 bg-secondary/40 text-emerald-700 dark:text-emerald-300",
  SCHEDULED: "border-cyan-300 bg-cyan-100/80 text-cyan-800 dark:border-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-300",
  NEED_HUMAN: "border-rose-300 bg-rose-100/90 text-rose-700 font-semibold dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300",
  CRM_NEED_HUMAN: "border-orange-300 bg-orange-100/90 text-orange-700 font-semibold dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300",
  WHITELIST: "border-indigo-300 bg-indigo-100/90 text-indigo-700 font-semibold dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300",
};

export const LEAD_STATUS_DOT_COLORS: Record<LeadStatus, string> = {
  HISTORY_CHAT: "bg-zinc-400",
  NEW_LEAD: "bg-slate-400",
  ASKING: "bg-sky-500",
  INTERESTED: "bg-fuchsia-500",
  CLOSING: "bg-amber-500",
  ORDERED: "bg-emerald-500",
  SCHEDULED: "bg-cyan-500",
  NEED_HUMAN: "bg-rose-500",
  CRM_NEED_HUMAN: "bg-orange-500",
  WHITELIST: "bg-indigo-500",
};

export const LEAD_STATUS_TEXT_STYLES: Record<LeadStatus, string> = {
  HISTORY_CHAT: "text-zinc-500 dark:text-zinc-400",
  NEW_LEAD: "text-slate-500 dark:text-slate-400",
  ASKING: "text-sky-600 dark:text-sky-400",
  INTERESTED: "text-fuchsia-600 dark:text-fuchsia-400",
  CLOSING: "text-amber-600 dark:text-amber-400",
  ORDERED: "text-emerald-600 dark:text-emerald-400",
  SCHEDULED: "text-cyan-600 dark:text-cyan-400 font-semibold",
  NEED_HUMAN: "text-rose-600 dark:text-rose-400 font-bold",
  CRM_NEED_HUMAN: "text-orange-600 dark:text-orange-400 font-bold",
  WHITELIST: "text-indigo-600 dark:text-indigo-400 font-semibold",
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: "Menunggu",
  CONFIRMED: "Selesai",
  CANCELLED: "Dibatalkan",
};

export const WA_STATUS_LABELS: Record<WaConnectionStatus, string> = {
  connected: "Terhubung",
  connecting: "Menghubungkan",
  qr: "Scan QR",
  disconnected: "Terputus",
};

export const SENDER_LABELS: Record<SenderType, string> = {
  customer: "Pelanggan",
  bot: "Bot AI",
  admin: "Admin",
};

export const WA_LABEL_COLORS: string[] = [
  "#f05a28", // 0: Oranye / Merah Bata
  "#0088ff", // 1: Biru
  "#f5b932", // 2: Kuning
  "#c5b4f0", // 3: Ungu Muda / Lavender
  "#a9c441", // 4: Hijau Zaitun / Lime
  "#b946d0", // 5: Ungu Magenta
  "#f39ac1", // 6: Pink
  "#00bfa5", // 7: Tosca / Teal
  "#54a0ff", // 8: Biru Langit
  "#6c5ce7", // 9: Ungu Tua
  "#e74c3c", // 10: Merah
  "#10ac84", // 11: Hijau Zamrud
  "#8395a7", // 12: Abu-abu
  "#576574", // 13: Abu Tua
  "#ff9f43", // 14: Oranye Terang
  "#2e86de", // 15: Biru Laut
  "#ee5253", // 16: Merah Muda Tua
  "#01a3a4", // 17: Cyan Gelap
  "#f368e0", // 18: Pink Terang
  "#341f97", // 19: Indigo
];

export function getLabelColorHex(colorIndex: number): string {
  return WA_LABEL_COLORS[Math.abs(colorIndex) % WA_LABEL_COLORS.length] ?? "#6495ed";
}

function parseChatDate(raw: string): Date | null {
  if (!raw) return null;
  const normalized = raw.includes("T") ? raw : `${raw.replace(" ", "T")}Z`;
  const dt = new Date(normalized);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function getChatDateKey(createdAt: string): string {
  const dt = parseChatDate(createdAt);
  if (!dt) return "";
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

const WEEKDAY_FORMATTER = new Intl.DateTimeFormat("id-ID", { weekday: "long" });
const FULL_DATE_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "long",
  year: "numeric",
});
const WEEKDAY_SHORT_DATE_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  weekday: "long",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const SHORT_DATE_TIME_FORMATTER = new Intl.DateTimeFormat("id-ID", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatChatDateDivider(createdAt: string): string {
  const dt = parseChatDate(createdAt);
  if (!dt) return "";

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfMsgDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfMsgDay) / 86_400_000);

  if (diffDays === 0) return "Hari Ini";
  if (diffDays === 1) return "Kemarin";
  if (diffDays > 1 && diffDays < 7) {
    return WEEKDAY_FORMATTER.format(dt);
  }
  return FULL_DATE_FORMATTER.format(dt);
}

export function formatChatListDateDivider(createdAt: string): string {
  const dt = parseChatDate(createdAt);
  if (!dt) return "";

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfMsgDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfMsgDay) / 86_400_000);

  if (diffDays === 0) return "Hari Ini";
  if (diffDays === 1) return "Kemarin";
  if (diffDays > 1 && diffDays < 7) {
    return WEEKDAY_SHORT_DATE_FORMATTER.format(dt);
  }
  return FULL_DATE_FORMATTER.format(dt);
}

export function formatShortDateTime(ts?: string | null): string | null {
  if (!ts) return null;
  const dt = parseChatDate(ts);
  if (!dt) return null;
  return SHORT_DATE_TIME_FORMATTER.format(dt);
}

export function formatLayerSentAt(ts?: string | null): string | null {
  return formatShortDateTime(ts);
}

const GROUP_SENDER_COLOR_CLASSES = [
  "text-emerald-600 dark:text-emerald-400",
  "text-sky-600 dark:text-sky-400",
  "text-violet-600 dark:text-violet-400",
  "text-amber-600 dark:text-amber-400",
  "text-rose-600 dark:text-rose-400",
  "text-teal-600 dark:text-teal-400",
  "text-indigo-600 dark:text-indigo-400",
  "text-orange-600 dark:text-orange-400",
];

/**
 * Extracts `SenderName: body` from stored WhatsApp group message text.
 */
export function parseGroupMessageSender(
  content: string,
  enabled: boolean
): { senderName: string | null; body: string } {
  if (!enabled || !content) return { senderName: null, body: content };
  const match = content.match(/^([^:\n]{1,80}):(?:\s+([\s\S]*)|\s*)$/);
  if (!match) return { senderName: null, body: content };
  const candidate = match[1].trim();
  const lower = candidate.toLowerCase();
  if (!candidate || lower === "http" || lower === "https") {
    return { senderName: null, body: content };
  }
  return {
    senderName: candidate,
    body: match[2] ?? "",
  };
}

/**
 * Returns a consistent WhatsApp-style Tailwind text color class for a group participant.
 */
export function getGroupSenderColorClass(senderName: string): string {
  let hash = 0;
  for (let i = 0; i < senderName.length; i += 1) {
    hash = (hash * 31 + senderName.charCodeAt(i)) | 0;
  }
  return GROUP_SENDER_COLOR_CLASSES[Math.abs(hash) % GROUP_SENDER_COLOR_CLASSES.length];
}
