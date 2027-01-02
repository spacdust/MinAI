import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Calendar,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  X,
} from "lucide-react";
import { useBackHandler } from "@/lib/mobileBackNav";
import { cn } from "@/lib/utils";

const MONTHS_SHORT_ID = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Ags",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

const MONTHS_LONG_ID = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

const WEEKDAYS_SHORT_ID = ["Sen", "Sel", "Rab", "Kam", "Jum", "Sab", "Min"];

const HOURS_24 = Array.from({ length: 24 }, (_, i) => i);
const MINUTES_60 = Array.from({ length: 60 }, (_, i) => i);
const QUICK_TIMES = [
  { label: "09:00", hour: 9, minute: 0 },
  { label: "12:00", hour: 12, minute: 0 },
  { label: "15:00", hour: 15, minute: 0 },
  { label: "18:00", hour: 18, minute: 0 },
  { label: "21:00", hour: 21, minute: 0 },
  { label: "22:15", hour: 22, minute: 15 },
  { label: "23:59", hour: 23, minute: 59 },
];

interface ParsedLocalDateTime {
  year: number;
  monthIndex: number;
  day: number;
  hour: number;
  minute: number;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function parseLocalDateTimeValue(raw: string): ParsedLocalDateTime | null {
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/);
  if (!m) return null;
  const year = Number(m[1]);
  const monthIndex = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  if (
    !Number.isFinite(year) ||
    monthIndex < 0 ||
    monthIndex > 11 ||
    day < 1 ||
    day > 31 ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }
  return { year, monthIndex, day, hour, minute };
}

function formatLocalDateTimeValue(parts: ParsedLocalDateTime): string {
  return `${parts.year}-${pad2(parts.monthIndex + 1)}-${pad2(parts.day)}T${pad2(
    parts.hour
  )}:${pad2(parts.minute)}`;
}

export function formatDisplayDateTime24(raw: string): string {
  const parsed = parseLocalDateTimeValue(raw);
  if (!parsed) return "";
  const monthShort = MONTHS_SHORT_ID[parsed.monthIndex] ?? "Jan";
  return `${pad2(parsed.day)} ${monthShort} ${parsed.year} • ${pad2(parsed.hour)}:${pad2(
    parsed.minute
  )}`;
}

