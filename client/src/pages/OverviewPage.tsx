import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bot,
  ChevronRight,
  Clock,
  Flame,
  HardDrive,
  Megaphone,
  PauseCircle,
  RefreshCw,
  Repeat,
  ShoppingBag,
  Sparkles,
  StickyNote,
  TrendingUp,
  Users,
  Wallet,
} from "lucide-react";
import { DonutStatusChartCard } from "@/components/ui/analytics-charts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { DateRangeInlineInputs, defaultCustomDateRange } from "@/components/ui/date-range-control";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { LeadAvatar } from "@/components/LeadAvatar";
import { useAppRefresh } from "@/lib/mobileBackNav";
import { api, type StorageOverview } from "@/services/api";
import { formatUsdCost } from "@/utils/currency";
import { buildStorageSegments, formatStorageCompact } from "@/utils/storageSegments";
import { LEAD_STATUS_LABELS } from "@/utils/labels";
import type { DashboardStats, Lead, LeadStatus, MetricsDateRange, Order } from "@/types";

interface OverviewPageProps {
  leads: Lead[];
  orders: Order[];
  stats: DashboardStats | null;
  onOpenInbox: (quickFilter?: "all" | "need_human") => void;
  onOpenLead?: (leadId: number) => void;
  onOpenSettings?: () => void;
  onOpenFollowUp?: () => void;
  onOpenCrm?: () => void;
}

type CampaignSortMode = "leads" | "orders" | "conversion";
type RecentLeadFilter = "all" | "unread" | "need_human" | "scheduled" | "fb_ads" | "paused";

