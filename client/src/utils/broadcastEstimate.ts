export interface BroadcastEstimateInput {
  count: number;
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  startTimeMs?: number | null;
}

export interface BroadcastEstimateResult {
  count: number;
  durationMinSec: number;
  durationMaxSec: number;
  batchRestCount: number;
  finishMinMs: number | null;
  finishMaxMs: number | null;
}

export function computeBroadcastEstimate(
  input: BroadcastEstimateInput
): BroadcastEstimateResult {
  const count = Math.max(0, Math.floor(Number(input.count) || 0));
  if (count <= 0) {
    return {
      count: 0,
      durationMinSec: 0,
      durationMaxSec: 0,
      batchRestCount: 0,
      finishMinMs: null,
      finishMaxMs: null,
    };
  }
  const delayMinSec = Math.max(1, Number(input.delayMinSec) || 1);
  const delayMaxSec = Math.max(delayMinSec, Number(input.delayMaxSec) || delayMinSec);
  const batchSize = Math.max(0, Math.floor(Number(input.batchSize) || 0));
  const batchPauseSec = Math.max(0, Number(input.batchPauseSec) || 0);

  const interGaps = Math.max(0, count - 1);
  const batchRestCount =
    batchSize > 0 && batchPauseSec > 0 ? Math.floor(interGaps / batchSize) : 0;
  const batchRestTotalSec = batchRestCount * batchPauseSec;

  const durationMinSec = interGaps * delayMinSec + batchRestTotalSec;
  const durationMaxSec = interGaps * delayMaxSec + batchRestTotalSec;
  const baseMs =
    input.startTimeMs && Number.isFinite(input.startTimeMs) ? input.startTimeMs : Date.now();

  return {
    count,
    durationMinSec,
    durationMaxSec,
    batchRestCount,
    finishMinMs: baseMs + durationMinSec * 1000,
    finishMaxMs: baseMs + durationMaxSec * 1000,
  };
}

