import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpDown,
  BarChart3,
  Bot,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Filter,
  ImagePlus,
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
import type { FollowUpMetrics, MetricsDateRange, WaLabel } from "@/types";
import { LEAD_STATUS_LABELS } from "@/utils/labels";

interface FollowUpLayer {
  id: string;
  delayMinutes: number;
  mode: "manual" | "ai";
  message: string;
  imageUrl?: string;
}

const DEFAULT_FOLLOWUP_LAYERS: FollowUpLayer[] = [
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

function parseSqliteUtcMs(isoLike: string | null | undefined): number | null {
  if (!isoLike) return null;
  const normalized = isoLike.includes("T") ? isoLike : `${isoLike.replace(" ", "T")}Z`;
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

function formatDurationMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} mnt`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m > 0 ? `${h}j ${m}m` : `${h} jam`;
}

type QueueItem = FollowUpMetrics["queue"][number];

function getNextDueMs(item: QueueItem, layers: FollowUpLayer[]): number {
  if (item.is_paused) return Number.MAX_SAFE_INTEGER;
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

function getNextScheduleInfo(
  item: QueueItem,
  layers: FollowUpLayer[],
  nowMs: number,
  skipLabeled = false,
  waLabelSyncReady = true
): { label: string; tone: "pending" | "ready" | "waiting" | "paused" | "done" } {
  if (item.is_paused) return { label: "Dijeda", tone: "paused" };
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
  if (item.last_sender === "admin") {
    return { label: "Dibalas Admin", tone: "waiting" };
  }
  const dueMs = getNextDueMs(item, layers);
  if (dueMs === Number.MAX_SAFE_INTEGER) return { label: "—", tone: "waiting" };
  const diffMin = Math.ceil((dueMs - nowMs) / 60_000);
  if (diffMin <= 0) return { label: "Siap kirim", tone: "ready" };
  return { label: `~${formatDurationMinutes(diffMin)} lagi`, tone: "waiting" };
}

export function FollowUpPage({ onOpenInInbox }: { onOpenInInbox?: (leadId: number) => void }) {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<"dashboard" | "queue" | "schedule">("dashboard");
  const [drawerLeadId, setDrawerLeadId] = useState<number | null>(null);
  const [metricsRange, setMetricsRange] = useState<MetricsDateRange>("30d");
  const [metricsStartDate, setMetricsStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [metricsEndDate, setMetricsEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [metrics, setMetrics] = useState<FollowUpMetrics | null>(null);
  const [layerView, setLayerView] = useState<"chart" | "table">("chart");

  const [queueSearch, setQueueSearch] = useState("");
  const [queueFilter, setQueueFilter] = useState<
    "pending" | "ready" | "active" | "labeled" | "paused" | "completed" | "all"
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
  const [queuePageSize, setQueuePageSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem("minai_followup_page_size") ?? "25");
    return [15, 25, 50, 100, 5000].includes(saved) ? saved : 25;
  });
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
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
  const [pendingHoldSeconds, setPendingHoldSeconds] = useState("10");
  const [aiFallbackMessage, setAiFallbackMessage] = useState(
    "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?"
  );
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState(7);
  const [followUpLayers, setFollowUpLayers] = useState<FollowUpLayer[]>(DEFAULT_FOLLOWUP_LAYERS);
  const [uploadingLayerId, setUploadingLayerId] = useState<string | null>(null);
  const [previewingLayerId, setPreviewingLayerId] = useState<string | null>(null);
  const [layerPreviews, setLayerPreviews] = useState<Record<string, string>>({});
  const [savingRules, setSavingRules] = useState(false);

  const fetchMetrics = useCallback(async () => {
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

  useEffect(() => {
    void fetchMetrics();
    void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
  }, [fetchMetrics]);

  useEffect(() => {
    const timer = setInterval(() => setNowTickMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const waLabelSyncReady = metrics?.waLabelSyncReady !== false;

  useEffect(() => {
    if (!skipLabeledLeads || waLabelSyncReady) return;
    const t = setTimeout(() => {
      void fetchMetrics();
    }, 8_000);
    return () => clearTimeout(t);
  }, [skipLabeledLeads, waLabelSyncReady, fetchMetrics]);

  const queueTabCounts = useMemo(() => {
    const list = metrics?.queue ?? [];
    const maxLayers = Math.max(1, followUpLayers.length);
    let pending = 0;
    let ready = 0;
    let active = 0;
    let labeled = 0;
    let paused = 0;
    let completed = 0;
    for (const item of list) {
      const sched = getNextScheduleInfo(
        item,
        followUpLayers,
        nowTickMs,
        skipLabeledLeads,
        waLabelSyncReady
      );
      if (!item.is_paused && item.followup_step < maxLayers) {
        if (sched.tone === "pending") {
          pending += 1;
        } else if (sched.tone === "ready") {
          ready += 1;
        } else if (sched.tone === "waiting") {
          active += 1;
        }
      }
      if ((item.labels?.length ?? 0) > 0) labeled += 1;
      if (item.is_paused) paused += 1;
      if (item.followup_step >= maxLayers) completed += 1;
    }
    return { pending, ready, active, labeled, paused, completed, all: list.length };
  }, [metrics?.queue, followUpLayers, nowTickMs, skipLabeledLeads, waLabelSyncReady]);

  const filteredQueue = useMemo(() => {
    const list = metrics?.queue ?? [];
    const maxLayers = Math.max(1, followUpLayers.length);
    const q = queueSearch.trim().toLowerCase();
    const nowMs = nowTickMs;
    const tzMs = timezoneOffsetHours * 3_600_000;
    const localToday = new Date(nowMs + tzMs).toISOString().slice(0, 10);

    const filtered = list.filter((item) => {
      const sched = getNextScheduleInfo(
        item,
        followUpLayers,
        nowMs,
        skipLabeledLeads,
        waLabelSyncReady
      );
      if (queueFilter === "pending") {
        if (item.is_paused || item.followup_step >= maxLayers || sched.tone !== "pending") return false;
      }
      if (queueFilter === "ready") {
        if (item.is_paused || item.followup_step >= maxLayers || sched.tone !== "ready") return false;
      }
      if (queueFilter === "active") {
        if (item.is_paused || item.followup_step >= maxLayers || sched.tone !== "waiting") return false;
      }
      if (queueFilter === "labeled" && (item.labels?.length ?? 0) === 0) return false;
      if (queueFilter === "paused" && !item.is_paused) return false;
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
        } else {
          const msgMs = new Date(`${item.last_message_at}Z`).getTime();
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
        return getNextDueMs(a, followUpLayers) - getNextDueMs(b, followUpLayers);
      }
      if (queueSort === "oldest") {
        return (a.last_message_at || "").localeCompare(b.last_message_at || "");
      }
      if (queueSort === "step_desc") {
        return b.followup_step - a.followup_step;
      }
      if (queueSort === "name_asc") {
        return a.customer_name.localeCompare(b.customer_name);
      }
      return (b.last_message_at || "").localeCompare(a.last_message_at || "");
    });
  }, [
    metrics?.queue,
    queueSearch,
    queueFilter,
    queueSort,
    queueLayerFilter,
    queueLabelFilter,
    queueTimeFilter,
    queueStartDate,
    queueEndDate,
    followUpLayers,
    nowTickMs,
    skipLabeledLeads,
    waLabelSyncReady,
    timezoneOffsetHours,
  ]);

  useEffect(() => {
    setQueuePage(1);
  }, [
    queueSearch,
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
  const paginatedQueue = useMemo(() => {
    const start = (safeQueuePage - 1) * queuePageSize;
    return filteredQueue.slice(start, start + queuePageSize);
  }, [filteredQueue, safeQueuePage, queuePageSize]);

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
      if (settings.auto_followup_rules) {
        try {
          const parsed = JSON.parse(settings.auto_followup_rules) as Array<Partial<FollowUpLayer>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            setFollowUpLayers(
              parsed.map((item, idx) => ({
                id: String(item.id ?? `layer-${idx + 1}`),
                delayMinutes: Math.min(1440, Math.max(1, Number(item.delayMinutes ?? 30) || 30)),
                mode: item.mode === "ai" ? "ai" : "manual",
                message: String(item.message ?? ""),
                ...(typeof item.imageUrl === "string" && item.imageUrl.trim()
                  ? { imageUrl: item.imageUrl.trim() }
                  : {}),
              }))
            );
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
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchMetrics();
      }, 250);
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
    socket.on("lead:deleted", scheduleRefresh);
    socket.on("order:created", scheduleRefresh);
    socket.on("order:updated", scheduleRefresh);
    socket.on("chat:message", scheduleRefresh);
    socket.on("data:cleared", scheduleRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("connect", onConnect);

    return () => {
      if (timer) clearTimeout(timer);
      socket.off("lead:updated", scheduleRefresh);
      socket.off("lead:deleted", scheduleRefresh);
      socket.off("order:created", scheduleRefresh);
      socket.off("order:updated", scheduleRefresh);
      socket.off("chat:message", scheduleRefresh);
      socket.off("data:cleared", scheduleRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("connect", onConnect);
    };
  }, [fetchMetrics]);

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

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const cleanLayers = followUpLayers
        .map((l) => ({
          id: l.id,
          delayMinutes: Math.min(1440, Math.max(1, Number(l.delayMinutes) || 1)),
          mode: l.mode,
          message: l.message.trim(),
          ...(l.imageUrl?.trim() ? { imageUrl: l.imageUrl.trim() } : {}),
        }))
        .filter((l) => l.mode === "ai" || l.message.length > 0 || Boolean(l.imageUrl));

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
        followup_pending_hold_seconds: String(
          Math.min(300, Math.max(0, Math.round(Number(pendingHoldSeconds) || 0)))
        ),
        followup_ai_fallback_message:
          aiFallbackMessage.trim() ||
          "Halo Kak {nama} 😊 Ada yang masih ingin ditanyakan atau mau lanjut pesan?",
        auto_followup_rules: JSON.stringify(cleanLayers),
      });
      setFollowUpLayers(cleanLayers);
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "dashboard", label: "Dashboard Follow-Up" },
            { value: "queue", label: "Antrean" },
            { value: "schedule", label: "Jadwal & Pesan" },
          ]}
        />

        <div className="flex items-center gap-2.5 rounded-full border border-border bg-card px-3 py-1.5 shadow-xs">
          <Badge variant={autoFollowUpEnabled ? "default" : "secondary"}>
            {autoFollowUpEnabled ? "Follow-Up: AKTIF" : "Follow-Up: NONAKTIF"}
          </Badge>
          <Switch
            checked={autoFollowUpEnabled}
            disabled={togglingFollowUp}
            onCheckedChange={(v) => void handleToggleFollowUp(v)}
          />
        </div>
      </div>

      {subTab === "dashboard" ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold">Metrik &amp; Performa Follow-Up</h3>
              <p className="text-xs text-muted-foreground">
                Pantau efektivitas follow-up chat yang belum closing menjadi balasan dan order baru.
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
                setQueueFilter(queueTabCounts.ready > 0 ? "ready" : "active");
                setSubTab("queue");
              }}
              className="group cursor-pointer transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md"
            >
              <CardContent className="pt-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Antrean Aktif</span>
                  <div className="rounded-lg bg-primary/10 p-1.5 text-primary transition-transform group-hover:scale-105">
                    <Users className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-2">
                  <p className="text-2xl font-bold tabular-nums">{metrics?.eligibleQueueCount ?? 0}</p>
                  <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                    {queueTabCounts.all > 0
                      ? Math.round(((metrics?.eligibleQueueCount ?? 0) / queueTabCounts.all) * 100)
                      : 0}
                    % ({queueTabCounts.ready} siap)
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
                      / {metrics?.customersFollowedUp ?? 0} org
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
                  <span>Jadi Order (Pesan / Orang)</span>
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
              title="Sebaran Status Antrean"
              subtitle="Klik segmen atau diagram untuk langsung membuka daftar kontaknya"
              onSelectSegment={(id) => {
                setQueueFilter(
                  id as "ready" | "active" | "pending" | "labeled" | "paused" | "completed"
                );
                setSubTab("queue");
              }}
              segments={[
                { id: "ready", label: "Siap Kirim", count: queueTabCounts.ready, hex: "#10b981", dotClass: "bg-emerald-500" },
                { id: "active", label: "Terjadwal", count: queueTabCounts.active, hex: "#0ea5e9", dotClass: "bg-sky-500" },
                { id: "pending", label: "Sinkron Label", count: queueTabCounts.pending, hex: "#f59e0b", dotClass: "bg-amber-500" },
                { id: "labeled", label: "Berlabel", count: queueTabCounts.labeled, hex: "#8b5cf6", dotClass: "bg-violet-500" },
                { id: "paused", label: "Dijeda", count: queueTabCounts.paused, hex: "#f43f5e", dotClass: "bg-rose-500" },
                { id: "completed", label: "Selesai", count: queueTabCounts.completed, hex: "#94a3b8", dotClass: "bg-slate-400" },
              ]}
            />

            <ConversionFunnelCard
              title="Funnel Efektivitas Follow-Up"
              orderLabel="Jadi Order"
              messageSummary={{
                sent: metrics?.sentCount ?? 0,
                replied: metrics?.repliedCount ?? 0,
                replyRate: metrics?.replyRate ?? 0,
                converted: metrics?.convertedCount ?? 0,
                conversionRate: metrics?.conversionRate ?? 0,
              }}
              customerSummary={{
                sent: metrics?.customersFollowedUp ?? 0,
                replied: metrics?.customersReplied ?? 0,
                replyRate: metrics?.customerResponseRate ?? 0,
                converted: metrics?.customersConverted ?? 0,
                conversionRate: metrics?.customerConversionRate ?? 0,
              }}
              extraFooter={
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="flex items-center justify-between rounded-xl border border-border bg-secondary/20 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <FileText className="h-3.5 w-3.5" /> Manual
                    </span>
                    <span className="font-semibold tabular-nums">
                      {metrics?.byMode?.manual.responseRate ?? 0}%{" "}
                      <span className="font-normal text-muted-foreground">
                        ({metrics?.byMode?.manual.repliedCount ?? 0}/{metrics?.byMode?.manual.sentCount ?? 0})
                      </span>
                    </span>
                  </div>
                  <div className="flex items-center justify-between rounded-xl border border-primary/25 bg-primary/5 px-3 py-2">
                    <span className="inline-flex items-center gap-1.5 font-medium text-primary">
                      <Bot className="h-3.5 w-3.5" /> AI Kontekstual
                    </span>
                    <span className="font-semibold text-primary tabular-nums">
                      {metrics?.byMode?.ai.responseRate ?? 0}%{" "}
                      <span className="font-normal opacity-80">
                        ({metrics?.byMode?.ai.repliedCount ?? 0}/{metrics?.byMode?.ai.sentCount ?? 0})
                      </span>
                    </span>
                  </div>
                </div>
              }
            />
          </div>

          <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
              <div className="flex items-center gap-2">
                <BarChart3 className="h-4 w-4 text-primary" />
                <div>
                  <h3 className="text-sm font-semibold">Grafik Performa Per Layer</h3>
                  <p className="text-[11px] text-muted-foreground">
                    Klik layer untuk memfilter antrean pada layer tersebut
                  </p>
                </div>
              </div>
              <SegmentedControl
                value={layerView}
                onChange={setLayerView}
                options={[
                  { value: "chart", label: "Grafik" },
                  { value: "table", label: "Tabel" },
                ]}
              />
            </div>
            {!metrics || metrics.byLayer.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                Belum ada riwayat pengiriman Follow-Up pada rentang waktu ini.
              </p>
            ) : layerView === "chart" ? (
              <LayerGroupedBarChart
                rows={metrics.byLayer}
                orderLabel="Order"
                onSelectLayer={(layer) => {
                  setQueueLayerFilter(String(layer));
                  setQueueFilter("all");
                  setSubTab("queue");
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
                      <th className="px-4 py-2.5 text-right">Jadi Order</th>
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
                            setQueueLayerFilter(String(row.layer));
                            setQueueFilter("all");
                            setSubTab("queue");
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
        </div>
      ) : subTab === "queue" ? (
        <div className="space-y-4">
          {/* Toolbar */}
          <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-xs">
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative w-full sm:w-72">
                  <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
                  <input
                    type="text"
                    value={queueSearch}
                    onChange={(e) => setQueueSearch(e.target.value)}
                    placeholder="Cari nama, nomor, atau pesan..."
                    className="w-full rounded-xl border border-input bg-muted/40 py-2 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">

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
                        label: "Dijeda",
                        desc: "Chat yang dijeda sementara dari Follow-Up & AI.",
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

            {/* Sort & Secondary Filters */}
            <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs">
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
                  onClick={() => {
                    setQueueSearch("");
                    setQueueFilter("all");
                    setQueueLayerFilter("all");
                    setQueueLabelFilter("all");
                    setQueueTimeFilter("all");
                  }}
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
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-primary/25 bg-primary/5 px-4 py-2.5">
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
                        (q) => selectedIds.includes(q.id) && !q.is_paused
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleLeadPause(q.id)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "info", title: `${targets.length} kontak dijeda` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <Pause className="h-3.5 w-3.5 text-amber-600" />
                  Jeda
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
                        (q) => selectedIds.includes(q.id) && Boolean(q.is_paused)
                      );
                      await Promise.allSettled(targets.map((q) => api.toggleLeadPause(q.id)));
                      setSelectedIds([]);
                      await fetchMetrics();
                      toast({ type: "success", title: `${targets.length} kontak dilanjutkan` });
                    } finally {
                      setBulkBusy(false);
                    }
                  }}
                  className="h-8 text-xs"
                >
                  <Play className="h-3.5 w-3.5 text-emerald-600" />
                  Lanjutkan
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

          {/* Data Table / List */}
          <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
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
                {/* Desktop Table */}
                <div className="hidden overflow-x-auto md:block">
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
                        <th className="whitespace-nowrap px-4 py-3">Label WA</th>
                        <th className="px-4 py-3 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border/60 text-sm">
                      {paginatedQueue.map((item) => {
                        const sched = getNextScheduleInfo(
                          item,
                          followUpLayers,
                          nowTickMs,
                          skipLabeledLeads,
                          waLabelSyncReady
                        );
                        const lastSenderLabel =
                          item.last_sender === "customer"
                            ? "Pelanggan"
                            : item.last_sender === "bot"
                              ? "Bot/FU"
                              : "Admin";
                        const isChecked = selectedIds.includes(item.id);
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
                                {new Date(`${item.last_message_at}Z`).toLocaleString("id-ID", {
                                  day: "2-digit",
                                  month: "short",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                })}
                              </div>
                            </td>

                            <td className="px-4 py-3 align-middle whitespace-nowrap">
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
                            </td>

                            <td className="px-4 py-3 align-middle">
                              {(item.labels?.length ?? 0) > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {(item.labels ?? []).map((lbl) => (
                                    <span
                                      key={lbl.id}
                                      className="rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300"
                                    >
                                      {lbl.name}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-xs text-muted-foreground/50">—</span>
                              )}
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
                                    await api.toggleLeadPause(item.id);
                                    void fetchMetrics();
                                    toast({
                                      type: "info",
                                      title: item.is_paused
                                        ? `${item.customer_name} diaktifkan kembali`
                                        : `${item.customer_name} dijeda dari Follow-Up & AI`,
                                    });
                                  }}
                                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2 text-xs font-medium text-foreground hover:bg-muted"
                                  title={item.is_paused ? "Lanjutkan" : "Jeda"}
                                >
                                  {item.is_paused ? (
                                    <>
                                      <Play className="h-3.5 w-3.5 text-emerald-600" />
                                      Lanjut
                                    </>
                                  ) : (
                                    <>
                                      <Pause className="h-3.5 w-3.5 text-amber-600" />
                                      Jeda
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

                {/* Mobile Card List */}
                <div className="divide-y divide-border/60 md:hidden">
                  {paginatedQueue.map((item) => {
                    const sched = getNextScheduleInfo(item, followUpLayers, nowTickMs, skipLabeledLeads);
                    return (
                      <div key={item.id} className="space-y-2.5 p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <LeadAvatar
                              name={item.customer_name}
                              avatarUrl={item.avatar_url}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-semibold text-foreground">
                                {item.customer_name}
                              </p>
                              <p className="font-mono text-[11px] text-muted-foreground">
                                +{item.phone}
                              </p>
                            </div>
                          </div>
                          <span
                            className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                              sched.tone === "ready"
                                ? "bg-emerald-100 text-emerald-800"
                                : sched.tone === "paused"
                                  ? "bg-amber-50 text-amber-700"
                                  : "bg-sky-50 text-sky-700"
                            }`}
                          >
                            <Clock className="h-3 w-3" />
                            {sched.label}
                          </span>
                        </div>
                        {item.last_message_preview && (
                          <p className="truncate text-xs text-muted-foreground">
                            {item.last_message_preview}
                          </p>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setDrawerLeadId(item.id)}
                            className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-xs"
                          >
                            <MessageSquare className="h-3 w-3" /> Chat
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>

          {filteredQueue.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <div className="flex flex-wrap items-center gap-3">
                <span>
                  Halaman {safeQueuePage} dari {queueTotalPages} &bull; Total {filteredQueue.length} data
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <span>Tampilkan:</span>
                  <CustomSelect
                    value={String(queuePageSize)}
                    onChange={(val) => {
                      const next = Number(val) || 25;
                      setQueuePageSize(next);
                      setQueuePage(1);
                      localStorage.setItem("minai_followup_page_size", String(next));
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
                  disabled={safeQueuePage <= 1}
                  onClick={() => setQueuePage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Sebelumnya
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={safeQueuePage >= queueTotalPages}
                  onClick={() => setQueuePage((p) => Math.min(queueTotalPages, p + 1))}
                >
                  Berikutnya
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={handleSaveSchedule} className="max-w-3xl space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center gap-2">
              <Clock className="h-4 w-4 text-primary" />
              <div>
                <CardTitle>Auto Follow-Up Terjadwal</CardTitle>
                <p className="text-xs text-muted-foreground">
                  Follow-up bertahap otomatis jika chat belum membalas (maks 24 jam/layer, aktif 48 jam terakhir).
                </p>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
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
                    Dipakai jika mode AI gagal merespons. Gunakan <code>{"{nama}"}</code> untuk nama customer.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-between border-t pt-3">
                <span className="text-xs font-medium text-muted-foreground">
                  Total {followUpLayers.length} layer follow-up
                </span>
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
              </div>

              <div className="space-y-3">
                {followUpLayers.map((layer, idx) => {
                  const hours = Math.floor(layer.delayMinutes / 60);
                  const mins = layer.delayMinutes % 60;
                  const updateDelay = (newHours: number, newMins: number) => {
                    const h = Math.min(24, Math.max(0, Number.isFinite(newHours) ? newHours : 0));
                    const m =
                      h === 24
                        ? 0
                        : Math.min(59, Math.max(0, Number.isFinite(newMins) ? newMins : 0));
                    const total = Math.min(1440, Math.max(1, h * 60 + m));
                    setFollowUpLayers((prev) =>
                      prev.map((item) =>
                        item.id === layer.id ? { ...item, delayMinutes: total } : item
                      )
                    );
                  };

                  return (
                    <div
                      key={layer.id}
                      className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          Layer #{idx + 1}{" "}
                          <span className="font-normal text-muted-foreground">
                            ({idx === 0 ? "setelah balasan bot terakhir" : `setelah Layer #${idx}`})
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

                      <div className="grid grid-cols-2 gap-2 sm:max-w-xs">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Jam (0–24)
                          </label>
                          <Input
                            type="number"
                            min={0}
                            max={24}
                            value={hours}
                            onChange={(e) => updateDelay(Number(e.target.value), mins)}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Menit (0–59)
                          </label>
                          <Input
                            type="number"
                            min={0}
                            max={59}
                            disabled={hours >= 24}
                            value={mins}
                            onChange={(e) => updateDelay(hours, Number(e.target.value))}
                            className="h-8 text-xs"
                          />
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
                              Pesan Template (gunakan <code>{"{nama}"}</code> untuk nama customer)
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
                          className="min-h-[64px] text-xs"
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

              <p className="text-[11px] text-muted-foreground">
                Berhenti otomatis jika pelanggan membalas, chat dijeda admin, atau status sudah{" "}
                <strong>Sudah Pesan</strong> / <strong>Butuh Admin</strong>.
              </p>

              <div className="flex justify-end border-t pt-3">
                <Button type="submit" disabled={savingRules}>
                  <Save className="h-4 w-4" />
                  {savingRules ? "Menyimpan..." : "Simpan Pengaturan Follow-Up"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </form>
      )}

      <ChatQuickDrawer
        leadId={drawerLeadId}
        onClose={() => setDrawerLeadId(null)}
        onOpenInInbox={onOpenInInbox}
      />
    </div>
  );
}