function formatStorageGb(bytes: number): string {
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function OverviewPage({
  leads,
  orders,
  stats,
  onOpenInbox,
  onOpenLead,
  onOpenSettings,
  onOpenFollowUp,
  onOpenCrm,
}: OverviewPageProps) {
  const [campaignSort, setCampaignSort] = useState<CampaignSortMode>("leads");
  const [hoveredCampaign, setHoveredCampaign] = useState<string | null>(null);
  const [selectedTrendDate, setSelectedTrendDate] = useState<string | null>(null);
  const [selectedStage, setSelectedStage] = useState<LeadStatus | null>(null);
  const [recentFilter, setRecentFilter] = useState<RecentLeadFilter>("all");
  const [dateRange, setDateRange] = useState<MetricsDateRange>("today");
  const [customRange, setCustomRange] = useState(defaultCustomDateRange);
  const [filteredStats, setFilteredStats] = useState<DashboardStats | null>(null);
  const [llmBalance, setLlmBalance] = useState<{
    supported: boolean;
    provider: string;
    isAvailable?: boolean;
    currency?: string;
    totalBalance?: string;
    grantedBalance?: string;
    toppedUpBalance?: string;
    message?: string;
  } | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageOverview | null>(null);

  useEffect(() => {
    let cancelled = false;
    void api
      .getStorageOverview()
      .then((res) => {
        if (!cancelled) setStorageInfo(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadLlmBalance = async () => {
    setBalanceLoading(true);
    setBalanceError(null);
    try {
      const res = await api.checkLlmBalance();
      setLlmBalance(res);
    } catch (err) {
      setBalanceError(err instanceof Error ? err.message : "Gagal memeriksa saldo AI");
    } finally {
      setBalanceLoading(false);
    }
  };

  useAppRefresh("overview", () => {
    void loadLlmBalance();
    void api.getStorageOverview().then(setStorageInfo).catch(() => {});
  });

  useEffect(() => {
    let cancelled = false;
    setBalanceLoading(true);
    setBalanceError(null);
    void api
      .checkLlmBalance()
      .then((res) => {
        if (!cancelled) setLlmBalance(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setBalanceError(err instanceof Error ? err.message : "Gagal memeriksa saldo AI");
        }
      })
      .finally(() => {
        if (!cancelled) setBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (dateRange === "all") {
      setFilteredStats(null);
      return;
    }
    let cancelled = false;
    void api
      .getStats({
        dateRange,
        startDate: dateRange === "custom" ? customRange.startDate : undefined,
        endDate: dateRange === "custom" ? customRange.endDate : undefined,
      })
      .then((res) => {
        if (!cancelled) setFilteredStats(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [dateRange, customRange.startDate, customRange.endDate, stats?.totalLeads, stats?.totalOrders]);

  const activeStats = filteredStats ?? stats;

  const nonExcludedLeads = useMemo(
    () =>
      leads.filter(
        (l) =>
          l.status !== "HISTORY_CHAT" &&
          l.status !== "WHITELIST" &&
          !l.jid.endsWith("@g.us")
      ),
    [leads]
  );

  const totalLeads = activeStats?.totalLeads ?? nonExcludedLeads.length;
  const prospectsCount =
    activeStats?.prospectsCount ??
    nonExcludedLeads.filter((l) => ["ASKING", "INTERESTED", "CLOSING", "ORDERED"].includes(l.status)).length;
  const leadsToday = activeStats?.leadsToday ?? 0;
  const totalOrders =
    activeStats?.totalOrders ?? orders.filter((o) => o.status !== "CANCELLED").length;
  const ordersToday = activeStats?.ordersToday ?? 0;
  const confirmedOrders = activeStats?.confirmedOrders ?? 0;
  const needHumanCs =
    activeStats?.needHumanCount ?? nonExcludedLeads.filter((l) => l.status === "NEED_HUMAN").length;
  const needHumanCrm =
    activeStats?.crmNeedHumanCount ?? nonExcludedLeads.filter((l) => l.status === "CRM_NEED_HUMAN").length;
  const needHuman = needHumanCs + needHumanCrm;
  const pausedCount = activeStats?.pausedCount ?? nonExcludedLeads.filter((l) => l.is_paused).length;
  const conversionRate =
    totalLeads > 0 ? ((totalOrders / totalLeads) * 100).toFixed(1) : "0.0";
  const prospectRate =
    totalLeads > 0 ? Math.round((prospectsCount / totalLeads) * 100) : 0;
  const confirmedRate =
    totalOrders > 0 ? Math.round((confirmedOrders / totalOrders) * 100) : 0;
  const needHumanRate =
    totalLeads > 0 ? Math.round((needHuman / totalLeads) * 100) : 0;

  const campaigns = useMemo(() => {
    const raw = activeStats?.campaigns ?? [];
    return [...raw]
      .map((c) => ({
        ...c,
        conversion: c.lead_count > 0 ? Math.round((c.ordered_count / c.lead_count) * 100) : 0,
      }))
      .sort((a, b) => {
        if (campaignSort === "orders") return b.ordered_count - a.ordered_count || b.lead_count - a.lead_count;
        if (campaignSort === "conversion") return b.conversion - a.conversion || b.ordered_count - a.ordered_count;
        return b.lead_count - a.lead_count;
      });
  }, [activeStats?.campaigns, campaignSort]);

  const maxCampaignLeads = useMemo(
    () => Math.max(1, ...campaigns.map((c) => c.lead_count)),
    [campaigns]
  );

  const funnel = activeStats?.funnel ?? {
    newLead: 0,
    asking: 0,
    interested: 0,
    closing: 0,
    ordered: 0,
    scheduled: 0,
    needHuman: 0,
  };

  const stageSegments = useMemo(
    () => [
      { id: "NEW_LEAD", label: LEAD_STATUS_LABELS.NEW_LEAD, count: funnel.newLead, hex: "#64748b", dotClass: "bg-slate-500" },
      { id: "ASKING", label: LEAD_STATUS_LABELS.ASKING, count: funnel.asking, hex: "#0ea5e9", dotClass: "bg-sky-500" },
      { id: "INTERESTED", label: LEAD_STATUS_LABELS.INTERESTED, count: funnel.interested, hex: "#f59e0b", dotClass: "bg-amber-500" },
      { id: "CLOSING", label: LEAD_STATUS_LABELS.CLOSING, count: funnel.closing, hex: "#8b5cf6", dotClass: "bg-violet-500" },
      { id: "SCHEDULED", label: LEAD_STATUS_LABELS.SCHEDULED, count: funnel.scheduled ?? 0, hex: "#06b6d4", dotClass: "bg-cyan-500" },
      { id: "ORDERED", label: LEAD_STATUS_LABELS.ORDERED, count: funnel.ordered, hex: "#10b981", dotClass: "bg-emerald-500" },
      { id: "NEED_HUMAN", label: LEAD_STATUS_LABELS.NEED_HUMAN, count: funnel.needHuman, hex: "#f43f5e", dotClass: "bg-rose-500" },
    ],
    [funnel]
  );

  const activeLeadsPool = useMemo(
    () => nonExcludedLeads.filter((l) => Boolean(l.last_message_preview)),
    [nonExcludedLeads]
  );

  const recentCounts = useMemo(() => {
    return {
      all: activeLeadsPool.length,
      unread: activeLeadsPool.filter((l) => Boolean(l.is_unread)).length,
      need_human: activeLeadsPool.filter(
        (l) => l.status === "NEED_HUMAN" || l.status === "CRM_NEED_HUMAN"
      ).length,
      scheduled: activeLeadsPool.filter((l) => l.status === "SCHEDULED").length,
      fb_ads: activeLeadsPool.filter((l) => Boolean(l.ad_title)).length,
      paused: activeLeadsPool.filter((l) => Boolean(l.is_paused)).length,
    };
  }, [activeLeadsPool]);

  const recentLeads = useMemo(() => {
    return activeLeadsPool
      .filter((l) => {
        if (selectedStage && l.status !== selectedStage) return false;
        if (recentFilter === "unread") return Boolean(l.is_unread);
        if (recentFilter === "need_human") {
          return l.status === "NEED_HUMAN" || l.status === "CRM_NEED_HUMAN";
        }
        if (recentFilter === "scheduled") return l.status === "SCHEDULED";
        if (recentFilter === "fb_ads") return Boolean(l.ad_title);
        if (recentFilter === "paused") return Boolean(l.is_paused);
        return true;
      })
      .slice(0, 6);
  }, [activeLeadsPool, recentFilter, selectedStage]);

  const followUpConvRate =
    (activeStats?.pillars?.followUpSent30d ?? 0) > 0
      ? Math.round(
          ((activeStats?.pillars?.followUpConverted30d ?? 0) /
            (activeStats?.pillars?.followUpSent30d ?? 1)) *
            100
        )
      : 0;
  const crmConvRate =
    (activeStats?.pillars?.crmSent30d ?? 0) > 0
      ? Math.round(
          ((activeStats?.pillars?.crmConverted30d ?? 0) /
            (activeStats?.pillars?.crmSent30d ?? 1)) *
            100
        )
      : 0;

  const dailyTrend = activeStats?.dailyTrend ?? [];
  const maxTrendVal = useMemo(
    () => Math.max(1, ...dailyTrend.flatMap((d) => [d.leads, d.orders])),
    [dailyTrend]
  );

  const activeHoveredCampaign = campaigns.find((c) => c.ad_title === hoveredCampaign) ?? null;
  const activeTrendDay = dailyTrend.find((d) => d.date === selectedTrendDate) ?? null;

  return (
    <div className="min-w-0 space-y-4 sm:space-y-6">
      {/* Filter Rentang Waktu */}
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <p className="hidden text-xs text-muted-foreground sm:block">
          {dateRange === "all"
            ? "Menampilkan ringkasan seluruh data & aktivitas hari ini"
            : "Metrik & funnel difilter berdasarkan rentang waktu terpilih"}
        </p>
        <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
          <div className="flex flex-wrap items-center gap-1.5 sm:hidden">
            {(
              [
                { value: "today", label: "Hari Ini" },
                { value: "7d", label: "7 Hari" },
                { value: "30d", label: "30 Hari" },
                { value: "all", label: "Semua" },
                { value: "custom", label: "Custom" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setDateRange(opt.value)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-95 ${
                  dateRange === opt.value
                    ? "bg-primary text-primary-foreground shadow-xs"
                    : "border border-border/80 bg-card text-muted-foreground hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <div className="hidden sm:block sm:w-44">
            <CustomSelect
              value={dateRange}
              onChange={(val) => setDateRange(val as MetricsDateRange)}
              options={[
                { value: "all", label: "Semua Waktu" },
                { value: "today", label: "Hari Ini" },
                { value: "7d", label: "7 Hari Terakhir" },
                { value: "30d", label: "30 Hari Terakhir" },
                { value: "custom", label: "Tanggal Custom" },
              ]}
            />
          </div>
          {dateRange === "custom" && (
            <DateRangeInlineInputs
              startDate={customRange.startDate}
              endDate={customRange.endDate}
              onChangeStart={(startDate) => setCustomRange((prev) => ({ ...prev, startDate }))}
              onChangeEnd={(endDate) => setCustomRange((prev) => ({ ...prev, endDate }))}
            />
          )}
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 lg:grid-cols-4">
        <Card
          onClick={() => onOpenInbox("all")}
          className="group cursor-pointer rounded-2xl transition-all active:scale-[0.98] sm:rounded-xl sm:hover:-translate-y-0.5 sm:hover:border-primary/40 sm:hover:shadow-md"
        >
          <CardHeader className="flex flex-row items-center justify-between p-3.5 pb-1.5 sm:p-6 sm:pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground sm:text-sm">
              <span className="sm:hidden">Chat Masuk</span>
              <span className="hidden sm:inline">Chat Masuk Hari Ini</span>
            </CardTitle>
            <div className="rounded-lg bg-primary/10 p-1.5 text-primary transition-transform group-hover:scale-105 sm:rounded-xl sm:p-2">
              <Users className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 sm:p-6 sm:pt-0">
            <div className="flex items-baseline justify-between gap-1.5 sm:gap-2">
              <span className="text-xl font-bold tabular-nums sm:text-2xl">{leadsToday}</span>
              <span className="truncate rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary tabular-nums sm:px-2">
                {prospectRate}%
                <span className="hidden sm:inline"> prospek</span>
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-muted-foreground tabular-nums sm:mt-1.5 sm:text-xs">
              {totalLeads} total &bull; {activeStats?.unreadCount ?? recentCounts.unread} baru
            </p>
          </CardContent>
        </Card>

        <Card
          onClick={() => onOpenInbox("all")}
          className="group cursor-pointer rounded-2xl transition-all active:scale-[0.98] sm:rounded-xl sm:hover:-translate-y-0.5 sm:hover:border-emerald-500/40 sm:hover:shadow-md"
        >
          <CardHeader className="flex flex-row items-center justify-between p-3.5 pb-1.5 sm:p-6 sm:pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground sm:text-sm">
              <span className="sm:hidden">Pesanan</span>
              <span className="hidden sm:inline">Pesanan Hari Ini</span>
            </CardTitle>
            <div className="rounded-lg bg-emerald-500/10 p-1.5 text-emerald-600 transition-transform group-hover:scale-105 dark:text-emerald-400 sm:rounded-xl sm:p-2">
              <ShoppingBag className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 sm:p-6 sm:pt-0">
            <div className="flex items-baseline justify-between gap-1.5 sm:gap-2">
              <span className="text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 sm:text-2xl">
                {ordersToday}
              </span>
              <span className="truncate rounded-full bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300 sm:px-2">
                {confirmedRate}%
                <span className="hidden sm:inline"> selesai</span>
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-muted-foreground tabular-nums sm:mt-1.5 sm:text-xs">
              {totalOrders} total &bull; {confirmedOrders} selesai
              {(activeStats?.scheduledCount ?? recentCounts.scheduled) > 0
                ? ` • ${activeStats?.scheduledCount ?? recentCounts.scheduled} pending`
                : ""}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl transition-all sm:rounded-xl sm:hover:border-sky-500/30 sm:hover:shadow-sm">
          <CardHeader className="flex flex-row items-center justify-between p-3.5 pb-1.5 sm:p-6 sm:pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground sm:text-sm">
              <span className="sm:hidden">Konversi</span>
              <span className="hidden sm:inline">Tingkat Konversi</span>
            </CardTitle>
            <div className="rounded-lg bg-sky-500/10 p-1.5 text-sky-600 dark:text-sky-400 sm:rounded-xl sm:p-2">
              <TrendingUp className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 sm:p-6 sm:pt-0">
            <div className="flex items-baseline justify-between gap-1.5 sm:gap-2">
              <span className="text-xl font-bold tabular-nums sm:text-2xl">{conversionRate}%</span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {totalOrders}/{totalLeads}
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-sky-500 transition-all duration-500"
                style={{ width: `${Math.min(100, Number(conversionRate))}%` }}
              />
            </div>
          </CardContent>
        </Card>

        <Card
          onClick={() => onOpenInbox("need_human")}
          className={`group cursor-pointer rounded-2xl transition-all active:scale-[0.98] sm:rounded-xl sm:hover:-translate-y-0.5 sm:hover:shadow-md ${
            needHuman > 0
              ? "border-amber-300/70 bg-amber-50/30 hover:border-amber-400 dark:border-amber-800/60 dark:bg-amber-950/15"
              : "hover:border-primary/40"
          }`}
        >
          <CardHeader className="flex flex-row items-center justify-between p-3.5 pb-1.5 sm:p-6 sm:pb-2">
            <CardTitle className="text-xs font-medium text-muted-foreground sm:text-sm">
              Butuh Admin
            </CardTitle>
            <div className="rounded-lg bg-amber-500/15 p-1.5 text-amber-600 transition-transform group-hover:scale-105 dark:text-amber-400 sm:rounded-xl sm:p-2">
              <AlertTriangle className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
          </CardHeader>
          <CardContent className="p-3.5 pt-0 sm:p-6 sm:pt-0">
            <div className="flex items-baseline justify-between gap-1.5 sm:gap-2">
              <span className="text-xl font-bold tabular-nums sm:text-2xl">{needHuman}</span>
              <span className="truncate rounded-full bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 tabular-nums dark:text-amber-300 sm:px-2">
                {needHumanCs} CS &bull; {needHumanCrm} CRM
              </span>
            </div>
            <p className="mt-1 truncate text-[11px] text-muted-foreground tabular-nums sm:mt-1.5 sm:text-xs">
              {needHuman > 0 ? "Tap tangani di Inbox" : `${pausedCount} dijeda AI`}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* Sebaran Tahap Chat (Donut Chart) + Pilar Otomatisasi */}
      <div className="grid gap-3.5 sm:gap-4 lg:grid-cols-2">
        <DonutStatusChartCard
          title="Sebaran Tahap Percakapan CS"
          subtitle="Klik/tap segmen untuk memfilter Chat Masuk Terbaru"
          segments={stageSegments}
          selectedId={selectedStage}
          onSelectSegment={(id) =>
            setSelectedStage((prev) => (prev === id ? null : (id as LeadStatus)))
          }
        />

        <div className="grid gap-2.5 sm:grid-cols-2 sm:gap-4 lg:grid-cols-1">
          <Card
            onClick={onOpenFollowUp}
            className={`group rounded-2xl transition-all sm:rounded-xl ${
              onOpenFollowUp
                ? "cursor-pointer active:scale-[0.99] sm:hover:-translate-y-0.5 sm:hover:border-sky-400/50 sm:hover:shadow-md"
                : ""
            }`}
          >
            <CardContent className="space-y-2.5 p-3.5 sm:p-6 sm:pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="shrink-0 rounded-lg bg-sky-500/10 p-2 text-sky-600 dark:text-sky-400">
                    <Clock className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="flex items-center gap-1 text-sm font-semibold">
                      <span className="truncate">Follow-Up Prospek</span>
                      {onOpenFollowUp && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground sm:hidden" />}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground tabular-nums">
                      {activeStats?.pillars?.followUpQueue ?? 0} antrean &bull;{" "}
                      {activeStats?.pillars?.followUpSent30d ?? 0} terkirim &bull;{" "}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {activeStats?.pillars?.followUpConverted30d ?? 0} order ({followUpConvRate}%)
                      </strong>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge
                    variant={activeStats?.pillars?.followUpEnabled ? "default" : "secondary"}
                    className={activeStats?.pillars?.followUpEnabled ? "bg-emerald-600 text-white" : ""}
                  >
                    {activeStats?.pillars?.followUpEnabled ? "AKTIF" : "NONAKTIF"}
                  </Badge>
                  {activeStats?.pillars?.followUpEnabled && activeStats.pillars.followUpWindowLabel && (
                    <span
                      className={`text-[10px] font-medium ${
                        activeStats.pillars.followUpWindowActive
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      <span className="sm:hidden">{activeStats.pillars.followUpWindowLabel}</span>
                      <span className="hidden sm:inline">
                        {activeStats.pillars.followUpWindowActive ? "Dalam jam kirim" : "Di luar jam kirim"} (
                        {activeStats.pillars.followUpWindowLabel})
                      </span>
                    </span>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-sky-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, followUpConvRate)}%` }}
                />
              </div>
            </CardContent>
          </Card>

          <Card
            onClick={onOpenCrm}
            className={`group rounded-2xl transition-all sm:rounded-xl ${
              onOpenCrm
                ? "cursor-pointer active:scale-[0.99] sm:hover:-translate-y-0.5 sm:hover:border-emerald-400/50 sm:hover:shadow-md"
                : ""
            }`}
          >
            <CardContent className="space-y-2.5 p-3.5 sm:p-6 sm:pt-4">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <div className="shrink-0 rounded-lg bg-emerald-500/10 p-2 text-emerald-600 dark:text-emerald-400">
                    <Repeat className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="flex items-center gap-1 text-sm font-semibold">
                      <span className="truncate">CRM Repeat Order</span>
                      {onOpenCrm && <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground sm:hidden" />}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground tabular-nums">
                      {activeStats?.pillars?.crmActive ?? 0} pelanggan &bull;{" "}
                      {activeStats?.pillars?.crmSent30d ?? 0} terkirim &bull;{" "}
                      <strong className="text-emerald-600 dark:text-emerald-400">
                        {activeStats?.pillars?.crmConverted30d ?? 0} repeat ({crmConvRate}%)
                      </strong>
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <Badge
                    variant={activeStats?.pillars?.crmEnabled ? "default" : "secondary"}
                    className={activeStats?.pillars?.crmEnabled ? "bg-emerald-600 text-white" : ""}
                  >
                    {activeStats?.pillars?.crmEnabled ? "AKTIF" : "NONAKTIF"}
                  </Badge>
                  {activeStats?.pillars?.crmEnabled && activeStats.pillars.crmWindowLabel && (
                    <span
                      className={`text-[10px] font-medium ${
                        activeStats.pillars.crmWindowActive
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-amber-600 dark:text-amber-400"
                      }`}
                    >
                      <span className="sm:hidden">{activeStats.pillars.crmWindowLabel}</span>
                      <span className="hidden sm:inline">
                        {activeStats.pillars.crmWindowActive ? "Dalam jam kirim" : "Di luar jam kirim"} (
                        {activeStats.pillars.crmWindowLabel})
                      </span>
                    </span>
                  )}
                </div>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                  style={{ width: `${Math.min(100, crmConvRate)}%` }}
                />
              </div>
            </CardContent>
          </Card>

          <Card className="rounded-2xl transition-all sm:col-span-2 sm:rounded-xl sm:hover:border-violet-400/50 sm:hover:shadow-sm lg:col-span-1">
            <CardContent className="space-y-2.5 p-3.5 sm:p-6 sm:pt-4">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="rounded-lg bg-violet-500/10 p-2 text-violet-600 dark:text-violet-400">
                    <Wallet className="h-4 w-4" />
                  </div>
                  <div>
                    <p className="text-sm font-semibold">Saldo &amp; Penggunaan AI</p>
                    <p className="text-[11px] text-muted-foreground tabular-nums">
                      Model: <span className="font-mono font-medium text-foreground">{activeStats?.aiUsage?.model || "deepseek-chat"}</span>
                      {llmBalance?.provider ? ` • ${llmBalance.provider}` : ""}
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={balanceLoading}
                  onClick={() => void loadLlmBalance()}
                  title="Perbarui sisa saldo API Key AI"
                  className="h-7 gap-1 px-2 text-xs"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${balanceLoading ? "animate-spin" : ""}`} />
                  Cek
                </Button>
              </div>

              <div className="grid grid-cols-2 gap-2 rounded-lg border border-border/70 bg-secondary/20 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium text-muted-foreground">Sisa Saldo API</p>
                  {balanceLoading && !llmBalance ? (
                    <p className="text-xs text-muted-foreground">Memeriksa...</p>
                  ) : balanceError ? (
                    <p className="truncate text-[11px] text-destructive" title={balanceError}>
                      {balanceError}
                    </p>
                  ) : llmBalance ? (
                    llmBalance.supported ? (
                      <p className="text-sm font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
                        {llmBalance.currency ?? "USD"} {llmBalance.totalBalance ?? "0.00"}
                        {llmBalance.grantedBalance && Number(llmBalance.grantedBalance) > 0 && (
                          <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                            (+{llmBalance.grantedBalance})
                          </span>
                        )}
                      </p>
                    ) : (
                      <p className="truncate text-[11px] text-muted-foreground" title={llmBalance.message}>
                        {llmBalance.message || "Tidak didukung"}
                      </p>
                    )
                  ) : (
                    <p className="text-xs text-muted-foreground">—</p>
                  )}
                </div>

                <div className="min-w-0 border-l border-border/60 pl-2.5">
                  <p className="text-[10px] font-medium text-muted-foreground">
                    Token AI ({dateRange === "today" ? "Hari Ini" : dateRange === "all" ? "Total" : dateRange === "7d" ? "7 Hari" : dateRange === "30d" ? "30 Hari" : "Custom"})
                  </p>
                  <p className="text-sm font-bold text-violet-600 tabular-nums dark:text-violet-400">
                    {(activeStats?.aiUsage?.tokensInRange ?? 0).toLocaleString("id-ID")}
                    <span className="ml-1 text-[10px] font-normal text-muted-foreground">
                      ({activeStats?.aiUsage?.repliesInRange ?? 0}x)
                    </span>
                  </p>
                  <p className="text-[11px] font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                    ≈ {formatUsdCost(activeStats?.aiUsage?.costUsdInRange ?? 0)} USD
                  </p>
                  {dateRange !== "today" && (
                    <p className="text-[10px] text-muted-foreground tabular-nums">
                      Hari ini: {(activeStats?.aiUsage?.tokensToday ?? 0).toLocaleString("id-ID")} token ({formatUsdCost(activeStats?.aiUsage?.costUsdToday ?? 0)})
                    </p>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>

          {storageInfo && (
            <Card
              onClick={onOpenSettings}
              className={`rounded-2xl transition-all sm:col-span-2 sm:rounded-xl lg:col-span-1 ${
                onOpenSettings ? "cursor-pointer active:scale-[0.99] sm:hover:-translate-y-0.5 sm:hover:shadow-md" : ""
              } ${
                storageInfo.disk.status === "critical"
                  ? "border-destructive/60 hover:border-destructive"
                  : storageInfo.disk.status === "warning"
                    ? "border-amber-500/50 hover:border-amber-500"
                    : "hover:border-primary/40"
              }`}
            >
              <CardContent className="space-y-2 p-3.5 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="rounded-lg bg-primary/10 p-2 text-primary">
                      <HardDrive className="h-4 w-4" />
                    </div>
                    <div>
                      <p className="text-sm font-semibold">Storage VPS &amp; Sistem</p>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        {storageInfo.disk.supported
                          ? `${formatStorageGb(storageInfo.disk.usedBytes)} / ${formatStorageGb(storageInfo.disk.totalBytes)} (${storageInfo.disk.usedPercent}%)`
                          : `MinAI: ${formatStorageGb(storageInfo.minaiTotalBytes)}`}
                        {" • "}Auto-Cleanup: {storageInfo.config.autoCleanupEnabled ? "ON" : "OFF"}
                      </p>
                    </div>
                  </div>
                  {storageInfo.disk.supported && (
                    <Badge
                      variant={storageInfo.disk.status === "critical" ? "destructive" : "secondary"}
                      className={
                        storageInfo.disk.status === "safe"
                          ? "bg-emerald-500/15 text-emerald-500"
                          : storageInfo.disk.status === "warning"
                            ? "bg-amber-500/15 text-amber-500"
                            : ""
                      }
                    >
                      {storageInfo.disk.status === "critical"
                        ? "Kritis"
                        : storageInfo.disk.status === "warning"
                          ? "Perhatian"
                          : "Aman"}
                    </Badge>
                  )}
                </div>
                {storageInfo.disk.supported && (() => {
                  const storageSegments = buildStorageSegments(storageInfo);
                  return (
                    <div className="space-y-1.5">
                      <div className="flex h-2 w-full gap-px overflow-hidden rounded-full bg-muted">
                        {storageSegments.map((seg) => (
                          <div
                            key={seg.key}
                            title={`${seg.label}: ${formatStorageCompact(seg.bytes)} (${seg.percentOfDisk.toFixed(1)}%)`}
                            className={`h-full min-w-[3px] transition-all duration-500 ${seg.barColorClass}`}
                            style={{ width: `${Math.max(0.2, seg.percentOfDisk)}%` }}
                          />
                        ))}
                        <div className="h-full flex-1 bg-transparent" />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[10px] text-muted-foreground">
                        {storageSegments.map((seg) => (
                          <span key={seg.key} className="inline-flex items-center gap-1 tabular-nums">
                            <span className={`h-1.5 w-1.5 rounded-full ${seg.dotColorClass}`} />
                            <span className={seg.isCurrent ? "font-semibold text-foreground" : ""}>
                              {seg.label}
                            </span>
                            <span>{formatStorageCompact(seg.bytes)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </CardContent>
            </Card>
          )}
        </div>
      </div>

      {/* Grafik Tren Harian */}
      {dailyTrend.length > 0 && (
        <Card className="rounded-2xl sm:rounded-xl">
          <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 p-4 pb-2.5 sm:p-6 sm:pb-3">
            <div className="flex min-w-0 items-center gap-2">
              <div className="shrink-0 rounded-lg bg-primary/10 p-1.5 text-primary">
                <BarChart3 className="h-4 w-4" />
              </div>
              <div className="min-w-0">
                <CardTitle className="text-sm sm:text-base">Tren Harian (Chat vs Order)</CardTitle>
                <p className="text-[11px] text-muted-foreground sm:text-xs">
                  {activeTrendDay
                    ? `${activeTrendDay.date}: ${activeTrendDay.leads} chat masuk • ${activeTrendDay.orders} pesanan`
                    : "Tap batang hari untuk detail (maks 14 hari terakhir)"}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-sky-500" /> Chat
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-500" /> Order
              </span>
            </div>
          </CardHeader>
          <CardContent className="p-4 pt-1 sm:p-6 sm:pt-0">
            <div className="grid grid-cols-7 gap-1 sm:grid-cols-14 sm:gap-2">
              {dailyTrend.map((d) => {
                const leadH = d.leads > 0 ? Math.max(8, Math.round((d.leads / maxTrendVal) * 76)) : 0;
                const ordH = d.orders > 0 ? Math.max(8, Math.round((d.orders / maxTrendVal) * 76)) : 0;
                const label = d.date.slice(5);
                const selected = selectedTrendDate === d.date;
                return (
                  <button
                    key={d.date}
                    type="button"
                    onClick={() => setSelectedTrendDate((prev) => (prev === d.date ? null : d.date))}
                    title={`${d.date}: ${d.leads} chat masuk, ${d.orders} pesanan`}
                    className={`flex min-w-0 flex-col items-center gap-1 rounded-xl border px-0.5 py-1.5 transition-colors sm:gap-1.5 sm:rounded-lg sm:px-1.5 sm:py-2 ${
                      selected
                        ? "border-primary bg-primary/10"
                        : "border-border/50 bg-muted/20 hover:bg-muted/40"
                    }`}
                  >
                    <div className="flex h-16 items-end gap-0.5 sm:h-20 sm:gap-1">
                      <div
                        className="w-2 rounded-t bg-sky-500 transition-all sm:w-2.5"
                        style={{ height: `${leadH}px` }}
                      />
                      <div
                        className="w-2 rounded-t bg-emerald-500 transition-all sm:w-2.5"
                        style={{ height: `${ordH}px` }}
                      />
                    </div>
                    <span className="font-mono text-[9px] text-muted-foreground sm:text-[10px]">{label}</span>
                    <span className="text-[9px] font-semibold tabular-nums text-foreground sm:text-[10px]">
                      {d.leads}/{d.orders}
                    </span>
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Campaign Bar Chart & Recent Leads */}
      <div className="grid gap-3.5 sm:gap-4 lg:grid-cols-2">
        <Card className="rounded-2xl sm:rounded-xl">
          <CardHeader className="flex flex-wrap items-center justify-between gap-2 p-4 pb-3 sm:p-6">
            <div className="flex min-w-0 items-center gap-2">
              <Megaphone className="h-4 w-4 shrink-0 text-primary" />
              <div className="min-w-0">
                <CardTitle className="text-sm sm:text-base">Grafik Kampanye Iklan FB</CardTitle>
                <p className="truncate text-[11px] text-muted-foreground">
                  {activeHoveredCampaign
                    ? `${activeHoveredCampaign.ad_title}: ${activeHoveredCampaign.lead_count} chat • ${activeHoveredCampaign.ordered_count} order (${activeHoveredCampaign.conversion}%)`
                    : "Perbandingan chat masuk vs pesanan per kampanye"}
                </p>
              </div>
            </div>
            {campaigns.length > 0 && (
              <SegmentedControl
                value={campaignSort}
                onChange={setCampaignSort}
                options={[
                  { value: "leads", label: "Chat" },
                  { value: "orders", label: "Order" },
                  { value: "conversion", label: "Konversi" },
                ]}
              />
            )}
          </CardHeader>
          <CardContent className="p-4 pt-0 sm:p-6 sm:pt-0">
            {campaigns.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                <Megaphone className="h-7 w-7 text-muted-foreground/40" />
                <p className="text-xs text-muted-foreground">
                  Data grafik kampanye Facebook akan muncul setelah chat masuk.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center gap-4 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-sky-500" /> Chat Masuk
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Pesanan
                  </span>
                </div>
                <div className="space-y-2.5">
                  {campaigns.slice(0, 6).map((c) => {
                    const leadW = Math.max(4, Math.round((c.lead_count / maxCampaignLeads) * 100));
                    const orderW =
                      c.ordered_count > 0
                        ? Math.max(4, Math.round((c.ordered_count / maxCampaignLeads) * 100))
                        : 0;
                    return (
                      <div
                        key={c.ad_title}
                        onMouseEnter={() => setHoveredCampaign(c.ad_title)}
                        onMouseLeave={() => setHoveredCampaign(null)}
                        onClick={() =>
                          setHoveredCampaign((prev) => (prev === c.ad_title ? null : c.ad_title))
                        }
                        className="cursor-pointer space-y-1.5 rounded-xl border border-border/70 bg-secondary/15 p-2.5 transition-colors hover:border-primary/40 hover:bg-secondary/30"
                      >
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="truncate font-medium">{c.ad_title}</span>
                          <span className="shrink-0 font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                            {c.ordered_count}/{c.lead_count} ({c.conversion}%)
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-sky-500 transition-all duration-500"
                              style={{ width: `${leadW}%` }}
                            />
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                            <div
                              className="h-full rounded-full bg-emerald-500 transition-all duration-500"
                              style={{ width: `${orderW}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* Recent Leads */}
        <Card className="rounded-2xl sm:rounded-xl">
          <CardHeader className="space-y-2.5 p-4 pb-3 sm:space-y-3 sm:p-6">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                <Sparkles className="h-4 w-4 shrink-0 text-primary" />
                <CardTitle className="truncate text-sm sm:text-base">
                  Chat Masuk Terbaru
                  {selectedStage ? ` • ${LEAD_STATUS_LABELS[selectedStage]}` : ""}
                </CardTitle>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {selectedStage && (
                  <button
                    type="button"
                    onClick={() => setSelectedStage(null)}
                    className="rounded-lg border border-border bg-muted/50 px-2 py-1 text-[11px] font-medium hover:bg-muted"
                  >
                    Reset Tahap
                  </button>
                )}
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs sm:h-8 sm:px-3" onClick={() => onOpenInbox("all")}>
                  Kotak Masuk <ArrowRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "all", label: "Semua", count: recentCounts.all },
                  { id: "unread", label: "Belum Dibaca", count: recentCounts.unread },
                  { id: "need_human", label: "Butuh Admin", count: recentCounts.need_human },
                  { id: "scheduled", label: "Order Pending", count: recentCounts.scheduled },
                  { id: "fb_ads", label: "Iklan FB", count: recentCounts.fb_ads },
                  { id: "paused", label: "AI Dijeda", count: recentCounts.paused },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setRecentFilter(tab.id)}
                  className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-95 sm:rounded-lg ${
                    recentFilter === tab.id
                      ? "bg-primary text-primary-foreground"
                      : "border border-border/70 bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground sm:border-transparent"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="opacity-75 tabular-nums">{tab.count}</span>
                </button>
              ))}
            </div>
          </CardHeader>
          <CardContent className="p-3 pt-0 sm:p-6 sm:pt-0">
            {recentLeads.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                <Users className="h-8 w-8 text-muted-foreground/40" />
                <p className="text-sm font-medium text-muted-foreground">
                  Tidak ada chat pada filter ini
                </p>
                <p className="max-w-xs text-xs text-muted-foreground">
                  Chat baru yang masuk dari WhatsApp atau klik iklan Facebook akan tampil otomatis di sini.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {recentLeads.map((lead) => (
                  <button
                    key={lead.id}
                    type="button"
                    onClick={() => (onOpenLead ? onOpenLead(lead.id) : onOpenInbox("all"))}
                    className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2 py-2.5 text-left transition-colors hover:bg-muted/40 active:scale-[0.99] sm:gap-3 sm:rounded-lg"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                      <LeadAvatar
                        name={lead.custom_name || lead.push_name || lead.phone}
                        avatarUrl={lead.avatar_url}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="flex items-center gap-1.5 truncate text-sm font-medium">
                          {Boolean(lead.is_unread) && (
                            <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500" />
                          )}
                          <span className="truncate">
                            {lead.custom_name || lead.push_name || lead.phone}
                          </span>
                        </p>
                        <div className="truncate text-xs text-muted-foreground">
                          {lead.notes?.trim() ? (
                            <span className="flex min-w-0 items-center gap-1 text-amber-600 dark:text-amber-400">
                              <StickyNote className="h-3 w-3 shrink-0" />
                              <span className="truncate">{lead.notes.trim()}</span>
                            </span>
                          ) : lead.ad_title ? (
                            <span className="flex min-w-0 items-center gap-1">
                              <Flame className="h-3 w-3 shrink-0 text-amber-500" />
                              <span className="truncate">{lead.ad_title}</span>
                            </span>
                          ) : (
                            <span className="block truncate">
                              {lead.last_message_preview || lead.phone}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-1.5">
                      <Badge variant="outline" className="px-1.5 py-0 text-[10px] sm:px-2 sm:py-0.5">
                        {LEAD_STATUS_LABELS[lead.status]}
                      </Badge>
                      <Badge
                        variant={lead.is_paused ? "destructive" : "secondary"}
                        className="inline-flex items-center gap-1 px-1.5 py-0 text-[10px] sm:px-2 sm:py-0.5"
                      >
                        {lead.is_paused ? (
                          <>
                            <PauseCircle className="h-2.5 w-2.5" /> AI Dijeda
                          </>
                        ) : (
                          <>
                            <Bot className="h-2.5 w-2.5" /> AI Nyala
                          </>
                        )}
                      </Badge>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
