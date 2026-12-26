import type { CrmContact } from "@/types";

export interface CrmLayer {
  id: string;
  delayDays: number;
  mode: "manual" | "ai";
  message: string;
  imageUrl?: string;
}

export const DEFAULT_CRM_LAYERS: CrmLayer[] = [
  {
    id: "crm-1",
    delayDays: 1,
    mode: "manual",
    message: "Halo Kak {nama} 😊 Pesanannya sudah sampai dengan baik? Semoga suka ya Kak! 🙏🏻",
  },
  {
    id: "crm-2",
    delayDays: 5,
    mode: "manual",
    message:
      "Halo Kak {nama}, stok produk favorit hari ini lagi ready loh ✨ Kalau mau repeat order kabari aja ya Kak!",
  },
  {
    id: "crm-3",
    delayDays: 15,
    mode: "manual",
    message:
      "Halo Kak {nama} 😊 Sudah 2 mingguan nih sejak order terakhir, ada rencana mau pesan lagi untuk keluarga?",
  },
  {
    id: "crm-4",
    delayDays: 30,
    mode: "manual",
    message:
      "Halo Kak {nama}, kangen produk kami? Hari ini ready kirim cepat & ada promo menarik ya Kak 🚚✨",
  },
];

export function formatDateShort(iso: string): string {
  const d = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}

export function formatCrmCountdown(
  contact: CrmContact,
  layers: CrmLayer[],
  nowMs: number,
  autoCrmEnabled: boolean,
  hoursEnabled: boolean,
  startTime: string,
  skipSunday = false,
  tzOffsetHours = 7,
  skipNeedHuman = false
): { text: string; ready: boolean } {
  if (!contact.crm_enabled) return { text: "Dijeda", ready: false };
  if (contact.lead_status === "WHITELIST") {
    return { text: "Whitelist (Non-CRM)", ready: false };
  }
  if (
    skipNeedHuman &&
    (contact.lead_status === "CRM_NEED_HUMAN" || contact.lead_status === "NEED_HUMAN")
  ) {
    return { text: "Menunggu balasan admin (Butuh Admin)", ready: false };
  }
  const step = contact.crm_step ?? 0;
  if (step >= layers.length) return { text: "Semua layer selesai", ready: false };
  const rule = layers[step];
  if (!rule) return { text: "-", ready: false };

  const baseMs = Date.parse(
    contact.last_order_at.includes("T")
      ? contact.last_order_at
      : `${contact.last_order_at.replace(" ", "T")}Z`
  );
  if (Number.isNaN(baseMs)) return { text: "-", ready: false };

  const tzMs = tzOffsetHours * 3_600_000;
  const localBase = new Date(baseMs + tzMs);
  const y = localBase.getUTCFullYear();
  const m = localBase.getUTCMonth();
  const d = localBase.getUTCDate();

  let startHour = 0;
  let startMin = 0;
  if (hoursEnabled) {
    const match = /^(\d{1,2}):(\d{2})$/.exec((startTime || "08:00").trim());
    startHour = match ? Number(match[1]) : 8;
    startMin = match ? Number(match[2]) : 0;
  }

  let dueMs =
    Date.UTC(y, m, d, startHour, startMin, 0) - tzMs + rule.delayDays * 86_400_000;

  if (skipSunday) {
    const isSunday = (ms: number) => new Date(ms + tzMs).getUTCDay() === 0;
    if (isSunday(dueMs)) {
      dueMs += 86_400_000;
    } else if (dueMs <= nowMs && isSunday(nowMs)) {
      return { text: "Ditunda ke Senin (Skip Minggu)", ready: false };
    }
  }
  const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
  const dueLocal = new Date(dueMs + tzMs);
  const targetLabel = `${String(dueLocal.getUTCDate()).padStart(2, "0")} ${
    MONTH_NAMES[dueLocal.getUTCMonth()]
  }, ${String(dueLocal.getUTCHours()).padStart(2, "0")}:${String(dueLocal.getUTCMinutes()).padStart(2, "0")}`;

  const diffMs = dueMs - nowMs;

  if (diffMs <= 0) {
    return {
      text: autoCrmEnabled
        ? `Siap kirim • ${targetLabel} (menunggu antrean)`
        : `Siap kirim • ${targetLabel} (CRM nonaktif)`,
      ready: true,
    };
  }

  const totalMins = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;

  if (days > 0) {
    return { text: `${targetLabel} (${days}h ${hours}j lagi)`, ready: false };
  }
  if (hours > 0) {
    return { text: `${targetLabel} (${hours}j ${mins}m lagi)`, ready: false };
  }
  return { text: `${targetLabel} (${mins}m lagi)`, ready: false };
}
