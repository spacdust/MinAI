import { BarChart3, Bot, Clock, FileText, MessageSquare, Send, ShoppingBag, Users } from "lucide-react";
import { ConversionFunnelCard, DonutStatusChartCard, LayerGroupedBarChart } from "@/components/ui/analytics-charts";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateRangeInlineInputs } from "@/components/ui/date-range-control";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { FollowUpMetrics, MetricsDateRange } from "@/types";

interface FollowUpDashboardTabProps {
  metrics: FollowUpMetrics | null;
  metricsRange: MetricsDateRange;
  setMetricsRange: (v: MetricsDateRange) => void;
  metricsStartDate: string;
  setMetricsStartDate: (v: string) => void;
  metricsEndDate: string;
  setMetricsEndDate: (v: string) => void;
  queueTabCounts: { pending: number; ready: number; active: number; labeled: number; paused: number; completed: number; all: number };
  layerView: "chart" | "table";
  setLayerView: (v: "chart" | "table") => void;
  setQueueFilter: (v: "pending" | "ready" | "active" | "labeled" | "paused" | "completed" | "all") => void;
  setQueueLayerFilter: (v: string) => void;
  setSubTab: (v: "dashboard" | "queue" | "layers" | "config") => void;
}

export function FollowUpDashboardTab({
  metrics,
  metricsRange,
  setMetricsRange,
  metricsStartDate,
  setMetricsStartDate,
  metricsEndDate,
  setMetricsEndDate,
  queueTabCounts,
  layerView,
  setLayerView,
  setQueueFilter,
  setQueueLayerFilter,
  setSubTab,
}: FollowUpDashboardTabProps) {
  return (
        <div className="min-w-0 space-y-3.5 sm:space-y-4">
          <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="hidden sm:block">
              <h3 className="text-sm font-semibold">Metrik &amp; Performa Follow-Up</h3>
              <p className="text-xs text-muted-foreground">
                Pantau efektivitas follow-up chat yang belum closing menjadi balasan dan order baru.
              </p>
            </div>
            <div className="flex w-full min-w-0 flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
              <div className="flex flex-wrap gap-1.5 sm:hidden">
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
                    onClick={() => setMetricsRange(opt.value)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-95 ${
                      metricsRange === opt.value
                        ? "bg-primary text-primary-foreground shadow-xs"
                        : "border border-border/80 bg-card text-muted-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              <div className="hidden sm:block">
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
              </div>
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

          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
            <Card
              onClick={() => {
                setQueueFilter(queueTabCounts.ready > 0 ? "ready" : "active");
                setSubTab("queue");
              }}
              className="group cursor-pointer rounded-2xl transition-all active:scale-[0.98] sm:rounded-xl sm:hover:-translate-y-0.5 sm:hover:border-primary/40 sm:hover:shadow-md"
            >
              <CardContent className="p-3.5 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Antrean Aktif</span>
                  <div className="shrink-0 rounded-lg bg-primary/10 p-1.5 text-primary transition-transform group-hover:scale-105">
                    <Users className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-1 sm:gap-2">
                  <p className="text-xl font-bold tabular-nums sm:text-2xl">{metrics?.eligibleQueueCount ?? 0}</p>
                  <span className="truncate rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300 sm:px-2">
                    {queueTabCounts.all > 0
                      ? Math.round(((metrics?.eligibleQueueCount ?? 0) / queueTabCounts.all) * 100)
                      : 0}
                    % <span className="hidden sm:inline">({queueTabCounts.ready} siap)</span>
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground sm:hidden">
                  {queueTabCounts.ready} siap kirim
                </p>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all sm:rounded-xl sm:hover:border-sky-500/30 sm:hover:shadow-sm">
              <CardContent className="p-3.5 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Terkirim</span>
                  <div className="shrink-0 rounded-lg bg-sky-500/10 p-1.5 text-sky-600 dark:text-sky-400">
                    <Send className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-1 sm:gap-2">
                  <p className="truncate text-xl font-bold tabular-nums sm:text-2xl">
                    {metrics?.sentCount ?? 0}{" "}
                    <span className="text-xs font-medium text-muted-foreground sm:text-sm">
                      / {metrics?.customersFollowedUp ?? 0}
                    </span>
                  </p>
                  <span className="shrink-0 rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 tabular-nums dark:text-sky-300 sm:px-2">
                    {metrics?.avgReplyMinutes !== null && metrics?.avgReplyMinutes !== undefined
                      ? metrics.avgReplyMinutes >= 60
                        ? `~${(metrics.avgReplyMinutes / 60).toFixed(1)}j`
                        : `~${metrics.avgReplyMinutes}m`
                      : "—"}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground sm:hidden">
                  pesan / pelanggan
                </p>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all sm:rounded-xl sm:hover:border-amber-500/30 sm:hover:shadow-sm">
              <CardContent className="p-3.5 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Dibalas</span>
                  <div className="shrink-0 rounded-lg bg-amber-500/10 p-1.5 text-amber-600 dark:text-amber-400">
                    <MessageSquare className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-1 sm:gap-2">
                  <p className="truncate text-xl font-bold tabular-nums sm:text-2xl">
                    {metrics?.replyRate ?? 0}%{" "}
                    <span className="hidden text-sm font-medium text-muted-foreground sm:inline">
                      / {metrics?.customerResponseRate ?? 0}%
                    </span>
                  </p>
                  <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums sm:text-[11px]">
                    {metrics?.repliedCount ?? 0} psn &bull; {metrics?.customersReplied ?? 0} org
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground sm:hidden">
                  {metrics?.customerResponseRate ?? 0}% per pelanggan
                </p>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all sm:rounded-xl sm:hover:border-emerald-500/30 sm:hover:shadow-sm">
              <CardContent className="p-3.5 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Jadi Order</span>
                  <div className="shrink-0 rounded-lg bg-emerald-500/10 p-1.5 text-emerald-600 dark:text-emerald-400">
                    <ShoppingBag className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex items-baseline justify-between gap-1 sm:gap-2">
                  <p className="truncate text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 sm:text-2xl">
                    {metrics?.conversionRate ?? 0}%{" "}
                    <span className="hidden text-sm font-medium text-muted-foreground sm:inline">
                      / {metrics?.customerConversionRate ?? 0}%
                    </span>
                  </p>
                  <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums sm:text-[11px]">
                    {metrics?.convertedCount ?? 0} psn &bull; {metrics?.customersConverted ?? 0} org
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground sm:hidden">
                  {metrics?.customerConversionRate ?? 0}% per pelanggan
                </p>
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
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <div className="flex flex-col gap-0.5 rounded-xl border border-border bg-secondary/20 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-3">
                    <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                      <FileText className="h-3.5 w-3.5 shrink-0" /> Manual
                    </span>
                    <span className="font-semibold tabular-nums">
                      {metrics?.byMode?.manual.responseRate ?? 0}%{" "}
                      <span className="font-normal text-muted-foreground">
                        ({metrics?.byMode?.manual.repliedCount ?? 0}/{metrics?.byMode?.manual.sentCount ?? 0})
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-col gap-0.5 rounded-xl border border-primary/25 bg-primary/5 px-2.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:px-3">
                    <span className="inline-flex items-center gap-1.5 font-medium text-primary">
                      <Bot className="h-3.5 w-3.5 shrink-0" /> AI Kontekstual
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
  );
}
