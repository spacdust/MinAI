import { useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, Database, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface HistorySyncBannerData {
  active: boolean;
  progress: number;
  isLatest: boolean;
  totalBytes: number;
  totalContacts: number;
  totalMessages: number;
  chunks: number;
  syncType: string;
}

interface HistorySyncBannerProps {
  data: HistorySyncBannerData | null;
  onDismiss: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function HistorySyncBanner({ data, onDismiss }: HistorySyncBannerProps) {
  const [expanded, setExpanded] = useState(false);

  if (!data || (!data.active && !data.isLatest && data.totalBytes === 0)) {
    return null;
  }

  const pct = Math.min(100, Math.max(0, data.progress));
  const done = !data.active && (data.isLatest || pct >= 100);

  return (
    <div className="pointer-events-none fixed top-3 left-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2">
      <div className="pointer-events-auto rounded-xl border border-border/80 bg-background/95 p-3 shadow-lg backdrop-blur-md transition-all">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            {done ? (
              <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
            ) : (
              <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
            )}
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold">
                {done ? "Semua Data Sudah Sinkron" : "Menyinkronkan Kontak & Riwayat Chat..."}
              </p>
              <p className="text-[11px] text-muted-foreground">
                {data.totalContacts.toLocaleString("id-ID")} kontak &middot;{" "}
                {data.totalMessages.toLocaleString("id-ID")} pesan
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <span className="rounded-md bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground">
              {formatBytes(data.totalBytes)}
            </span>
            <span
              className={cn(
                "rounded-md px-1.5 py-0.5 font-mono text-[11px] font-semibold",
                done
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : "bg-primary/15 text-primary"
              )}
            >
              {pct}%
            </span>
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              title="Detail sinkronisasi"
              className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              {expanded ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={onDismiss}
              title="Tutup"
              className="rounded-md p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
          <div
            className={cn(
              "h-full rounded-full transition-all duration-300 ease-out",
              done ? "bg-emerald-500" : "bg-primary"
            )}
            style={{ width: `${pct}%` }}
          />
        </div>

        {expanded && (
          <div className="mt-2.5 grid grid-cols-3 gap-2 rounded-lg border border-border/60 bg-secondary/30 p-2 text-center text-[11px]">
            <div>
              <p className="text-muted-foreground">Total Data</p>
              <p className="font-mono font-semibold text-foreground">
                {formatBytes(data.totalBytes)}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">Batch Sync</p>
              <p className="font-mono font-semibold text-foreground">{data.chunks} paket</p>
            </div>
            <div>
              <p className="text-muted-foreground">Status</p>
              <p className="flex items-center justify-center gap-1 font-medium text-foreground">
                <Database className="h-3 w-3 text-primary" />
                {done ? "Selesai" : data.syncType || "Aktif"}
              </p>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
