import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  BarChart3,
  Bot,
  Check,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  FileText,
  Filter,
  ImagePlus,
  LayoutList,
  Loader2,
  MessageSquare,
  Pause,
  Play,
  Plus,
  RotateCcw,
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
import { FollowUpDashboardTab } from "@/components/followup/FollowUpDashboardTab";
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
import { NumericInput } from "@/components/ui/numeric-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TablePaginationBar } from "@/components/ui/pagination-bar";
import { Time24Input } from "@/components/ui/time-24-input";
import { WaLabelPills } from "@/components/ui/wa-label-pills";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { createThrottledRefresh } from "@/lib/throttledRefresh";
import { readSavedPageSize, useIsDesktopMd } from "@/hooks/useViewport";

function FollowUpStepDropdown({
  currentStep,
  layers,
  onSelect,
}: {
  currentStep: number;
  layers: FollowUpLayer[];
  onSelect: (nextStep: number) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  useBackHandler(open, () => setOpen(false));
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
    if (saving || layers.length === 0) return;
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const estimatedHeight = (layers.length + 1) * 34 + 12;
      const openUp = window.innerHeight - rect.bottom < estimatedHeight && rect.top > estimatedHeight;
      setCoords({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - 236)),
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
        disabled={saving || layers.length === 0}
        onClick={toggleOpen}
        title="Ubah tahap layer Follow-Up secara manual"
        className={`inline-flex h-7 max-w-full cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60 sm:gap-1.5 sm:px-3 ${
          isCompletedAll
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            : isInProgress
              ? "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100/80 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300"
        }`}
      >
        <span className="truncate">{getStepLabel(currentStep)}</span>
        {saving ? (
          <Loader2 className="h-3 w-3 shrink-0 animate-spin opacity-70" />
        ) : (
          <ChevronDown
            className={`h-3.5 w-3.5 shrink-0 opacity-60 transition-transform ${open ? "rotate-180" : ""}`}
          />
        )}
      </button>

      {open &&
        createPortal(
          <>
            {/* Mobile Bottom Sheet */}
            <div
              className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
              onClick={() => setOpen(false)}
            >
              <div
                role="dialog"
                aria-modal="true"
                aria-label="Pilih Tahap Follow-Up"
                onClick={(e) => e.stopPropagation()}
                className="animate-sheet-up flex max-h-[75dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
              >
                <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
                <div className="flex items-center justify-between border-b border-border px-4 py-3">
                  <h4 className="text-sm font-semibold">Ubah Tahap Follow-Up</h4>
                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                    aria-label="Tutup pilihan tahap"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="space-y-1 overflow-y-auto p-3">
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
                        className={`flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${
                          selected
                            ? "border-primary bg-primary/10 font-semibold text-primary"
                            : "border-transparent text-foreground hover:bg-muted"
                        }`}
                      >
                        <span>{getStepLabel(stepVal)}</span>
                        {selected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Desktop Popover */}
            <div
              ref={menuRef}
              style={{
                position: "fixed",
                top: coords.top,
                left: coords.left,
                transform: coords.openUp ? "translateY(-100%)" : undefined,
              }}
              className="z-50 hidden min-w-[220px] rounded-xl border border-border bg-card p-1 text-card-foreground shadow-lg sm:block"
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
            </div>
          </>,
          document.body
        )}
    </>
  );
}
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import {
  DEFAULT_FOLLOWUP_LAYERS,
  formatDurationMinutes,
  getNextDueMs,
  getNextScheduleInfo,
  parseFollowUpLayersRaw,
  serializeFollowUpLayersRaw,
  type FollowUpLayer,
} from "@/components/followup/followUpUtils";
import type { FollowUpMetrics, MetricsDateRange, WaLabel } from "@/types";
import { copyTextToClipboard } from "@/utils/clipboard";
import { formatLayerSentAt, formatShortDateTime, LEAD_STATUS_LABELS } from "@/utils/labels";

