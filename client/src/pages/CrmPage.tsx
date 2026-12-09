import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  BarChart3,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Filter,
  ImagePlus,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { ChatQuickDrawer } from "@/components/ChatQuickDrawer";
import { CrmCatalogPanel } from "@/components/CrmCatalogPanel";
import { LeadAvatar } from "@/components/LeadAvatar";
import {
  ConversionFunnelCard,
  DonutStatusChartCard,
  LayerGroupedBarChart,
} from "@/components/ui/analytics-charts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import {
  DateRangeInlineInputs,
  defaultCustomDateRange,
  matchesCustomDateRange,
} from "@/components/ui/date-range-control";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Time24Input } from "@/components/ui/time-24-input";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import type { CrmContact, CrmMetrics, MetricsDateRange, WaLabel } from "@/types";

interface CrmLayer {
  id: string;
  delayDays: number;
  mode: "manual" | "ai";
  message: string;
  imageUrl?: string;
}

const DEFAULT_CRM_LAYERS: CrmLayer[] = [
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

function formatDateShort(iso: string): string {
  const d = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}

function formatCrmCountdown(
  contact: CrmContact,
  layers: CrmLayer[],
  nowMs: number,
  autoCrmEnabled: boolean,
  hoursEnabled: boolean,
  startTime: string,
  skipSunday = false,
  tzOffsetHours = 7
): { text: string; ready: boolean } {
  if (!contact.crm_enabled) return { text: "Dijeda", ready: false };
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
  const diffMs = dueMs - nowMs;

  if (diffMs <= 0) {
    return {
      text: autoCrmEnabled ? "Siap kirim (menunggu jam aktif/antrean)" : "Siap kirim (CRM nonaktif)",
      ready: true,
    };
  }

  const totalMins = Math.ceil(diffMs / 60_000);
  const days = Math.floor(totalMins / (24 * 60));
  const hours = Math.floor((totalMins % (24 * 60)) / 60);
  const mins = totalMins % 60;

  if (days > 0) {
    return { text: `${days}h ${hours}j lagi`, ready: false };
  }
  if (hours > 0) {
    return { text: `${hours}j ${mins}m lagi`, ready: false };
  }
  return { text: `${mins}m lagi`, ready: false };
}

function CrmStepDropdown({
  currentStep,
  layers,
  onSelect,
}: {
  currentStep: number;
  layers: CrmLayer[];
  onSelect: (nextStep: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; openUp: boolean }>({
    top: 0,
    left: 0,
    openUp: false,
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const isCompletedAll = currentStep >= layers.length && layers.length > 0;
  const isInProgress = currentStep > 0 && !isCompletedAll;

  const getStepLabel = (step: number) => {
    if (step <= 0) return "Menunggu Layer #1";
    if (step >= layers.length) return `Layer #${step} Selesai (Tamat)`;
    return `Layer #${step} Selesai (Lanjut #${step + 1})`;
  };

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const handleScroll = () => setOpen(false);
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open]);

  const toggleOpen = () => {
    if (saving) return;
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const estimatedHeight = (layers.length + 1) * 34 + 12;
      const openUp = window.innerHeight - rect.bottom < estimatedHeight && rect.top > estimatedHeight;
      setCoords({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left: rect.left,
        openUp,
      });
    }
    setOpen((v) => !v);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={saving}
        onClick={toggleOpen}
        className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11px] font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60 ${
          isCompletedAll
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            : isInProgress
              ? "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100/80 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300"
        }`}
      >
        <span>{getStepLabel(currentStep)}</span>
        {saving ? (
          <Loader2 className="h-3 w-3 animate-spin opacity-70" />
        ) : (
          <ChevronDown
            className={`h-3.5 w-3.5 opacity-60 transition-transform ${open ? "rotate-180" : ""}`}
          />
        )}
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              transform: coords.openUp ? "translateY(-100%)" : undefined,
            }}
            className="z-50 min-w-[220px] rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg"
          >
            {[0, ...layers.map((_, idx) => idx + 1)].map((stepVal) => {
              const selected = stepVal === currentStep;
              return (
                <button
                  key={stepVal}
                  type="button"
                  onClick={async () => {
                    setOpen(false);
                    if (selected) return;
                    setSaving(true);
                    try {
                      await onSelect(stepVal);
                    } finally {
                      setSaving(false);
                    }
                  }}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                    selected
                      ? "bg-primary/10 font-semibold text-primary"
                      : "text-foreground hover:bg-muted"
                  }`}
                >
                  <span>{getStepLabel(stepVal)}</span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}

