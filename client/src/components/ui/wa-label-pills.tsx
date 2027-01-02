import { memo } from "react";
import { getLabelColorHex } from "@/utils/labels";
import type { WaLabel } from "@/types";

export const WaLabelPills = memo(function WaLabelPills({
  labels,
  maxVisible = 2,
  emptyFallback = null,
  className = "",
}: {
  labels?: WaLabel[];
  maxVisible?: number;
  emptyFallback?: React.ReactNode;
  className?: string;
}) {
  const list = labels ?? [];
  if (list.length === 0) {
    return <>{emptyFallback}</>;
  }

  const visible = maxVisible > 0 ? list.slice(0, maxVisible) : list;
  const remaining = list.length - visible.length;

  return (
    <div
      className={`flex flex-wrap items-center gap-1 ${className}`.trim()}
      title={list.map((lb) => lb.name).join(", ")}
    >
      {visible.map((lb) => (
        <span
          key={lb.id}
          className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px] text-foreground/90"
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: getLabelColorHex(lb.color) }}
          />
          <span className="max-w-24 truncate">{lb.name}</span>
        </span>
      ))}
      {remaining > 0 && (
        <span className="rounded-full border border-border bg-muted/60 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
          +{remaining}
        </span>
      )}
    </div>
  );
});
