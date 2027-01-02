import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  GitBranch,
  History,
  Lightbulb,
  Loader2,
  RefreshCw,
  Rocket,
  Sparkles,
  Wifi,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "@/services/api";

export interface SystemUpdateLaunchPayload {
  fromCommit?: string;
  targetCommit?: string;
  pendingCommits?: string[];
  startedAt?: number;
  initialProgress?: Awaited<ReturnType<typeof api.getSystemUpdateStatus>>["activeUpdate"];
}

type SystemUpdateProgress = NonNullable<
  Awaited<ReturnType<typeof api.getSystemUpdateStatus>>["activeUpdate"]
>;
type UpdatePhase = "running" | "verifying" | "done" | "timeout";

export const UPDATE_SESSION_KEY = "minai_update_active_session";
export const JUST_UPDATED_SESSION_KEY = "minai_just_updated_commit";

export function saveUpdateSession(
  data: {
    startedAt: number;
    fromCommit?: string;
    targetCommit?: string;
    pendingCommits?: string[];
  } | null
) {
  try {
    if (!data) sessionStorage.removeItem(UPDATE_SESSION_KEY);
    else sessionStorage.setItem(UPDATE_SESSION_KEY, JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

export function loadUpdateSession(): {
  startedAt: number;
  fromCommit?: string;
  targetCommit?: string;
  pendingCommits?: string[];
} | null {
  try {
    const raw = sessionStorage.getItem(UPDATE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      startedAt?: number;
      fromCommit?: string;
      targetCommit?: string;
      pendingCommits?: string[];
    };
    if (!parsed.startedAt || Date.now() - parsed.startedAt > 15 * 60_000) {
      sessionStorage.removeItem(UPDATE_SESSION_KEY);
      return null;
    }
    return {
      startedAt: parsed.startedAt,
      fromCommit: parsed.fromCommit,
      targetCommit: parsed.targetCommit,
      pendingCommits: Array.isArray(parsed.pendingCommits) ? parsed.pendingCommits : undefined,
    };
  } catch {
    return null;
  }
}

const MINAI_WAITING_TIPS: Array<{ title: string; body: string }> = [
  {
    title: "Variabel {cs} & {nama} Otomatis",
    body: "Semua template AI, Follow-Up, CRM, hingga Broadcast mendukung {cs} sesuai nama CS akun aktif dan {nama} adaptif sesuai aturan kontak WA.",
  },
  {
    title: "Katalog Khusus CRM Multi-Aturan",
    body: "Di tab CRM → Katalog, kamu bisa mengatur katalog berbeda berdasarkan Layer minimal/maksimal, pelanggan Tanpa Label, hingga jadwal jam tertentu.",
  },
  {
    title: "Promo Broadcast Berbatas Waktu",
    body: "Saat membuat Broadcast, pilih profil Promo Broadcast beserta durasi per customer (mis. 24 jam). Lewat batas waktu, AI otomatis kembali ke harga normal.",
  },
  {
    title: "Monitor Antrean Real-Time",
    body: "Pantau sisa pesan Follow-Up, CRM, Reply AI, serta istirahat gelombang langsung dari tombol pulsa hijau di TopBar — tanpa membebani halaman utama.",
  },
  {
    title: "Mode Teks Mentah & Salin Cepat",
    body: "Ingin menyamakan template Follow-Up atau CRM antar nomor WA? Buka Mode Teks Mentah lalu gunakan tombol Salin Teks agar 100% presisi.",
  },
  {
    title: "Backup & Proteksi Media Aman",
    body: "Hapus massal media di Manajemen Storage VPS tidak pernah menghapus foto produk, lampiran Follow-Up, maupun media Katalog Promo/CRM.",
  },
];

interface SystemUpdateScreenProps {
  launchPayload: SystemUpdateLaunchPayload;
  onFinishAndRedirectOverview: (verifiedCommit: string) => void;
  onDismissTimeout: () => void;
}

export function SystemUpdateScreen({
  launchPayload,
  onFinishAndRedirectOverview,
  onDismissTimeout,
}: SystemUpdateScreenProps) {
  const [phase, setPhase] = useState<UpdatePhase>("running");
  const [serverProgress, setServerProgress] = useState<SystemUpdateProgress | null>(
    () =>
      launchPayload.initialProgress ?? {
        id: `upd-${launchPayload.startedAt || Date.now()}`,
        active: true,
        trigger: "manual",
        phase: "stopping",
        step: 1,
        progress: 6,
        label: "Menyiapkan pembaruan aman di server...",
        detail: "Menghentikan antrean sementara & menyimpan status...",
        fromCommit: launchPayload.fromCommit,
        targetCommit: launchPayload.targetCommit,
        startedAt: launchPayload.startedAt || Date.now(),
        updatedAt: Date.now(),
      }
  );
  const [connectionLostGap, setConnectionLostGap] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(() =>
    Math.max(
      0,
      Math.floor((Date.now() - (launchPayload.startedAt || Date.now())) / 1000)
    )
  );
  const [verifiedCommit, setVerifiedCommit] = useState(
    launchPayload.targetCommit || launchPayload.fromCommit || ""
  );
  const [infoTab, setInfoTab] = useState<"tips" | "commits">(
    (launchPayload.pendingCommits?.length ?? 0) > 0 ? "commits" : "tips"
  );
  const [tipIndex, setTipIndex] = useState(0);

  const sawOfflineRef = useRef(false);
  const confirmedActiveRef = useRef(Boolean(launchPayload.initialProgress?.active && launchPayload.initialProgress.progress > 5));
  const sessionStartMsRef = useRef(launchPayload.startedAt || Date.now());
  const startedAtRef = useRef(launchPayload.startedAt || Date.now());

  // Rotate helpful tips softly every 6.5s when viewing tips
  useEffect(() => {
    const id = window.setInterval(() => {
      setTipIndex((i) => (i + 1) % MINAI_WAITING_TIPS.length);
    }, 6500);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (phase !== "running") return;

    const tickTimer = window.setInterval(() => {
      if (startedAtRef.current > 0) {
        setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAtRef.current) / 1000)));
      }
    }, 1000);

    let cancelled = false;
    const isRealServerHealthy = async () => {
      const hRes = await fetch("/api/health", { cache: "no-store" }).catch(() => null);
      if (!hRes || !hRes.ok) return false;
      const hJson = (await hRes.json().catch(() => null)) as { ok?: boolean; updating?: boolean } | null;
      return Boolean(hJson && hJson.ok === true && !hJson.updating);
    };

    const pollProgress = async () => {
      if (cancelled) return;
      const ctrl = new AbortController();
      const timeoutId = window.setTimeout(() => ctrl.abort(), 1600);
      try {
        const res = await fetch("/api/system/update-progress", {
          cache: "no-store",
          signal: ctrl.signal,
        });
        window.clearTimeout(timeoutId);
        if (cancelled) return;

        if (res.ok) {
          const prog = (await res.json()) as SystemUpdateProgress;
          if (prog && prog.phase && prog.phase !== "idle") {
            const finishTs = prog.finishedAt ?? prog.updatedAt ?? 0;
            const isStaleCompletedFromBeforeClick =
              prog.active === false &&
              prog.phase === "done" &&
              !confirmedActiveRef.current &&
              !sawOfflineRef.current &&
              finishTs < sessionStartMsRef.current - 2000;

            if (isStaleCompletedFromBeforeClick) {
              // Ignore leftover completed update-progress.json while current restart is initializing
              return;
            }

            if (prog.active === true) {
              confirmedActiveRef.current = true;
            }

            setConnectionLostGap(false);
            setServerProgress(prog);
            if (prog.startedAt && prog.startedAt > 0) {
              startedAtRef.current = prog.startedAt;
              setElapsedSec(Math.max(0, Math.floor((Date.now() - prog.startedAt) / 1000)));
              saveUpdateSession({
                startedAt: prog.startedAt,
                fromCommit: prog.fromCommit || launchPayload.fromCommit,
                targetCommit: prog.targetCommit || launchPayload.targetCommit,
                pendingCommits: launchPayload.pendingCommits,
              });
            }
            if (prog.targetCommit) {
              setVerifiedCommit(prog.targetCommit);
            }
            const completedAfterLaunch =
              prog.phase === "done" && finishTs >= sessionStartMsRef.current;
            if (
              (prog.phase === "done" || prog.active === false) &&
              (confirmedActiveRef.current || sawOfflineRef.current || completedAfterLaunch)
            ) {
              const healthy = await isRealServerHealthy();
              if (!cancelled && healthy) {
                setPhase("verifying");
                return;
              }
            }
          } else if (sawOfflineRef.current) {
            const healthy = await isRealServerHealthy();
            if (!cancelled && healthy) {
              setPhase("verifying");
              return;
            }
          }
        } else {
          sawOfflineRef.current = true;
          setConnectionLostGap(true);
        }
      } catch {
        window.clearTimeout(timeoutId);
        if (cancelled) return;
        sawOfflineRef.current = true;
        setConnectionLostGap(true);
      }

      if (!cancelled && startedAtRef.current > 0 && Date.now() - startedAtRef.current > 300_000) {
        setPhase("timeout");
      }
    };

    void pollProgress();
    const pollTimer = window.setInterval(() => {
      void pollProgress();
    }, 1200);

    return () => {
      cancelled = true;
      window.clearInterval(tickTimer);
      window.clearInterval(pollTimer);
    };
  }, [phase, launchPayload.fromCommit, launchPayload.targetCommit, launchPayload.pendingCommits]);

  useEffect(() => {
    if (phase !== "verifying") return;
    let cancelled = false;
    let nextCommit = verifiedCommit;
    const fallbackTimer = window.setTimeout(() => {
      if (!cancelled) {
        saveUpdateSession(null);
        setPhase("done");
      }
    }, 10_000);

    void api
      .getSystemUpdateStatus(true)
      .then((latest) => {
        if (!cancelled && latest?.currentCommit) {
          nextCommit = latest.currentCommit;
          setVerifiedCommit(latest.currentCommit);
        }
      })
      .catch(() => {
        // Proceed cleanly even if remote git refresh had transient delay
      })
      .finally(() => {
        window.clearTimeout(fallbackTimer);
        if (!cancelled) {
          saveUpdateSession(null);
          setVerifiedCommit(nextCommit);
          setPhase("done");
        }
      });

    return () => {
      cancelled = true;
      window.clearTimeout(fallbackTimer);
    };
  }, [phase, verifiedCommit]);

  useEffect(() => {
    if (phase !== "done") return;
    const redirectTimer = window.setTimeout(() => {
      onFinishAndRedirectOverview(verifiedCommit);
    }, 1500);
    return () => window.clearTimeout(redirectTimer);
  }, [phase, verifiedCommit, onFinishAndRedirectOverview]);

  const currentStep =
    phase === "done" || phase === "verifying"
      ? 4
      : Math.max(1, Math.min(4, serverProgress?.step ?? 1));
  const progressPct =
    phase === "done"
      ? 100
      : phase === "verifying"
        ? 98
        : Math.max(5, Math.min(99, serverProgress?.progress ?? 6));

  const stageLabel =
    phase === "done"
      ? "Pembaruan selesai & siap digunakan!"
      : phase === "verifying"
        ? "Memverifikasi versi terbaru & menyinkronkan aplikasi..."
        : phase === "timeout"
          ? "Menunggu respons server melewati 5 menit..."
          : connectionLostGap && (!serverProgress || serverProgress.progress <= 25)
            ? "Server sedang membangun ulang aplikasi & restart aman..."
            : serverProgress?.label || "Memproses pembaruan sistem...";

  const commitFrom = serverProgress?.fromCommit || launchPayload.fromCommit || "";
  const commitTo = serverProgress?.targetCommit || launchPayload.targetCommit || verifiedCommit;
  const activeTip = MINAI_WAITING_TIPS[tipIndex];
  const pendingCommits = launchPayload.pendingCommits ?? [];

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Proses Pembaruan Aplikasi MinAI"
      className="animate-backdrop-fade fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto bg-background/95 p-4 text-foreground backdrop-blur-xl"
    >
      {/* Interactive Ambient Animated Background */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden">
        <div
          className={cn(
            "animate-orb-float absolute -left-24 -top-24 h-80 w-80 rounded-full blur-3xl transition-colors duration-1000 sm:h-[420px] sm:w-[420px]",
            phase === "done"
              ? "bg-emerald-500/20"
              : phase === "timeout"
                ? "bg-amber-500/20"
                : "bg-primary/20"
          )}
        />
        <div
          className={cn(
            "animate-orb-float-reverse absolute -bottom-28 -right-24 h-80 w-80 rounded-full blur-3xl transition-colors duration-1000 sm:h-[440px] sm:w-[440px]",
            phase === "done" ? "bg-teal-500/20" : "bg-sky-500/15"
          )}
        />
        <div
          className="absolute inset-0 opacity-[0.035] dark:opacity-[0.06]"
          style={{
            backgroundImage:
              "radial-gradient(currentColor 1px, transparent 1px)",
            backgroundSize: "24px 24px",
          }}
        />
      </div>

      {/* Main Centered Glassmorphic Card */}
      <div className="animate-dialog-in relative w-full max-w-xl rounded-2xl border border-border/80 bg-card/90 p-5 shadow-2xl backdrop-blur-xl sm:p-6">
        {/* Top Orbital Core + Title */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="relative flex h-12 w-12 shrink-0 items-center justify-center">
              {phase === "running" || phase === "verifying" ? (
                <>
                  <span className="absolute inset-0 animate-ping rounded-2xl bg-primary/20 [animation-duration:2.2s]" />
                  <span className="absolute inset-0 rounded-2xl border border-primary/30 bg-primary/10" />
                  <Rocket className="relative h-5 w-5 animate-pulse text-primary" />
                </>
              ) : phase === "done" ? (
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-emerald-500/40 bg-emerald-500/15 text-emerald-500">
                  <CheckCircle2 className="h-6 w-6" />
                </div>
              ) : (
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-500/40 bg-amber-500/15 text-amber-500">
                  <AlertTriangle className="h-6 w-6" />
                </div>
              )}
            </div>

            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold tracking-tight sm:text-lg">
                  {phase === "done"
                    ? "Pembaruan Berhasil!"
                    : phase === "timeout"
                      ? "Menunggu Server Terlalu Lama"
                      : "Memperbarui Aplikasi MinAI"}
                </h2>
                <Badge
                  variant="outline"
                  className={cn(
                    "gap-1 text-[10px] font-medium transition-colors duration-300",
                    phase === "done"
                      ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                      : connectionLostGap
                        ? "border-sky-500/40 bg-sky-500/10 text-sky-600 dark:text-sky-400"
                        : "border-primary/30 bg-primary/10 text-primary"
                  )}
                >
                  <Wifi className={cn("h-3 w-3", connectionLostGap && "animate-pulse")} />
                  {phase === "done"
                    ? "Terhubung • Versi Terbaru"
                    : connectionLostGap
                      ? "Restart & Reconnecting..."
                      : "Live Server"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {phase === "done"
                  ? `Versi ${verifiedCommit || "terbaru"} sudah aktif. Mengalihkan otomatis ke Ringkasan Dashboard...`
                  : phase === "timeout"
                    ? "Proses melewati 5 menit. Periksa log terminal start-minai.sh / start-minai.bat di server."
                    : `Proses pull, build ulang, & restart berlangsung otomatis di latar (${elapsedSec} detik).`}
              </p>
            </div>
          </div>

          {commitFrom && commitTo && commitFrom !== commitTo && (
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-2.5 py-1 font-mono text-[11px]">
              <GitBranch className="h-3 w-3 text-muted-foreground" />
              <span className="text-muted-foreground">{commitFrom}</span>
              <ArrowRight className="h-3 w-3 text-primary" />
              <span className="font-semibold text-primary">{commitTo}</span>
            </div>
          )}
        </div>

        {/* Live Progress Bar with Animated Sheen */}
        <div className="mt-5 space-y-2">
          <div className="flex items-center justify-between gap-2 text-xs font-medium">
            <span className="truncate text-foreground">{stageLabel}</span>
            <span className="shrink-0 font-mono text-sm font-bold tabular-nums text-primary">
              {progressPct}%
            </span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary/80 p-0.5">
            <div
              className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-primary/85 via-primary to-emerald-400 transition-[width] duration-700 ease-out"
              style={{ width: `${progressPct}%` }}
            >
              {phase !== "done" && phase !== "timeout" && (
                <div className="animate-progress-sheen pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-white/40 to-transparent" />
              )}
            </div>
          </div>
          {serverProgress?.detail && phase !== "timeout" && (
            <p className="truncate text-[11px] text-muted-foreground">
              {connectionLostGap
                ? "Menunggu aplikasi selesai build dan menyala kembali..."
                : serverProgress.detail}
            </p>
          )}
        </div>

        {/* 4-Stage Pipeline Cards */}
        <div className="mt-4 grid gap-2 sm:grid-cols-2">
          {[
            { idx: 1, label: "1. Jeda Antrean WA Aman" },
            { idx: 2, label: "2. Tarik Update GitHub" },
            { idx: 3, label: "3. Build Ulang Client & Server" },
            { idx: 4, label: "4. Nyalakan & Verifikasi" },
          ].map((step) => {
            const done = phase === "done" || currentStep > step.idx;
            const active =
              phase !== "done" && phase !== "timeout" && currentStep === step.idx;
            return (
              <div
                key={step.idx}
                className={cn(
                  "flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs transition-all duration-300",
                  done
                    ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                    : active
                      ? "border-primary/40 bg-primary/10 text-foreground shadow-sm"
                      : "border-border/60 bg-secondary/20 text-muted-foreground"
                )}
              >
                {done ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-500" />
                ) : active ? (
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                ) : (
                  <Clock className="h-4 w-4 shrink-0 text-muted-foreground/50" />
                )}
                <span className="truncate font-medium">{step.label}</span>
              </div>
            );
          })}
        </div>

        {/* Interactive Companion Panel (Changelog & Tips Sambil Menunggu) */}
        <div className="mt-4 rounded-xl border border-border/80 bg-secondary/25 p-3.5">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-border bg-background/70 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setInfoTab("tips")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                  infoTab === "tips"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <Lightbulb className="h-3 w-3" />
                Tips &amp; Fitur
              </button>
              <button
                type="button"
                onClick={() => setInfoTab("commits")}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition-colors",
                  infoTab === "commits"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <History className="h-3 w-3" />
                Update Dipasang ({pendingCommits.length})
              </button>
            </div>

            {infoTab === "tips" && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setTipIndex(
                      (i) => (i - 1 + MINAI_WAITING_TIPS.length) % MINAI_WAITING_TIPS.length
                    )
                  }
                  aria-label="Tip sebelumnya"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-background/70 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[34px] text-center font-mono text-[10px] text-muted-foreground">
                  {tipIndex + 1}/{MINAI_WAITING_TIPS.length}
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setTipIndex((i) => (i + 1) % MINAI_WAITING_TIPS.length)
                  }
                  aria-label="Tip berikutnya"
                  className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-background/70 text-muted-foreground transition-colors hover:text-foreground"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>

          {infoTab === "tips" ? (
            <div key={tipIndex} className="animate-subtle-fade space-y-1 text-xs">
              <p className="flex items-center gap-1.5 font-semibold text-foreground">
                <Sparkles className="h-3.5 w-3.5 text-primary" />
                {activeTip.title}
              </p>
              <p className="leading-relaxed text-muted-foreground">{activeTip.body}</p>
            </div>
          ) : pendingCommits.length > 0 ? (
            <div className="max-h-28 space-y-1 overflow-y-auto pr-1 text-[11px]">
              {pendingCommits.map((line, i) => (
                <p key={i} className="truncate font-mono text-muted-foreground">
                  • {line}
                </p>
              ))}
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Menarik &amp; mengompilasi pembaruan terbaru dari repository GitHub.
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            {phase === "done"
              ? "Otomatis menuju Dashboard Ringkasan..."
              : "Sesi WhatsApp & database pelanggan tetap aman selama update."}
          </span>
          <div className="flex items-center gap-2">
            {phase === "done" && (
              <Button
                type="button"
                size="sm"
                onClick={() => onFinishAndRedirectOverview(verifiedCommit)}
                className="gap-1.5"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Buka Dashboard Sekarang
              </Button>
            )}
            {phase === "timeout" && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    saveUpdateSession(null);
                    onDismissTimeout();
                  }}
                >
                  Tutup
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    startedAtRef.current = Date.now();
                    setElapsedSec(0);
                    setPhase("running");
                  }}
                >
                  Cek Ulang
                </Button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
