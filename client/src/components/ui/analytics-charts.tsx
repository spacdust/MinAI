import { useState } from "react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SegmentedControl } from "@/components/ui/segmented-control";

export interface DonutSegment {
  id: string;
  label: string;
  count: number;
  hex: string;
  dotClass: string;
}

export function DonutStatusChartCard({
  title,
  subtitle,
  segments,
  selectedId,
  onSelectSegment,
}: {
  title: string;
  subtitle?: string;
  segments: DonutSegment[];
  selectedId?: string | null;
  onSelectSegment?: (id: string) => void;
}) {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const total = segments.reduce((sum, s) => sum + s.count, 0);
  const activeSeg = segments.find((s) => s.id === (hoveredId ?? selectedId)) ?? null;

  const size = 148;
  const strokeWidth = 18;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;

  let cumulative = 0;
  const arcs = segments
    .filter((s) => s.count > 0)
    .map((s) => {
      const fraction = total > 0 ? s.count / total : 0;
      const dash = fraction * circumference;
      const offset = -cumulative * circumference;
      cumulative += fraction;
      return { ...s, dash, offset, pct: total > 0 ? Math.round(fraction * 100) : 0 };
    });

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="p-4 pb-2 sm:p-6 sm:pb-2">
        <CardTitle className="text-sm">{title}</CardTitle>
        {subtitle && <p className="text-[11px] text-muted-foreground">{subtitle}</p>}
      </CardHeader>
      <CardContent className="flex flex-col items-center gap-4 p-4 pt-2 sm:flex-row sm:gap-5 sm:p-6 sm:pt-2">
        <div className="relative flex shrink-0 items-center justify-center">
          <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90">
            <circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={strokeWidth}
              className="text-muted/60"
            />
            {arcs.map((arc) => (
              <circle
                key={arc.id}
                cx={size / 2}
                cy={size / 2}
                r={radius}
                fill="none"
                stroke={arc.hex}
                strokeWidth={hoveredId === arc.id ? strokeWidth + 3 : strokeWidth}
                strokeDasharray={`${arc.dash} ${circumference}`}
                strokeDashoffset={arc.offset}
                strokeLinecap="butt"
                onMouseEnter={() => setHoveredId(arc.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => onSelectSegment?.(arc.id)}
                className="cursor-pointer transition-all duration-200"
              />
            ))}
          </svg>
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
            <span className="text-xl font-bold tabular-nums">
              {activeSeg ? activeSeg.count : total}
            </span>
            <span className="max-w-[84px] truncate text-[10px] font-medium text-muted-foreground">
              {activeSeg
                ? `${activeSeg.label} (${total > 0 ? Math.round((activeSeg.count / total) * 100) : 0}%)`
                : "Total Kontak"}
            </span>
          </div>
        </div>

        <div className="grid w-full min-w-0 flex-1 grid-cols-2 gap-1.5 sm:grid-cols-1 sm:gap-2 2xl:grid-cols-2">
          {segments.map((s) => {
            const pct = total > 0 ? Math.round((s.count / total) * 100) : 0;
            const isHighlighted = hoveredId === s.id || selectedId === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onMouseEnter={() => setHoveredId(s.id)}
                onMouseLeave={() => setHoveredId(null)}
                onClick={() => onSelectSegment?.(s.id)}
                className={`flex items-center justify-between gap-1.5 rounded-xl border px-2.5 py-2 text-left text-xs transition-all active:scale-[0.98] sm:gap-2 sm:px-3 ${
                  isHighlighted
                    ? "border-primary bg-primary/10 ring-1 ring-primary/30"
                    : "border-border/70 bg-secondary/20 hover:border-primary/40 hover:bg-secondary/40"
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                  <span className={`h-2 w-2 shrink-0 rounded-full sm:h-2.5 sm:w-2.5 ${s.dotClass}`} />
                  <span className="truncate font-medium leading-tight">{s.label}</span>
                </span>
                <span className="shrink-0 text-[11px] font-semibold tabular-nums sm:text-xs">
                  {s.count}{" "}
                  <span className="hidden font-normal text-muted-foreground sm:inline">({pct}%)</span>
                </span>
              </button>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

export interface FunnelMetricsSummary {
  sent: number;
  replied: number;
  replyRate: number;
  converted: number;
  conversionRate: number;
}

export function ConversionFunnelCard({
  title,
  messageSummary,
  customerSummary,
  orderLabel,
  extraFooter,
}: {
  title: string;
  messageSummary: FunnelMetricsSummary;
  customerSummary: FunnelMetricsSummary;
  orderLabel: string;
  extraFooter?: React.ReactNode;
}) {
  const [scope, setScope] = useState<"message" | "customer">("message");
  const active = scope === "message" ? messageSummary : customerSummary;
  const denom = Math.max(1, active.sent);

  const steps = [
    {
      label: scope === "message" ? "Pesan Terkirim" : "Pelanggan Tersentuh",
      count: active.sent,
      pct: active.sent > 0 ? 100 : 0,
      barClass: "bg-sky-500",
      textClass: "text-sky-600 dark:text-sky-400",
    },
    {
      label: scope === "message" ? "Pesan Dibalas" : "Pelanggan Membalas",
      count: active.replied,
      pct: active.replyRate,
      barClass: "bg-amber-500",
      textClass: "text-amber-600 dark:text-amber-400",
    },
    {
      label: scope === "message" ? orderLabel : `Pelanggan ${orderLabel}`,
      count: active.converted,
      pct: active.conversionRate,
      barClass: "bg-emerald-500",
      textClass: "text-emerald-600 dark:text-emerald-400",
    },
  ];

  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHeader className="flex flex-wrap items-center justify-between gap-2 p-4 pb-3 sm:p-6 sm:pb-3">
        <div>
          <CardTitle className="text-sm">{title}</CardTitle>
          <p className="text-[11px] text-muted-foreground">
            {scope === "message"
              ? "Perhitungan berdasarkan total pesan terkirim"
              : "Perhitungan berdasarkan pelanggan unik"}
          </p>
        </div>
        <SegmentedControl
          value={scope}
          onChange={setScope}
          options={[
            { value: "message", label: "Per Pesan" },
            { value: "customer", label: "Per Pelanggan" },
          ]}
        />
      </CardHeader>
      <CardContent className="space-y-3.5 p-4 pt-0 sm:p-6 sm:pt-0">
        {steps.map((step) => {
          const widthPct = active.sent > 0 ? Math.max(step.count > 0 ? 4 : 0, Math.round((step.count / denom) * 100)) : 0;
          return (
            <div key={step.label} className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-muted-foreground">{step.label}</span>
                <div className="flex items-center gap-2 tabular-nums">
                  <span className="text-sm font-bold text-foreground">{step.count}</span>
                  <span
                    className={`rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold ${step.textClass}`}
                  >
                    {step.pct}%
                  </span>
                </div>
              </div>
              <div className="h-3 w-full overflow-hidden rounded-full bg-muted/70">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${step.barClass}`}
                  style={{ width: `${Math.min(100, widthPct)}%` }}
                />
              </div>
            </div>
          );
        })}
        {extraFooter && (
          <div className="border-t border-border/60 pt-3">{extraFooter}</div>
        )}
      </CardContent>
    </Card>
  );
}