export const FollowUpPage = memo(function FollowUpPage({
  isActive = true,
  onOpenInInbox,
}: {
  isActive?: boolean;
  onOpenInInbox?: (leadId: number) => void;
}) {
  const isDesktopMd = useIsDesktopMd();
  const isActiveRef = useRef(isActive);
  const dirtyRef = useRef(false);
  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<"dashboard" | "queue" | "layers" | "config">("dashboard");
  const subTabRef = useRef(subTab);
  subTabRef.current = subTab;
  const [drawerLeadId, setDrawerLeadId] = useState<number | null>(null);
  const [metricsRange, setMetricsRange] = useState<MetricsDateRange>("today");
  const [metricsStartDate, setMetricsStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [metricsEndDate, setMetricsEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [metrics, setMetrics] = useState<FollowUpMetrics | null>(null);
  const [layerView, setLayerView] = useState<"chart" | "table">("chart");

  const [queueSearch, setQueueSearch] = useState("");
  const deferredQueueSearch = useDeferredValue(queueSearch);
  const [queueFilter, setQueueFilter] = useState<
    "pending" | "ready" | "active" | "labeled" | "paused" | "ai_paused" | "completed" | "all"
  >("all");
  const [queueSort, setQueueSort] = useState<
    "next_due" | "latest" | "oldest" | "step_desc" | "name_asc"
  >("latest");
  const [queueLayerFilter, setQueueLayerFilter] = useState<string>("all");
  const [queueLabelFilter, setQueueLabelFilter] = useState<string>("all");
  const [queueTimeFilter, setQueueTimeFilter] = useState<
    "all" | "today" | "7d" | "30d" | "custom"
  >("all");
  const [queueStartDate, setQueueStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [queueEndDate, setQueueEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [queuePage, setQueuePage] = useState(1);
  const [queuePageSize, setQueuePageSize] = useState<number>(() =>
    readSavedPageSize("minai_followup_page_size", 25)
  );
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkStep, setBulkStep] = useState("0");
  const [applyingBulkStep, setApplyingBulkStep] = useState(false);
  const [mobileQueueFilterOpen, setMobileQueueFilterOpen] = useState(false);
  const [mobileBulkStepOpen, setMobileBulkStepOpen] = useState(false);
  useBackHandler(mobileQueueFilterOpen, () => setMobileQueueFilterOpen(false));
  useBackHandler(mobileBulkStepOpen, () => {
    if (!applyingBulkStep) setMobileBulkStepOpen(false);
  });
  const [resettingLeadId, setResettingLeadId] = useState<number | null>(null);
  const [nowTickMs, setNowTickMs] = useState(() => Date.now());

  const [autoFollowUpEnabled, setAutoFollowUpEnabled] = useState(false);
  const [togglingFollowUp, setTogglingFollowUp] = useState(false);
  const [followUpCooldownSec, setFollowUpCooldownSec] = useState("8");
  const [autoFollowUpHoursEnabled, setAutoFollowUpHoursEnabled] = useState(true);
  const [followUpStartTime, setFollowUpStartTime] = useState("08:00");
  const [followUpEndTime, setFollowUpEndTime] = useState("21:00");
  const [skipLabeledLeads, setSkipLabeledLeads] = useState(false);
  const [resetOnCustomerReply, setResetOnCustomerReply] = useState(true);
  const [allowWhenPaused, setAllowWhenPaused] = useState(false);
  const [sendAfterAdminReply, setSendAfterAdminReply] = useState(false);
  const [pendingHoldSeconds, setPendingHoldSeconds] = useState("10");
  const [aiFallbackMessage, setAiFallbackMessage] = useState(
    "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?"
  );
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState(7);
  const [followUpLayers, setFollowUpLayers] = useState<FollowUpLayer[]>(DEFAULT_FOLLOWUP_LAYERS);
  const [layersRawMode, setLayersRawMode] = useState(false);
  const [layersRawDraft, setLayersRawDraft] = useState("");
  const layersRawModeRef = useRef(false);
  layersRawModeRef.current = layersRawMode;
  const [uploadingLayerId, setUploadingLayerId] = useState<string | null>(null);
  const [previewingLayerId, setPreviewingLayerId] = useState<string | null>(null);
  const [layerPreviews, setLayerPreviews] = useState<Record<string, string>>({});
  const [savingRules, setSavingRules] = useState(false);

  const rawFetchMetrics = useCallback(async () => {
    try {
      const res = await api.getFollowUpMetrics(
        metricsRange,
        metricsRange === "custom" ? metricsStartDate : undefined,
        metricsRange === "custom" ? metricsEndDate : undefined
      );
      setMetrics(res);
    } catch {
      // ignore
    }
  }, [metricsRange, metricsStartDate, metricsEndDate]);

  const rawFetchMetricsRef = useRef(rawFetchMetrics);
  rawFetchMetricsRef.current = rawFetchMetrics;

  const metricsThrottle = useMemo(
    () =>
      createThrottledRefresh(
        () => rawFetchMetricsRef.current(),
        { debounceMs: 900, minIntervalMs: 4_500 }
      ),
    []
  );

  useEffect(() => {
    return () => metricsThrottle.dispose();
  }, [metricsThrottle]);

  const fetchMetrics = useCallback(() => metricsThrottle.runImmediate(), [metricsThrottle]);

  useEffect(() => {
    void fetchMetrics();
    void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
  }, [fetchMetrics, metricsRange, metricsStartDate, metricsEndDate]);

  useAppRefresh(
    "followup",
    () => {
      void fetchMetrics();
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    },
    isActive
  );

  useEffect(() => {
    if (!isActive || subTab !== "queue") return;
    setNowTickMs(Date.now());
    const timer = setInterval(() => setNowTickMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [isActive, subTab]);

  const waLabelSyncReady = metrics?.waLabelSyncReady !== false;

  useEffect(() => {
    if (!isActive || !skipLabeledLeads || waLabelSyncReady) return;
    const t = setTimeout(() => {
      void fetchMetrics();
    }, 8_000);
    return () => clearTimeout(t);
  }, [isActive, skipLabeledLeads, waLabelSyncReady, fetchMetrics]);

  const queueEntries = useMemo(() => {
    const list = metrics?.queue ?? [];
    return list.map((item) => {
      const sched = getNextScheduleInfo(
        item,
        followUpLayers,
        nowTickMs,
        skipLabeledLeads,
        waLabelSyncReady,
        allowWhenPaused,
        sendAfterAdminReply
      );
      const msgMs = item.last_message_at ? Date.parse(`${item.last_message_at}Z`) : NaN;
      return { item, sched, msgMs };
    });
  }, [
    metrics?.queue,
    followUpLayers,
    nowTickMs,
    skipLabeledLeads,
    waLabelSyncReady,
    allowWhenPaused,
    sendAfterAdminReply,
  ]);

  const queueTabCounts = useMemo(() => {
    const maxLayers = Math.max(1, followUpLayers.length);
    let pending = 0;
    let ready = 0;
    let active = 0;
    let labeled = 0;
    let paused = 0;
    let ai_paused = 0;
    let completed = 0;
    for (const { item, sched } of queueEntries) {
      const isFuBlockedByPause = Boolean(item.followup_paused) || (Boolean(item.is_paused) && !allowWhenPaused);
      if (!isFuBlockedByPause && item.followup_step < maxLayers) {
        if (sched.tone === "pending") {
          pending += 1;
        } else if (sched.tone === "ready") {
          ready += 1;
        } else if (sched.tone === "waiting") {
          active += 1;
        }
      }
      if ((item.labels?.length ?? 0) > 0) labeled += 1;
      if (item.followup_paused) paused += 1;
      if (item.is_paused) ai_paused += 1;
      if (item.followup_step >= maxLayers) completed += 1;
    }
    return { pending, ready, active, labeled, paused, ai_paused, completed, all: queueEntries.length };
  }, [queueEntries, followUpLayers.length, allowWhenPaused]);

  const filteredQueue = useMemo(() => {
    const maxLayers = Math.max(1, followUpLayers.length);
    const q = deferredQueueSearch.trim().toLowerCase();
    const nowMs = nowTickMs;
    const tzMs = timezoneOffsetHours * 3_600_000;
    const localToday = new Date(nowMs + tzMs).toISOString().slice(0, 10);

    const filtered = queueEntries.filter(({ item, sched, msgMs }) => {
      const isFuBlockedByPause = Boolean(item.followup_paused) || (Boolean(item.is_paused) && !allowWhenPaused);
      if (queueFilter === "pending") {
        if (isFuBlockedByPause || item.followup_step >= maxLayers || sched.tone !== "pending") return false;
      }
      if (queueFilter === "ready") {
        if (isFuBlockedByPause || item.followup_step >= maxLayers || sched.tone !== "ready") return false;
      }
      if (queueFilter === "active") {
        if (isFuBlockedByPause || item.followup_step >= maxLayers || sched.tone !== "waiting") return false;
      }
      if (queueFilter === "labeled" && (item.labels?.length ?? 0) === 0) return false;
      if (queueFilter === "paused" && !item.followup_paused) return false;
      if (queueFilter === "ai_paused" && !item.is_paused) return false;
      if (queueFilter === "completed" && item.followup_step < maxLayers) return false;

      if (queueLayerFilter !== "all") {
        const targetStep = Number(queueLayerFilter);
        if (item.followup_step !== targetStep) return false;
      }

      if (queueLabelFilter === "none") {
        if ((item.labels?.length ?? 0) > 0) return false;
      } else if (queueLabelFilter !== "all") {
        if (!(item.labels ?? []).some((lbl) => String(lbl.id) === queueLabelFilter)) return false;
      }

      if (queueTimeFilter !== "all" && item.last_message_at) {
        if (queueTimeFilter === "custom") {
          if (!matchesCustomDateRange(item.last_message_at, "custom", queueStartDate, queueEndDate)) {
            return false;
          }
        } else if (Number.isFinite(msgMs)) {
          if (queueTimeFilter === "today") {
            const msgLocalDate = new Date(msgMs + tzMs).toISOString().slice(0, 10);
            if (msgLocalDate !== localToday) return false;
          } else if (queueTimeFilter === "7d") {
            if (nowMs - msgMs > 7 * 86_400_000) return false;
          } else if (queueTimeFilter === "30d") {
            if (nowMs - msgMs > 30 * 86_400_000) return false;
          }
        }
      }

      if (q) {
        const hay = `${item.customer_name} ${item.phone} ${item.last_message_preview ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (queueSort === "next_due") {
        return (
          getNextDueMs(a.item, followUpLayers, allowWhenPaused) -
          getNextDueMs(b.item, followUpLayers, allowWhenPaused)
        );
      }
      if (queueSort === "oldest") {
        return (a.item.last_message_at || "").localeCompare(b.item.last_message_at || "");
      }
      if (queueSort === "step_desc") {
        return b.item.followup_step - a.item.followup_step;
      }
      if (queueSort === "name_asc") {
        return a.item.customer_name.localeCompare(b.item.customer_name);
      }
      return (b.item.last_message_at || "").localeCompare(a.item.last_message_at || "");
    });
  }, [
    queueEntries,
    deferredQueueSearch,
    queueFilter,
    queueSort,
    queueLayerFilter,
    queueLabelFilter,
    queueTimeFilter,
    queueStartDate,
    queueEndDate,
    followUpLayers,
    nowTickMs,
    allowWhenPaused,
    timezoneOffsetHours,
  ]);

  useEffect(() => {
    setQueuePage(1);
  }, [
    deferredQueueSearch,
    queueFilter,
    queueSort,
    queueLayerFilter,
    queueLabelFilter,
    queueTimeFilter,
    queueStartDate,
    queueEndDate,
  ]);

  const queueTotalPages = Math.max(1, Math.ceil(filteredQueue.length / queuePageSize));
  const safeQueuePage = Math.min(queuePage, queueTotalPages);
  const paginatedQueueEntries = useMemo(() => {
    const start = (safeQueuePage - 1) * queuePageSize;
    return filteredQueue.slice(start, start + queuePageSize);
  }, [filteredQueue, safeQueuePage, queuePageSize]);

  const paginatedQueue = useMemo(
    () => paginatedQueueEntries.map((entry) => entry.item),
    [paginatedQueueEntries]
  );

  useEffect(() => {
    if (isActive && (subTab === "dashboard" || subTab === "queue") && dirtyRef.current) {
      dirtyRef.current = false;
      void fetchMetrics();
    }
  }, [isActive, subTab, fetchMetrics]);

  useEffect(() => {
    const applySettings = (settings: Record<string, string>) => {
      setAutoFollowUpEnabled(settings.auto_followup_enabled === "true");
      if (settings.followup_cooldown_seconds) {
        setFollowUpCooldownSec(settings.followup_cooldown_seconds);
      }
      setAutoFollowUpHoursEnabled(settings.auto_followup_hours_enabled !== "false");
      if (settings.auto_followup_start_time) {
        setFollowUpStartTime(settings.auto_followup_start_time);
      }
      if (settings.auto_followup_end_time) {
        setFollowUpEndTime(settings.auto_followup_end_time);
      }
      setSkipLabeledLeads(settings.followup_skip_labeled_leads === "true");
      setResetOnCustomerReply(settings.followup_reset_on_customer_reply !== "false");
      setAllowWhenPaused(settings.followup_allow_when_paused === "true");
      setSendAfterAdminReply(settings.followup_send_after_admin_reply === "true");
      if (settings.followup_pending_hold_seconds !== undefined) {
        setPendingHoldSeconds(settings.followup_pending_hold_seconds);
      }
      if (settings.followup_ai_fallback_message !== undefined) {
        setAiFallbackMessage(settings.followup_ai_fallback_message);
      }
      if (settings.timezone_offset_hours !== undefined) {
        const parsedTz = Number(settings.timezone_offset_hours);
        if (Number.isFinite(parsedTz)) setTimezoneOffsetHours(parsedTz);
      }
      if (settings.auto_followup_rules && !layersRawModeRef.current) {
        try {
          const parsed = JSON.parse(settings.auto_followup_rules) as Array<Partial<FollowUpLayer>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            const mappedLayers: FollowUpLayer[] = parsed.map((item, idx) => ({
              id: String(item.id ?? `layer-${idx + 1}`),
              delayMinutes: Math.min(
                43200,
                Math.max(1, Number(item.delayMinutes ?? 30) || 30)
              ),
              mode: item.mode === "ai" ? "ai" : "manual",
              message: String(item.message ?? ""),
              ...(typeof item.imageUrl === "string" && item.imageUrl.trim()
                ? { imageUrl: item.imageUrl.trim() }
                : {}),
            }));
            setFollowUpLayers(mappedLayers);
          }
        } catch {
          // keep defaults
        }
      }
    };

    const loadSettings = () => {
      void api.getSettings().then(({ settings }) => applySettings(settings)).catch(() => {});
    };

    loadSettings();

    const socket = getSocket();
    const scheduleRefresh = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (!isActiveRef.current || (subTabRef.current !== "dashboard" && subTabRef.current !== "queue")) {
        dirtyRef.current = true;
        return;
      }
      metricsThrottle.trigger();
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
    const onLabelsUpdated = ({
      accountId,
      labels,
    }: {
      accountId?: number;
      labels: WaLabel[];
    }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      setWaLabels(labels);
      scheduleRefresh();
    };
    const onConnect = () => {
      scheduleRefresh();
      loadSettings();
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    };

    socket.on("lead:updated", scheduleRefresh);
    socket.on("followup:updated", scheduleRefresh);
    socket.on("lead:deleted", scheduleRefresh);
    socket.on("order:created", scheduleRefresh);
    socket.on("order:updated", scheduleRefresh);
    socket.on("chat:message", scheduleRefresh);
    socket.on("data:cleared", scheduleRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("connect", onConnect);

    return () => {
      metricsThrottle.cancel();
      socket.off("lead:updated", scheduleRefresh);
      socket.off("followup:updated", scheduleRefresh);
      socket.off("lead:deleted", scheduleRefresh);
      socket.off("order:created", scheduleRefresh);
      socket.off("order:updated", scheduleRefresh);
      socket.off("chat:message", scheduleRefresh);
      socket.off("data:cleared", scheduleRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("connect", onConnect);
    };
  }, [metricsThrottle]);

  const handleToggleFollowUp = async (next: boolean) => {
    const prev = autoFollowUpEnabled;
    setAutoFollowUpEnabled(next);
    setTogglingFollowUp(true);
    try {
      await api.updateSettings({ auto_followup_enabled: String(next) });
      toast({
        type: "success",
        title: next ? "Auto Follow-Up diaktifkan" : "Auto Follow-Up dinonaktifkan",
      });
    } catch (err) {
      setAutoFollowUpEnabled(prev);
      toast({
        type: "error",
        title: "Gagal mengubah status Follow-Up",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setTogglingFollowUp(false);
    }
  };

  const handleToggleLayersRawMode = () => {
    if (!layersRawMode) {
      setLayersRawDraft(serializeFollowUpLayersRaw(followUpLayers));
      setLayersRawMode(true);
      return;
    }
    try {
      const parsed = parseFollowUpLayersRaw(layersRawDraft);
      setFollowUpLayers(parsed);
      setLayersRawMode(false);
    } catch (err) {
      toast({
        type: "error",
        title: "Teks mentah belum valid",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const sourceLayers = layersRawMode
        ? parseFollowUpLayersRaw(layersRawDraft)
        : followUpLayers;
      const cleanLayers = sourceLayers
        .map((l) => ({
          id: l.id,
          delayMinutes: Math.min(43200, Math.max(1, Number(l.delayMinutes) || 1)),
          mode: l.mode,
          message: l.message.trim(),
          ...(l.imageUrl?.trim() ? { imageUrl: l.imageUrl.trim() } : {}),
        }))
        .filter((l) => l.mode === "ai" || l.message.length > 0 || Boolean(l.imageUrl));

      if (cleanLayers.length === 0) {
        throw new Error("Minimal harus ada 1 layer Follow-Up yang valid.");
      }

      await api.updateSettings({
        auto_followup_enabled: String(autoFollowUpEnabled),
        followup_cooldown_seconds: String(
          Math.min(120, Math.max(2, Number(followUpCooldownSec) || 8))
        ),
        auto_followup_hours_enabled: String(autoFollowUpHoursEnabled),
        auto_followup_start_time: followUpStartTime || "08:00",
        auto_followup_end_time: followUpEndTime || "21:00",
        followup_skip_labeled_leads: String(skipLabeledLeads),
        followup_reset_on_customer_reply: String(resetOnCustomerReply),
        followup_allow_when_paused: String(allowWhenPaused),
        followup_send_after_admin_reply: String(sendAfterAdminReply),
        followup_pending_hold_seconds: String(
          Math.min(300, Math.max(0, Math.round(Number(pendingHoldSeconds) || 0)))
        ),
        followup_ai_fallback_message:
          aiFallbackMessage.trim() ||
          "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
        auto_followup_rules: JSON.stringify(cleanLayers),
      });
      setFollowUpLayers(cleanLayers);
      if (layersRawMode) {
        setLayersRawDraft(serializeFollowUpLayersRaw(cleanLayers));
      }
      toast({
        type: "success",
        title: "Pengaturan Follow-Up disimpan",
        description: "Jadwal follow-up chat langsung aktif.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan Follow-Up",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingRules(false);
    }
  };

  const activeQueueFilterCount =
    (queueSort !== "latest" ? 1 : 0) +
    (queueLayerFilter !== "all" ? 1 : 0) +
    (queueLabelFilter !== "all" ? 1 : 0) +
    (queueTimeFilter !== "all" ? 1 : 0);

  const resetQueueFilters = () => {
    setQueueSearch("");
    setQueueFilter("all");
    setQueueSort("latest");
    setQueueLayerFilter("all");
    setQueueLabelFilter("all");
    setQueueTimeFilter("all");
  };

  const allPaginatedSelected =
    paginatedQueue.length > 0 && paginatedQueue.every((item) => selectedIds.includes(item.id));

  const toggleSelectAllQueuePage = () => {
    if (allPaginatedSelected) {
      setSelectedIds((prev) => prev.filter((id) => !paginatedQueue.some((item) => item.id === id)));
    } else {
      setSelectedIds((prev) => [...new Set([...prev, ...paginatedQueue.map((item) => item.id)])]);
    }
  };

  return (
    <div className="min-w-0 space-y-3.5 sm:space-y-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="grid w-full grid-cols-4 gap-1 rounded-xl border border-border bg-muted p-1 sm:inline-flex sm:w-auto sm:rounded-lg">
          {(
            [
              { value: "dashboard", label: "Dashboard Follow-Up", mobileLabel: "Ringkasan" },
              { value: "queue", label: "Antrean", mobileLabel: "Antrean" },
              { value: "layers", label: "Layer & Pesan", mobileLabel: "Layer" },
              { value: "config", label: "Konfigurasi", mobileLabel: "Konfigurasi" },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => setSubTab(tab.value)}
                className={`min-w-0 truncate rounded-lg px-1.5 py-1.5 text-center text-[11px] font-medium transition-all sm:rounded-md sm:px-3 sm:text-xs ${
                  active
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                <span className="sm:hidden">{tab.mobileLabel}</span>
                <span className="hidden sm:inline">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2.5 rounded-2xl border border-border bg-card px-3.5 py-2 shadow-xs sm:w-auto sm:justify-start sm:rounded-full sm:px-3 sm:py-1.5">
          <Badge variant={autoFollowUpEnabled ? "default" : "secondary"}>
            {autoFollowUpEnabled ? "Follow-Up: AKTIF" : "Follow-Up: NONAKTIF"}
          </Badge>
          <Switch
            checked={autoFollowUpEnabled}
            disabled={togglingFollowUp}
            onCheckedChange={(v) => void handleToggleFollowUp(v)}
            compactOnMobile
          />
        </div>
      </div>

      {subTab === "dashboard" ? (
        <FollowUpDashboardTab
          metrics={metrics}
          metricsRange={metricsRange}
          setMetricsRange={setMetricsRange}
          metricsStartDate={metricsStartDate}
          setMetricsStartDate={setMetricsStartDate}
          metricsEndDate={metricsEndDate}
          setMetricsEndDate={setMetricsEndDate}
          queueTabCounts={queueTabCounts}
          layerView={layerView}
          setLayerView={setLayerView}
          setQueueFilter={setQueueFilter}
          setQueueLayerFilter={setQueueLayerFilter}
          setSubTab={setSubTab}
        />
      ) : subTab === "queue" ? (
        <div className="min-w-0 space-y-3.5 sm:space-y-4">
          {/* Toolbar */}
          <div className="min-w-0 space-y-2.5 rounded-2xl border border-border bg-card p-3 shadow-xs sm:space-y-3 sm:p-4">
            <div className="flex flex-col gap-2.5 sm:gap-3">
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1 sm:max-w-xs">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={queueSearch}
                    onChange={(e) => setQueueSearch(e.target.value)}
                    placeholder="Cari nama, nomor, atau pesan..."
                    className="h-9 w-full rounded-xl border border-input bg-muted/40 py-1.5 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none sm:h-auto sm:py-2"
                  />
                </div>
                <Button
                  type="button"
                  variant={activeQueueFilterCount > 0 ? "secondary" : "outline"}
                  size="sm"
                  onClick={() => setMobileQueueFilterOpen(true)}
                  className={`h-9 shrink-0 gap-1.5 px-2.5 text-xs sm:hidden ${
                    activeQueueFilterCount > 0 ? "border-primary/50 bg-primary/10 text-primary" : ""
                  }`}
                >
                  <Filter className="h-3.5 w-3.5" />
                  <span>Filter</span>
                  {activeQueueFilterCount > 0 && (
                    <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground tabular-nums">
                      {activeQueueFilterCount}
                    </span>
                  )}
                </Button>
              </div>

              {/* Mobile Quick Status Chips */}
              <div className="flex flex-wrap gap-1.5 sm:hidden">
                {(
                  [
                    { id: "all", label: "Semua" },
                    { id: "ready", label: "Siap Kirim" },
                    { id: "active", label: "Terjadwal" },
                    { id: "paused", label: "FU Dijeda" },
                    { id: "completed", label: "Selesai" },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setQueueFilter(tab.id)}
                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-95 ${
                      queueFilter === tab.id
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "border border-border/80 bg-muted/40 text-muted-foreground"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono text-[10px] opacity-80 tabular-nums">
                      {queueTabCounts[tab.id]}
                    </span>
                  </button>
                ))}
              </div>

              <div className="hidden flex-wrap items-center gap-2 sm:flex">

                <div className="flex flex-wrap rounded-xl border border-border bg-muted/60 p-1 text-xs font-medium">
                  {(
                    [
                      {
                        id: "ready",
                        label: "Siap Kirim",
                        desc: "Chat aktif yang jeda waktunya sudah lewat dan siap dikirim follow-up.",
                      },
                      {
                        id: "active",
                        label: "Terjadwal",
                        desc: "Chat aktif yang sedang menunggu hitung mundur jadwal atau balasan.",
                      },
                      {
                        id: "pending",
                        label: "Sinkron Label",
                        desc: "Ditahan sementara saat WA baru terhubung & masih sinkronisasi label.",
                      },
                      {
                        id: "labeled",
                        label: "Berlabel",
                        desc: "Chat yang sudah memiliki label WhatsApp.",
                      },
                      {
                        id: "paused",
                        label: "FU Dijeda",
                        desc: "Chat yang dijeda khusus dari Follow-Up (AI tetap berjalan normal).",
                      },
                      {
                        id: "ai_paused",
                        label: "AI Dijeda",
                        desc: "Chat yang AI-nya sedang dijeda (Mode Admin).",
                      },
                      {
                        id: "completed",
                        label: "Selesai",
                        desc: "Chat yang sudah menyelesaikan semua layer Follow-Up.",
                      },
                      {
                        id: "all",
                        label: "Semua",
                        desc: "Seluruh kontak chat yang masuk dalam daftar Follow-Up.",
                      },
                    ] as const
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      title={tab.desc}
                      onClick={() => setQueueFilter(tab.id)}
                      className={`group relative rounded-lg px-2.5 py-1 transition ${
                        queueFilter === tab.id
                          ? "bg-background text-foreground shadow-xs"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {tab.label}{" "}
                      <span className="ml-0.5 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {queueTabCounts[tab.id]}
                      </span>
                      <span className="pointer-events-none invisible absolute bottom-full left-1/2 z-40 mb-2 w-max max-w-[230px] -translate-x-1/2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-center text-[11px] font-normal leading-snug text-card-foreground opacity-0 shadow-md transition-opacity group-hover:visible group-hover:opacity-100">
                        {tab.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Sort & Secondary Filters (Desktop) */}
            <div className="hidden flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs sm:flex">
              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <ArrowUpDown className="h-3.5 w-3.5" />
                <span className="font-medium">Urut:</span>
                <CustomSelect
                  value={queueSort}
                  onChange={(val) =>
                    setQueueSort(
                      val as
                        | "next_due"
                        | "latest"
                        | "oldest"
                        | "step_desc"
                        | "name_asc"
                    )
                  }
                  className="bg-muted/40"
                  options={[
                    { value: "latest", label: "Chat Terbaru" },
                    { value: "oldest", label: "Chat Terlama" },
                    { value: "next_due", label: "Jadwal Follow-Up Terdekat" },
                    { value: "name_asc", label: "Nama A–Z" },
                    { value: "step_desc", label: "Layer Tertinggi" },
                  ]}
                />
              </div>

              <div className="inline-flex items-center gap-1.5 text-muted-foreground">
                <Filter className="h-3.5 w-3.5" />
                <CustomSelect
                  value={queueLayerFilter}
                  onChange={setQueueLayerFilter}
                  className="bg-muted/40"
                  options={[
                    { value: "all", label: "Semua Layer" },
                    ...Array.from({ length: Math.max(1, followUpLayers.length) + 1 }, (_, i) => ({
                      value: String(i),
                      label: `Layer ${i}${i === 0 ? " (Belum kirim)" : ""}`,
                    })),
                  ]}
                />
              </div>

              <CustomSelect
                value={queueLabelFilter}
                onChange={setQueueLabelFilter}
                className="bg-muted/40"
                options={[
                  { value: "all", label: "Semua Label WA" },
                  { value: "none", label: "Tanpa Label" },
                  ...waLabels.map((lbl) => ({
                    value: String(lbl.id),
                    label: `Label: ${lbl.name}`,
                  })),
                ]}
              />

              <CustomSelect
                value={queueTimeFilter}
                onChange={(val) =>
                  setQueueTimeFilter(val as "all" | "today" | "7d" | "30d" | "custom")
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

              {queueTimeFilter === "custom" && (
                <DateRangeInlineInputs
                  startDate={queueStartDate}
                  endDate={queueEndDate}
                  onChangeStart={setQueueStartDate}
                  onChangeEnd={setQueueEndDate}
                />
              )}

              {(queueSearch ||
                queueFilter !== "all" ||
                queueLayerFilter !== "all" ||
                queueLabelFilter !== "all" ||
                queueTimeFilter !== "all") && (
                <button
                  type="button"
                  onClick={resetQueueFilters}
                  className="rounded-lg px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                >
                  Reset Filter
                </button>
              )}
            </div>
          </div>

          {skipLabeledLeads && !waLabelSyncReady && (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <span>
                <strong>Menahan pengiriman Follow-Up sementara (Sinkron Label):</strong> WhatsApp baru terhubung dan masih menyinkronkan label dari HP (otomatis lanjut setelah selesai / maks 45 detik).
              </span>
            </div>
          )}

          {selectedIds.length > 0 && (
            <div className="hidden flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-2.5 sm:flex">
              <span className="text-xs font-semibold text-primary">
                {selectedIds.length} kontak dipilih
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      const targets = (metrics?.queue ?? []).filter(
                        (q) => selectedIds.includes(q.id) && !q.followup_paused
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleFollowUpPause(q.id, true)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "info", title: `Follow-Up dijeda untuk ${targets.length} kontak` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <Pause className="h-3.5 w-3.5 text-amber-600" />
                  Jeda FU
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      const targets = (metrics?.queue ?? []).filter(
                        (q) => selectedIds.includes(q.id) && Boolean(q.followup_paused)
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleFollowUpPause(q.id, false)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "success", title: `Follow-Up dilanjutkan untuk ${targets.length} kontak` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <Play className="h-3.5 w-3.5 text-emerald-600" />
                  Lanjut FU
                </Button>
                <CustomSelect
                  value={bulkStep}
                  onChange={setBulkStep}
                  className="h-8 text-xs"
                  options={[
                    { value: "0", label: "Menunggu Layer #1 (Belum mulai)" },
                    ...followUpLayers.map((_, idx) => ({
                      value: String(idx + 1),
                      label:
                        idx + 1 >= followUpLayers.length
                          ? `Layer #${idx + 1} Selesai (Tamat Semua)`
                          : `Layer #${idx + 1} Selesai (Lanjut #${idx + 2})`,
                    })),
                  ]}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy || applyingBulkStep}
                  onClick={async () => {
                    setApplyingBulkStep(true);
                    try {
                      const stepNum = Number(bulkStep) || 0;
                      const res = await api.bulkUpdateFollowUpStep(selectedIds, stepNum);
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({
                        type: "success",
                        title: "Tahap Follow-Up diperbarui",
                        description: `${res.updated} kontak diatur ke ${
                          stepNum === 0 ? "Menunggu Layer #1" : `Layer #${stepNum} Selesai`
                        }.`,
                      });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal mengatur tahap Follow-Up",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setApplyingBulkStep(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  {applyingBulkStep ? "Menyimpan..." : "Atur Tahap"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      await Promise.allSettled(selectedIds.map((id) => api.resetFollowUpStep(id)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({
                        type: "info",
                        title: `Tahap follow-up ${selectedIds.length} kontak direset ke 0`,
                      });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Reset Tahap
                </Button>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="px-2 text-xs text-muted-foreground hover:text-foreground"
                >
                  Batal
                </button>
              </div>
            </div>
          )}

          <TablePaginationBar
            compact
            page={safeQueuePage}
            totalPages={queueTotalPages}
            totalItems={filteredQueue.length}
            pageSize={queuePageSize}
            onPageChange={setQueuePage}
            onPageSizeChange={(next) => {
              setQueuePageSize(next);
              setQueuePage(1);
              localStorage.setItem("minai_followup_page_size", String(next));
            }}
          />

          {/* Data Table / List */}
          <div className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
            {filteredQueue.length === 0 ? (
              <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
                  <Users className="h-5 w-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold text-foreground">
                  Tidak ada kontak yang sesuai
                </h3>
                <p className="mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
                  Setiap chat masuk atau keluar di WhatsApp nomor ini otomatis tercatat di sini. Coba ubah filter atau kata kunci pencarian.
                </p>
              </div>
            ) : (
              <>
                {isDesktopMd ? (
                /* Desktop Table */
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                        <th className="w-10 px-4 py-3 align-middle">
                          <input
                            type="checkbox"
                            checked={
                              paginatedQueue.length > 0 &&
                              paginatedQueue.every((item) => selectedIds.includes(item.id))
                            }
                            onChange={() => {
                              if (
                                paginatedQueue.length > 0 &&
                                paginatedQueue.every((item) => selectedIds.includes(item.id))
                              ) {
                                setSelectedIds((prev) =>
                                  prev.filter((id) => !paginatedQueue.some((item) => item.id === id))
                                );
                              } else {
                                setSelectedIds((prev) => [
                                  ...new Set([...prev, ...paginatedQueue.map((item) => item.id)]),
                                ]);
                              }
                            }}
                            aria-label="Pilih semua kontak follow-up"
                            className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                          />
                        </th>
                        <th className="min-w-[190px] px-4 py-3">Kontak</th>
                        <th className="px-4 py-3">Pesan Terakhir</th>
                        <th className="whitespace-nowrap px-4 py-3">Status &amp; Jadwal</th>
                        <th className="px-4 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 text-sm">
                      {paginatedQueueEntries.map(({ item, sched }) => {
                        const lastSenderLabel =
                          item.last_sender === "customer"
                            ? "Pelanggan"
                            : item.last_sender === "bot"
                              ? "Bot/FU"
                              : "Admin";
                        const isChecked = selectedIds.includes(item.id);
                        const lastSentLabel =
                          item.followup_step > 0 ? formatLayerSentAt(item.last_followup_at) : null;
                        const lastMessageLabel = formatShortDateTime(item.last_message_at) ?? "";
                        return (
                          <tr
                            key={item.id}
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
                                    prev.includes(item.id)
                                      ? prev.filter((id) => id !== item.id)
                                      : [...prev, item.id]
                                  )
                                }
                                aria-label={`Pilih ${item.customer_name}`}
                                className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                              />
                            </td>
                            <td className="px-4 py-3 align-middle">
                              <div className="flex items-center gap-2.5">
                                <LeadAvatar
                                  name={item.customer_name}
                                  avatarUrl={item.avatar_url}
                                  size="sm"
                                />
                                <div className="min-w-0">
                                  <div className="flex items-center gap-1.5">
                                    <span className="max-w-44 truncate font-semibold text-foreground">
                                      {item.customer_name}
                                    </span>
                                    <span className="shrink-0 whitespace-nowrap rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                      {LEAD_STATUS_LABELS[item.status] ?? item.status}
                                    </span>
                                  </div>
                                  <div className="font-mono text-[11px] text-muted-foreground">
                                    +{item.phone}
                                  </div>
                                  <WaLabelPills labels={item.labels} maxVisible={2} className="mt-1" />
                                </div>
                              </div>
                            </td>

                            <td className="max-w-72 px-4 py-3 align-middle">
                              <div className="truncate text-xs text-foreground/85">
                                {item.last_message_preview ? (
                                  <>
                                    <span className="font-semibold text-muted-foreground">
                                      {lastSenderLabel}:{" "}
                                    </span>
                                    {item.last_message_preview}
                                  </>
                                ) : (
                                  <span className="text-muted-foreground">Belum ada pesan</span>
                                )}
                              </div>
                              <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">
                                {lastMessageLabel}
                              </div>
                            </td>

                            <td className="px-4 py-3 align-middle whitespace-nowrap">
                              <div className="inline-flex flex-col items-start gap-1">
                                <FollowUpStepDropdown
                                  currentStep={Math.min(item.followup_step, followUpLayers.length)}
                                  layers={followUpLayers}
                                  onSelect={async (nextStep) => {
                                    try {
                                      await api.updateFollowUpStep(item.id, nextStep);
                                      await fetchMetrics();
                                      toast({
                                        type: "success",
                                        title: "Tahap Follow-Up diperbarui",
                                      });
                                    } catch (err) {
                                      toast({
                                        type: "error",
                                        title: "Gagal mengubah tahap Follow-Up",
                                        description: err instanceof Error ? err.message : undefined,
                                      });
                                    }
                                  }}
                                />
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                      sched.tone === "ready"
                                        ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                                        : sched.tone === "pending" || sched.tone === "paused"
                                          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                                          : sched.tone === "done"
                                            ? "bg-muted text-muted-foreground"
                                            : "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300"
                                    }`}
                                  >
                                    <Clock className="h-3 w-3" />
                                    {sched.label}
                                  </span>
                                  {followUpLayers.length > 0 && (
                                    <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                                      ({Math.min(item.followup_step, followUpLayers.length)}/{followUpLayers.length})
                                    </span>
                                  )}
                                </div>
                                {lastSentLabel && (
                                  <span className="pl-1 text-[10px] text-muted-foreground/85">
                                    Terakhir kirim: {lastSentLabel}
                                  </span>
                                )}
                              </div>
                            </td>

                            <td className="px-4 py-3 text-right align-middle whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setDrawerLeadId(item.id)}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                                  title="Buka chat cepat"
                                >
                                  <MessageSquare className="h-3.5 w-3.5" />
                                  Chat
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await api.toggleFollowUpPause(item.id);
                                    void fetchMetrics();
                                    toast({
                                      type: "info",
                                      title: item.followup_paused
                                        ? `Follow-Up ${item.customer_name} diaktifkan kembali`
                                        : `Follow-Up ${item.customer_name} dijeda (AI tetap berjalan normal)`,
                                    });
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                                  title={
                                    item.followup_paused
                                      ? "Lanjutkan Follow-Up (khusus Follow-Up)"
                                      : "Jeda khusus Follow-Up (tidak mematikan AI)"
                                  }
                                >
                                  {item.followup_paused ? (
                                    <>
                                      <Play className="h-3.5 w-3.5 text-emerald-600" />
                                      Lanjut FU
                                    </>
                                  ) : (
                                    <>
                                      <Pause className="h-3.5 w-3.5 text-amber-600" />
                                      Jeda FU
                                    </>
                                  )}
                                </button>
                                {item.followup_step > 0 && (
                                  <button
                                    type="button"
                                    disabled={resettingLeadId === item.id}
                                    onClick={async () => {
                                      setResettingLeadId(item.id);
                                      try {
                                        await api.resetFollowUpStep(item.id);
                                        void fetchMetrics();
                                        toast({
                                          type: "info",
                                          title: `Tahap follow-up ${item.customer_name} direset ke 0`,
                                        });
                                      } finally {
                                        setResettingLeadId(null);
                                      }
                                    }}
                                    className="inline-flex h-8 items-center rounded-lg border border-border bg-background px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
                                    title="Reset tahap follow-up ke 0"
                                  >
                                    <RotateCcw className="h-3.5 w-3.5" />
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                ) : (
                <>
                {/* Mobile Card List */}
                <div className="flex items-center justify-between border-b border-border/60 px-3.5 py-2.5">
                  <span className="text-xs font-semibold text-foreground">
                    Antrean Follow-Up ({filteredQueue.length})
                  </span>
                  <button
                    type="button"
                    onClick={toggleSelectAllQueuePage}
                    className="rounded-lg border border-border bg-secondary/40 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                  >
                    {allPaginatedSelected ? "Batal Pilih Semua" : "Pilih Semua"}
                  </button>
                </div>
                <div className="divide-y divide-border/70">
                  {paginatedQueueEntries.map(({ item, sched }) => {
                    const isChecked = selectedIds.includes(item.id);
                    const lastSentLabel =
                      item.followup_step > 0 ? formatLayerSentAt(item.last_followup_at) : null;
                    return (
                      <div
                        key={item.id}
                        className={`flex items-start gap-2.5 px-3.5 py-3 transition-colors ${
                          isChecked ? "bg-primary/5" : ""
                        }`}
                      >
                        <div className="flex shrink-0 items-center gap-2 pt-0.5">
                          <label className="relative inline-flex h-5 w-5 cursor-pointer items-center justify-center">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() =>
                                setSelectedIds((prev) =>
                                  prev.includes(item.id)
                                    ? prev.filter((id) => id !== item.id)
                                    : [...prev, item.id]
                                )
                              }
                              aria-label={`Pilih ${item.customer_name}`}
                              className="sr-only"
                            />
                            <span
                              className={`flex h-4.5 w-4.5 items-center justify-center rounded-md border transition-colors ${
                                isChecked
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-muted-foreground/45 bg-background/60"
                              }`}
                            >
                              {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                            </span>
                          </label>
                          <LeadAvatar
                            name={item.customer_name}
                            avatarUrl={item.avatar_url}
                            size="sm"
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-[13px] font-semibold leading-tight text-foreground">
                                  {item.customer_name}
                                </span>
                                <span className="shrink-0 rounded bg-muted px-1.5 py-0 text-[9px] font-medium text-muted-foreground">
                                  {LEAD_STATUS_LABELS[item.status] ?? item.status}
                                </span>
                              </div>
                              <div className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                                <span className="truncate font-mono">+{item.phone}</span>
                                {followUpLayers.length > 0 && (
                                  <>
                                    <span className="text-border">&bull;</span>
                                    <span className="shrink-0 font-mono tabular-nums">
                                      Layer {Math.min(item.followup_step, followUpLayers.length)}/{followUpLayers.length}
                                    </span>
                                  </>
                                )}
                              </div>
                            </div>
                            <span
                              className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                sched.tone === "ready"
                                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                  : sched.tone === "pending" || sched.tone === "paused"
                                    ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                                    : sched.tone === "done"
                                      ? "bg-muted text-muted-foreground"
                                      : "bg-sky-500/15 text-sky-600 dark:text-sky-300"
                              }`}
                            >
                              <Clock className="h-2.5 w-2.5 shrink-0" />
                              <span className="max-w-[100px] truncate">{sched.label}</span>
                            </span>
                          </div>

                          {item.last_message_preview && (
                            <p className="truncate text-[11px] text-muted-foreground">
                              {item.last_message_preview}
                            </p>
                          )}

                          {((item.labels?.length ?? 0) > 0 || lastSentLabel) && (
                            <div className="flex flex-wrap items-center gap-2">
                              <WaLabelPills labels={item.labels} maxVisible={2} />
                              {lastSentLabel && (
                                <span className="text-[10px] text-muted-foreground/85">
                                  Kirim: {lastSentLabel}
                                </span>
                              )}
                            </div>
                          )}

                          <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                            <div className="min-w-0">
                              <FollowUpStepDropdown
                                currentStep={Math.min(item.followup_step, followUpLayers.length)}
                                layers={followUpLayers}
                                onSelect={async (nextStep) => {
                                  try {
                                    await api.updateFollowUpStep(item.id, nextStep);
                                    await fetchMetrics();
                                    toast({
                                      type: "success",
                                      title: "Tahap Follow-Up diperbarui",
                                    });
                                  } catch (err) {
                                    toast({
                                      type: "error",
                                      title: "Gagal mengubah tahap Follow-Up",
                                      description: err instanceof Error ? err.message : undefined,
                                    });
                                  }
                                }}
                              />
                            </div>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setDrawerLeadId(item.id)}
                                className="inline-flex h-6.5 items-center gap-1 rounded-lg border border-border px-2 text-[11px] font-medium text-primary"
                              >
                                <MessageSquare className="h-3 w-3" /> Chat
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  await api.toggleFollowUpPause(item.id);
                                  void fetchMetrics();
                                  toast({
                                    type: "info",
                                    title: item.followup_paused
                                      ? `Follow-Up ${item.customer_name} diaktifkan kembali`
                                      : `Follow-Up ${item.customer_name} dijeda (AI tetap berjalan normal)`,
                                  });
                                }}
                                className="inline-flex h-6.5 items-center gap-1 rounded-lg border border-border px-2 text-[11px] font-medium text-foreground"
                              >
                                {item.followup_paused ? (
                                  <>
                                    <Play className="h-3 w-3 text-emerald-500" /> Lanjut
                                  </>
                                ) : (
                                  <>
                                    <Pause className="h-3 w-3 text-amber-500" /> Jeda
                                  </>
                                )}
                              </button>
                              {item.followup_step > 0 && (
                                <button
                                  type="button"
                                  disabled={resettingLeadId === item.id}
                                  onClick={async () => {
                                    setResettingLeadId(item.id);
                                    try {
                                      await api.resetFollowUpStep(item.id);
                                      void fetchMetrics();
                                      toast({
                                        type: "info",
                                        title: `Tahap follow-up ${item.customer_name} direset ke 0`,
                                      });
                                    } finally {
                                      setResettingLeadId(null);
                                    }
                                  }}
                                  className="inline-flex h-6.5 items-center rounded-lg border border-border px-1.5 text-muted-foreground disabled:opacity-50"
                                  title="Reset tahap follow-up ke 0"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                </>
                )}
              </>
            )}
          </div>

          {/* Mobile Floating Bulk Action Bar */}
          {selectedIds.length > 0 && (
            <div className="animate-sheet-up fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 rounded-2xl border border-primary/30 bg-card/95 p-2.5 shadow-2xl backdrop-blur-md sm:hidden">
              <div className="mb-2 flex items-center justify-between gap-2 px-1">
                <span className="text-xs font-semibold text-primary">
                  {selectedIds.length} kontak dipilih
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  Batal
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      const targets = (metrics?.queue ?? []).filter(
                        (q) => selectedIds.includes(q.id) && !q.followup_paused
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleFollowUpPause(q.id, true)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "info", title: `Follow-Up dijeda untuk ${targets.length} kontak` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 flex-1 gap-1 px-2 text-[11px]"
                >
                  <Pause className="h-3 w-3 text-amber-500" /> Jeda FU
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      const targets = (metrics?.queue ?? []).filter(
                        (q) => selectedIds.includes(q.id) && Boolean(q.followup_paused)
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleFollowUpPause(q.id, false)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "success", title: `Follow-Up dilanjutkan untuk ${targets.length} kontak` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 flex-1 gap-1 px-2 text-[11px]"
                >
                  <Play className="h-3 w-3 text-emerald-500" /> Lanjut
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={() => setMobileBulkStepOpen(true)}
                  className="h-8 flex-1 gap-1 px-2 text-[11px]"
                >
                  <Clock className="h-3 w-3" /> Tahap
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkBusy}
                  onClick={async () => {
                    setBulkBusy(true);
                    try {
                      await Promise.allSettled(selectedIds.map((id) => api.resetFollowUpStep(id)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({
                        type: "info",
                        title: `Tahap follow-up ${selectedIds.length} kontak direset ke 0`,
                      });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 flex-1 gap-1 px-2 text-[11px]"
                >
                  <RotateCcw className="h-3 w-3" /> Reset
                </Button>
              </div>
            </div>
          )}

          <TablePaginationBar
            page={safeQueuePage}
            totalPages={queueTotalPages}
            totalItems={filteredQueue.length}
            pageSize={queuePageSize}
            onPageChange={setQueuePage}
            onPageSizeChange={(next) => {
              setQueuePageSize(next);
              setQueuePage(1);
              localStorage.setItem("minai_followup_page_size", String(next));
            }}
          />
        </div>
      ) : subTab === "config" ? (
        <form onSubmit={handleSaveSchedule} className="max-w-4xl space-y-4">
          <Card className="rounded-2xl sm:rounded-xl">
            <CardHeader className="flex flex-row items-center gap-2 p-4 sm:p-6">
              <Clock className="h-4 w-4 shrink-0 text-primary" />
              <div>
                <CardTitle className="text-sm sm:text-base">Konfigurasi Auto Follow-Up</CardTitle>
                <p className="text-[11px] text-muted-foreground sm:text-xs">
                  Atur jeda aman, jam kirim aktif, dan aturan kapan follow-up berjalan atau berhenti.
                </p>
              </div>
            </CardHeader>
            <CardContent className="space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
              <div className="space-y-1">
                <label className="text-xs font-medium">Jeda Aman Antar Pesan Follow-Up (detik)</label>
                <Input
                  type="number"
                  min={2}
                  max={120}
                  value={followUpCooldownSec}
                  onChange={(e) => setFollowUpCooldownSec(e.target.value)}
                  className="h-8 text-xs"
                />
                <p className="text-[11px] text-muted-foreground">
                  Rekomendasi: 5–15 detik. Tetap mendahulukan balasan chat aktif CS.
                </p>
              </div>

              <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium">Jam Kirim Follow-Up (Jam Akun)</p>
                    <p className="text-[11px] text-muted-foreground">
                      Batasi pengiriman follow-up otomatis agar hanya berjalan di jam aktif zona waktu akun.
                    </p>
                  </div>
                  <Switch
                    checked={autoFollowUpHoursEnabled}
                    onCheckedChange={setAutoFollowUpHoursEnabled}
                  />
                </div>
                {autoFollowUpHoursEnabled && (
                  <div className="grid grid-cols-2 gap-2 pt-1 sm:max-w-xs">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium">Mulai</label>
                      <Time24Input
                        value={followUpStartTime}
                        onChange={setFollowUpStartTime}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium">Selesai</label>
                      <Time24Input
                        value={followUpEndTime}
                        onChange={setFollowUpEndTime}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Lewati Chat Berlabel WA</p>
                    <p className="text-[11px] text-muted-foreground">
                      Jangan follow-up otomatis jika chat sudah memiliki label WA.
                    </p>
                  </div>
                  <Switch checked={skipLabeledLeads} onCheckedChange={setSkipLabeledLeads} />
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Reset Tahap Saat Dibalas</p>
                    <p className="text-[11px] text-muted-foreground">
                      Kembalikan tahap ke Layer #1 setiap pelanggan membalas chat.
                    </p>
                  </div>
                  <Switch
                    checked={resetOnCustomerReply}
                    onCheckedChange={setResetOnCustomerReply}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Follow-Up Tanpa Mode AI</p>
                    <p className="text-[11px] text-muted-foreground">
                      Tetap jalankan Follow-Up otomatis meskipun AI global dimatikan atau AI chat dijeda (kecuali Follow-Up dijeda khusus).
                    </p>
                  </div>
                  <Switch checked={allowWhenPaused} onCheckedChange={setAllowWhenPaused} />
                </div>

                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3">
                  <div>
                    <p className="text-xs font-medium">Follow-Up Meski Dibalas Admin</p>
                    <p className="text-[11px] text-muted-foreground">
                      Tetap kirim Follow-Up (termasuk mode AI) walau pesan terakhir dibalas admin.
                    </p>
                  </div>
                  <Switch
                    checked={sendAfterAdminReply}
                    onCheckedChange={setSendAfterAdminReply}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
                  <label className="text-xs font-medium">Jeda Verifikasi Pending (detik)</label>
                  <Input
                    type="number"
                    min={0}
                    max={300}
                    value={pendingHoldSeconds}
                    onChange={(e) => setPendingHoldSeconds(e.target.value)}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Lead baru ditahan di Pending sebelum masuk Aktif agar label WA sempat sinkron (default: 10 detik).
                  </p>
                </div>

                <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
                  <label className="text-xs font-medium">Pesan Fallback Jika AI Error</label>
                  <Input
                    value={aiFallbackMessage}
                    onChange={(e) => setAiFallbackMessage(e.target.value)}
                    placeholder="Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan?"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Dipakai jika mode AI gagal merespons. Gunakan <code>{"{nama}"}</code> untuk nama customer atau <code>{"{cs}"}</code> untuk nama CS.
                  </p>
                </div>
              </div>

              <div className="flex justify-end border-t pt-3">
                <Button type="submit" disabled={savingRules} className="w-full sm:w-auto">
                  <Save className="h-4 w-4" />
                  {savingRules ? "Menyimpan..." : "Simpan Konfigurasi Follow-Up"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </form>
      ) : (
        <form onSubmit={handleSaveSchedule} className="max-w-3xl space-y-4">
          <Card className="rounded-2xl sm:rounded-xl">
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2.5 p-4 sm:gap-3 sm:p-6">
              <div className="flex min-w-0 items-center gap-2">
                <Clock className="h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0">
                  <CardTitle className="text-sm sm:text-base">Layer &amp; Pesan Follow-Up</CardTitle>
                  <p className="text-[11px] text-muted-foreground sm:text-xs">
                    Atur urutan delay, mode AI/Manual, isi pesan, serta gambar opsional tiap layer follow-up.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={handleToggleLayersRawMode}
                >
                  {layersRawMode ? (
                    <>
                      <LayoutList className="h-3.5 w-3.5" /> Mode Visual
                    </>
                  ) : (
                    <>
                      <Code2 className="h-3.5 w-3.5" /> Mode Teks Mentah
                    </>
                  )}
                </Button>
                {!layersRawMode && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setFollowUpLayers((prev) => [
                        ...prev,
                        {
                          id: `layer-${Date.now().toString(36)}`,
                          delayMinutes: 60,
                          mode: "ai",
                          message:
                            "Ingatkan dengan ramah sesuai konteks percakapan terakhir customer.",
                        },
                      ])
                    }
                  >
                    <Plus className="h-3.5 w-3.5" /> Tambah Layer
                  </Button>
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4 p-4 pt-0 sm:p-6 sm:pt-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Total {followUpLayers.length} layer follow-up
                </span>
                {layersRawMode && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    onClick={async () => {
                      const ok = await copyTextToClipboard(layersRawDraft);
                      toast(
                        ok
                          ? { type: "success", title: "Teks mentah Follow-Up disalin" }
                          : { type: "error", title: "Gagal menyalin teks mentah" }
                      );
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" /> Salin Teks
                  </Button>
                )}
              </div>

              {layersRawMode ? (
                <section key="followup-layers-raw" className="space-y-2">
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                    Format JSON array layer Follow-Up: <code>delayMinutes</code> (jeda menit 1–43200 setelah pesan/follow-up terakhir),{" "}
                    <code>mode</code> (<code>&quot;ai&quot;</code> / <code>&quot;manual&quot;</code>), <code>message</code> (mendukung{" "}
                    <code>{"{nama}"}</code> &amp; <code>{"{cs}"}</code>), dan <code>imageUrl</code> (opsional).
                  </div>
                  <Textarea
                    value={layersRawDraft}
                    onChange={(e) => setLayersRawDraft(e.target.value)}
                    className="min-h-[320px] font-mono text-[13px] leading-relaxed sm:min-h-[400px] sm:text-xs"
                    placeholder='[{"id":"layer-1","delayMinutes":30,"mode":"ai","message":"..."}]'
                  />
                </section>
              ) : (
                <div key="followup-layers-visual" className="space-y-3">
                  {followUpLayers.map((layer, idx) => {
                  const days = Math.floor(layer.delayMinutes / 1440);
                  const remAfterDays = layer.delayMinutes % 1440;
                  const hours = Math.floor(remAfterDays / 60);
                  const mins = remAfterDays % 60;
                  const updateDelay = (newDays: number, newHours: number, newMins: number) => {
                    const d = Math.min(
                      30,
                      Math.max(0, Number.isFinite(newDays) ? Math.floor(newDays) : 0)
                    );
                    const h =
                      d === 30
                        ? 0
                        : Math.min(23, Math.max(0, Number.isFinite(newHours) ? Math.floor(newHours) : 0));
                    const m =
                      d === 30
                        ? 0
                        : Math.min(59, Math.max(0, Number.isFinite(newMins) ? Math.floor(newMins) : 0));
                    const total = Math.min(43200, Math.max(0, d * 1440 + h * 60 + m));
                    setFollowUpLayers((prev) =>
                      prev.map((item) =>
                        item.id === layer.id ? { ...item, delayMinutes: total } : item
                      )
                    );
                  };

                  return (
                    <div
                      key={`${layer.id}-${idx}`}
                      className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          Layer #{idx + 1}{" "}
                          <span className="font-normal text-muted-foreground">
                            (dikirim setelah:{" "}
                            {idx === 0
                              ? "chat/balasan terakhir"
                              : `follow-up terakhir / Layer #${idx}`}
                            )
                          </span>
                        </span>
                        {followUpLayers.length > 1 && (
                          <button
                            type="button"
                            onClick={() =>
                              setFollowUpLayers((prev) =>
                                prev.filter((item) => item.id !== layer.id)
                              )
                            }
                            className="inline-flex items-center gap-1 text-xs text-destructive hover:underline"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Hapus
                          </button>
                        )}
                      </div>

                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            Jeda Waktu Kirim
                          </span>
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                            {layer.delayMinutes <= 0
                              ? "Min. 1 mnt (disesuaikan otomatis saat disimpan)"
                              : `Dikirim ${formatDurationMinutes(layer.delayMinutes)} setelah ${idx === 0 ? "balasan terakhir" : `follow-up terakhir (Layer #${idx})`}`}
                          </span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 sm:max-w-sm">
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Jeda Hari (0–30)
                            </label>
                            <NumericInput
                              min={0}
                              max={30}
                              fallbackValue={0}
                              value={days}
                              onValueChange={(v) => updateDelay(v, hours, mins)}
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Jeda Jam (0–23)
                            </label>
                            <NumericInput
                              min={0}
                              max={23}
                              fallbackValue={0}
                              disabled={days >= 30}
                              value={hours}
                              onValueChange={(v) => updateDelay(days, v, mins)}
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Jeda Menit (0–59)
                            </label>
                            <NumericInput
                              min={0}
                              max={59}
                              fallbackValue={0}
                              disabled={days >= 30}
                              value={mins}
                              onValueChange={(v) => updateDelay(days, hours, v)}
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Mode Pesan Follow-Up
                        </label>
                        <div>
                          <SegmentedControl
                            value={layer.mode}
                            onChange={(val) =>
                              setFollowUpLayers((prev) =>
                                prev.map((item) =>
                                  item.id === layer.id ? { ...item, mode: val } : item
                                )
                              )
                            }
                            options={[
                              { value: "ai", label: "AI (Sesuai Konteks)" },
                              { value: "manual", label: "Manual (Template)" },
                            ]}
                          />
                        </div>
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          {layer.mode === "ai" ? (
                            "Arahan / Fokus Follow-Up AI (opsional)"
                          ) : (
                            <>
                              Pesan Template (gunakan <code>{"{nama}"}</code> atau <code>{"{cs}"}</code>)
                            </>
                          )}
                        </label>
                        <Textarea
                          value={layer.message}
                          onChange={(e) =>
                            setFollowUpLayers((prev) =>
                              prev.map((item) =>
                                item.id === layer.id ? { ...item, message: e.target.value } : item
                              )
                            )
                          }
                          className="min-h-[80px] text-[13px] leading-snug sm:min-h-[68px] sm:text-xs"
                          placeholder={
                            layer.mode === "ai"
                              ? "Contoh: Ingatkan promo atau paket yang sempat ditanyakan customer..."
                              : "Halo Kak {nama}, ..."
                          }
                        />
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-accent">
                            {uploadingLayerId === layer.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="h-3.5 w-3.5" />
                            )}
                            {layer.imageUrl ? "Ganti Gambar" : "Lampirkan Gambar"}
                            <input
                              type="file"
                              accept="image/*"
                              className="hidden"
                              disabled={uploadingLayerId === layer.id}
                              onChange={async (e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (!file) return;
                                setUploadingLayerId(layer.id);
                                try {
                                  const res = await api.uploadKnowledgeImage(file);
                                  setFollowUpLayers((prev) =>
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
                                    description:
                                      err instanceof Error ? err.message : undefined,
                                  });
                                } finally {
                                  setUploadingLayerId(null);
                                }
                              }}
                            />
                          </label>

                          {layer.imageUrl && (
                            <div className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5">
                              <img
                                src={layer.imageUrl}
                                alt="Preview lampiran"
                                className="h-6 w-6 rounded object-cover"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setFollowUpLayers((prev) =>
                                    prev.map((item) =>
                                      item.id === layer.id ? { ...item, imageUrl: undefined } : item
                                    )
                                  )
                                }
                                className="text-muted-foreground hover:text-destructive"
                                title="Hapus gambar"
                              >
                                <X className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>

                        {layer.mode === "ai" && (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px]"
                            disabled={previewingLayerId === layer.id}
                            onClick={async () => {
                              setPreviewingLayerId(layer.id);
                              try {
                                const res = await api.previewFollowUpAi({
                                  layerIndex: idx,
                                  guideline: layer.message,
                                });
                                setLayerPreviews((prev) => ({
                                  ...prev,
                                  [layer.id]: `[Contoh ke ${res.leadName}]: ${res.text}`,
                                }));
                              } catch (err) {
                                toast({
                                  type: "error",
                                  title: "Gagal membuat preview AI",
                                  description:
                                    err instanceof Error ? err.message : undefined,
                                });
                              } finally {
                                setPreviewingLayerId(null);
                              }
                            }}
                          >
                            {previewingLayerId === layer.id ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Sparkles className="h-3 w-3" />
                            )}
                            Uji Preview AI
                          </Button>
                        )}
                      </div>

                      {layer.mode === "ai" && layerPreviews[layer.id] && (
                        <div className="rounded-md border border-primary/20 bg-primary/5 p-2.5 text-[11px] whitespace-pre-wrap text-foreground">
                          {layerPreviews[layer.id]}
                        </div>
                      )}
                    </div>
                  );
                })}
                </div>
              )}

              <p className="text-[11px] text-muted-foreground">
                Berhenti otomatis jika pelanggan membalas, chat dijeda admin, atau status sudah{" "}
                <strong>Sudah Pesan</strong> / <strong>Butuh Admin</strong>.
              </p>
            </CardContent>
          </Card>

          <div className="flex justify-end">
            <Button type="submit" disabled={savingRules} className="w-full sm:w-auto">
              <Save className="h-4 w-4" />
              {savingRules ? "Menyimpan..." : "Simpan Pengaturan Follow-Up"}
            </Button>
          </div>
        </form>
      )}

      {mobileQueueFilterOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setMobileQueueFilterOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filter Antrean Follow-Up"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[85dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Filter &amp; Urutkan Antrean</h3>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={resetQueueFilters}
                  >
                    Reset
                  </Button>
                  <button
                    type="button"
                    onClick={() => setMobileQueueFilterOpen(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                    aria-label="Tutup filter antrean"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="space-y-4 overflow-y-auto p-4 text-xs">
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status Antrean
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "ready", label: "Siap Kirim" },
                        { id: "active", label: "Terjadwal" },
                        { id: "pending", label: "Sinkron Label" },
                        { id: "labeled", label: "Berlabel" },
                        { id: "paused", label: "FU Dijeda" },
                        { id: "ai_paused", label: "AI Dijeda" },
                        { id: "completed", label: "Selesai" },
                        { id: "all", label: "Semua" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => setQueueFilter(opt.id)}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          queueFilter === opt.id
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        <span className="font-mono text-[10px] opacity-80 tabular-nums">
                          {queueTabCounts[opt.id]}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Urutkan
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { value: "latest", label: "Chat Terbaru" },
                        { value: "oldest", label: "Chat Terlama" },
                        { value: "next_due", label: "Jadwal Terdekat" },
                        { value: "name_asc", label: "Nama A–Z" },
                        { value: "step_desc", label: "Layer Tertinggi" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setQueueSort(opt.value)}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium ${
                          queueSort === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        {queueSort === opt.value && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Layer Saat Ini
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { value: "all", label: "Semua Layer" },
                      ...Array.from({ length: Math.max(1, followUpLayers.length) + 1 }, (_, i) => ({
                        value: String(i),
                        label: `Layer ${i}`,
                      })),
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setQueueLayerFilter(opt.value)}
                        className={`rounded-full border px-3 py-1.5 font-medium ${
                          queueLayerFilter === opt.value
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Rentang Chat Masuk
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { value: "all", label: "Semua" },
                        { value: "today", label: "Hari Ini" },
                        { value: "7d", label: "7 Hari" },
                        { value: "30d", label: "30 Hari" },
                        { value: "custom", label: "Custom" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setQueueTimeFilter(opt.value)}
                        className={`rounded-full border px-3 py-1.5 font-medium ${
                          queueTimeFilter === opt.value
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {queueTimeFilter === "custom" && (
                    <DateRangeInlineInputs
                      startDate={queueStartDate}
                      endDate={queueEndDate}
                      onChangeStart={setQueueStartDate}
                      onChangeEnd={setQueueEndDate}
                    />
                  )}
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Label WA
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setQueueLabelFilter("all")}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        queueLabelFilter === "all"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Semua Label</span>
                      {queueLabelFilter === "all" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => setQueueLabelFilter("none")}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        queueLabelFilter === "none"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Tanpa Label</span>
                      {queueLabelFilter === "none" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    {waLabels.map((lbl) => (
                      <button
                        key={lbl.id}
                        type="button"
                        onClick={() => setQueueLabelFilter(String(lbl.id))}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium ${
                          queueLabelFilter === String(lbl.id)
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="truncate">{lbl.name}</span>
                        {queueLabelFilter === String(lbl.id) && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="border-t border-border p-3">
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => setMobileQueueFilterOpen(false)}
                >
                  Terapkan Filter
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {mobileBulkStepOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => !applyingBulkStep && setMobileBulkStepOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Atur Tahap Follow-Up Massal"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[80dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Atur Tahap ({selectedIds.length} Kontak)</h3>
                <button
                  type="button"
                  onClick={() => setMobileBulkStepOpen(false)}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                  aria-label="Tutup ubah tahap massal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1.5 overflow-y-auto p-3">
                {[
                  { value: "0", label: "Menunggu Layer #1 (Belum mulai)" },
                  ...followUpLayers.map((_, idx) => ({
                    value: String(idx + 1),
                    label:
                      idx + 1 >= followUpLayers.length
                        ? `Layer #${idx + 1} Selesai (Tamat Semua)`
                        : `Layer #${idx + 1} Selesai (Lanjut #${idx + 2})`,
                  })),
                ].map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    disabled={applyingBulkStep}
                    onClick={async () => {
                      setApplyingBulkStep(true);
                      try {
                        const stepNum = Number(opt.value) || 0;
                        const res = await api.bulkUpdateFollowUpStep(selectedIds, stepNum);
                        setSelectedIds([]);
                        setMobileBulkStepOpen(false);
                        await fetchMetrics();
                        toast({
                          type: "success",
                          title: "Tahap Follow-Up diperbarui",
                          description: `${res.updated} kontak diatur ke ${
                            stepNum === 0 ? "Menunggu Layer #1" : `Layer #${stepNum} Selesai`
                          }.`,
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal mengatur tahap Follow-Up",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setApplyingBulkStep(false);
                      }
                    }}
                    className="flex min-h-[42px] w-full items-center justify-between rounded-xl border border-border px-3 py-2 text-left text-xs font-medium hover:bg-accent"
                  >
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}

      <ChatQuickDrawer
        leadId={drawerLeadId}
        onClose={() => setDrawerLeadId(null)}
        onOpenInInbox={onOpenInInbox}
      />
    </div>
  );
});