interface DateTime24PickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  clearable?: boolean;
  defaultHour?: number;
  defaultMinute?: number;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function DateTime24Picker({
  value,
  onChange,
  placeholder = "Pilih tanggal & jam...",
  clearable = false,
  defaultHour = 18,
  defaultMinute = 0,
  disabled = false,
  ariaLabel,
  className,
}: DateTime24PickerProps) {
  const [open, setOpen] = useState(false);
  useBackHandler(open, () => setOpen(false));

  const parsedValue = useMemo(() => parseLocalDateTimeValue(value), [value]);
  const nowSnapshot = useMemo(() => {
    const d = new Date();
    return {
      year: d.getFullYear(),
      monthIndex: d.getMonth(),
      day: d.getDate(),
      hour: d.getHours(),
      minute: d.getMinutes(),
    };
  }, [open]);

  const [viewYear, setViewYear] = useState<number>(() =>
    parsedValue ? parsedValue.year : new Date().getFullYear()
  );
  const [viewMonth, setViewMonth] = useState<number>(() =>
    parsedValue ? parsedValue.monthIndex : new Date().getMonth()
  );

  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    openUp: boolean;
  }>({
    top: 0,
    left: 0,
    openUp: false,
  });

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const hourListRef = useRef<HTMLDivElement | null>(null);
  const minuteListRef = useRef<HTMLDivElement | null>(null);

  const effectiveParts: ParsedLocalDateTime = parsedValue ?? {
    year: nowSnapshot.year,
    monthIndex: nowSnapshot.monthIndex,
    day: nowSnapshot.day,
    hour: Math.min(23, Math.max(0, defaultHour)),
    minute: Math.min(59, Math.max(0, defaultMinute)),
  };

  useEffect(() => {
    if (!open) return;
    if (parsedValue) {
      setViewYear(parsedValue.year);
      setViewMonth(parsedValue.monthIndex);
    } else {
      const now = new Date();
      setViewYear(now.getFullYear());
      setViewMonth(now.getMonth());
    }
    const timer = window.setTimeout(() => {
      const activeHourEl = hourListRef.current?.querySelector<HTMLElement>(
        `[data-hour-val="${effectiveParts.hour}"]`
      );
      const activeMinEl = minuteListRef.current?.querySelector<HTMLElement>(
        `[data-minute-val="${effectiveParts.minute}"]`
      );
      activeHourEl?.scrollIntoView({ block: "center" });
      activeMinEl?.scrollIntoView({ block: "center" });
    }, 10);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const handleResize = () => setOpen(false);
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", handleResize);
    };
  }, [open]);

  const openPopover = () => {
    if (disabled) return;
    if (btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const popWidth = Math.min(440, window.innerWidth - 16);
      const estimatedHeight = window.innerWidth < 640 ? 480 : 355;
      const spaceBelow = window.innerHeight - rect.bottom;
      const openUp = spaceBelow < estimatedHeight && rect.top > estimatedHeight * 0.7;
      const rawTop = openUp ? rect.top - 6 : rect.bottom + 6;
      const clampedTop = openUp
        ? Math.max(estimatedHeight + 8, rawTop)
        : Math.min(window.innerHeight - estimatedHeight - 8, rawTop);
      const clampedLeft = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - popWidth - 8)
      );
      setCoords({
        top: Math.max(8, clampedTop),
        left: clampedLeft,
        openUp,
      });
    }
    setOpen((v) => !v);
  };

  const commitParts = (next: Partial<ParsedLocalDateTime>) => {
    const merged: ParsedLocalDateTime = {
      ...effectiveParts,
      ...next,
    };
    const daysInTargetMonth = new Date(merged.year, merged.monthIndex + 1, 0).getDate();
    if (merged.day > daysInTargetMonth) {
      merged.day = daysInTargetMonth;
    }
    onChange(formatLocalDateTimeValue(merged));
  };

  const applyDayOffsetPreset = (offsetDays: number) => {
    const target = new Date();
    target.setDate(target.getDate() + offsetDays);
    const nextYear = target.getFullYear();
    const nextMonth = target.getMonth();
    const nextDay = target.getDate();
    setViewYear(nextYear);
    setViewMonth(nextMonth);
    commitParts({ year: nextYear, monthIndex: nextMonth, day: nextDay });
  };

  const calendarCells = useMemo(() => {
    const firstDayJs = new Date(viewYear, viewMonth, 1).getDay();
    const leadingBlanks = (firstDayJs + 6) % 7; // Monday = 0
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<number | null> = [];
    for (let i = 0; i < leadingBlanks; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(d);
    while (cells.length % 7 !== 0) cells.push(null);
    return cells;
  }, [viewYear, viewMonth]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const displayLabel = formatDisplayDateTime24(value);

  return (
    <>
      <div className="relative flex w-full items-center">
        <button
          ref={btnRef}
          type="button"
          disabled={disabled}
          aria-label={ariaLabel ?? placeholder}
          aria-expanded={open}
          onClick={openPopover}
          className={cn(
            "flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-1.5 text-left text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
            clearable && parsedValue && "pr-8",
            className
          )}
        >
          <span className="flex min-w-0 items-center gap-2">
            <Calendar className="h-3.5 w-3.5 shrink-0 text-emerald-500" />
            <span
              className={cn(
                "truncate tabular-nums",
                !displayLabel && "font-normal text-muted-foreground"
              )}
            >
              {displayLabel || placeholder}
            </span>
          </span>
          <span className="flex shrink-0 items-center gap-1.5">
            {displayLabel && (
              <span className="hidden rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground sm:inline-block">
                24J
              </span>
            )}
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 text-muted-foreground transition-transform",
                open && "rotate-180"
              )}
            />
          </span>
        </button>

        {clearable && parsedValue && !disabled && (
          <button
            type="button"
            aria-label="Hapus tanggal & jam"
            onClick={(e) => {
              e.stopPropagation();
              onChange("");
            }}
            className="absolute right-7 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: "min(430px, calc(100vw - 16px))",
              transform: coords.openUp ? "translateY(-100%)" : undefined,
            }}
            className="animate-popover-up z-50 overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-2xl"
          >
            {/* Top Quick Date Bar */}
            <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-border/80 bg-muted/30 px-3 py-2">
              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => applyDayOffsetPreset(0)}
                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium transition-colors hover:border-emerald-500/50 hover:text-emerald-500"
                >
                  Hari Ini
                </button>
                <button
                  type="button"
                  onClick={() => applyDayOffsetPreset(1)}
                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium transition-colors hover:border-emerald-500/50 hover:text-emerald-500"
                >
                  Besok
                </button>
                <button
                  type="button"
                  onClick={() => applyDayOffsetPreset(3)}
                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium transition-colors hover:border-emerald-500/50 hover:text-emerald-500"
                >
                  +3 Hari
                </button>
              </div>
              {clearable && (
                <button
                  type="button"
                  onClick={() => {
                    onChange("");
                    setOpen(false);
                  }}
                  className="rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  Kosongkan
                </button>
              )}
            </div>

            {/* Main Body: Calendar + 24H Hour/Minute Drum */}
            <div className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-[1fr_144px]">
              {/* Calendar Grid */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <button
                    type="button"
                    aria-label="Bulan sebelumnya"
                    onClick={goPrevMonth}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                  <span className="text-xs font-semibold">
                    {MONTHS_LONG_ID[viewMonth]} {viewYear}
                  </span>
                  <button
                    type="button"
                    aria-label="Bulan berikutnya"
                    onClick={goNextMonth}
                    className="flex h-7 w-7 items-center justify-center rounded-md border border-border/70 bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div className="grid grid-cols-7 gap-1 text-center text-[10px] font-medium text-muted-foreground">
                  {WEEKDAYS_SHORT_ID.map((wd) => (
                    <div key={wd} className="py-0.5">
                      {wd}
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-7 gap-1">
                  {calendarCells.map((dayNum, idx) => {
                    if (!dayNum) {
                      return <div key={`blank-${idx}`} className="h-7" />;
                    }
                    const isSelected =
                      parsedValue !== null &&
                      parsedValue.year === viewYear &&
                      parsedValue.monthIndex === viewMonth &&
                      parsedValue.day === dayNum;
                    const isToday =
                      nowSnapshot.year === viewYear &&
                      nowSnapshot.monthIndex === viewMonth &&
                      nowSnapshot.day === dayNum;
                    return (
                      <button
                        key={`day-${dayNum}`}
                        type="button"
                        aria-label={`${dayNum} ${MONTHS_SHORT_ID[viewMonth]} ${viewYear}`}
                        onClick={() =>
                          commitParts({
                            year: viewYear,
                            monthIndex: viewMonth,
                            day: dayNum,
                          })
                        }
                        className={cn(
                          "flex h-7 items-center justify-center rounded-md text-xs tabular-nums transition-colors",
                          isSelected
                            ? "bg-emerald-600 font-semibold text-white shadow-sm"
                            : isToday
                              ? "border border-emerald-500/60 bg-emerald-500/10 font-semibold text-emerald-500 hover:bg-emerald-500/20"
                              : "hover:bg-muted text-foreground"
                        )}
                      >
                        {dayNum}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 24-Hour Time Drum (Hours 00-23 & Minutes 00-59) */}
              <div className="flex flex-col border-t border-border/70 pt-2 sm:border-l sm:border-t-0 sm:pl-3 sm:pt-0">
                <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-muted-foreground">
                  <span className="flex items-center gap-1">
                    <Clock className="h-3 w-3 text-emerald-500" />
                    Jam (24J)
                  </span>
                  <span className="font-semibold text-foreground tabular-nums">
                    {pad2(effectiveParts.hour)}:{pad2(effectiveParts.minute)}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div
                    ref={hourListRef}
                    className="h-44 overflow-y-auto rounded-lg border border-border/70 bg-background/70 p-1"
                  >
                    <div className="px-1 pb-1 text-center text-[10px] font-medium text-muted-foreground">
                      Jam
                    </div>
                    <div className="space-y-0.5">
                      {HOURS_24.map((h) => {
                        const active = parsedValue !== null && parsedValue.hour === h;
                        return (
                          <button
                            key={h}
                            type="button"
                            data-hour-val={h}
                            aria-label={`Jam ${pad2(h)}`}
                            onClick={() => commitParts({ hour: h })}
                            className={cn(
                              "flex w-full items-center justify-center rounded py-1 text-xs tabular-nums transition-colors",
                              active
                                ? "bg-emerald-600 font-semibold text-white"
                                : "hover:bg-muted text-foreground"
                            )}
                          >
                            {pad2(h)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div
                    ref={minuteListRef}
                    className="h-44 overflow-y-auto rounded-lg border border-border/70 bg-background/70 p-1"
                  >
                    <div className="px-1 pb-1 text-center text-[10px] font-medium text-muted-foreground">
                      Menit
                    </div>
                    <div className="space-y-0.5">
                      {MINUTES_60.map((m) => {
                        const active = parsedValue !== null && parsedValue.minute === m;
                        return (
                          <button
                            key={m}
                            type="button"
                            data-minute-val={m}
                            aria-label={`Menit ${pad2(m)}`}
                            onClick={() => commitParts({ minute: m })}
                            className={cn(
                              "flex w-full items-center justify-center rounded py-1 text-xs tabular-nums transition-colors",
                              active
                                ? "bg-emerald-600 font-semibold text-white"
                                : m % 15 === 0
                                  ? "font-medium hover:bg-muted text-foreground"
                                  : "hover:bg-muted text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {pad2(m)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* Quick 24H Time Chips + Done Footer */}
            <div className="space-y-2 border-t border-border/80 bg-muted/20 px-3 py-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-[10px] font-medium text-muted-foreground">
                  Jam Cepat:
                </span>
                {QUICK_TIMES.map((qt) => {
                  const isActive =
                    parsedValue !== null &&
                    parsedValue.hour === qt.hour &&
                    parsedValue.minute === qt.minute;
                  return (
                    <button
                      key={qt.label}
                      type="button"
                      onClick={() => commitParts({ hour: qt.hour, minute: qt.minute })}
                      className={cn(
                        "rounded border px-1.5 py-0.5 text-[10px] font-medium tabular-nums transition-colors",
                        isActive
                          ? "border-emerald-500 bg-emerald-500/15 text-emerald-500"
                          : "border-border bg-background hover:border-emerald-500/40"
                      )}
                    >
                      {qt.label}
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center justify-between gap-2 pt-0.5">
                <span className="text-[11px] font-medium text-muted-foreground tabular-nums">
                  {displayLabel ? `${displayLabel} WIB / Lokal` : "Pilih tanggal atau jam"}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (!parsedValue) {
                      commitParts({});
                    }
                    setOpen(false);
                  }}
                  className="rounded-md bg-emerald-600 px-3 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-emerald-500"
                >
                  Selesai
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
