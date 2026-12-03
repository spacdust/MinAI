import type { LeadStatus, OrderStatus, SenderType, WaConnectionStatus } from "@/types";

export const LEAD_STATUS_LABELS: Record<LeadStatus, string> = {
  NEW_LEAD: "Prospek Baru",
  ASKING: "Bertanya",
  INTERESTED: "Tertarik",
  CLOSING: "Proses Pesan",
  ORDERED: "Sudah Pesan",
  NEED_HUMAN: "Butuh Admin",
};

export const LEAD_STATUS_BADGE_STYLES: Record<LeadStatus, string> = {
  NEW_LEAD: "border-border/70 bg-secondary/40 text-muted-foreground",
  ASKING: "border-border/70 bg-secondary/40 text-foreground",
  INTERESTED: "border-border/70 bg-secondary/40 text-foreground",
  CLOSING: "border-border/70 bg-secondary/40 text-amber-700 dark:text-amber-300",
  ORDERED: "border-border/70 bg-secondary/40 text-emerald-700 dark:text-emerald-300",
  NEED_HUMAN: "border-rose-200/80 bg-rose-50/70 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300",
};

export const LEAD_STATUS_DOT_COLORS: Record<LeadStatus, string> = {
  NEW_LEAD: "bg-slate-400",
  ASKING: "bg-sky-500",
  INTERESTED: "bg-fuchsia-500",
  CLOSING: "bg-amber-500",
  ORDERED: "bg-emerald-500",
  NEED_HUMAN: "bg-rose-500",
};

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: "Menunggu",
  CONFIRMED: "Dikonfirmasi",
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
