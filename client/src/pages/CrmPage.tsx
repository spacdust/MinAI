import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  BarChart3,
  CalendarClock,
  Check,
  ChevronDown,
  Clock,
  Code2,
  Copy,
  Filter,
  ImagePlus,
  LayoutList,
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
import { CrmDashboardTab } from "@/components/crm/CrmDashboardTab";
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
import { NumericInput } from "@/components/ui/numeric-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { TablePaginationBar } from "@/components/ui/pagination-bar";
import { Time24Input } from "@/components/ui/time-24-input";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { createThrottledRefresh } from "@/lib/throttledRefresh";
import { readSavedPageSize, useIsDesktopMd } from "@/hooks/useViewport";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import {
  DEFAULT_CRM_LAYERS,
  formatCrmCountdown,
  formatDateShort,
  parseCrmLayersRaw,
  serializeCrmLayersRaw,
  type CrmLayer,
} from "@/components/crm/crmUtils";

import { WaLabelPills } from "@/components/ui/wa-label-pills";
import { copyTextToClipboard } from "@/utils/clipboard";
import { parseCrmCatalogRulesFromSettings } from "@/utils/catalogRules";
import { formatLayerSentAt } from "@/utils/labels";
import type { CrmCatalogRule, CrmContact, CrmMetrics, MetricsDateRange, WaLabel } from "@/types";

