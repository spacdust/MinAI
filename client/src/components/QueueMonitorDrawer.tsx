import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  Activity,
  Bot,
  Clock,
  Loader2,
  Megaphone,
  PauseCircle,
  Play,
  RefreshCw,
  Repeat,
  Timer,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useBackHandler } from "@/lib/mobileBackNav";
import { cn } from "@/lib/utils";
import { api, type GlobalQueueSnapshot, type QueuePriority } from "@/services/api";

interface QueueMonitorDrawerProps {
  open: boolean;
  onClose: () => void;
  accountName?: string;
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  if (totalSec < 60) return `${totalSec} dtk`;
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return s > 0 ? `${m} mnt ${String(s).padStart(2, "0")} dtk` : `${m} mnt`;
}

function formatDurationShort(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  if (s < 60) return `${s} dtk`;
  const mins = Math.floor(s / 60);
  const remS = s % 60;
  if (mins < 60) return remS > 0 ? `${mins}m ${remS}d` : `${mins} mnt`;
  const h = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${h}j ${remM}m` : `${h} jam`;
}

function formatDurationRange(minSec: number, maxSec: number): string {
  const a = formatDurationShort(minSec);
  const b = formatDurationShort(Math.max(minSec, maxSec));
  return a === b ? a : `${a} – ${b}`;
}

function formatFinishClockRange(minIso: string | null, maxIso: string | null): string {
  if (!minIso && !maxIso) return "—";
  const fmt = (iso: string) =>
    new Date(iso).toLocaleTimeString("id-ID", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  const a = minIso ? fmt(minIso) : "";
  const b = maxIso ? fmt(maxIso) : a;
  if (!a) return `~${b} WIB`;
  return a === b ? `~${a} WIB` : `~${a}–${b} WIB`;
}

function priorityBadge(priority: QueuePriority): { label: string; className: string } {
  if (priority === "high") {
    return {
      label: "Reply AI",
      className: "border-emerald-500/30 bg-emerald-500/15 text-emerald-500",
    };
  }
  if (priority === "normal") {
    return {
      label: "Follow-Up",
      className: "border-sky-500/30 bg-sky-500/15 text-sky-500",
    };
  }
  return {
    label: "CRM",
    className: "border-violet-500/30 bg-violet-500/15 text-violet-500",
  };
}

export function QueueMonitorDrawer({
  open,
  onClose,
  accountName,
}: QueueMonitorDrawerProps) {
  const { toast } = useToast();
  useBackHandler(open, onClose);

  const [snapshot, setSnapshot] = useState<GlobalQueueSnapshot | null>(null);
  const [fetchedAtClientMs, setFetchedAtClientMs] = useState<number>(Date.now());
  const [nowClientMs, setNowClientMs] = useState<number>(Date.now());
  const [loading, setLoading] = useState(false);
  const [skipping, setSkipping] = useState(false);

  const fetchStatus = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoading(true);
    try {
      const res = await api.getQueueStatus();
      setSnapshot(res);
      const t = Date.now();
      setFetchedAtClientMs(t);
      setNowClientMs(t);
    } catch {
      // ignore transient network errors during lightweight poll
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  // Poll on-demand strictly while open (0 background overhead when closed)
  useEffect(() => {
    if (!open) {
      setSnapshot(null);
      return;
    }
    void fetchStatus(true);
    const pollTimer = window.setInterval(() => {
      void fetchStatus(false);
    }, 2000);
    const tickTimer = window.setInterval(() => {
      setNowClientMs(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [open, fetchStatus]);

  if (!open) return null;

  const elapsedSinceFetchMs = Math.max(0, nowClientMs - fetchedAtClientMs);
  const liveWaveRemainingMs = Math.max(
    0,
    (snapshot?.wave.pauseRemainingMs ?? 0) - elapsedSinceFetchMs
  );
  const liveWaitRemainingMs = Math.max(
    0,
    (snapshot?.waitingRemainingMs ?? 0) - elapsedSinceFetchMs
  );

  const isWavePause =
    snapshot?.waitingReason === "wave_pause" || liveWaveRemainingMs > 0;
  const isCooldownWait =
    !isWavePause &&
    snapshot?.waitingReason === "cooldown" &&
    liveWaitRemainingMs > 0;
  const isExecuting =
    snapshot?.waitingReason === "executing" || Boolean(snapshot?.active);

  const wavePercent =
    snapshot && snapshot.wave.batchSize > 0
      ? Math.min(100, Math.round((snapshot.wave.sentInBatch / snapshot.wave.batchSize) * 100))
      : 0;

  const bc = snapshot?.broadcast;
  const hasBroadcastActivity =
    Boolean(bc) &&
    (bc!.status === "running" ||
      bc!.status === "paused" ||
      bc!.status === "scheduled" ||
      bc!.scheduledCount > 0);

  const handleSkipWavePause = async () => {
    setSkipping(true);
    try {
      await api.skipQueueWavePause();
      toast({
        type: "success",
        title: "Istirahat gelombang dilewati",
        description: "Antrean Follow-Up/CRM yang menunggu langsung dilanjutkan.",
      });
      await fetchStatus(false);
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal melewati istirahat gelombang",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSkipping(false);
    }
  };

  return createPortal(
    <div
      className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 backdrop-blur-[3px] transition-opacity duration-200 sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Monitor Antrean Global"
        onClick={(e) => e.stopPropagation()}
        className="animate-sheet-up sm:animate-dialog-in flex max-h-[88dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-border bg-card text-card-foreground shadow-2xl pb-safe sm:max-w-lg sm:rounded-2xl"
      >
        <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />

        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
              {(snapshot?.isDraining || isExecuting || !snapshot) && (
                <span className="absolute inset-0 animate-ping rounded-xl bg-primary/20 [animation-duration:2.2s]" />
              )}
              <Activity className="relative h-4 w-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h3 className="truncate text-sm font-semibold">Monitor Antrean Global</h3>
                {snapshot && (
                  <span
                    className={cn(
                      "inline-block h-1.5 w-1.5 rounded-full transition-colors duration-300",
                      snapshot.isDraining || isExecuting
                        ? "animate-pulse bg-emerald-500"
                        : isWavePause
                          ? "bg-amber-500"
                          : "bg-muted-foreground/40"
                    )}
                  />
                )}
              </div>
              <p className="truncate text-[11px] text-muted-foreground">
                Real-time {accountName ? `• ${accountName}` : ""} (aktif saat dibuka)
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8"
              onClick={() => void fetchStatus(true)}
              title="Muat ulang status antrean"
            >
              <RefreshCw
                className={cn("h-3.5 w-3.5 transition-transform", loading && "animate-spin")}
              />
            </Button>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-8 w-8 rounded-full"
              onClick={onClose}
              aria-label="Tutup monitor antrean"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
        </div>

        {/* Body */}
        {!snapshot ? (
          <div className="animate-subtle-fade space-y-3.5 overflow-y-auto p-4 text-xs">
            {/* Interactive Radar Loading Banner */}
            <div className="relative overflow-hidden rounded-xl border border-primary/25 bg-primary/5 p-3.5">
              <div className="animate-progress-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-primary/10 to-transparent" />
              <div className="relative flex items-center gap-3">
                <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
                  <span className="absolute inset-0 animate-ping rounded-full bg-primary/25 [animation-duration:1.6s]" />
                  <Loader2 className="relative h-4 w-4 animate-spin" />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <p className="text-xs font-semibold text-foreground">
                    Menghubungkan ke antrean real-time...
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Mengambil status gelombang, Follow-Up, CRM, &amp; Broadcast untuk{" "}
                    {accountName || "akun aktif"}.
                  </p>
                </div>
              </div>
              <div className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-background/70">
                <div className="animate-progress-sheen h-full w-2/5 rounded-full bg-gradient-to-r from-transparent via-primary to-transparent" />
              </div>
            </div>

            {/* Skeleton Counters */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {["Reply AI", "Follow-Up", "CRM", "Broadcast"].map((lbl) => (
                <div
                  key={lbl}
                  className="animate-pulse rounded-xl border border-border/70 bg-secondary/25 p-2.5"
                >
                  <span className="text-[11px] text-muted-foreground">{lbl}</span>
                  <div className="mt-2 h-5 w-10 rounded-md bg-muted/80" />
                </div>
              ))}
            </div>

            {/* Skeleton List Rows */}
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Menyiapkan Daftar Antrean...
              </p>
              {[1, 2, 3].map((row) => (
                <div
                  key={row}
                  style={{ animationDelay: `${row * 100}ms` }}
                  className="flex animate-pulse items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary/20 px-2.5 py-2"
                >
                  <div className="flex items-center gap-2">
                    <div className="h-4 w-5 rounded bg-muted/80" />
                    <div className="space-y-1">
                      <div className="h-3 w-28 rounded bg-muted/80" />
                      <div className="h-2.5 w-20 rounded bg-muted/60" />
                    </div>
                  </div>
                  <div className="h-5 w-16 rounded-md bg-muted/70" />
                </div>
              ))}
            </div>
          </div>
        ) : (
        <div className="animate-subtle-fade space-y-3.5 overflow-y-auto p-4 text-xs">
          {/* Status Banner */}
          <div
            className={cn(
              "rounded-xl border p-3 transition-all duration-500 ease-out",
              isWavePause
                ? "border-amber-500/40 bg-amber-500/10"
                : isExecuting
                  ? "border-emerald-500/40 bg-emerald-500/10"
                  : isCooldownWait
                    ? "border-sky-500/40 bg-sky-500/10"
                    : "border-border bg-secondary/30"
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {isWavePause ? (
                  <PauseCircle className="h-4 w-4 text-amber-500" />
                ) : isExecuting ? (
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-500" />
                ) : isCooldownWait ? (
                  <Timer className="h-4 w-4 animate-pulse text-sky-500" />
                ) : (
                  <Clock className="h-4 w-4 text-muted-foreground" />
                )}
                <span className="font-semibold tabular-nums transition-colors duration-300">
                  {isWavePause
                    ? `Istirahat Gelombang (${formatCountdown(liveWaveRemainingMs)})`
                    : isExecuting
                      ? "Sedang Memproses & Mengirim"
                      : isCooldownWait
                        ? `Jeda Antar Pesan (${formatCountdown(liveWaitRemainingMs)})`
                        : "Idle — Tidak Ada Antrean"}
                </span>
              </div>
              {isWavePause && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={skipping}
                  onClick={() => void handleSkipWavePause()}
                  className="h-7 gap-1 border-amber-500/40 bg-background px-2 text-[11px] transition-all duration-200 hover:bg-amber-500/15"
                >
                  {skipping ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3 text-amber-500" />
                  )}
                  Lanjutkan Sekarang
                </Button>
              )}
            </div>

            {/* Wave Progress */}
            {snapshot && snapshot.wave.cooldownEnabled && snapshot.wave.enabled && (
              <div className="mt-2.5 space-y-1">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    Gelombang Follow-Up &amp; CRM:{" "}
                    <strong className="text-foreground tabular-nums transition-all duration-300">
                      {snapshot.wave.sentInBatch}/{snapshot.wave.batchSize}
                    </strong>{" "}
                    pesan
                  </span>
                  <span>Istirahat {snapshot.wave.pauseMinutes} mnt</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-background/70">
                  <div
                    className="relative h-full overflow-hidden rounded-full bg-primary transition-[width] duration-700 ease-out"
                    style={{ width: `${wavePercent}%` }}
                  >
                    {(isExecuting || isCooldownWait) && wavePercent > 0 && (
                      <div className="animate-progress-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/35 to-transparent" />
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Quick Feature Switches Health */}
            {snapshot && (
              <div className="mt-2.5 flex flex-wrap gap-1.5 pt-1">
                <Badge
                  variant={snapshot.waStatus === "connected" ? "default" : "destructive"}
                  className="px-1.5 py-0 text-[10px]"
                >
                  WA: {snapshot.waStatus === "connected" ? "Terhubung" : snapshot.waStatus}
                </Badge>
                <Badge
                  variant={snapshot.switches.followUpEnabled ? "default" : "secondary"}
                  className="px-1.5 py-0 text-[10px]"
                >
                  Follow-Up: {snapshot.switches.followUpEnabled ? "ON" : "OFF"}
                </Badge>
                <Badge
                  variant={snapshot.switches.crmEnabled ? "default" : "secondary"}
                  className="px-1.5 py-0 text-[10px]"
                >
                  CRM: {snapshot.switches.crmEnabled ? "ON" : "OFF"}
                </Badge>
                <Badge
                  variant={snapshot.switches.botEnabled ? "default" : "secondary"}
                  className="px-1.5 py-0 text-[10px]"
                >
                  AI Akuisisi: {snapshot.switches.botEnabled ? "ON" : "OFF"}
                </Badge>
              </div>
            )}
          </div>

          {/* 4-Channel Live + Full Backlog Counters */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-secondary/20 p-2.5">
              <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Bot className="h-3.5 w-3.5 text-emerald-500" />
                  Reply AI
                </span>
                <span
                  className={cn(
                    "rounded px-1 py-0.2 text-[9px] font-semibold",
                    snapshot?.switches.botEnabled
                      ? "bg-emerald-500/15 text-emerald-500"
                      : "bg-muted text-muted-foreground"
                  )}
                >
                  {snapshot?.switches.botEnabled ? "ON" : "OFF"}
                </span>
              </div>
              <p className="mt-1 text-base font-bold tabular-nums">
                {snapshot?.counts.aiReply ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground">
                CRM AI: {snapshot?.switches.crmAiEnabled ? "ON" : "OFF"}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-secondary/20 p-2.5">
              <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-sky-500" />
                  Follow-Up
                </span>
                <span
                  className={cn(
                    "rounded px-1 py-0.2 text-[9px] font-semibold",
                    !snapshot?.switches.followUpEnabled
                      ? "bg-muted text-muted-foreground"
                      : snapshot?.backlog?.followUp.inWindow === false
                        ? "bg-amber-500/15 text-amber-500"
                        : "bg-emerald-500/15 text-emerald-500"
                  )}
                >
                  {!snapshot?.switches.followUpEnabled
                    ? "OFF"
                    : snapshot?.backlog?.followUp.inWindow === false
                      ? "Luar Jam"
                      : "ON"}
                </span>
              </div>
              <p className="mt-1 text-base font-bold tabular-nums">
                {snapshot?.backlog
                  ? Math.max(snapshot.counts.followUp, snapshot.backlog.followUp.dueTotal)
                  : snapshot?.counts.followUp ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground tabular-nums">
                {snapshot?.counts.followUp
                  ? `${snapshot.counts.followUp} live di antrean`
                  : "total siap kirim"}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-secondary/20 p-2.5">
              <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Repeat className="h-3.5 w-3.5 text-violet-500" />
                  CRM
                </span>
                <span
                  className={cn(
                    "rounded px-1 py-0.2 text-[9px] font-semibold",
                    !snapshot?.switches.crmEnabled
                      ? "bg-muted text-muted-foreground"
                      : snapshot?.backlog?.crm.skipSundayActive ||
                          snapshot?.backlog?.crm.inWindow === false
                        ? "bg-amber-500/15 text-amber-500"
                        : "bg-emerald-500/15 text-emerald-500"
                  )}
                >
                  {!snapshot?.switches.crmEnabled
                    ? "OFF"
                    : snapshot?.backlog?.crm.skipSundayActive
                      ? "Libur"
                      : snapshot?.backlog?.crm.inWindow === false
                        ? "Luar Jam"
                        : "ON"}
                </span>
              </div>
              <p className="mt-1 text-base font-bold tabular-nums">
                {snapshot?.backlog
                  ? Math.max(snapshot.counts.crm, snapshot.backlog.crm.dueTotal)
                  : snapshot?.counts.crm ?? 0}
              </p>
              <p className="text-[10px] text-muted-foreground tabular-nums">
                {snapshot?.counts.crm
                  ? `${snapshot.counts.crm} live di antrean`
                  : "total siap kirim"}
              </p>
            </div>

            <div className="rounded-xl border border-border bg-secondary/20 p-2.5">
              <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
                <span className="flex items-center gap-1">
                  <Megaphone className="h-3.5 w-3.5 text-amber-500" />
                  Broadcast
                </span>
                <span
                  className={cn(
                    "rounded px-1 py-0.2 text-[9px] font-semibold",
                    bc?.status === "running"
                      ? "bg-emerald-500/15 text-emerald-500"
                      : bc?.status === "paused"
                        ? "bg-amber-500/15 text-amber-500"
                        : hasBroadcastActivity
                          ? "bg-sky-500/15 text-sky-500"
                          : "bg-muted text-muted-foreground"
                  )}
                >
                  {bc?.status === "running"
                    ? "ON"
                    : bc?.status === "paused"
                      ? "Jeda"
                      : hasBroadcastActivity
                        ? "Jadwal"
                        : "Idle"}
                </span>
              </div>
              <p className="mt-1 text-sm font-bold tabular-nums">
                {hasBroadcastActivity && bc
                  ? bc.status === "running" || bc.status === "paused"
                    ? `${bc.sent + bc.failed + bc.skipped}/${bc.total}`
                    : `${bc.scheduledCount} jadwal`
                  : "0"}
              </p>
              <p className="text-[10px] text-muted-foreground tabular-nums">
                {hasBroadcastActivity && bc?.pending
                  ? `${bc.pending} sisa/antre`
                  : "tidak aktif"}
              </p>
            </div>
          </div>

          {/* Overall Dynamic Finish Estimate Card */}
          {snapshot?.estimate && (
            <div
              data-testid="queue-overall-estimate"
              className="rounded-xl border border-primary/25 bg-primary/5 p-3 space-y-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Timer className="h-3.5 w-3.5 text-primary" />
                  <span className="font-semibold text-foreground">
                    Estimasi Selesai Keseluruhan
                  </span>
                </div>
                <span className="text-xs font-bold text-emerald-500 tabular-nums">
                  {snapshot.estimate.overall.totalItems > 0
                    ? formatFinishClockRange(
                        snapshot.estimate.overall.finishMinAt,
                        snapshot.estimate.overall.finishMaxAt
                      )
                    : "Selesai / Kosong"}
                </span>
              </div>

              {snapshot.estimate.overall.totalItems > 0 ? (
                <div className="space-y-1 text-[11px]">
                  <div className="flex items-center justify-between text-muted-foreground">
                    <span>
                      Total antrean aktif ({snapshot.estimate.overall.totalItems} item)
                    </span>
                    <span className="font-medium text-foreground tabular-nums">
                      ±
                      {formatDurationRange(
                        snapshot.estimate.overall.durationMinSec,
                        snapshot.estimate.overall.durationMaxSec
                      )}
                    </span>
                  </div>
                  {snapshot.estimate.sendQueue.totalItems > 0 && (
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>
                        • Reply AI, Follow-Up, &amp; CRM ({snapshot.estimate.sendQueue.totalItems})
                      </span>
                      <span className="tabular-nums">
                        {formatFinishClockRange(
                          snapshot.estimate.sendQueue.finishMinAt,
                          snapshot.estimate.sendQueue.finishMaxAt
                        )}
                      </span>
                    </div>
                  )}
                  {snapshot.estimate.broadcast.pendingItems > 0 && (
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>
                        • Broadcast ({snapshot.estimate.broadcast.pendingItems} sisa/jadwal)
                      </span>
                      <span className="tabular-nums">
                        {bc?.status === "paused"
                          ? "Dijeda"
                          : formatFinishClockRange(
                              snapshot.estimate.broadcast.finishMinAt,
                              snapshot.estimate.broadcast.finishMaxAt
                            )}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-muted-foreground">
                  Dihitung dinamis sesuai status ON/OFF fitur &amp; jeda pengiriman aktif di bawah:
                </p>
              )}

              <div className="flex flex-wrap gap-1 border-t border-border/50 pt-2 text-[10px]">
                <span
                  className={cn(
                    "rounded-md border px-1.5 py-0.5 font-medium",
                    snapshot.estimate.config.cooldownEnabled
                      ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-500"
                      : "border-amber-500/30 bg-amber-500/10 text-amber-500"
                  )}
                >
                  Jeda Global: {snapshot.estimate.config.cooldownEnabled ? `${snapshot.estimate.config.baseCooldownSec}d` : "OFF"}
                </span>
                {snapshot.estimate.config.cooldownEnabled && (
                  <>
                    <span className="rounded-md border border-border bg-background/70 px-1.5 py-0.5 text-muted-foreground">
                      FU: {snapshot.switches.followUpEnabled ? `${snapshot.estimate.config.followUpCooldownSec}d` : "OFF"}
                    </span>
                    <span className="rounded-md border border-border bg-background/70 px-1.5 py-0.5 text-muted-foreground">
                      CRM: {snapshot.switches.crmEnabled ? `${snapshot.estimate.config.crmCooldownSec}d` : "OFF"}
                    </span>
                    <span className="rounded-md border border-border bg-background/70 px-1.5 py-0.5 text-muted-foreground">
                      Gelombang:{" "}
                      {snapshot.estimate.config.waveEnabled
                        ? `${snapshot.estimate.config.batchSize} psn / ${snapshot.estimate.config.pauseMinutes}m`
                        : "OFF"}
                    </span>
                  </>
                )}
                {hasBroadcastActivity && bc?.delayMinSec !== undefined && (
                  <span className="rounded-md border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 text-amber-500">
                    BC: {bc.delayMinSec}–{bc.delayMaxSec ?? bc.delayMinSec}d
                    {bc.batchSize && bc.batchPauseSec ? ` • +${bc.batchPauseSec}d/${bc.batchSize}` : ""}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Optional Broadcast Running/Scheduled Summary */}
          {hasBroadcastActivity && bc && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <Megaphone className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                  <span className="truncate font-semibold">
                    {bc.title || "Broadcast"}
                  </span>
                </div>
                <Badge variant="outline" className="shrink-0 text-[10px]">
                  {bc.status === "running"
                    ? `Berjalan (${bc.sent}/${bc.total})`
                    : bc.status === "paused"
                      ? `Dijeda (${bc.sent}/${bc.total})`
                      : `${bc.scheduledCount} Terjadwal`}
                </Badge>
              </div>
              {bc.total > 0 && (bc.status === "running" || bc.status === "paused") && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-background/70">
                  <div
                    className="h-full rounded-full bg-amber-500 transition-[width] duration-300"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(((bc.sent + bc.failed + bc.skipped) / bc.total) * 100)
                      )}%`,
                    }}
                  />
                </div>
              )}
            </div>
          )}

          {/* Currently Processing Item */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              Sedang Diproses
            </p>
            {snapshot?.active ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/5 px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-emerald-500" />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{snapshot.active.label}</p>
                    <p className="truncate text-[10px] text-muted-foreground">
                      {snapshot.active.detail || "Mengirim"}
                      {snapshot.active.phone ? ` • +${snapshot.active.phone}` : ""}
                    </p>
                  </div>
                </div>
                <span
                  className={cn(
                    "shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                    priorityBadge(snapshot.active.priority).className
                  )}
                >
                  {priorityBadge(snapshot.active.priority).label}
                </span>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border px-3 py-2.5 text-center text-[11px] text-muted-foreground">
                Tidak ada pesan yang sedang diproses detik ini.
              </div>
            )}
          </div>

          {/* Next Pending Queue (synced with wave batch size, min 15) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                Antrean Berikutnya ({snapshot?.counts.totalPending ?? 0})
              </p>
              {snapshot && snapshot.counts.totalPending > snapshot.upcoming.length && (
                <span className="text-[10px] text-muted-foreground">
                  Menampilkan {snapshot.upcoming.length} teratas
                </span>
              )}
            </div>
            {snapshot && snapshot.upcoming.length > 0 ? (
              <div className="max-h-48 space-y-1.5 overflow-y-auto pr-1">
                {snapshot.upcoming.map((item, idx) => {
                  const badge = priorityBadge(item.priority);
                  return (
                    <div
                      key={`${item.priority}-${item.phone ?? idx}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-secondary/20 px-2.5 py-1.5 transition-all duration-300 hover:border-primary/35 hover:bg-secondary/35"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="w-4 shrink-0 text-[10px] font-mono text-muted-foreground">
                          #{idx + 1}
                        </span>
                        <div className="min-w-0">
                          <p className="truncate font-medium">{item.label}</p>
                          <p className="truncate text-[10px] text-muted-foreground">
                            {item.detail || badge.label}
                            {item.phone ? ` • +${item.phone}` : ""}
                          </p>
                        </div>
                      </div>
                      <span
                        className={cn(
                          "shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                          badge.className
                        )}
                      >
                        {badge.label}
                      </span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-border px-3 py-2.5 text-center text-[11px] text-muted-foreground">
                Antrean pengiriman Reply AI, Follow-Up, dan CRM sedang kosong.
              </div>
            )}
          </div>
        </div>
        )}
      </div>
    </div>,
    document.body
  );
}