export function formatCompactDurationId(totalSec: number): string {
  const sec = Math.max(0, Math.round(totalSec));
  if (sec < 60) return `${sec} dtk`;
  const totalMinutes = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (totalMinutes < 60) {
    return remSec >= 10 ? `${totalMinutes} mnt ${remSec} dtk` : `${totalMinutes} mnt`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMin = totalMinutes % 60;
  return remMin > 0 ? `${hours} jam ${remMin} mnt` : `${hours} jam`;
}

export function formatDurationRangeId(minSec: number, maxSec: number): string {
  if (minSec <= 0 && maxSec <= 0) return "< 1 menit";
  if (Math.abs(maxSec - minSec) < 5) {
    return `~${formatCompactDurationId(Math.round((minSec + maxSec) / 2))}`;
  }
  return `${formatCompactDurationId(minSec)} – ${formatCompactDurationId(maxSec)}`;
}

export function formatDateTimeClockId(ms: number | null | undefined, referenceMs = Date.now()): string {
  if (!ms || !Number.isFinite(ms)) return "—";
  const d = new Date(ms);
  const ref = new Date(referenceMs);
  const sameDay =
    d.getFullYear() === ref.getFullYear() &&
    d.getMonth() === ref.getMonth() &&
    d.getDate() === ref.getDate();

  const tomorrow = new Date(ref);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();

  const timePart = d.toLocaleTimeString("id-ID", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  if (sameDay) return timePart;
  if (isTomorrow) return `Besok ${timePart}`;
  const datePart = d.toLocaleDateString("id-ID", {
    day: "numeric",
    month: "short",
  });
  return `${datePart} ${timePart}`;
}

export function formatFinishEstimateLabel(
  finishMinMs: number | null | undefined,
  finishMaxMs: number | null | undefined,
  referenceMs = Date.now()
): string {
  if (!finishMinMs || !finishMaxMs) return "—";
  const minLabel = formatDateTimeClockId(finishMinMs, referenceMs);
  const maxLabel = formatDateTimeClockId(finishMaxMs, referenceMs);
  if (minLabel === maxLabel) return minLabel;
  if (Math.abs(finishMaxMs - finishMinMs) < 60_000) return maxLabel;
  return `${minLabel} – ${maxLabel}`;
}

export interface NightBroadcastWindowInput {
  nowMs?: number;
  crmHoursEnabled?: boolean;
  crmStartTime?: string;
  crmEndTime?: string;
  followUpHoursEnabled?: boolean;
  followUpStartTime?: string;
  followUpEndTime?: string;
  bufferMinutes?: number;
}

export interface NightBroadcastWindowResult {
  startMs: number;
  nightClockLabel: string;
  activeEndLabel: string;
}

function parseClockMinutes(raw: string | undefined, fallbackMin: number): number {
  if (!raw || typeof raw !== "string") return fallbackMin;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return fallbackMin;
  }
  return h * 60 + min;
}

function formatClockMinutes(totalMin: number): string {
  const norm = ((Math.floor(totalMin) % 1440) + 1440) % 1440;
  const h = String(Math.floor(norm / 60)).padStart(2, "0");
  const m = String(norm % 60).padStart(2, "0");
  return `${h}:${m}`;
}

/**
 * Computes default night broadcast start time outside active CRM & Follow-Up windows
 * (typically 15 minutes after whichever ends later, default 21:00 -> 21:15).
 */
export function computeDefaultNightBroadcastStart(
  input: NightBroadcastWindowInput = {}
): NightBroadcastWindowResult {
  const nowMs =
    input.nowMs && Number.isFinite(input.nowMs) ? input.nowMs : Date.now();
  const bufferMin = Math.max(0, Math.floor(input.bufferMinutes ?? 15));
  const crmEnabled = input.crmHoursEnabled ?? true;
  const fuEnabled = input.followUpHoursEnabled ?? true;

  const endCandidates: number[] = [];
  const startCandidates: number[] = [];
  if (crmEnabled) {
    endCandidates.push(parseClockMinutes(input.crmEndTime, 21 * 60));
    startCandidates.push(parseClockMinutes(input.crmStartTime, 8 * 60));
  }
  if (fuEnabled) {
    endCandidates.push(parseClockMinutes(input.followUpEndTime, 21 * 60));
    startCandidates.push(parseClockMinutes(input.followUpStartTime, 8 * 60));
  }

  const maxEndMin = endCandidates.length > 0 ? Math.max(...endCandidates) : 21 * 60;
  const minStartMin = startCandidates.length > 0 ? Math.min(...startCandidates) : 8 * 60;
  const nightStartMin = (maxEndMin + bufferMin) % 1440;
  const nightClockLabel = formatClockMinutes(nightStartMin);
  const activeEndLabel = formatClockMinutes(maxEndMin);

  const now = new Date(nowMs);
  const nowMin = now.getHours() * 60 + now.getMinutes();

  // If currently in quiet night hours (after nightStartMin OR well before morning CRM/FU start), start +10 mins.
  const quietMorningCutoff = Math.max(0, minStartMin - 90);
  const inQuietNightNow =
    nightStartMin >= minStartMin
      ? nowMin >= nightStartMin || nowMin < quietMorningCutoff
      : nowMin >= nightStartMin && nowMin < quietMorningCutoff;

  if (inQuietNightNow) {
    return {
      startMs: nowMs + 10 * 60_000,
      nightClockLabel,
      activeEndLabel,
    };
  }

  const target = new Date(nowMs);
  target.setHours(Math.floor(nightStartMin / 60), nightStartMin % 60, 0, 0);
  if (target.getTime() <= nowMs + 60_000) {
    target.setDate(target.getDate() + 1);
  }
  return {
    startMs: target.getTime(),
    nightClockLabel,
    activeEndLabel,
  };
}

/**
 * Mirrors server `renderCustomerGreetingTemplate`: removes `{nama}` cleanly
 * after "Kak"/"Kakak" when a customer's name is not saved.
 */
export function renderBroadcastAdaptiveMessage(
  template: string,
  confirmedName: string,
  csName = "Admin"
): string {
  const cleanCs = csName.trim() || "Admin";
  const withCs = template.replace(/\{\{\s*cs\s*\}\}|\{\s*cs\s*\}/gi, cleanCs);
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