function CrmStepDropdown({
  currentStep,
  layers,
  onSelect,
  compact = false,
}: {
  currentStep: number;
  layers: CrmLayer[];
  onSelect: (nextStep: number) => Promise<void>;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  useBackHandler(open, () => setOpen(false));
  const [isMobileSheet, setIsMobileSheet] = useState(false);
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

  const getCompactLabel = (step: number) => {
    if (step <= 0) return "Siap #1";
    if (step >= layers.length) return `Tamat (#${step})`;
    return `#${step} → #${step + 1}`;
  };

  useEffect(() => {
    if (!open || isMobileSheet) return;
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
  }, [open, isMobileSheet]);

  const toggleOpen = () => {
    if (saving) return;
    if (!open) {
      const mobile = window.innerWidth < 640;
      setIsMobileSheet(mobile);
      if (!mobile && btnRef.current) {
        const rect = btnRef.current.getBoundingClientRect();
        const estimatedHeight = (layers.length + 1) * 34 + 12;
        const openUp = window.innerHeight - rect.bottom < estimatedHeight && rect.top > estimatedHeight;
        const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - 236));
        setCoords({
          top: openUp ? rect.top - 6 : rect.bottom + 6,
          left: clampedLeft,
          openUp,
        });
      }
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
        className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60 ${
          compact ? "h-6 px-2 text-[10px]" : "h-7 gap-1.5 px-2.5 text-[11px] sm:px-3"
        } ${
          isCompletedAll
            ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/80 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            : isInProgress
              ? "border-primary/25 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-sky-200 bg-sky-50 text-sky-700 hover:bg-sky-100/80 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300"
        }`}
      >
        <span>{compact ? getCompactLabel(currentStep) : getStepLabel(currentStep)}</span>
        {saving ? (
          <Loader2 className="h-3 w-3 animate-spin opacity-70" />
        ) : (
          <ChevronDown
            className={`h-3.5 w-3.5 opacity-60 transition-transform ${open ? "rotate-180" : ""}`}
          />
        )}
      </button>

      {open &&
        isMobileSheet &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55"
            onClick={() => setOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Ubah Tahap CRM"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[80dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Ubah Tahap CRM</h3>
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                  aria-label="Tutup tahap CRM"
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
                      className={`flex min-h-[42px] w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        selected
                          ? "border-primary bg-primary/10 font-semibold text-primary"
                          : "border-border bg-background text-foreground hover:bg-muted"
                      }`}
                    >
                      <span>{getStepLabel(stepVal)}</span>
                      {selected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}

      {open &&
        !isMobileSheet &&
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

export const CrmPage = memo(function CrmPage({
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
  const [subTab, setSubTab] = useState<"dashboard" | "contacts" | "layers" | "config" | "catalog">(
    "dashboard"
  );
  const subTabRef = useRef(subTab);
  subTabRef.current = subTab;
  const [drawerLeadId, setDrawerLeadId] = useState<number | null>(null);
  const [metricsRange, setMetricsRange] = useState<MetricsDateRange>("today");
  const [metricsStartDate, setMetricsStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [metricsEndDate, setMetricsEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [metrics, setMetrics] = useState<CrmMetrics | null>(null);

  // Contacts state
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [filter, setFilter] = useState<"ready" | "active" | "completed" | "paused" | "all">("all");
  const [sortBy, setSortBy] = useState<
    "latest" | "oldest" | "next_due" | "name_asc" | "step_desc"
  >("latest");
  const [stepFilter, setStepFilter] = useState<string>("all");
  const [labelFilter, setLabelFilter] = useState<string>("all");
  const [sourceFilter, setSourceFilter] = useState<"all" | "order" | "import" | "manual">("all");
  const [dateFilter, setDateFilter] = useState<"all" | "today" | "7d" | "30d" | "custom">("all");
  const [crmStartDate, setCrmStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [crmEndDate, setCrmEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [crmPage, setCrmPage] = useState(1);
  const [crmPageSize, setCrmPageSize] = useState<number>(() =>
    readSavedPageSize("minai_crm_page_size", 25)
  );
  const [syncing, setSyncing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkStep, setBulkStep] = useState("1");
  const [applyingBulkStep, setApplyingBulkStep] = useState(false);
  const [sendingBulkCrm, setSendingBulkCrm] = useState(false);
  const [mobileCrmFilterOpen, setMobileCrmFilterOpen] = useState(false);
  const [mobileBulkStepOpen, setMobileBulkStepOpen] = useState(false);
  useBackHandler(mobileCrmFilterOpen, () => setMobileCrmFilterOpen(false));
  useBackHandler(mobileBulkStepOpen, () => {
    if (!applyingBulkStep) setMobileBulkStepOpen(false);
  });
  const [sendingContactId, setSendingContactId] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isActive || subTab !== "contacts") return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [isActive, subTab]);

  // Schedule state
  const [autoCrmEnabled, setAutoCrmEnabled] = useState(false);
  const [crmAiEnabled, setCrmAiEnabled] = useState(true);
  const [togglingAutoCrm, setTogglingAutoCrm] = useState(false);
  const [crmCooldownSec, setCrmCooldownSec] = useState("12");
  const [autoCrmHoursEnabled, setAutoCrmHoursEnabled] = useState(true);
  const [autoCrmSkipSunday, setAutoCrmSkipSunday] = useState(false);
  const [autoCrmEscalateOnReply, setAutoCrmEscalateOnReply] = useState(true);
  const [autoCrmSkipNeedHuman, setAutoCrmSkipNeedHuman] = useState(false);
  const [autoCrmResumeAi, setAutoCrmResumeAi] = useState(false);
  const [autoCrmRepeatOrderMode, setAutoCrmRepeatOrderMode] = useState<
    "confirm_existing" | "ask_full"
  >("confirm_existing");
  const [autoCrmRoLayerMode, setAutoCrmRoLayerMode] = useState<"preserve" | "reset">("preserve");
  const [autoCrmAiRulesMode, setAutoCrmAiRulesMode] = useState<"append" | "custom">("append");
  const [autoCrmAiGuideline, setAutoCrmAiGuideline] = useState("");
  const [crmAiErrorAction, setCrmAiErrorAction] = useState<"crm_need_human" | "template">(
    "crm_need_human"
  );
  const [crmAiFallbackMessage, setCrmAiFallbackMessage] = useState(
    "Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?"
  );
  const [crmMaxDaysAge, setCrmMaxDaysAge] = useState("35");
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState(7);
  const [crmCustomCatalogEnabled, setCrmCustomCatalogEnabled] = useState(false);
  const [crmCustomCatalogMinLayer, setCrmCustomCatalogMinLayer] = useState(1);
  const [crmCustomCatalog, setCrmCustomCatalog] = useState("");
  const [crmCustomCatalogRules, setCrmCustomCatalogRules] = useState<CrmCatalogRule[]>([]);
  const [crmStartTime, setCrmStartTime] = useState("08:00");
  const [crmEndTime, setCrmEndTime] = useState("21:00");
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [crmRequireLabel, setCrmRequireLabel] = useState("");
  const [crmApplyLabel, setCrmApplyLabel] = useState("");
  const [crmLayers, setCrmLayers] = useState<CrmLayer[]>(DEFAULT_CRM_LAYERS);
  const [layersRawMode, setLayersRawMode] = useState(false);
  const [layersRawDraft, setLayersRawDraft] = useState("");
  const layersRawModeRef = useRef(false);
  layersRawModeRef.current = layersRawMode;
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
          timezoneOffsetHours,
          autoCrmSkipNeedHuman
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
    autoCrmSkipNeedHuman,
  ]);

  const filteredContacts = useMemo(() => {
    const maxLayers = Math.max(1, crmLayers.length);
    const q = deferredSearch.trim().toLowerCase();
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
          timezoneOffsetHours,
          autoCrmSkipNeedHuman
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
          timezoneOffsetHours,
          autoCrmSkipNeedHuman
        );
        if (cd.ready) return false;
      }
      if (filter === "completed" && step < maxLayers) return false;
      if (filter === "paused" && c.crm_enabled) return false;

      if (stepFilter !== "all" && step !== Number(stepFilter)) return false;
      if (labelFilter === "none" && (c.labels?.length ?? 0) > 0) return false;
      if (
        labelFilter !== "all" &&
        labelFilter !== "none" &&
        !(c.labels ?? []).some((lb) => String(lb.id) === labelFilter)
      ) {
        return false;
      }
      if (sourceFilter !== "all" && c.source !== sourceFilter) return false;

      if (dateFilter !== "all" && c.last_order_at) {
        if (dateFilter === "custom") {
          if (!matchesCustomDateRange(c.last_order_at, "custom", crmStartDate, crmEndDate)) {
            return false;
          }
        } else {
          const refIso = c.last_order_at;
          const refMs = new Date(refIso.includes("T") ? refIso : `${refIso.replace(" ", "T")}Z`).getTime();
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
    deferredSearch,
    filter,
    stepFilter,
    labelFilter,
    sourceFilter,
    dateFilter,
    crmStartDate,
    crmEndDate,
    sortBy,
    crmLayers,
    nowMs,
    autoCrmEnabled,
    autoCrmHoursEnabled,
    crmStartTime,
    autoCrmSkipSunday,
    timezoneOffsetHours,
    autoCrmSkipNeedHuman,
  ]);

  useEffect(() => {
    setCrmPage(1);
  }, [deferredSearch, filter, stepFilter, labelFilter, sourceFilter, dateFilter, crmStartDate, crmEndDate, sortBy]);

  const crmTotalPages = Math.max(1, Math.ceil(filteredContacts.length / crmPageSize));
  const safeCrmPage = Math.min(crmPage, crmTotalPages);
  const paginatedContacts = useMemo(() => {
    const start = (safeCrmPage - 1) * crmPageSize;
    return filteredContacts.slice(start, start + crmPageSize);
  }, [filteredContacts, safeCrmPage, crmPageSize]);

  const rawFetchMetrics = useCallback(async () => {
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

  const rawFetchContactsRef = useRef(fetchContacts);
  rawFetchContactsRef.current = fetchContacts;
  const rawFetchMetricsRef = useRef(rawFetchMetrics);
  rawFetchMetricsRef.current = rawFetchMetrics;

  const crmThrottle = useMemo(
    () =>
      createThrottledRefresh(
        async () => {
          await Promise.all([rawFetchContactsRef.current(), rawFetchMetricsRef.current()]);
        },
        { debounceMs: 900, minIntervalMs: 4_500 }
      ),
    []
  );

  useEffect(() => {
    return () => crmThrottle.dispose();
  }, [crmThrottle]);

  const fetchMetrics = useCallback(() => rawFetchMetricsRef.current(), []);

  useEffect(() => {
    void fetchContacts();
  }, [fetchContacts]);

  useEffect(() => {
    void rawFetchMetrics();
  }, [rawFetchMetrics]);

  useEffect(() => {
    if (isActive && (subTab === "dashboard" || subTab === "contacts") && dirtyRef.current) {
      dirtyRef.current = false;
      void crmThrottle.runImmediate();
    }
  }, [isActive, subTab, crmThrottle]);

  useAppRefresh(
    "crm",
    () => {
      void crmThrottle.runImmediate();
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    },
    isActive
  );

  useEffect(() => {
    const applySettings = (settings: Record<string, string>) => {
      setAutoCrmEnabled(settings.auto_crm_enabled === "true");
      setCrmAiEnabled(settings.crm_ai_enabled !== "false");
      if (settings.auto_crm_cooldown_seconds) {
        setCrmCooldownSec(settings.auto_crm_cooldown_seconds);
      }
      setAutoCrmHoursEnabled(settings.auto_crm_hours_enabled !== "false");
      setAutoCrmSkipSunday(settings.auto_crm_skip_sunday === "true");
      setAutoCrmEscalateOnReply(settings.auto_crm_escalate_on_reply !== "false");
      setAutoCrmSkipNeedHuman(settings.auto_crm_skip_need_human === "true");
      setAutoCrmResumeAi(settings.auto_crm_resume_ai === "true");
      setAutoCrmRepeatOrderMode(
        settings.auto_crm_repeat_order_mode === "ask_full" ? "ask_full" : "confirm_existing"
      );
      setAutoCrmRoLayerMode(
        settings.auto_crm_ro_layer_mode === "reset" ? "reset" : "preserve"
      );
      setAutoCrmAiRulesMode(
        settings.auto_crm_ai_rules_mode === "custom" ? "custom" : "append"
      );
      setAutoCrmAiGuideline(settings.auto_crm_ai_guideline ?? "");
      setCrmAiErrorAction(
        settings.crm_ai_error_action === "template" ? "template" : "crm_need_human"
      );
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
      const parsedCatalogRules = parseCrmCatalogRulesFromSettings(settings);
      setCrmCustomCatalogRules(parsedCatalogRules);
      setCrmCustomCatalogEnabled(
        parsedCatalogRules.some((r) => r.enabled) ||
          settings.auto_crm_custom_catalog_enabled === "true"
      );
      setCrmCustomCatalogMinLayer(
        Math.max(1, Math.floor(Number(settings.auto_crm_custom_catalog_min_layer ?? 1) || 1))
      );
      setCrmCustomCatalog(settings.auto_crm_custom_catalog ?? "");
      if (settings.auto_crm_start_time) {
        setCrmStartTime(settings.auto_crm_start_time);
      }
      if (settings.auto_crm_end_time) {
        setCrmEndTime(settings.auto_crm_end_time);
      }
      setCrmRequireLabel(settings.auto_crm_require_label ?? "");
      setCrmApplyLabel(settings.auto_crm_apply_label_name ?? "");
      if (settings.auto_crm_rules && !layersRawModeRef.current) {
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
    const scheduleContactsRefresh = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (!isActiveRef.current || (subTabRef.current !== "dashboard" && subTabRef.current !== "contacts")) {
        dirtyRef.current = true;
        return;
      }
      crmThrottle.trigger();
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
      crmThrottle.cancel();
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
  }, [crmThrottle]);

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

  const handleToggleLayersRawMode = () => {
    if (!layersRawMode) {
      setLayersRawDraft(serializeCrmLayersRaw(crmLayers));
      setLayersRawMode(true);
      return;
    }
    try {
      const parsed = parseCrmLayersRaw(layersRawDraft);
      setCrmLayers(parsed);
      setLayersRawMode(false);
    } catch (err) {
      toast({
        type: "error",
        title: "Teks mentah belum valid",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const sourceLayers = layersRawMode
        ? parseCrmLayersRaw(layersRawDraft)
        : crmLayers;
      const cleanLayers = sourceLayers
        .map((l) => ({
          id: l.id,
          delayDays: Math.min(365, Math.max(1, Number(l.delayDays) || 1)),
          mode: l.mode,
          message: l.message.trim(),
          ...(l.imageUrl?.trim() ? { imageUrl: l.imageUrl.trim() } : {}),
        }))
        .filter((l) => l.mode === "ai" || l.message.length > 0 || Boolean(l.imageUrl))
        .sort((a, b) => a.delayDays - b.delayDays);

      if (cleanLayers.length === 0) {
        throw new Error("Minimal harus ada 1 layer CRM yang valid.");
      }

      await api.updateSettings({
        auto_crm_enabled: String(autoCrmEnabled),
        crm_ai_enabled: String(crmAiEnabled),
        auto_crm_cooldown_seconds: String(
          Math.min(120, Math.max(5, Number(crmCooldownSec) || 12))
        ),
        auto_crm_hours_enabled: String(autoCrmHoursEnabled),
        auto_crm_skip_sunday: String(autoCrmSkipSunday),
        auto_crm_escalate_on_reply: String(autoCrmEscalateOnReply),
        auto_crm_skip_need_human: String(autoCrmSkipNeedHuman),
        auto_crm_resume_ai: String(autoCrmResumeAi),
        auto_crm_repeat_order_mode: autoCrmRepeatOrderMode,
        auto_crm_ro_layer_mode: autoCrmRoLayerMode,
        auto_crm_ai_rules_mode: autoCrmAiRulesMode,
        auto_crm_ai_guideline: autoCrmAiGuideline,
        crm_ai_error_action: crmAiErrorAction,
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
      if (layersRawMode) {
        setLayersRawDraft(serializeCrmLayersRaw(cleanLayers));
      }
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

  const activeCrmFilterCount =
    (stepFilter !== "all" ? 1 : 0) +
    (labelFilter !== "all" ? 1 : 0) +
    (sourceFilter !== "all" ? 1 : 0) +
    (dateFilter !== "all" ? 1 : 0) +
    (sortBy !== "latest" ? 1 : 0);

  return (
    <div className="space-y-3 sm:space-y-4">
      <div className="hidden flex-wrap items-center justify-between gap-3 sm:flex">
        <SegmentedControl
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "dashboard", label: "Dashboard CRM" },
            { value: "contacts", label: "Daftar Pelanggan CRM" },
            { value: "layers", label: "Layer & Pesan" },
            { value: "config", label: "Konfigurasi" },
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

      {/* Mobile Native Sub-Tab Bar & Compact Auto CRM Pill */}
      <div className="space-y-2.5 sm:hidden">
        <div className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-card px-3 py-2 shadow-2xs">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                autoCrmEnabled ? "bg-emerald-500" : "bg-muted-foreground/40"
              }`}
            />
            <span className="truncate text-xs font-semibold text-foreground">
              {autoCrmEnabled ? "Auto CRM Aktif" : "Auto CRM Nonaktif"}
            </span>
            {crmTabCounts.ready > 0 && (
              <span className="shrink-0 rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                {crmTabCounts.ready} siap
              </span>
            )}
          </div>
          <Switch
            compactOnMobile
            checked={autoCrmEnabled}
            disabled={togglingAutoCrm}
            onCheckedChange={(v) => void handleToggleAutoCrm(v)}
          />
        </div>

        <div className="grid grid-cols-5 gap-1 rounded-xl border border-border bg-muted/60 p-1">
          {(
            [
              { value: "dashboard", label: "Ringkasan" },
              { value: "contacts", label: "Kontak" },
              { value: "layers", label: "Layer" },
              { value: "config", label: "Aturan" },
              { value: "catalog", label: crmCustomCatalogEnabled ? "Katalog*" : "Katalog" },
            ] as const
          ).map((t) => {
            const active = subTab === t.value;
            return (
              <button
                key={t.value}
                type="button"
                onClick={() => setSubTab(t.value)}
                className={`rounded-lg px-1 py-1.5 text-center text-[11px] font-semibold leading-tight transition-all ${
                  active
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>
      </div>

      {subTab === "dashboard" ? (
        <CrmDashboardTab
          metrics={metrics}
          metricsRange={metricsRange}
          setMetricsRange={setMetricsRange}
          metricsStartDate={metricsStartDate}
          setMetricsStartDate={setMetricsStartDate}
          metricsEndDate={metricsEndDate}
          setMetricsEndDate={setMetricsEndDate}
          crmTabCounts={crmTabCounts}
          setFilter={setFilter}
          setStepFilter={setStepFilter}
          setSubTab={setSubTab}
        />
      ) : subTab === "contacts" ? (
        <div className={`space-y-3 sm:space-y-4 ${selectedIds.length > 0 ? "pb-24 md:pb-0" : ""}`}>
          {/* Mobile Search + Sync + Filter Sheet Trigger */}
          <div className="space-y-2.5 rounded-2xl border border-border bg-card p-3 shadow-xs sm:hidden">
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama, WA, atau chat..."
                  className="h-9 w-full rounded-xl border border-input bg-muted/40 pr-8 pl-9 text-[13px] text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none"
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Hapus pencarian"
                    onClick={() => setSearch("")}
                    className="absolute top-2.5 right-2.5 text-muted-foreground hover:text-foreground"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </div>
              <button
                type="button"
                disabled={syncing}
                onClick={() => void handleSyncOrders()}
                aria-label="Sinkron Pesanan & Label"
                className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-background text-foreground hover:bg-muted disabled:opacity-50"
              >
                <RefreshCw className={`h-4 w-4 ${syncing ? "animate-spin" : ""}`} />
              </button>
              <button
                type="button"
                onClick={() => setMobileCrmFilterOpen(true)}
                className={`relative inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium ${
                  activeCrmFilterCount > 0
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : "border-border bg-background text-foreground"
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
                <span>Filter</span>
                {activeCrmFilterCount > 0 && (
                  <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                    {activeCrmFilterCount}
                  </span>
                )}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: "ready", label: "Siap Kirim" },
                  { id: "active", label: "Terjadwal" },
                  { id: "paused", label: "Dijeda" },
                  { id: "completed", label: "Selesai" },
                  { id: "all", label: "Semua" },
                ] as const
              ).map((tab) => {
                const active = filter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setFilter(tab.id)}
                    className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      active
                        ? "border-primary/40 bg-primary/15 text-primary"
                        : "border-border bg-muted/40 text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <span>{tab.label}</span>
                    <span className="font-mono text-[10px] opacity-80">{crmTabCounts[tab.id]}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Desktop Toolbar */}
          <div className="hidden space-y-3 rounded-2xl border border-border bg-card p-4 shadow-xs sm:block">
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
                value={labelFilter}
                onChange={setLabelFilter}
                className="bg-muted/40"
                options={[
                  { value: "all", label: "Semua Label WA" },
                  { value: "none", label: "Tanpa Label" },
                  ...waLabels.map((lb) => ({ value: String(lb.id), label: lb.name })),
                ]}
              />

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
                labelFilter !== "all" ||
                sourceFilter !== "all" ||
                dateFilter !== "all") && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setFilter("all");
                    setStepFilter("all");
                    setLabelFilter("all");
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
            <>
              <div className="hidden flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-2.5 md:flex">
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
                  variant="outline"
                  disabled={applyingBulkStep || sendingBulkCrm}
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
                  {applyingBulkStep ? "Menyimpan..." : "Atur Tahap"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={applyingBulkStep || sendingBulkCrm}
                  onClick={async () => {
                    setApplyingBulkStep(true);
                    try {
                      const res = await api.bulkUpdateCrmEnabled(selectedIds, false);
                      const idSet = new Set(selectedIds);
                      setContacts((prev) =>
                        prev.map((c) => (idSet.has(c.id) ? { ...c, crm_enabled: 0 } : c))
                      );
                      setSelectedIds([]);
                      toast({
                        type: "success",
                        title: `${res.updated} kontak CRM dijeda`,
                      });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal menjeda CRM terpilih",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setApplyingBulkStep(false);
                    }
                  }}
                  className="h-8 border-amber-500/40 text-xs text-amber-600 hover:bg-amber-500/10 dark:text-amber-400"
                >
                  <Pause className="h-3.5 w-3.5" />
                  Jeda CRM
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={applyingBulkStep || sendingBulkCrm}
                  onClick={async () => {
                    setApplyingBulkStep(true);
                    try {
                      const res = await api.bulkUpdateCrmEnabled(selectedIds, true);
                      const idSet = new Set(selectedIds);
                      setContacts((prev) =>
                        prev.map((c) => (idSet.has(c.id) ? { ...c, crm_enabled: 1 } : c))
                      );
                      setSelectedIds([]);
                      toast({
                        type: "success",
                        title: `${res.updated} kontak CRM dilanjutkan`,
                      });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal melanjutkan CRM terpilih",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setApplyingBulkStep(false);
                    }
                  }}
                  className="h-8 border-emerald-500/40 text-xs text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"
                >
                  <Play className="h-3.5 w-3.5" />
                  Lanjutkan CRM
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={applyingBulkStep || sendingBulkCrm}
                  onClick={async () => {
                    setSendingBulkCrm(true);
                    let okCount = 0;
                    let lastErr: string | undefined;
                    try {
                      for (const id of selectedIds) {
                        try {
                          const res = await api.sendCrmContactNow(id);
                          setContacts((prev) =>
                            prev.map((item) => (item.id === id ? res.contact : item))
                          );
                          okCount++;
                        } catch (err) {
                          lastErr = err instanceof Error ? err.message : "Gagal mengirim";
                        }
                      }
                      if (okCount > 0) {
                        setSelectedIds([]);
                        toast({
                          type: "success",
                          title: `${okCount} pesan CRM dikirim`,
                        });
                      }
                      if (lastErr && okCount < selectedIds.length) {
                        toast({
                          type: "error",
                          title: "Sebagian/semua gagal dikirim",
                          description: lastErr,
                        });
                      }
                    } finally {
                      setSendingBulkCrm(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <Send className="h-3.5 w-3.5" />
                  {sendingBulkCrm ? "Mengirim..." : "Kirim Sekarang"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={applyingBulkStep}
                  onClick={async () => {
                    setApplyingBulkStep(true);
                    try {
                      const res = await api.bulkUnenrollCrmContacts(selectedIds, true);
                      const removedSet = new Set(selectedIds);
                      setContacts((prev) => prev.filter((c) => !removedSet.has(c.id)));
                      setSelectedIds([]);
                      toast({
                        type: "success",
                        title: `${res.deleted} kontak dikeluarkan dari CRM`,
                        description: "Label pemicu WA di chat terkait juga ikut dibersihkan.",
                      });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal mengeluarkan kontak CRM",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setApplyingBulkStep(false);
                    }
                  }}
                  className="h-8 border-destructive/40 text-xs text-destructive hover:bg-destructive/10"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  Keluarkan (+ Lepas Label)
                </Button>
              </div>
              </div>

              {/* Mobile Floating Bulk Action Bar */}
              <div className="animate-sheet-up fixed right-3 bottom-[calc(4.15rem+env(safe-area-inset-bottom))] left-3 z-30 rounded-2xl border border-border bg-card/95 p-2.5 shadow-xl backdrop-blur-xs md:hidden">
                <div className="mb-2 flex items-center justify-between gap-2 px-1">
                  <span className="text-xs font-semibold text-primary">
                    {selectedIds.length} pelanggan dipilih
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedIds([])}
                    className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-muted-foreground hover:bg-muted"
                  >
                    <X className="h-3 w-3" /> Batal
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={applyingBulkStep || sendingBulkCrm}
                    onClick={() => setMobileBulkStepOpen(true)}
                    className="h-8 shrink-0 px-2.5 text-[11px]"
                  >
                    Atur Tahap
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={applyingBulkStep || sendingBulkCrm}
                    onClick={async () => {
                      setApplyingBulkStep(true);
                      try {
                        const res = await api.bulkUpdateCrmEnabled(selectedIds, false);
                        const idSet = new Set(selectedIds);
                        setContacts((prev) =>
                          prev.map((c) => (idSet.has(c.id) ? { ...c, crm_enabled: 0 } : c))
                        );
                        setSelectedIds([]);
                        toast({
                          type: "success",
                          title: `${res.updated} kontak CRM dijeda`,
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal menjeda CRM terpilih",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setApplyingBulkStep(false);
                      }
                    }}
                    className="h-8 shrink-0 border-amber-500/40 px-2.5 text-[11px] text-amber-600 dark:text-amber-400"
                  >
                    <Pause className="h-3 w-3" />
                    Jeda
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={applyingBulkStep || sendingBulkCrm}
                    onClick={async () => {
                      setApplyingBulkStep(true);
                      try {
                        const res = await api.bulkUpdateCrmEnabled(selectedIds, true);
                        const idSet = new Set(selectedIds);
                        setContacts((prev) =>
                          prev.map((c) => (idSet.has(c.id) ? { ...c, crm_enabled: 1 } : c))
                        );
                        setSelectedIds([]);
                        toast({
                          type: "success",
                          title: `${res.updated} kontak CRM dilanjutkan`,
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal melanjutkan CRM terpilih",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setApplyingBulkStep(false);
                      }
                    }}
                    className="h-8 shrink-0 border-emerald-500/40 px-2.5 text-[11px] text-emerald-600 dark:text-emerald-400"
                  >
                    <Play className="h-3 w-3" />
                    Lanjut
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={applyingBulkStep || sendingBulkCrm}
                    onClick={async () => {
                      setSendingBulkCrm(true);
                      let okCount = 0;
                      let lastErr: string | undefined;
                      try {
                        for (const id of selectedIds) {
                          try {
                            const res = await api.sendCrmContactNow(id);
                            setContacts((prev) =>
                              prev.map((item) => (item.id === id ? res.contact : item))
                            );
                            okCount++;
                          } catch (err) {
                            lastErr = err instanceof Error ? err.message : "Gagal mengirim";
                          }
                        }
                        if (okCount > 0) {
                          setSelectedIds([]);
                          toast({ type: "success", title: `${okCount} pesan CRM dikirim` });
                        }
                        if (lastErr && okCount < selectedIds.length) {
                          toast({
                            type: "error",
                            title: "Sebagian/semua gagal dikirim",
                            description: lastErr,
                          });
                        }
                      } finally {
                        setSendingBulkCrm(false);
                      }
                    }}
                    className="h-8 shrink-0 px-2.5 text-[11px]"
                  >
                    <Send className="h-3 w-3" />
                    {sendingBulkCrm ? "Kirim..." : "Kirim"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={applyingBulkStep}
                    onClick={async () => {
                      setApplyingBulkStep(true);
                      try {
                        const res = await api.bulkUnenrollCrmContacts(selectedIds, true);
                        const removedSet = new Set(selectedIds);
                        setContacts((prev) => prev.filter((c) => !removedSet.has(c.id)));
                        setSelectedIds([]);
                        toast({
                          type: "success",
                          title: `${res.deleted} kontak dikeluarkan dari CRM`,
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal mengeluarkan kontak CRM",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setApplyingBulkStep(false);
                      }
                    }}
                    className="h-8 shrink-0 border-destructive/40 px-2.5 text-[11px] text-destructive"
                  >
                    <Trash2 className="h-3 w-3" />
                    Keluarkan
                  </Button>
                </div>
              </div>
            </>
          )}

          <TablePaginationBar
            compact
            page={safeCrmPage}
            totalPages={crmTotalPages}
            totalItems={filteredContacts.length}
            pageSize={crmPageSize}
            onPageChange={setCrmPage}
            onPageSizeChange={(next) => {
              setCrmPageSize(next);
              setCrmPage(1);
              localStorage.setItem("minai_crm_page_size", String(next));
            }}
          />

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
                {isDesktopMd ? (
                <div className="overflow-x-auto">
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
                        const lastCrmSentLabel =
                          currentStep > 0 ? formatLayerSentAt(c.last_crm_at) : null;
                        const cd = formatCrmCountdown(
                          c,
                          crmLayers,
                          nowMs,
                          autoCrmEnabled,
                          autoCrmHoursEnabled,
                          crmStartTime,
                          autoCrmSkipSunday,
                          timezoneOffsetHours,
                          autoCrmSkipNeedHuman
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
                                  <WaLabelPills labels={c.labels} maxVisible={2} className="mt-1" />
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
                              {c.last_message_at && !c.last_message_at.startsWith("1970-") && (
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
                                    hour12: false,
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
                                {lastCrmSentLabel && (
                                  <div className="pl-1 text-[10px] text-muted-foreground/85">
                                    Terakhir kirim: {lastCrmSentLabel}
                                  </div>
                                )}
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
                ) : (
                /* Mobile Card List */
                <div className="divide-y divide-border/60">
                  <div className="flex items-center justify-between bg-muted/30 px-3.5 py-2.5">
                    <span className="text-xs font-semibold text-foreground">
                      Kontak CRM ({filteredContacts.length})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          filteredContacts.length > 0 &&
                          filteredContacts.every((c) => selectedIds.includes(c.id))
                        ) {
                          setSelectedIds([]);
                        } else {
                          setSelectedIds(filteredContacts.map((c) => c.id));
                        }
                      }}
                      className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-muted"
                    >
                      {filteredContacts.length > 0 &&
                      filteredContacts.every((c) => selectedIds.includes(c.id))
                        ? "Batal Pilih"
                        : "Pilih Semua"}
                    </button>
                  </div>
                  {paginatedContacts.map((c) => {
                    const isChecked = selectedIds.includes(c.id);
                    const displayName = c.name || "Tanpa Nama";
                    const currentStep = Math.min(c.crm_step ?? 0, crmLayers.length);
                    const lastCrmSentLabel =
                      currentStep > 0 ? formatLayerSentAt(c.last_crm_at) : null;
                    const cd = formatCrmCountdown(
                      c,
                      crmLayers,
                      nowMs,
                      autoCrmEnabled,
                      autoCrmHoursEnabled,
                      crmStartTime,
                      autoCrmSkipSunday,
                      timezoneOffsetHours,
                      autoCrmSkipNeedHuman
                    );
                    return (
                      <div
                        key={c.id}
                        className={`space-y-2.5 p-3.5 transition-colors ${
                          isChecked ? "bg-primary/5" : ""
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <label className="relative mt-1 flex h-4.5 w-4.5 shrink-0 cursor-pointer items-center justify-center">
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
                              className="peer sr-only"
                            />
                            <span className="flex h-4 w-4 items-center justify-center rounded border border-input bg-background transition-colors peer-checked:border-primary peer-checked:bg-primary">
                              {isChecked && <Check className="h-3 w-3 text-primary-foreground" />}
                            </span>
                          </label>
                          <LeadAvatar name={displayName} avatarUrl={c.avatar_url} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <p className="truncate text-sm font-semibold text-foreground">
                                    {displayName}
                                  </p>
                                  <span className="shrink-0 rounded-md border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    {c.source === "order"
                                      ? "Order"
                                      : c.source === "import"
                                        ? "Import"
                                        : "Manual"}
                                  </span>
                                </div>
                                <p className="font-mono text-[11px] text-muted-foreground">
                                  +{c.phone} &bull; Order {formatDateShort(c.last_order_at)}
                                </p>
                              </div>
                              <CrmStepDropdown
                                compact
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
                                    toast({ type: "success", title: "Tahap CRM diperbarui" });
                                  } catch (err) {
                                    toast({
                                      type: "error",
                                      title: "Gagal mengubah tahap CRM",
                                      description: err instanceof Error ? err.message : undefined,
                                    });
                                  }
                                }}
                              />
                            </div>

                            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                              <span
                                className={`inline-flex items-center gap-1 font-medium ${
                                  cd.ready
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : "text-muted-foreground"
                                }`}
                              >
                                <Clock className="h-3 w-3 shrink-0" />
                                <span>{cd.text}</span>
                              </span>
                              {lastCrmSentLabel && (
                                <span className="text-[10px] text-muted-foreground/80">
                                  &bull; Kirim {lastCrmSentLabel}
                                </span>
                              )}
                            </div>

                            {c.last_message_preview && (
                              <p className="mt-1 truncate text-[11px] text-muted-foreground">
                                <span className="font-medium text-foreground/75">
                                  {c.last_sender === "customer"
                                    ? "Pelanggan"
                                    : c.last_sender === "bot"
                                      ? "Bot/CRM"
                                      : "Admin"}
                                  :{" "}
                                </span>
                                {c.last_message_preview}
                              </p>
                            )}

                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <WaLabelPills labels={c.labels} maxVisible={2} />
                              <div className="ml-auto flex items-center gap-1.5">
                                {c.lead_id ? (
                                  <button
                                    type="button"
                                    onClick={() => setDrawerLeadId(c.lead_id)}
                                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-border bg-background px-2 text-[11px] font-medium text-foreground hover:bg-muted"
                                  >
                                    <MessageSquare className="h-3 w-3" /> Chat
                                  </button>
                                ) : null}
                                {currentStep < crmLayers.length && (
                                  <button
                                    type="button"
                                    disabled={sendingContactId === c.id}
                                    onClick={async () => {
                                      setSendingContactId(c.id);
                                      try {
                                        const res = await api.sendCrmContactNow(c.id);
                                        setContacts((prev) =>
                                          prev.map((item) =>
                                            item.id === c.id ? res.contact : item
                                          )
                                        );
                                        toast({ type: "success", title: "Pesan CRM dikirim" });
                                      } catch (err) {
                                        toast({
                                          type: "error",
                                          title: "Gagal mengirim CRM",
                                          description:
                                            err instanceof Error ? err.message : undefined,
                                        });
                                      } finally {
                                        setSendingContactId(null);
                                      }
                                    }}
                                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-2 text-[11px] font-medium text-emerald-700 hover:bg-emerald-500/20 disabled:opacity-50 dark:text-emerald-300"
                                  >
                                    {sendingContactId === c.id ? (
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                      <Send className="h-3 w-3" />
                                    )}
                                    Kirim
                                  </button>
                                )}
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
                                  className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-border bg-background px-2 text-[11px] font-medium text-foreground hover:bg-muted"
                                >
                                  {c.crm_enabled ? (
                                    <>
                                      <Pause className="h-3 w-3 text-amber-500" /> Jeda
                                    </>
                                  ) : (
                                    <>
                                      <Play className="h-3 w-3 text-emerald-500" /> Lanjut
                                    </>
                                  )}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
                )}
              </>
            )}
          </div>

          <TablePaginationBar
            page={safeCrmPage}
            totalPages={crmTotalPages}
            totalItems={filteredContacts.length}
            pageSize={crmPageSize}
            onPageChange={setCrmPage}
            onPageSizeChange={(next) => {
              setCrmPageSize(next);
              setCrmPage(1);
              localStorage.setItem("minai_crm_page_size", String(next));
            }}
          />
        </div>
      ) : subTab === "config" ? (
        <form onSubmit={handleSaveRules} className="max-w-4xl space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>Konfigurasi CRM Repeat Order</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Atur jeda aman, jam kirim CRM, batas umur order, perilaku AI CRM, dan auto-labeling.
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

                <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/20 p-3 sm:col-span-2">
                  <div>
                    <p className="text-xs font-medium">Jeda Layer CRM Saat Status Butuh Admin</p>
                    <p className="text-[11px] text-muted-foreground">
                      Jika aktif, jadwal kirim layer CRM ditahan sementara selama status chat Butuh Admin / CRM Butuh Admin. Jika mati (default), layer CRM tetap terkirim sesuai jadwal tanpa peduli siapa yang terakhir chat.
                    </p>
                  </div>
                  <Switch
                    checked={autoCrmSkipNeedHuman}
                    onCheckedChange={setAutoCrmSkipNeedHuman}
                  />
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                  <label className="text-xs font-medium">Saat AI CRM Gagal / Error</label>
                  <CustomSelect
                    value={crmAiErrorAction}
                    onChange={(val) =>
                      setCrmAiErrorAction(val as "crm_need_human" | "template")
                    }
                    className="w-full"
                    options={[
                      {
                        value: "crm_need_human",
                        label: "Tandai CRM Butuh Admin (Jangan Kirim Pesan)",
                      },
                      {
                        value: "template",
                        label: "Kirim Pesan Fallback Template",
                      },
                    ]}
                  />
                  <p className="text-[11px] text-muted-foreground">
                    {crmAiErrorAction === "crm_need_human"
                      ? "Lebih aman: tidak mengirim pesan template ke customer, otomatis dialihkan ke CRM Butuh Admin & beri tahu admin."
                      : "Mengirim pesan template di bawah jika AI gagal menghasilkan pesan."}
                  </p>
                  {crmAiErrorAction === "template" && (
                    <div className="space-y-1 pt-1">
                      <Input
                        value={crmAiFallbackMessage}
                        onChange={(e) => setCrmAiFallbackMessage(e.target.value)}
                        placeholder="Halo Kak {nama} 😊 Apa kabar? Ada yang bisa kami bantu hari ini?"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Gunakan <code>{"{nama}"}</code> untuk nama customer atau <code>{"{cs}"}</code> untuk nama CS.
                      </p>
                    </div>
                  )}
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
                    <div className="space-y-1 sm:col-span-2">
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
                  </div>
                )}

                <div className="space-y-1 border-t border-primary/15 pt-3">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Perilaku Layer CRM Saat Repeat Order (RO)
                  </label>
                  <CustomSelect
                    value={autoCrmRoLayerMode}
                    onChange={(val) => setAutoCrmRoLayerMode(val as "preserve" | "reset")}
                    className="w-full"
                    options={[
                      {
                        value: "preserve",
                        label: "Lanjut Layer Berikutnya (Tidak Reset ke Layer 0)",
                      },
                      {
                        value: "reset",
                        label: "Reset ke Layer 0 (Ulang dari Layer #1)",
                      },
                    ]}
                  />
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-border bg-secondary/15 p-3.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="text-xs font-semibold">Instruksi &amp; Kontrol AI Khusus CRM (After-Sales)</p>
                    <p className="text-[11px] text-muted-foreground">
                      Balasan otomatis AI untuk pelanggan CRM bisa dinyalakan/dimatikan terpisah dari AI Akuisisi, dan otomatis memakai mode santai pasca-order.
                    </p>
                  </div>
                  <Switch
                    checked={crmAiEnabled}
                    onCheckedChange={setCrmAiEnabled}
                    label="Aktifkan AI CRM"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Mode Instruksi AI CRM
                  </label>
                  <CustomSelect
                    value={autoCrmAiRulesMode}
                    onChange={(val) => setAutoCrmAiRulesMode(val as "append" | "custom")}
                    className="w-full"
                    options={[
                      {
                        value: "append",
                        label: "Gabung Aturan CS Utama + Tambahan CRM (Disarankan)",
                      },
                      {
                        value: "custom",
                        label: "Instruksi AI Khusus CRM Terpisah (Ganti Aturan Lead FB)",
                      },
                    ]}
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      {autoCrmAiRulesMode === "custom"
                        ? "Isi Instruksi AI Khusus CRM (Menggantikan Aturan CS Utama)"
                        : "Panduan Tambahan AI Khusus CRM (Opsional)"}
                    </label>
                    <div className="flex flex-wrap gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setAutoCrmAiGuideline((prev) =>
                            prev.trim()
                              ? `${prev.trim()}\nSaat pelanggan memberi testimoni positif atau ucapan terima kasih, syukuri dan jaga kedekatan saja tanpa menawarkan order atau meminta jumlah cup kecuali pelanggan sendiri yang meminta repeat order.`
                              : "Saat pelanggan memberi testimoni positif atau ucapan terima kasih, syukuri dan jaga kedekatan saja tanpa menawarkan order atau meminta jumlah cup kecuali pelanggan sendiri yang meminta repeat order."
                          )
                        }
                        className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
                      >
                        + Soft After-Sales
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setAutoCrmAiGuideline((prev) =>
                            prev.trim()
                              ? `${prev.trim()}\nJika pelanggan menanyakan stok atau berniat pesan ulang, bantu dengan cepat, tekankan gratis ongkir Jabodetabek & paket hemat 2-3 Cup.`
                              : "Jika pelanggan menanyakan stok atau berniat pesan ulang, bantu dengan cepat, tekankan gratis ongkir Jabodetabek & paket hemat 2-3 Cup."
                          )
                        }
                        className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] text-muted-foreground hover:border-primary/40 hover:text-foreground"
                      >
                        + Info Repeat Order
                      </button>
                    </div>
                  </div>
                  <Textarea
                    rows={4}
                    value={autoCrmAiGuideline}
                    onChange={(e) => setAutoCrmAiGuideline(e.target.value)}
                    placeholder={
                      autoCrmAiRulesMode === "custom"
                        ? "Tulis identitas CS, gaya sapaan ramah pasca-order, dan alur melayani testimoni maupun repeat order khusus pelanggan CRM..."
                        : "Contoh: Fokus jaga silaturahmi, apresiasi testimoni pelanggan dengan hangat, dan hanya bahas repeat order bila pelanggan duluan menanyakan..."
                    }
                    className="min-h-[88px] text-[13px] leading-snug sm:text-xs"
                  />
                </div>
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
            </CardContent>
          </Card>

          <Button type="submit" disabled={savingRules} className="w-full sm:w-auto">
            <Save className="h-4 w-4" />
            {savingRules ? "Menyimpan..." : "Simpan Konfigurasi CRM"}
          </Button>
        </form>
      ) : subTab === "layers" ? (
        <form onSubmit={handleSaveRules} className="max-w-3xl space-y-4">
          <Card>
            <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>Layer &amp; Pesan CRM (1–30 Hari)</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Atur jadwal hari, mode AI/Manual, isi pesan, dan gambar opsional tiap layer CRM.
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
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium text-muted-foreground">
                  Total {crmLayers.length} layer CRM (urut otomatis berdasarkan hari)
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
                          ? { type: "success", title: "Teks mentah CRM disalin" }
                          : { type: "error", title: "Gagal menyalin teks mentah" }
                      );
                    }}
                  >
                    <Copy className="h-3.5 w-3.5" /> Salin Teks
                  </Button>
                )}
              </div>

              {layersRawMode ? (
                <section key="crm-layers-raw" className="space-y-2">
                  <div className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
                    Format JSON array layer CRM: <code>delayDays</code> (hari ke 1–365 setelah order/pemicu terakhir),{" "}
                    <code>mode</code> (<code>&quot;manual&quot;</code> / <code>&quot;ai&quot;</code>), <code>message</code> (mendukung{" "}
                    <code>{"{nama}"}</code> &amp; <code>{"{cs}"}</code>), dan <code>imageUrl</code> (opsional).
                  </div>
                  <Textarea
                    value={layersRawDraft}
                    onChange={(e) => setLayersRawDraft(e.target.value)}
                    className="min-h-[320px] font-mono text-[13px] leading-relaxed sm:min-h-[400px] sm:text-xs"
                    placeholder='[{"id":"crm-1","delayDays":1,"mode":"manual","message":"..."}]'
                  />
                </section>
              ) : (
                <div key="crm-layers-visual" className="space-y-3">
                  {crmLayers.map((layer, idx) => (
                    <div
                      key={`${layer.id}-${idx}`}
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
                        <NumericInput
                          min={1}
                          max={365}
                          fallbackValue={1}
                          value={layer.delayDays}
                          onValueChange={(val) =>
                            setCrmLayers((prev) =>
                              prev.map((item) =>
                                item.id === layer.id ? { ...item, delayDays: val } : item
                              )
                            )
                          }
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
                            Pesan Custom (gunakan <code>{"{nama}"}</code> atau <code>{"{cs}"}</code>)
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
                        className="min-h-[80px] text-[13px] leading-snug sm:min-h-[68px] sm:text-xs"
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
                                    layerNumber: idx + 1,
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
              )}
            </CardContent>
          </Card>

          <div className="flex justify-end">
            <Button type="submit" disabled={savingRules} className="w-full sm:w-auto">
              <Save className="h-4 w-4" />
              {savingRules ? "Menyimpan..." : "Simpan Pengaturan CRM"}
            </Button>
          </div>
        </form>
      ) : (
        <CrmCatalogPanel
          enabled={crmCustomCatalogEnabled}
          onChangeEnabled={setCrmCustomCatalogEnabled}
          minLayer={crmCustomCatalogMinLayer}
          onChangeMinLayer={setCrmCustomCatalogMinLayer}
          layerCount={crmLayers.length}
          catalogMarkdown={crmCustomCatalog}
          onChangeCatalogMarkdown={setCrmCustomCatalog}
          waLabels={waLabels}
          crmRules={crmCustomCatalogRules}
          onChangeCrmRules={setCrmCustomCatalogRules}
        />
      )}

      {mobileCrmFilterOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setMobileCrmFilterOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filter Kontak CRM"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[85dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Filter &amp; Urutkan CRM</h3>
                <div className="flex items-center gap-2">
                  {activeCrmFilterCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setSortBy("latest");
                        setStepFilter("all");
                        setLabelFilter("all");
                        setSourceFilter("all");
                        setDateFilter("all");
                      }}
                      className="text-xs font-medium text-primary"
                    >
                      Reset
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMobileCrmFilterOpen(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                    aria-label="Tutup filter CRM"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="space-y-4 overflow-y-auto p-4 text-xs">
                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Urutkan
                  </p>
                  <div className="grid grid-cols-1 gap-1.5">
                    {(
                      [
                        { value: "latest", label: "Order Terakhir (Terbaru)" },
                        { value: "oldest", label: "Order Terakhir (Terlama)" },
                        { value: "next_due", label: "Jadwal CRM Terdekat" },
                        { value: "name_asc", label: "Nama A–Z" },
                        { value: "step_desc", label: "Layer Tertinggi" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSortBy(opt.value)}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          sortBy === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {sortBy === opt.value && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Tahap Layer
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setStepFilter("all")}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        stepFilter === "all"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Semua Layer</span>
                      {stepFilter === "all" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    {Array.from({ length: Math.max(1, crmLayers.length) + 1 }, (_, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setStepFilter(String(i))}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          stepFilter === String(i)
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span>{i === 0 ? "Belum mulai (0)" : `Layer #${i}`}</span>
                        {stepFilter === String(i) && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Label WhatsApp
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {[
                      { value: "all", label: "Semua Label WA" },
                      { value: "none", label: "Tanpa Label" },
                      ...waLabels.map((lb) => ({ value: String(lb.id), label: lb.name })),
                    ].map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setLabelFilter(opt.value)}
                        className={`flex min-h-[38px] items-center justify-between gap-1 rounded-xl border px-3 py-2 text-left font-medium ${
                          labelFilter === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="truncate">{opt.label}</span>
                        {labelFilter === opt.value && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Sumber Kontak
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { value: "all", label: "Semua Sumber" },
                        { value: "order", label: "Order" },
                        { value: "import", label: "Import" },
                        { value: "manual", label: "Manual" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setSourceFilter(opt.value)}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          sourceFilter === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {sourceFilter === opt.value && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Rentang Waktu Order
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { value: "all", label: "Semua Waktu" },
                        { value: "today", label: "Hari Ini" },
                        { value: "7d", label: "7 Hari Terakhir" },
                        { value: "30d", label: "30 Hari Terakhir" },
                        { value: "custom", label: "Tanggal Custom" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setDateFilter(opt.value)}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          dateFilter === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {dateFilter === opt.value && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                  {dateFilter === "custom" && (
                    <div className="pt-1">
                      <DateRangeInlineInputs
                        startDate={crmStartDate}
                        endDate={crmEndDate}
                        onChangeStart={setCrmStartDate}
                        onChangeEnd={setCrmEndDate}
                      />
                    </div>
                  )}
                </div>
              </div>
              <div className="border-t border-border p-3">
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => setMobileCrmFilterOpen(false)}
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
              aria-label="Atur Tahap CRM Massal"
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
                  aria-label="Tutup ubah tahap CRM massal"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1.5 overflow-y-auto p-3">
                {[
                  { value: "0", label: "Menunggu Layer #1 (Belum mulai)" },
                  ...crmLayers.map((_, idx) => ({
                    value: String(idx + 1),
                    label:
                      idx + 1 >= crmLayers.length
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
                        const res = await api.bulkUpdateCrmStep(selectedIds, stepNum);
                        setSelectedIds([]);
                        setMobileBulkStepOpen(false);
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
                    className="flex min-h-[42px] w-full items-center justify-between rounded-xl border border-border bg-background px-3 py-2 text-left text-xs font-medium hover:border-primary/40 hover:bg-primary/5"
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
