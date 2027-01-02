import { Calendar } from "lucide-react";

function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function defaultCustomDateRange(): { startDate: string; endDate: string } {
  const now = new Date();
  const weekAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
  return {
    startDate: formatLocalYmd(weekAgo),
    endDate: formatLocalYmd(now),
  };
}

export function matchesCustomDateRange(
  rawIso: string | null | undefined,
  mode: "all" | "today" | "7d" | "30d" | "custom",
  startDate?: string,
  endDate?: string
): boolean {
  if (mode === "all") return true;
  if (!rawIso) return false;
  const normalized = rawIso.includes("T") ? rawIso : `${rawIso.replace(" ", "T")}Z`;
  const ms = new Date(normalized).getTime();
  if (Number.isNaN(ms)) return false;

  if (mode === "today") {
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);
    return ms >= startOfToday.getTime();
  }
  if (mode === "7d") {
    return ms >= Date.now() - 7 * 24 * 60 * 60 * 1000;
  }
  if (mode === "30d") {
    return ms >= Date.now() - 30 * 24 * 60 * 60 * 1000;
  }
  const ymd = formatLocalYmd(new Date(ms));
  if (startDate && ymd < startDate) return false;
  if (endDate && ymd > endDate) return false;
  return true;
}

export function DateRangeInlineInputs({
  startDate,
  endDate,
  onChangeStart,
  onChangeEnd,
}: {
  startDate: string;
  endDate: string;
  onChangeStart: (value: string) => void;
  onChangeEnd: (value: string) => void;
}) {
  return (
    <div className="flex w-full max-w-full flex-wrap items-center gap-1.5 rounded-xl border border-border bg-muted/40 px-2.5 py-1.5 text-xs sm:inline-flex sm:w-auto sm:py-1">
      <Calendar className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <input
        type="date"
        value={startDate}
        max={endDate || undefined}
        onChange={(e) => onChangeStart(e.target.value)}
        aria-label="Tanggal mulai"
        className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-xs text-foreground focus:outline-none sm:flex-none"
      />
      <span className="text-muted-foreground">–</span>
      <input
        type="date"
        value={endDate}
        min={startDate || undefined}
        onChange={(e) => onChangeEnd(e.target.value)}
        aria-label="Tanggal akhir"
        className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-0.5 text-xs text-foreground focus:outline-none sm:flex-none"
      />
    </div>
  );
}