export function CrmPage({ onOpenInInbox }: { onOpenInInbox?: (leadId: number) => void }) {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<"dashboard" | "contacts" | "schedule" | "catalog">(
    "dashboard"
  );
  const [drawerLeadId, setDrawerLeadId] = useState<number | null>(null);
  const [metricsRange, setMetricsRange] = useState<MetricsDateRange>("30d");
  const [metricsStartDate, setMetricsStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [metricsEndDate, setMetricsEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [metrics, setMetrics] = useState<CrmMetrics | null>(null);
  const [crmLayerView, setCrmLayerView] = useState<"chart" | "table">("chart");
  const [crmLogFilter, setCrmLogFilter] = useState<"all" | "converted" | "replied" | "sent">("all");

  // Contacts state
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"ready" | "active" | "completed" | "paused" | "all">("all");
  const [sortBy, setSortBy] = useState<
    "latest" | "oldest" | "next_due" | "name_asc" | "step_desc"
  >("latest");
  const [stepFilter, setStepFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | "order" | "import" | "manual">("all");
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "7d" | "30d" | "custom">("all");
  const [crmStartDate, setCrmStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [crmEndDate, setCrmEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [crmPage, setCrmPage] = useState(1);
  const [crmPageSize, setCrmPageSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem("minai_crm_page_size") ?? "25");
    return [15, 25, 50, 100, 5000].includes(saved) ? saved : 25;
  });
  const [syncing, setSyncing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkStep, setBulkStep] = useState("1");
  const [applyingBulkStep, setApplyingBulkStep] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (subTab !== "contacts") return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [subTab]);

  // Schedule state
  const [autoCrmEnabled, setAutoCrmEnabled] = useState(false);
  const [togglingAutoCrm, setTogglingAutoCrm] = useState(false);
  const [crmCooldownSec, setCrmCooldownSec] = useState("12");
  const [autoCrmHoursEnabled, setAutoCrmHoursEnabled] = useState(true);
  const [autoCrmSkipSunday, setAutoCrmSkipSunday] = useState(false);
  const [autoCrmEscalateOnReply, setAutoCrmEscalateOnReply] = useState(true);
  const [autoCrmResumeAi, setAutoCrmResumeAi] = useState(false);
  const [autoCrmRepeatOrderMode, setAutoCrmRepeatOrderMode] = useState<
    "confirm_existing" | "ask_full"
  >("confirm_existing");
  const [autoCrmAiGuideline, setAutoCrmAiGuideline] = useState("");
  const [crmAiFallbackMessage, setCrmAiFallbackMessage] = useState(
    "Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?"
  );
  const [crmMaxDaysAge, setCrmMaxDaysAge] = useState("35");
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState(7);
  const [crmCustomCatalogEnabled, setCrmCustomCatalogEnabled] = useState(false);
  const [crmCustomCatalog, setCrmCustomCatalog] = useState("");
  const [crmStartTime, setCrmStartTime] = useState("08:00");
  const [crmEndTime, setCrmEndTime] = useState("21:00");
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [crmRequireLabel, setCrmRequireLabel] = useState("");
  const [crmApplyLabel, setCrmApplyLabel] = useState("");
  const [crmLayers, setCrmLayers] = useState<CrmLayer[]>(DEFAULT_CRM_LAYERS);
  const [savingRules, setSavingRules] = useState(false);
  const [uploadingLayerId, setUploadingLayerId] = useState<string | null>(null);
  const [previewingLayerId, setPreviewingLayerId] = useState<string | null>(null);
  const [layerPreviews, setLayerPreviews] = useState<Record<string, string>>({});

  const fetchContacts = useCallback(async () => {
    try {
      const res = await api.getCrmContacts({ filter: "all" });
      setContacts(res.contacts);
    } catch {
      // ignore
    }
  }, []);

  const crmTabCounts = useMemo(() => {
    const maxLayers = Math.max(1, crmLayers.length);
    let ready = 0;
    let active = 0;
    let completed = 0;
    let paused = 0;
    for (const c of contacts) {
      const step = c.crm_step ?? 0;
      if (!c.crm_enabled) {
        paused += 1;
      } else if (step >= maxLayers) {
        completed += 1;
      } else {
        const cd = formatCrmCountdown(
          c,
          crmLayers,
          nowMs,
          autoCrmEnabled,
          autoCrmHoursEnabled,
          crmStartTime,
          autoCrmSkipSunday,
          timezoneOffsetHours
        );
        if (cd.ready) {
          ready += 1;
        } else {
          active += 1;
        }
      }
    }
    return { ready, active, completed, paused, all: contacts.length };
  }, [
    contacts,
    crmLayers,
    nowMs,
    autoCrmEnabled,
    autoCrmHoursEnabled,
    crmStartTime,
    autoCrmSkipSunday,
    timezoneOffsetHours,
  ]);

  const filteredContacts = useMemo(() => {
    const maxLayers = Math.max(1, crmLayers.length);
    const q = search.trim().toLowerCase();
    const tzMs = timezoneOffsetHours * 3_600_000;
    const localToday = new Date(nowMs + tzMs).toISOString().slice(0, 10);

    const list = contacts.filter((c) => {
      const step = c.crm_step ?? 0;
      if (filter === "ready") {
        if (!c.crm_enabled || step >= maxLayers) return false;
        const cd = formatCrmCountdown(
          c,
          crmLayers,
          nowMs,
          autoCrmEnabled,
          autoCrmHoursEnabled,
          crmStartTime,
          autoCrmSkipSunday,
          timezoneOffsetHours
        );
        if (!cd.ready) return false;
      }
      if (filter === "active") {
        if (!c.crm_enabled || step >= maxLayers) return false;
        const cd = formatCrmCountdown(
          c,
          crmLayers,
          nowMs,
          autoCrmEnabled,
          autoCrmHoursEnabled,
          crmStartTime,
          autoCrmSkipSunday,
          timezoneOffsetHours
        );
        if (cd.ready) return false;
      }
      if (filter === "completed" && step < maxLayers) return false;
      if (filter === "paused" && c.crm_enabled) return false;

      if (stepFilter !== "all" && step !== Number(stepFilter)) return false;
      if (sourceFilter !== "all" && c.source !== sourceFilter) return false;

      if (dateFilter !== "all" && c.last_order_at) {
        if (dateFilter === "custom") {
          if (!matchesCustomDateRange(c.last_order_at, "custom", crmStartDate, crmEndDate)) {
            return false;
          }
        } else {
          const refMs = new Date(c.last_order_at).getTime();
          if (Number.isFinite(refMs)) {
            if (dateFilter === "today") {
              const localDate = new Date(refMs + tzMs).toISOString().slice(0, 10);
              if (localDate !== localToday) return false;
            } else if (dateFilter === "7d") {
              if (nowMs - refMs > 7 * 86_400_000) return false;
            } else if (dateFilter === "30d") {
              if (nowMs - refMs > 30 * 86_400_000) return false;
            }
          }
        }
      }

      if (q) {
        const hay = `${c.name ?? ""} ${c.phone} ${c.last_message_preview ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === "oldest") {
        return (a.last_order_at || "").localeCompare(b.last_order_at || "");
      }
      if (sortBy === "name_asc") {
        return (a.name || a.phone).localeCompare(b.name || b.phone);
      }
      if (sortBy === "step_desc") {
        return (b.crm_step ?? 0) - (a.crm_step ?? 0);
      }
      if (sortBy === "next_due") {
        const getDue = (c: CrmContact) => {
          const step = c.crm_step ?? 0;
          if (!c.crm_enabled || step >= crmLayers.length) return Number.MAX_SAFE_INTEGER;
          const refIso = c.last_order_at;
          const refMs = refIso ? new Date(refIso.includes("T") ? refIso : `${refIso.replace(" ", "T")}Z`).getTime() : NaN;
          if (!Number.isFinite(refMs)) return Number.MAX_SAFE_INTEGER;
          return refMs + (crmLayers[step]?.delayDays ?? 1) * 86_400_000;
        };
        return getDue(a) - getDue(b);
      }
      return (b.last_order_at || "").localeCompare(a.last_order_at || "");
    });
  }, [
    contacts,
    search,
    filter,
    stepFilter,
    sourceFilter,
    dateFilter,
    crmStartDate,
    crmEndDate,
    sortBy,
    crmLayers,
    nowMs,
    timezoneOffsetHours,
  ]);

  useEffect(() => {
    setCrmPage(1);
  }, [search, filter, stepFilter, sourceFilter, dateFilter, crmStartDate, crmEndDate, sortBy]);

  const crmTotalPages = Math.max(1, Math.ceil(filteredContacts.length / crmPageSize));
  const safeCrmPage = Math.min(crmPage, crmTotalPages);
  const paginatedContacts = useMemo(() => {
    const start = (safeCrmPage - 1) * crmPageSize;
    return filteredContacts.slice(start, start + crmPageSize);
  }, [filteredContacts, safeCrmPage, crmPageSize]);

  const fetchMetrics = useCallback(async () => {
    try {
      const res = await api.getCrmMetrics(
        metricsRange,
        metricsRange === "custom" ? metricsStartDate : undefined,
        metricsRange === "custom" ? metricsEndDate : undefined
      );
      setMetrics(res);
    } catch {
      // ignore
    }
  }, [metricsRange, metricsStartDate, metricsEndDate]);

  useEffect(() => {
    void fetchContacts();
  }, [fetchContacts]);

  useEffect(() => {
    void fetchMetrics();
  }, [fetchMetrics]);

  useEffect(() => {
    const applySettings = (settings: Record<string, string>) => {
      setAutoCrmEnabled(settings.auto_crm_enabled === "true");
      if (settings.auto_crm_cooldown_seconds) {
        setCrmCooldownSec(settings.auto_crm_cooldown_seconds);
      }
      setAutoCrmHoursEnabled(settings.auto_crm_hours_enabled !== "false");
      setAutoCrmSkipSunday(settings.auto_crm_skip_sunday === "true");
      setAutoCrmEscalateOnReply(settings.auto_crm_escalate_on_reply !== "false");
      setAutoCrmResumeAi(settings.auto_crm_resume_ai === "true");
      setAutoCrmRepeatOrderMode(
        settings.auto_crm_repeat_order_mode === "ask_full" ? "ask_full" : "confirm_existing"
      );
      setAutoCrmAiGuideline(settings.auto_crm_ai_guideline ?? "");
      if (settings.crm_ai_fallback_message !== undefined) {
        setCrmAiFallbackMessage(settings.crm_ai_fallback_message);
      }
      if (settings.auto_crm_max_days_age !== undefined) {
        setCrmMaxDaysAge(settings.auto_crm_max_days_age);
      }
      if (settings.timezone_offset_hours !== undefined) {
        const parsedTz = Number(settings.timezone_offset_hours);
        if (Number.isFinite(parsedTz)) setTimezoneOffsetHours(parsedTz);
      }
      setCrmCustomCatalogEnabled(settings.auto_crm_custom_catalog_enabled === "true");
      setCrmCustomCatalog(settings.auto_crm_custom_catalog ?? "");
      if (settings.auto_crm_start_time) {
        setCrmStartTime(settings.auto_crm_start_time);
      }
      if (settings.auto_crm_end_time) {
        setCrmEndTime(settings.auto_crm_end_time);
      }
      setCrmRequireLabel(settings.auto_crm_require_label ?? "");
      setCrmApplyLabel(settings.auto_crm_apply_label_name ?? "");
      if (settings.auto_crm_rules) {
        try {
          const parsed = JSON.parse(settings.auto_crm_rules) as Array<Partial<CrmLayer>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            setCrmLayers(
              parsed.map((item, idx) => ({
                id: String(item.id ?? `crm-${idx + 1}`),
                delayDays: Math.min(365, Math.max(1, Number(item.delayDays ?? 1) || 1)),
                mode: item.mode === "ai" ? "ai" : "manual",
                message: String(item.message ?? ""),
                imageUrl: typeof item.imageUrl === "string" ? item.imageUrl : undefined,
              }))
            );
          }
        } catch {
          // keep defaults
        }
      }
    };

    const syncMeta = () => {
      void api.getSettings().then(({ settings }) => applySettings(settings)).catch(() => {});
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    };

    syncMeta();

    const socket = getSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleContactsRefresh = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchContacts();
        void fetchMetrics();
      }, 200);
    };

    const onLabelsUpdated = ({
      accountId,
      labels,
    }: {
      accountId?: number;
      labels: WaLabel[];
    }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      setWaLabels(labels);
    };
    const onSettingsUpdated = ({
      accountId,
      settings,
    }: {
      accountId?: number;
      settings: Record<string, string>;
    }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      applySettings(settings);
    };
    const onDataCleared = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      setContacts([]);
      setSelectedIds([]);
      scheduleContactsRefresh();
    };
    const onConnect = () => {
      scheduleContactsRefresh();
      syncMeta();
    };

    socket.on("crm:updated", scheduleContactsRefresh);
    socket.on("lead:updated", scheduleContactsRefresh);
    socket.on("order:created", scheduleContactsRefresh);
    socket.on("order:updated", scheduleContactsRefresh);
    socket.on("chat:message", scheduleContactsRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("data:cleared", onDataCleared);
    socket.on("connect", onConnect);

    return () => {
      if (timer) clearTimeout(timer);
      socket.off("crm:updated", scheduleContactsRefresh);
      socket.off("lead:updated", scheduleContactsRefresh);
      socket.off("order:created", scheduleContactsRefresh);
      socket.off("order:updated", scheduleContactsRefresh);
      socket.off("chat:message", scheduleContactsRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("data:cleared", onDataCleared);
      socket.off("connect", onConnect);
    };
  }, [fetchContacts, fetchMetrics]);

  const handleSyncOrders = async () => {
    setSyncing(true);
    try {
      const res = await api.syncCrmFromOrders();
      await fetchContacts();
      toast({
        type: "success",
        title: "Sinkronisasi pesanan selesai",
        description:
          res.synced > 0
            ? `${res.synced} pelanggan dari Pesanan Masuk ditambahkan ke CRM.`
            : "Semua pelanggan dari Pesanan Masuk sudah ada di CRM.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal sinkronisasi",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const cleanLayers = crmLayers
        .map((l) => ({
          id: l.id,
          delayDays: Math.min(365, Math.max(1, Number(l.delayDays) || 1)),
          mode: l.mode,
          message: l.message.trim(),
          ...(l.imageUrl?.trim() ? { imageUrl: l.imageUrl.trim() } : {}),
        }))
        .filter((l) => l.mode === "ai" || l.message.length > 0 || Boolean(l.imageUrl))
        .sort((a, b) => a.delayDays - b.delayDays);

      await api.updateSettings({
        auto_crm_enabled: String(autoCrmEnabled),
        auto_crm_cooldown_seconds: String(
          Math.min(120, Math.max(5, Number(crmCooldownSec) || 12))
        ),
        auto_crm_hours_enabled: String(autoCrmHoursEnabled),
        auto_crm_skip_sunday: String(autoCrmSkipSunday),
        auto_crm_escalate_on_reply: String(autoCrmEscalateOnReply),
        auto_crm_resume_ai: String(autoCrmResumeAi),
        auto_crm_repeat_order_mode: autoCrmRepeatOrderMode,
        auto_crm_ai_guideline: autoCrmAiGuideline,
        crm_ai_fallback_message:
          crmAiFallbackMessage.trim() ||
          "Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?",
        auto_crm_max_days_age: String(
          crmMaxDaysAge.trim() === "0" ? 0 : Math.max(1, Math.round(Number(crmMaxDaysAge) || 35))
        ),
        auto_crm_start_time: crmStartTime || "08:00",
        auto_crm_end_time: crmEndTime || "21:00",
        auto_crm_require_label: crmRequireLabel,
        auto_crm_apply_label_name: crmApplyLabel,
        auto_crm_rules: JSON.stringify(cleanLayers),
      });
      setCrmLayers(cleanLayers);
      toast({
        type: "success",
        title: "Pengaturan CRM disimpan",
        description: "Jadwal & pesan CRM 1–30 hari langsung aktif.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingRules(false);
    }
  };

  const handleToggleAutoCrm = async (next: boolean) => {
    const prev = autoCrmEnabled;
    setAutoCrmEnabled(next);
    setTogglingAutoCrm(true);
    try {
      await api.updateSettings({ auto_crm_enabled: String(next) });
      toast({
        type: "success",
        title: next ? "CRM Otomatis diaktifkan" : "CRM Otomatis dinonaktifkan",
      });
    } catch (err) {
      setAutoCrmEnabled(prev);
      toast({
        type: "error",
        title: "Gagal mengubah status CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setTogglingAutoCrm(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "dashboard", label: "Dashboard CRM" },
            { value: "contacts", label: "Daftar Pelanggan CRM" },
            { value: "schedule", label: "Jadwal & Pesan (1–30 Hari)" },
            {
              value: "catalog",
              label: crmCustomCatalogEnabled ? "Katalog Khusus CRM (Aktif)" : "Katalog Khusus CRM",
            },
          ]}
        />

        <div className="flex items-center gap-2.5 rounded-full border border-border bg-card px-3 py-1.5 shadow-xs">
          <Badge variant={autoCrmEnabled ? "default" : "secondary"}>
            {autoCrmEnabled ? "CRM Otomatis: AKTIF" : "CRM Otomatis: NONAKTIF"}
          </Badge>
          <Switch
            checked={autoCrmEnabled}
            disabled={togglingAutoCrm}
            onCheckedChange={(v) => void handleToggleAutoCrm(v)}
          />
        </div>
      </div>

      {subTab === "dashboard" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Metrik &amp; Performa CRM</h3>
              <p className="text-xs text-muted-foreground">
                Pantau jumlah pesan CRM terkirim, balasan pelanggan, dan konversi repeat order per layer.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedControl
                value={metricsRange}
                onChange={setMetricsRange}
                options={[
                  { value: "today", label: "Hari Ini" },
                  { value: "7d", label: "7 Hari" },
                  { value: "30d", label: "30 Hari" },
                  { value: "all", label: "Semua" },
                  { value: "custom", label: "Custom" },
                ]}
              />
              {metricsRange === "custom" && (
                <DateRangeInlineInputs
                  startDate={metricsStartDate}
                  endDate={metricsEndDate}
                  onChangeStart={setMetricsStartDate}
                  onChangeEnd={setMetricsEndDate}
                />
              )}
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card
              onClick={() => {
                setFilter(crmTabCounts.ready > 0 ? "ready" : "active");
                setSubTab("contacts");
              }}
              className="group cursor-pointer transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
            >
              <CardContent className="pt-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Pelanggan CRM Aktif</span>
                  <div className="rounded-lg bg-primary/10 p-1.5 text-primary transition-transform group-hover:scale-105">
                    <Users className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-2xl font-bold tabular-nums">{metrics?.activeContacts ?? 0}</p>
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                    {(metrics?.totalContacts ?? 0) > 0
                      ? Math.round(((metrics?.activeContacts ?? 0) / (metrics?.totalContacts ?? 1)) * 100)
                      : 0}
                    % ({crmTabCounts.ready} siap)
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="transition-all hover:border-sky-500/30 hover:shadow-sm">
              <CardContent className="pt-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Terkirim / Pelanggan</span>
                  <div className="rounded-lg bg-sky-500/10 p-1.5 text-sky-600 dark:text-sky-400">
                    <Send className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-2xl font-bold tabular-nums">
                    {metrics?.sentCount ?? 0}{" "}
                    <span className="text-sm font-medium text-muted-foreground">
                      / {metrics?.customersTargeted ?? 0} org
                    </span>
                  </p>
                  <span className="rounded-full bg-sky-500/10 px-2 py-0.5 text-[10px] font-semibold text-sky-700 tabular-nums dark:text-sky-300">
                    {metrics?.avgReplyMinutes !== null && metrics?.avgReplyMinutes !== undefined
                      ? metrics.avgReplyMinutes >= 60
                        ? `~${(metrics.avgReplyMinutes / 60).toFixed(1)} jam`
                        : `~${metrics.avgReplyMinutes} mnt`
                      : "—"}
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="transition-all hover:border-amber-500/30 hover:shadow-sm">
              <CardContent className="pt-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Dibalas (Pesan / Orang)</span>
                  <div className="rounded-lg bg-amber-500/10 p-1.5 text-amber-600 dark:text-amber-400">
                    <MessageSquare className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-2xl font-bold tabular-nums">
                    {metrics?.replyRate ?? 0}%{" "}
                    <span className="text-sm font-medium text-muted-foreground">
                      / {metrics?.customerResponseRate ?? 0}%
                    </span>
                  </p>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {metrics?.repliedCount ?? 0} psn &bull; {metrics?.customersReplied ?? 0} org
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="transition-all hover:border-emerald-500/30 hover:shadow-sm">
              <CardContent className="pt-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Repeat Order (Pesan / Orang)</span>
                  <div className="rounded-lg bg-emerald-500/10 p-1.5 text-emerald-600 dark:text-emerald-400">
                    <ShoppingBag className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                    {metrics?.conversionRate ?? 0}%{" "}
                    <span className="text-sm font-medium text-muted-foreground">
                      / {metrics?.customerConversionRate ?? 0}%
                    </span>
                  </p>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    {metrics?.convertedCount ?? 0} psn &bull; {metrics?.customersConverted ?? 0} org
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <DonutStatusChartCard
              title="Sebaran Status Pelanggan CRM"
              subtitle="Klik segmen atau diagram untuk langsung membuka daftar kontaknya"
              onSelectSegment={(id) => {
                setFilter(id as "ready" | "active" | "paused" | "completed");
                setSubTab("contacts");
              }}
              segments={[
                { id: "ready", label: "Siap Kirim", count: crmTabCounts.ready, hex: "#10b981", dotClass: "bg-emerald-500" },
                { id: "active", label: "Terjadwal", count: crmTabCounts.active, hex: "#0ea5e9", dotClass: "bg-sky-500" },
                { id: "paused", label: "Dijeda", count: crmTabCounts.paused, hex: "#f43f5e", dotClass: "bg-rose-500" },
                { id: "completed", label: "Selesai", count: crmTabCounts.completed, hex: "#94a3b8", dotClass: "bg-slate-400" },
              ]}
            />

            <ConversionFunnelCard
              title="Funnel Efektivitas CRM"
              orderLabel="Repeat Order"
              messageSummary={{
                sent: metrics?.sentCount ?? 0,
                replied: metrics?.repliedCount ?? 0,
                replyRate: metrics?.replyRate ?? 0,
                converted: metrics?.convertedCount ?? 0,
                conversionRate: metrics?.conversionRate ?? 0,
              }}
              customerSummary={{
                sent: metrics?.customersTargeted ?? 0,
                replied: metrics?.customersReplied ?? 0,
                replyRate: metrics?.customerResponseRate ?? 0,
                converted: metrics?.customersConverted ?? 0,
                conversionRate: metrics?.customerConversionRate ?? 0,
              }}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4 w-4 text-primary" />
                  <div>
                    <h3 className="text-sm font-semibold">Grafik Performa Per Layer CRM</h3>
                    <p className="text-[11px] text-muted-foreground">
                      Klik layer untuk melihat daftar kontaknya
                    </p>
                  </div>
                </div>
                <SegmentedControl
                  value={crmLayerView}
                  onChange={setCrmLayerView}
                  options={[
                    { value: "chart", label: "Grafik" },
                    { value: "table", label: "Tabel" },
                  ]}
                />
              </div>
              {!metrics || metrics.byLayer.length === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  Belum ada riwayat pengiriman CRM pada rentang waktu ini.
                </p>
              ) : crmLayerView === "chart" ? (
                <LayerGroupedBarChart
                  rows={metrics.byLayer}
                  orderLabel="Repeat Order"
                  onSelectLayer={(layer) => {
                    setStepFilter(String(layer));
                    setFilter("all");
                    setSubTab("contacts");
                  }}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <th className="px-4 py-2.5">Layer</th>
                        <th className="px-4 py-2.5 text-right">Terkirim</th>
                        <th className="px-4 py-2.5 text-right">Dibalas</th>
                        <th className="px-4 py-2.5 text-right">Repeat Order</th>
                        <th className="px-4 py-2.5 text-right">Konversi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 text-xs">
                      {metrics.byLayer.map((row) => {
                        const replyPct =
                          row.sentCount > 0 ? Math.round((row.repliedCount / row.sentCount) * 100) : 0;
                        const conv =
                          row.sentCount > 0
                            ? Math.round((row.convertedCount / row.sentCount) * 100)
                            : 0;
                        return (
                          <tr
                            key={row.layer}
                            onClick={() => {
                              setStepFilter(String(row.layer));
                              setFilter("all");
                              setSubTab("contacts");
                            }}
                            className="cursor-pointer transition hover:bg-muted/30"
                          >
                            <td className="px-4 py-2.5 font-medium">Layer #{row.layer}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">{row.sentCount}</td>
                            <td className="px-4 py-2.5 text-right tabular-nums">
                              {row.repliedCount}{" "}
                              <span className="text-muted-foreground">({replyPct}%)</span>
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                              {row.convertedCount}
                            </td>
                            <td className="px-4 py-2.5 text-right font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                              {conv}%
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <Card>
              <CardHeader className="space-y-2.5">
                <CardTitle className="text-sm">Riwayat Pengiriman CRM Terbaru</CardTitle>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { id: "all", label: "Semua" },
                      { id: "converted", label: "Repeat Order" },
                      { id: "replied", label: "Dibalas" },
                      { id: "sent", label: "Terkirim" },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setCrmLogFilter(tab.id)}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition-colors ${
                        crmLogFilter === tab.id
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </CardHeader>
              <CardContent className="max-h-72 overflow-y-auto">
                {(() => {
                  const logs = (metrics?.recentLogs ?? []).filter((log) => {
                    if (crmLogFilter === "converted") return Boolean(log.converted_order_id);
                    if (crmLogFilter === "replied") return Boolean(log.replied_at) && !log.converted_order_id;
                    if (crmLogFilter === "sent") return !log.replied_at && !log.converted_order_id;
                    return true;
                  });
                  if (logs.length === 0) {
                    return (
                      <p className="py-6 text-center text-xs text-muted-foreground">
                        {metrics?.recentLogs.length
                          ? "Tidak ada log pengiriman pada filter ini."
                          : "Belum ada pengiriman CRM tercatat."}
                      </p>
                    );
                  }
                  return (
                    <div className="divide-y text-xs">
                      {logs.map((log) => (
                        <div key={log.id} className="flex items-center justify-between gap-2 py-2">
                          <div className="min-w-0">
                            <p className="truncate font-medium">
                              {log.customer_name}{" "}
                              <span className="font-mono text-[11px] text-muted-foreground">
                                ({log.phone})
                              </span>
                            </p>
                            <p className="text-[11px] text-muted-foreground">
                              Layer #{log.layer} &bull;{" "}
                              {new Date(`${log.sent_at}Z`).toLocaleString("id-ID", {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                              })}
                            </p>
                          </div>
                          <Badge
                            variant={
                              log.converted_order_id
                                ? "default"
                                : log.replied_at
                                  ? "secondary"
                                  : "outline"
                            }
                            className={
                              log.converted_order_id
                                ? "bg-emerald-600 text-white"
                                : log.replied_at
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : ""
                            }
                          >
                            {log.converted_order_id
                              ? "Repeat Order"
                              : log.replied_at
                                ? "Dibalas"
                                : "Terkirim"}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  );
                })()}
              </CardContent>
            </Card>
          </div>
        </div>
      ) : subTab === "contacts" ? (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-xs">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 sm:flex-none">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari nama, nomor, atau pesan..."
                    className="w-full rounded-xl border border-input bg-muted/40 py-2 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none sm:w-64"
                  />
                </div>

                <div className="flex flex-wrap rounded-xl border border-border bg-muted/60 p-1 text-xs font-medium">
                  {(
                    [
                      {
                        id: "ready",
                        label: "Siap Kirim",
                        desc: "Kontak CRM yang sudah jatuh tempo hari ini dan siap dikirim.",
                      },
                      {
                        id: "active",
                        label: "Terjadwal",
                        desc: "Kontak CRM aktif yang sedang menunggu jadwal layer berikutnya.",
                      },
                      {
                        id: "paused",
                        label: "Dijeda",
                        desc: "Kontak yang dijeda/dinonaktifkan dari pengiriman CRM otomatis.",
                      },
                      {
                        id: "completed",
                        label: "Selesai",
                        desc: "Kontak CRM yang sudah menyelesaikan seluruh layer (1–30 hari).",
                      },
                      {
                        id: "all",
                        label: "Semua",
                        desc: "Seluruh daftar pelanggan yang terdaftar di CRM.",
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      title={tab.desc}
                      onClick={() => setFilter(tab.id)}
                      className={`group relative rounded-lg px-2.5 py-1 transition ${
                        filter === tab.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab.label}{" "}
                      <span className="ml-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {crmTabCounts[tab.id]}
                      </span>
                      <span className="pointer-events-none invisible absolute bottom-full left-1/2 z-40 mb-2 w-max max-w-[230px] -translate-x-1/2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-center text-[11px] font-normal leading-snug text-card-foreground opacity-0 shadow-md transition-opacity group-hover:visible group-hover:opacity-100">
                        {tab.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={syncing}
                  onClick={() => void handleSyncOrders()}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                  Sinkron Pesanan &amp; Label
                </button>
              </div>
            </div>

            {/* Sort & Secondary Filters */}
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs">
              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <ArrowUpDown className="h-3.5 w-3.5" />
                <span className="font-medium">Urut:</span>
                <CustomSelect
                  value={sortBy}
                  onChange={(val) =>
                    setSortBy(
                      val as
                        | "latest"
                        | "oldest"
                        | "next_due"
                        | "name_asc"
                        | "step_desc"
                    )
                  }
                  className="bg-muted/40"
                  options={[
                    { value: "latest", label: "Order Terakhir (Terbaru)" },
                    { value: "oldest", label: "Order Terakhir (Terlama)" },
                    { value: "next_due", label: "Jadwal CRM Terdekat" },
                    { value: "name_asc", label: "Nama A–Z" },
                    { value: "step_desc", label: "Layer Tertinggi" },
                  ]}
                />
              </div>

              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Filter className="h-3.5 w-3.5" />
                <CustomSelect
                  value={stepFilter}
                  onChange={setStepFilter}
                  className="bg-muted/40"
                  options={[
                    { value: "all", label: "Semua Layer" },
                    ...Array.from({ length: Math.max(1, crmLayers.length) + 1 }, (_, i) => ({
                      value: String(i),
                      label: `Layer ${i}${i === 0 ? " (Belum mulai)" : ""}`,
                    })),
                  ]}
                />
              </div>

              <CustomSelect
                value={sourceFilter}
                onChange={(val) =>
                  setSourceFilter(val as "all" | "order" | "import" | "manual")
                }
                className="bg-muted/40"
                options={[
                  { value: "all", label: "Semua Sumber" },
                  { value: "order", label: "Sumber: Order" },
                  { value: "import", label: "Sumber: Import" },
                  { value: "manual", label: "Sumber: Manual" },
                ]}
              />

              <CustomSelect
                value={dateFilter}
                onChange={(val) =>
                  setDateFilter(val as "all" | "today" | "7d" | "30d" | "custom")
                }
                className="bg-muted/40"
                options={[
                  { value: "all", label: "Semua Waktu" },
                  { value: "today", label: "Hari Ini" },
                  { value: "7d", label: "7 Hari Terakhir" },
                  { value: "30d", label: "30 Hari Terakhir" },
                  { value: "custom", label: "Tanggal Custom" },
                ]}
              />

              {dateFilter === "custom" && (
                <DateRangeInlineInputs
                  startDate={crmStartDate}
                  endDate={crmEndDate}
                  onChangeStart={setCrmStartDate}
                  onChangeEnd={setCrmEndDate}
                />
              )}

              {(search ||
                filter !== "all" ||
                stepFilter !== "all" ||
                sourceFilter !== "all" ||
                dateFilter !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setFilter("all");
                    setStepFilter("all");
                    setSourceFilter("all");
                    setDateFilter("all");
                  }}
                  className="rounded-lg px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                >
                  Reset Filter
                </button>
              )}
            </div>
          </div>

          {selectedIds.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-2.5">
              <span className="text-xs font-semibold text-primary">
                {selectedIds.length} pelanggan dipilih
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <CustomSelect
                  value={bulkStep}
                  onChange={setBulkStep}
                  options={[
                    { value: "0", label: "Menunggu Layer #1 (Belum mulai)" },
                    ...crmLayers.map((layer, idx) => ({
                      value: String(idx + 1),
                      label:
                        idx + 1 >= crmLayers.length
                          ? `Layer #${idx + 1} Selesai (Tamat Semua)`
                          : `Layer #${idx + 1} Selesai (Lanjut #${idx + 2})`,
                    })),
                  ]}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={applyingBulkStep}
                  onClick={async () => {
                    setApplyingBulkStep(true);
                    try {
                      const stepNum = Number(bulkStep) || 0;
                      const res = await api.bulkUpdateCrmStep(selectedIds, stepNum);
                      setSelectedIds([]);
                      void fetchContacts();
                      toast({
                        type: "success",
                        title: "Tahap CRM diperbarui",
                        description: `${res.updated} kontak diatur ke ${
                          stepNum === 0 ? "Menunggu Layer #1" : `Layer #${stepNum} Selesai`
                        }.`,
                      });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal mengatur tahap CRM",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setApplyingBulkStep(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  {applyingBulkStep ? "Menerapkan..." : "Terapkan Tahap"}
                </Button>
              </div>
            </div>
          )}

          {/* Data Table / List */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
            {filteredContacts.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                  <Users className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-foreground">
                  Tidak ada kontak CRM yang sesuai
                </h3>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                  Klik &ldquo;Sinkron Pesanan &amp; Label&rdquo; atau ubah filter di atas.
                </p>
              </div>
            ) : (
              <>
                <div className="hidden overflow-x-auto md:block">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <th className="w-10 px-4 py-3 align-middle">
                          <input
                            type="checkbox"
                            checked={
                              filteredContacts.length > 0 &&
                              filteredContacts.every((c) => selectedIds.includes(c.id))
                            }
                            onChange={() => {
                              if (
                                filteredContacts.length > 0 &&
                                filteredContacts.every((c) => selectedIds.includes(c.id))
                              ) {
                                setSelectedIds([]);
                              } else {
                                setSelectedIds(filteredContacts.map((c) => c.id));
                              }
                            }}
                            aria-label="Pilih semua kontak CRM"
                            className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                          />
                        </th>
                        <th className="px-4 py-3">Kontak</th>
                        <th className="px-4 py-3">Pesan Terakhir</th>
                        <th className="px-4 py-3">Order Terakhir</th>
                        <th className="px-4 py-3">Tahap &amp; Jadwal CRM</th>
                        <th className="px-4 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 text-sm">
                      {paginatedContacts.map((c) => {
                        const isChecked = selectedIds.includes(c.id);
                        const displayName = c.name || "Tanpa Nama";
                        const currentStep = Math.min(c.crm_step ?? 0, crmLayers.length);
                        const cd = formatCrmCountdown(
                          c,
                          crmLayers,
                          nowMs,
                          autoCrmEnabled,
                          autoCrmHoursEnabled,
                          crmStartTime,
                          autoCrmSkipSunday,
                          timezoneOffsetHours
                        );
                        return (
                          <tr
                            key={c.id}
                            className={`transition hover:bg-muted/30 ${
                              isChecked ? "bg-primary/5" : ""
                            }`}
                          >
                            <td className="px-4 py-3 align-middle">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() =>
                                  setSelectedIds((prev) =>
                                    prev.includes(c.id)
                                      ? prev.filter((id) => id !== c.id)
                                      : [...prev, c.id]
                                  )
                                }
                                aria-label={`Pilih ${displayName}`}
                                className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                              />
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <div className="flex items-center gap-2.5">
                                <LeadAvatar name={displayName} avatarUrl={c.avatar_url} size="sm" />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="max-w-44 truncate font-semibold text-foreground">
                                      {displayName}
                                    </span>
                                    <span className="rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                      {c.source === "order"
                                        ? "Order"
                                        : c.source === "import"
                                          ? "Import"
                                          : "Manual"}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-muted-foreground">
                                    +{c.phone}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="max-w-72 px-4 py-3 align-middle">
                              <div className="truncate text-xs text-foreground/85">
                                {c.last_message_preview ? (
                                  <>
                                    <span className="font-semibold text-muted-foreground">
                                      {c.last_sender === "customer"
                                        ? "Pelanggan"
                                        : c.last_sender === "bot"
                                          ? "Bot/CRM"
                                          : "Admin"}
                                      :{" "}
                                    </span>
                                    {c.last_message_preview}
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">Belum ada pesan</span>
                                )}
                              </div>
                              {c.last_message_at && (
                                <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                                  {new Date(
                                    c.last_message_at.includes("T")
                                      ? c.last_message_at
                                      : `${c.last_message_at}Z`
                                  ).toLocaleString("id-ID", {
                                    day: "2-digit",
                                    month: "short",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 align-middle text-xs text-muted-foreground">
                              {formatDateShort(c.last_order_at)}
                            </td>
                            <td className="px-4 py-3 align-middle whitespace-nowrap">
                              <div className="inline-flex flex-col items-start gap-1">
                                <CrmStepDropdown
                                  currentStep={currentStep}
                                  layers={crmLayers}
                                  onSelect={async (nextStep) => {
                                    try {
                                      const res = await api.updateCrmContact(c.id, {
                                        crm_step: nextStep,
                                      });
                                      setContacts((prev) =>
                                        prev.map((item) => (item.id === c.id ? res.contact : item))
                                      );
                                      toast({
                                        type: "success",
                                        title: "Tahap CRM diperbarui",
                                      });
                                    } catch (err) {
                                      toast({
                                        type: "error",
                                        title: "Gagal mengubah tahap CRM",
                                        description:
                                          err instanceof Error ? err.message : undefined,
                                      });
                                    }
                                  }}
                                />
                                <div
                                  className={`flex items-center gap-1 pl-1 text-[11px] ${
                                    cd.ready
                                      ? "font-medium text-emerald-600 dark:text-emerald-400"
                                      : "text-muted-foreground"
                                  }`}
                                >
                                  <Clock className="h-3 w-3 shrink-0 opacity-75" />
                                  <span>{cd.text}</span>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                {c.lead_id ? (
                                  <button
                                    type="button"
                                    title="Lihat riwayat chat"
                                    onClick={() => setDrawerLeadId(c.lead_id)}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                                  >
                                    <MessageSquare className="h-3.5 w-3.5" />
                                    Chat
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  title={c.crm_enabled ? "Jeda CRM untuk kontak ini" : "Lanjutkan CRM untuk kontak ini"}
                                  onClick={async () => {
                                    const res = await api.updateCrmContact(c.id, {
                                      crm_enabled: !c.crm_enabled,
                                    });
                                    setContacts((prev) =>
                                      prev.map((item) => (item.id === c.id ? res.contact : item))
                                    );
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                                >
                                  {c.crm_enabled ? (
                                    <>
                                      <Pause className="h-3.5 w-3.5 text-amber-600" />
                                      Jeda
                                    </>
                                  ) : (
                                    <>
                                      <Play className="h-3.5 w-3.5 text-emerald-600" />
                                      Lanjut
                                    </>
                                  )}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Card List */}
                <div className="divide-y divide-border/60 md:hidden">
                  {paginatedContacts.map((c) => {
                    const displayName = c.name || "Tanpa Nama";
                    const cd = formatCrmCountdown(
                      c,
                      crmLayers,
                      nowMs,
                      autoCrmEnabled,
                      autoCrmHoursEnabled,
                      crmStartTime,
                      autoCrmSkipSunday,
                      timezoneOffsetHours
                    );
                    return (
                      <div key={c.id} className="space-y-2.5 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <LeadAvatar name={displayName} avatarUrl={c.avatar_url} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-foreground">
                                {displayName}
                              </p>
                              <p className="font-mono text-[11px] text-muted-foreground">
                                +{c.phone}
                              </p>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await api.updateCrmContact(c.id, {
                                crm_enabled: !c.crm_enabled,
                              });
                              setContacts((prev) =>
                                prev.map((item) => (item.id === c.id ? res.contact : item))
                              );
                            }}
                            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border px-2 text-xs font-medium"
                          >
                            {c.crm_enabled ? (
                              <>
                                <Pause className="h-3 w-3 text-amber-600" /> Jeda
                              </>
                            ) : (
                              <>
                                <Play className="h-3 w-3 text-emerald-600" /> Lanjut
                              </>
                            )}
                          </button>
                        </div>
                        <div className="flex items-center justify-between text-xs text-muted-foreground">
                          <span>Layer #{Math.min(c.crm_step ?? 0, crmLayers.length)}</span>
                          <span>{cd.text}</span>
                        </div>
                        {c.last_message_preview && (
                          <p className="truncate text-xs text-muted-foreground">
                            {c.last_message_preview}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {filteredContacts.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Halaman {safeCrmPage} dari {crmTotalPages} &bull; Total {filteredContacts.length} data
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <span>Tampilkan:</span>
                  <CustomSelect
                    value={String(crmPageSize)}
                    onChange={(val) => {
                      const next = Number(val) || 25;
                      setCrmPageSize(next);
                      setCrmPage(1);
                      localStorage.setItem("minai_crm_page_size", String(next));
                    }}
                    className="h-7 px-2"
                    options={[
                      { value: "15", label: "15" },
                      { value: "25", label: "25" },
                      { value: "50", label: "50" },
                      { value: "100", label: "100" },
                      { value: "5000", label: "Semua" },
                    ]}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={safeCrmPage <= 1}
                  onClick={() => setCrmPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Sebelumnya
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={safeCrmPage >= crmTotalPages}
                  onClick={() => setCrmPage((p) => Math.min(crmTotalPages, p + 1))}
                >
                  Berikutnya
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : subTab === "schedule" ? (
        <form onSubmit={handleSaveRules} className="max-w-3xl space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>CRM Repeat Order Terjadwal (1–30 Hari)</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Kirim pesan berkala otomatis ke pelanggan yang sudah pernah order atau diimpor ke CRM.
                  </p>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Jeda Aman Antar Pesan CRM (detik)</label>
                  <Input
                    type="number"
                    min={5}
                    max={120}
                    value={crmCooldownSec}
                    onChange={(e) => setCrmCooldownSec(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Rekomendasi: 10–20 detik. Tetap mendahulukan balasan chat aktif CS.
                  </p>
                </div>

                <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium">Jam Kirim CRM (Jam Akun)</p>
                      <p className="text-[11px] text-muted-foreground">
                        Batasi pengiriman pesan CRM otomatis agar hanya berjalan di jam aktif zona waktu akun.
                      </p>
                    </div>
                    <Switch
                      checked={autoCrmHoursEnabled}
                      onCheckedChange={setAutoCrmHoursEnabled}
                    />
                  </div>
                  {autoCrmHoursEnabled && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium">Mulai</label>
                        <Time24Input
                          value={crmStartTime}
                          onChange={setCrmStartTime}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium">Selesai</label>
                        <Time24Input
                          value={crmEndTime}
                          onChange={setCrmEndTime}
                        />
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Lewati Hari Minggu (Skip Minggu)</p>
                    <p className="text-[11px] text-muted-foreground">
                      Jika aktif, jadwal CRM di hari Minggu otomatis digeser ke antrean hari Senin.
                    </p>
                  </div>
                  <Switch
                    checked={autoCrmSkipSunday}
                    onCheckedChange={setAutoCrmSkipSunday}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Tandai &ldquo;CRM Butuh Admin&rdquo; Saat Dibalas</p>
                    <p className="text-[11px] text-muted-foreground">
                      Jika pelanggan CRM membalas saat AI dijeda, status otomatis berubah menjadi CRM Butuh Admin sampai admin membalas.
                    </p>
                  </div>
                  <Switch
                    checked={autoCrmEscalateOnReply}
                    onCheckedChange={setAutoCrmEscalateOnReply}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
                  <label className="text-xs font-medium">Pesan Fallback Jika AI CRM Error</label>
                  <Input
                    value={crmAiFallbackMessage}
                    onChange={(e) => setCrmAiFallbackMessage(e.target.value)}
                    placeholder="Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Dipakai jika layer CRM mode AI gagal menghasilkan pesan. Gunakan <code>{"{nama}"}</code> untuk nama customer.
                  </p>
                </div>

                <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
                  <label className="text-xs font-medium">Batas Umur Order CRM (hari)</label>
                  <Input
                    type="number"
                    min={0}
                    max={3650}
                    value={crmMaxDaysAge}
                    onChange={(e) => setCrmMaxDaysAge(e.target.value)}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Kontak lebih lama dari batas ini tidak dikirim otomatis (<code>0</code> = tanpa batas, default 35 hari).
                  </p>
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-primary/25 bg-primary/5 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold">Aktifkan AI Otomatis Setelah Layer #n Terkirim</p>
                    <p className="text-[11px] text-muted-foreground">
                      Setiap layer CRM terkirim, AI otomatis dinyalakan lagi untuk menangani balasan non-komplain. Jika ada komplain/minta admin, chat otomatis masuk ke status CRM Butuh Admin.
                    </p>
                  </div>
                  <Switch
                    checked={autoCrmResumeAi}
                    onCheckedChange={setAutoCrmResumeAi}
                  />
                </div>

                {autoCrmResumeAi && (
                  <div className="grid gap-3 border-t border-primary/15 pt-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Mode Repeat Order AI CRM
                      </label>
                      <CustomSelect
                        value={autoCrmRepeatOrderMode}
                        onChange={(val) =>
                          setAutoCrmRepeatOrderMode(val as "confirm_existing" | "ask_full")
                        }
                        className="w-full"
                        options={[
                          {
                            value: "confirm_existing",
                            label: "Konfirmasi Ulang Data Terakhir (Cepat)",
                          },
                          {
                            value: "ask_full",
                            label: "Tanya Data Lengkap dari Awal",
                          },
                        ]}
                      />
                    </div>
                    <div className="space-y-1 sm:col-span-2">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Panduan Tambahan AI CRM (Opsional)
                      </label>
                      <Textarea
                        rows={2}
                        value={autoCrmAiGuideline}
                        onChange={(e) => setAutoCrmAiGuideline(e.target.value)}
                        placeholder="Contoh: Tawarkan bonus/promo khusus pelanggan repeat order, pastikan konfirmasi alamat lama sebelum simpan order..."
                        className="text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-3 rounded-lg border border-border bg-secondary/15 p-3.5">
                <div>
                  <p className="text-xs font-semibold">Auto-Labeling &amp; Trigger Label WA (CRM)</p>
                  <p className="text-[11px] text-muted-foreground">
                    Atur syarat label pemicu CRM dan label otomatis saat CRM terkirim (pengaturan label order ada di Pengaturan &rarr; Auto-Labeling).
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      1. Syarat Label Mulai CRM (Order)
                    </label>
                    <CustomSelect
                      value={crmRequireLabel}
                      onChange={setCrmRequireLabel}
                      className="w-full"
                      options={[
                        { value: "", label: "Semua order (tanpa syarat label)" },
                        ...waLabels.map((lb) => ({
                          value: lb.name,
                          label: `Wajib label: ${lb.name}`,
                        })),
                      ]}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      2. Label Saat CRM Layer #1 Terkirim
                    </label>
                    <CustomSelect
                      value={crmApplyLabel}
                      onChange={setCrmApplyLabel}
                      className="w-full"
                      options={[
                        { value: "", label: "Tidak otomatis" },
                        ...waLabels.map((lb) => ({
                          value: lb.name,
                          label: lb.name,
                        })),
                      ]}
                    />
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border pt-3">
                <span className="text-xs font-medium text-muted-foreground">
                  Total {crmLayers.length} layer CRM (urut otomatis berdasarkan hari)
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setCrmLayers((prev) => [
                      ...prev,
                      {
                        id: `crm-${Date.now().toString(36)}`,
                        delayDays: Math.min(365, (prev[prev.length - 1]?.delayDays ?? 0) + 5),
                        mode: "manual",
                        message:
                          "Halo Kak {nama} 😊 Stok produk kami lagi ready hari ini, mau repeat order lagi Kak?",
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Tambah Layer CRM
                </Button>
              </div>

              <div className="space-y-3">
                {crmLayers.map((layer, idx) => (
                  <div
                    key={layer.id}
                    className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold">
                        Layer #{idx + 1} — Hari ke-{layer.delayDays}
                      </span>
                      {crmLayers.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCrmLayers((prev) => prev.filter((item) => item.id !== layer.id))
                          }
                          className="inline-flex items-center gap-1 text-xs text-destructive hover:underline"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Hapus
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-end gap-4">
                      <div className="w-36 space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Kirim di Hari ke- (1–365)
                        </label>
                        <Input
                          type="number"
                          min={1}
                          max={365}
                          value={layer.delayDays}
                          onChange={(e) => {
                            const val = Math.min(365, Math.max(1, Number(e.target.value) || 1));
                            setCrmLayers((prev) =>
                              prev.map((item) =>
                                item.id === layer.id ? { ...item, delayDays: val } : item
                              )
                            );
                          }}
                          className="h-8 text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Mode Pesan
                        </label>
                        <div>
                          <SegmentedControl
                            value={layer.mode}
                            onChange={(val) =>
                              setCrmLayers((prev) =>
                                prev.map((item) =>
                                  item.id === layer.id ? { ...item, mode: val } : item
                                )
                              )
                            }
                            options={[
                              { value: "manual", label: "Manual (Template)" },
                              { value: "ai", label: "AI (Sesuai Konteks)" },
                            ]}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        {layer.mode === "ai" ? (
                          "Arahan / Fokus Pesan AI (opsional)"
                        ) : (
                          <>
                            Pesan Custom (gunakan <code>{"{nama}"}</code> untuk nama pelanggan)
                          </>
                        )}
                      </label>
                      <Textarea
                        value={layer.message}
                        onChange={(e) =>
                          setCrmLayers((prev) =>
                            prev.map((item) =>
                              item.id === layer.id ? { ...item, message: e.target.value } : item
                            )
                          )
                        }
                        className="min-h-[68px] text-xs"
                        placeholder={
                          layer.mode === "ai"
                            ? "Contoh: Sapa hangat dan tanyakan apakah ingin repeat order minggu ini..."
                            : "Halo Kak {nama}, ..."
                        }
                      />
                      {layer.mode === "ai" && (
                        <div className="space-y-1.5 pt-1">
                          <div className="flex items-center justify-between gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={previewingLayerId === layer.id}
                              onClick={async () => {
                                setPreviewingLayerId(layer.id);
                                try {
                                  const res = await api.previewCrmAi({
                                    dayNumber: layer.delayDays,
                                    guideline: layer.message,
                                  });
                                  setLayerPreviews((prev) => ({
                                    ...prev,
                                    [layer.id]: res.text,
                                  }));
                                  toast({
                                    type: "success",
                                    title: `Preview AI dibuat (${res.contactName})`,
                                  });
                                } catch (err) {
                                  toast({
                                    type: "error",
                                    title: "Gagal membuat preview AI CRM",
                                    description:
                                      err instanceof Error ? err.message : undefined,
                                  });
                                } finally {
                                  setPreviewingLayerId(null);
                                }
                              }}
                              className="h-7 px-2.5 text-[11px]"
                            >
                              {previewingLayerId === layer.id ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3 text-primary" />
                              )}
                              Uji Preview AI
                            </Button>
                            {layerPreviews[layer.id] && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLayerPreviews((prev) => {
                                    const next = { ...prev };
                                    delete next[layer.id];
                                    return next;
                                  })
                                }
                                className="text-[11px] text-muted-foreground hover:text-foreground"
                              >
                                Tutup Preview
                              </button>
                            )}
                          </div>
                          {layerPreviews[layer.id] && (
                            <div className="rounded-md border border-primary/20 bg-primary/5 p-2.5 text-xs whitespace-pre-wrap text-foreground">
                              {layerPreviews[layer.id]}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Gambar Opsional (dikirim bersama pesan sebagai caption)
                      </label>
                      {layer.imageUrl ? (
                        <div className="flex items-center gap-3 rounded-md border border-border bg-background p-2">
                          <img
                            src={layer.imageUrl}
                            alt={`Gambar Layer #${idx + 1}`}
                            className="h-14 w-14 rounded object-cover"
                          />
                          <div className="flex flex-wrap items-center gap-2">
                            <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-secondary/40 px-2.5 text-[11px] font-medium hover:bg-secondary">
                              {uploadingLayerId === layer.id ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ImagePlus className="h-3.5 w-3.5" />
                              )}
                              <span>Ganti Gambar</span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={async (e) => {
                                  const file = e.target.files?.[0];
                                  e.target.value = "";
                                  if (!file) return;
                                  setUploadingLayerId(layer.id);
                                  try {
                                    const res = await api.uploadKnowledgeImage(file);
                                    setCrmLayers((prev) =>
                                      prev.map((item) =>
                                        item.id === layer.id
                                          ? { ...item, imageUrl: res.imageUrl }
                                          : item
                                      )
                                    );
                                    toast({ type: "success", title: "Gambar layer diunggah" });
                                  } catch (err) {
                                    toast({
                                      type: "error",
                                      title: "Gagal mengunggah gambar",
                                      description: err instanceof Error ? err.message : undefined,
                                    });
                                  } finally {
                                    setUploadingLayerId(null);
                                  }
                                }}
                              />
                            </label>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                              onClick={() =>
                                setCrmLayers((prev) =>
                                  prev.map((item) =>
                                    item.id === layer.id ? { ...item, imageUrl: undefined } : item
                                  )
                                )
                              }
                            >
                              <X className="h-3.5 w-3.5" />
                              Hapus Gambar
                            </Button>
                          </div>
                        </div>
                      ) : (
                        <div>
                          <label className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border border-dashed border-input bg-background px-2.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-secondary/40 hover:text-foreground">
                            {uploadingLayerId === layer.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5" />
                            )}
                            <span>
                              {uploadingLayerId === layer.id
                                ? "Mengunggah..."
                                : "Tambah Gambar ke Layer ini"}
                            </span>
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (!file) return;
                                setUploadingLayerId(layer.id);
                                try {
                                  const res = await api.uploadKnowledgeImage(file);
                                  setCrmLayers((prev) =>
                                    prev.map((item) =>
                                      item.id === layer.id
                                        ? { ...item, imageUrl: res.imageUrl }
                                        : item
                                    )
                                  );
                                  toast({ type: "success", title: "Gambar layer diunggah" });
                                } catch (err) {
                                  toast({
                                    type: "error",
                                    title: "Gagal mengunggah gambar",
                                    description: err instanceof Error ? err.message : undefined,
                                  });
                                } finally {
                                  setUploadingLayerId(null);
                                }
                              }}
                            />
                          </label>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Button type="submit" disabled={savingRules}>
            <Save className="h-4 w-4" />
            {savingRules ? "Menyimpan..." : "Simpan Pengaturan CRM"}
          </Button>
        </form>
      ) : (
        <CrmCatalogPanel
          enabled={crmCustomCatalogEnabled}
          onChangeEnabled={setCrmCustomCatalogEnabled}
          catalogMarkdown={crmCustomCatalog}
          onChangeCatalogMarkdown={setCrmCustomCatalog}
        />
      )}

      <ChatQuickDrawer
        leadId={drawerLeadId}
        onClose={() => setDrawerLeadId(null)}
        onOpenInInbox={onOpenInInbox}
      />
    </div>
  );
}