export interface LayerChartRow {
  layer: number;
  sentCount: number;
  repliedCount: number;
  convertedCount: number;
}

export function LayerGroupedBarChart({
  rows,
  orderLabel = "Order",
  onSelectLayer,
}: {
  rows: LayerChartRow[];
  orderLabel?: string;
  onSelectLayer?: (layer: number) => void;
}) {
  const [hoveredLayer, setHoveredLayer] = useState<number | null>(null);
  const maxVal = Math.max(1, ...rows.map((r) => r.sentCount));
  const hovered = rows.find((r) => r.layer === hoveredLayer) ?? null;

  return (
    <div className="space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2.5 w-2.5 rounded-sm bg-sky-500" /> Terkirim
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-500" /> Dibalas
          </span>
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> {orderLabel}
          </span>
        </div>
        {hovered ? (
          <span className="rounded-lg bg-muted/70 px-2.5 py-1 font-medium text-foreground tabular-nums">
            Layer #{hovered.layer}: {hovered.sentCount} kirim &bull;{" "}
            {hovered.repliedCount} balas (
            {hovered.sentCount > 0 ? Math.round((hovered.repliedCount / hovered.sentCount) * 100) : 0}
            %) &bull; {hovered.convertedCount} {orderLabel.toLowerCase()} (
            {hovered.sentCount > 0 ? Math.round((hovered.convertedCount / hovered.sentCount) * 100) : 0}
            %)
          </span>
        ) : (
          <span className="text-muted-foreground">Arahkan / klik batang layer untuk detail</span>
        )}
      </div>

      <div className="no-scrollbar overflow-x-auto">
      <div className="relative flex h-44 min-w-[300px] items-end gap-2 border-b border-border px-1 pt-4 sm:gap-3 sm:px-2">
        {rows.map((row) => {
          const sentH =
            row.sentCount > 0 ? Math.max(8, Math.round((row.sentCount / maxVal) * 100)) : 2;
          const replyH =
            row.repliedCount > 0 ? Math.max(8, Math.round((row.repliedCount / maxVal) * 100)) : 2;
          const convH =
            row.convertedCount > 0 ? Math.max(8, Math.round((row.convertedCount / maxVal) * 100)) : 2;

          return (
            <button
              key={row.layer}
              type="button"
              onMouseEnter={() => setHoveredLayer(row.layer)}
              onMouseLeave={() => setHoveredLayer(null)}
              onClick={() => onSelectLayer?.(row.layer)}
              className={`group flex h-full flex-1 flex-col items-center justify-end gap-1.5 rounded-t-xl px-1.5 pt-2 transition-colors ${
                hoveredLayer === row.layer ? "bg-muted/50" : "hover:bg-muted/30"
              }`}
            >
              <div className="flex h-32 w-full max-w-[84px] items-end justify-center gap-1.5">
                <div className="flex h-full w-1/3 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] font-semibold text-sky-600 tabular-nums dark:text-sky-400">
                    {row.sentCount}
                  </span>
                  <div
                    className={`w-full rounded-t-md transition-all duration-500 ${
                      row.sentCount > 0
                        ? "bg-sky-500/85 group-hover:bg-sky-500"
                        : "bg-muted-foreground/20"
                    }`}
                    style={{ height: `${sentH}%` }}
                  />
                </div>
                <div className="flex h-full w-1/3 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] font-semibold text-amber-600 tabular-nums dark:text-amber-400">
                    {row.repliedCount}
                  </span>
                  <div
                    className={`w-full rounded-t-md transition-all duration-500 ${
                      row.repliedCount > 0
                        ? "bg-amber-500/85 group-hover:bg-amber-500"
                        : "bg-muted-foreground/20"
                    }`}
                    style={{ height: `${replyH}%` }}
                  />
                </div>
                <div className="flex h-full w-1/3 flex-col items-center justify-end gap-1">
                  <span className="text-[10px] font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                    {row.convertedCount}
                  </span>
                  <div
                    className={`w-full rounded-t-md transition-all duration-500 ${
                      row.convertedCount > 0
                        ? "bg-emerald-500/90 group-hover:bg-emerald-500"
                        : "bg-muted-foreground/20"
                    }`}
                    style={{ height: `${convH}%` }}
                  />
                </div>
              </div>
            </button>
          );
        })}
      </div>
      <div className="flex min-w-[300px] gap-2 px-1 sm:gap-3 sm:px-2">
        {rows.map((row) => {
          const replyPct =
            row.sentCount > 0 ? Math.round((row.repliedCount / row.sentCount) * 100) : 0;
          const convPct =
            row.sentCount > 0 ? Math.round((row.convertedCount / row.sentCount) * 100) : 0;
          return (
            <div key={row.layer} className="min-w-[60px] flex-1 text-center">
              <div className="text-[11px] font-semibold text-foreground">Layer #{row.layer}</div>
              <div className="text-[10px] text-muted-foreground tabular-nums">
                Balas {replyPct}% &bull; Order {convPct}%
              </div>
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}
