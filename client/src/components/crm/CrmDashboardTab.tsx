import { useState } from "react";
import { BarChart3, Clock, MessageSquare, Send, ShoppingBag, Users } from "lucide-react";
import { ConversionFunnelCard, DonutStatusChartCard, LayerGroupedBarChart } from "@/components/ui/analytics-charts";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { DateRangeInlineInputs } from "@/components/ui/date-range-control";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { CrmMetrics, MetricsDateRange } from "@/types";

interface CrmDashboardTabProps {
  metrics: CrmMetrics | null;
  metricsRange: MetricsDateRange;
  setMetricsRange: (v: MetricsDateRange) => void;
  metricsStartDate: string;
  setMetricsStartDate: (v: string) => void;
  metricsEndDate: string;
  setMetricsEndDate: (v: string) => void;
  crmTabCounts: { ready: number; active: number; completed: number; paused: number; all: number };
  setFilter: (v: "ready" | "active" | "completed" | "paused" | "all") => void;
  setStepFilter: (v: string) => void;
  setSubTab: (v: "dashboard" | "contacts" | "layers" | "config" | "catalog") => void;
}

export function CrmDashboardTab({
  metrics,
  metricsRange,
  setMetricsRange,
  metricsStartDate,
  setMetricsStartDate,
  metricsEndDate,
  setMetricsEndDate,
  crmTabCounts,
  setFilter,
  setStepFilter,
  setSubTab,
}: CrmDashboardTabProps) {
  const [crmLayerView, setCrmLayerView] = useState<"chart" | "table">("chart");
  const [crmLogFilter, setCrmLogFilter] = useState<"all" | "converted" | "replied" | "sent">("all");
  return (
        <div className="space-y-3 sm:space-y-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div>
              <h3 className="text-sm font-semibold">Metrik &amp; Performa CRM</h3>
              <p className="text-[11px] text-muted-foreground sm:text-xs">
                Pantau jumlah pesan CRM terkirim, balasan pelanggan, dan konversi repeat order per layer.
              </p>
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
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

          <div className="grid grid-cols-2 gap-2.5 sm:gap-3 lg:grid-cols-4">
            <Card
              onClick={() => {
                setFilter(crmTabCounts.ready > 0 ? "ready" : "active");
                setSubTab("contacts");
              }}
              className="group cursor-pointer rounded-2xl transition-all hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md sm:rounded-xl"
            >
              <CardContent className="p-3 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">CRM Aktif</span>
                  <div className="shrink-0 rounded-lg bg-primary/10 p-1.5 text-primary transition-transform group-hover:scale-105">
                    <Users className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1.5">
                  <p className="text-xl font-bold tabular-nums sm:text-2xl">{metrics?.activeContacts ?? 0}</p>
                  <span className="rounded-full bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                    {(metrics?.totalContacts ?? 0) > 0
                      ? Math.round(((metrics?.activeContacts ?? 0) / (metrics?.totalContacts ?? 1)) * 100)
                      : 0}
                    % ({crmTabCounts.ready} siap)
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all hover:border-sky-500/30 hover:shadow-sm sm:rounded-xl">
              <CardContent className="p-3 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Terkirim / Org</span>
                  <div className="shrink-0 rounded-lg bg-sky-500/10 p-1.5 text-sky-600 dark:text-sky-400">
                    <Send className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1.5">
                  <p className="text-xl font-bold tabular-nums sm:text-2xl">
                    {metrics?.sentCount ?? 0}{" "}
                    <span className="text-xs font-medium text-muted-foreground sm:text-sm">
                      / {metrics?.customersTargeted ?? 0}
                    </span>
                  </p>
                  <span className="rounded-full bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 tabular-nums dark:text-sky-300">
                    {metrics?.avgReplyMinutes !== null && metrics?.avgReplyMinutes !== undefined
                      ? metrics.avgReplyMinutes >= 60
                        ? `~${(metrics.avgReplyMinutes / 60).toFixed(1)} jam`
                        : `~${metrics.avgReplyMinutes} mnt`
                      : "—"}
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all hover:border-amber-500/30 hover:shadow-sm sm:rounded-xl">
              <CardContent className="p-3 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Dibalas</span>
                  <div className="shrink-0 rounded-lg bg-amber-500/10 p-1.5 text-amber-600 dark:text-amber-400">
                    <MessageSquare className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1.5">
                  <p className="text-xl font-bold tabular-nums sm:text-2xl">
                    {metrics?.replyRate ?? 0}%{" "}
                    <span className="text-xs font-medium text-muted-foreground sm:text-sm">
                      / {metrics?.customerResponseRate ?? 0}%
                    </span>
                  </p>
                  <span className="text-[10px] text-muted-foreground tabular-nums sm:text-[11px]">
                    {metrics?.repliedCount ?? 0} psn &bull; {metrics?.customersReplied ?? 0} org
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-2xl transition-all hover:border-emerald-500/30 hover:shadow-sm sm:rounded-xl">
              <CardContent className="p-3 sm:p-6 sm:pt-4">
                <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground sm:text-xs">
                  <span className="truncate">Repeat Order</span>
                  <div className="shrink-0 rounded-lg bg-emerald-500/10 p-1.5 text-emerald-600 dark:text-emerald-400">
                    <ShoppingBag className="h-3.5 w-3.5" />
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-baseline justify-between gap-1.5">
                  <p className="text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 sm:text-2xl">
                    {metrics?.conversionRate ?? 0}%{" "}
                    <span className="text-xs font-medium text-muted-foreground sm:text-sm">
                      / {metrics?.customerConversionRate ?? 0}%
                    </span>
                  </p>
                  <span className="text-[10px] text-muted-foreground tabular-nums sm:text-[11px]">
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
                                hour12: false,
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
                            className={`shrink-0 ${
                              log.converted_order_id
                                ? "bg-emerald-600 text-white"
                                : log.replied_at
                                  ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                  : ""
                            }`}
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
  );
}
