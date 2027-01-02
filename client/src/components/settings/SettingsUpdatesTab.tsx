import { useEffect, useState } from "react";
import {
  Clock,
  Download,
  GitBranch,
  History,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import {
  saveUpdateSession,
  type SystemUpdateLaunchPayload,
} from "@/components/SystemUpdateScreen";
import { api } from "@/services/api";

type SystemUpdateStatus = Awaited<ReturnType<typeof api.getSystemUpdateStatus>>;

function formatIsoWib(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function SettingsUpdatesTab() {
  const { toast } = useToast();
  const [status, setStatus] = useState<SystemUpdateStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [applying, setApplying] = useState(false);

  const launchDedicatedUpdateScreen = (payload: SystemUpdateLaunchPayload) => {
    window.dispatchEvent(new CustomEvent("minai:start-system-update", { detail: payload }));
  };

  const loadStatus = async (showToast = false) => {
    if (showToast) setChecking(true);
    try {
      const data = await api.getSystemUpdateStatus(showToast);
      setStatus(data);

      // Hand off to App-level SystemUpdateScreen only when an update is actively running right now
      if (!showToast && data.activeUpdate) {
        const activeUpd = data.activeUpdate;
        if (activeUpd.active) {
          saveUpdateSession({
            startedAt: activeUpd.startedAt || Date.now(),
            fromCommit: activeUpd.fromCommit,
            targetCommit: activeUpd.targetCommit,
            pendingCommits: data.commits,
          });
          setApplying(true);
          launchDedicatedUpdateScreen({
            fromCommit: activeUpd.fromCommit,
            targetCommit: activeUpd.targetCommit,
            pendingCommits: data.commits,
            startedAt: activeUpd.startedAt || Date.now(),
            initialProgress: activeUpd,
          });
        } else {
          saveUpdateSession(null);
        }
      }

      if (showToast) {
        toast({
          type: data.behindCount > 0 ? "info" : "success",
          title:
            data.behindCount > 0
              ? `${data.behindCount} pembaruan baru tersedia`
              : "Aplikasi sudah versi terbaru",
        });
      }
    } catch (err) {
      if (showToast) {
        toast({
          type: "error",
          title: "Gagal mengecek pembaruan GitHub",
          description: err instanceof Error ? err.message : undefined,
        });
      }
    } finally {
      setLoading(false);
      setChecking(false);
    }
  };

  useEffect(() => {
    void loadStatus(false);
  }, []);

  const handleToggleAutoUpdate = async (next: boolean) => {
    setStatus((prev) => (prev ? { ...prev, autoUpdateEnabled: next } : prev));
    try {
      await api.updateSettings({ auto_update_enabled: String(next) });
      toast({
        type: "success",
        title: next ? "Auto-Update diaktifkan" : "Auto-Update dinonaktifkan",
      });
    } catch (err) {
      setStatus((prev) => (prev ? { ...prev, autoUpdateEnabled: !next } : prev));
      toast({
        type: "error",
        title: "Gagal mengubah Auto-Update",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleChangeInterval = async (val: string) => {
    const mins = Math.max(1, Number(val) || 5);
    const prevMins = status?.intervalMinutes ?? 5;
    setStatus((prev) => (prev ? { ...prev, intervalMinutes: mins } : prev));
    try {
      await api.updateSettings({ auto_update_interval_minutes: String(mins) });
      toast({
        type: "success",
        title: `Interval cek update diubah ke ${mins} menit`,
      });
    } catch (err) {
      setStatus((prev) => (prev ? { ...prev, intervalMinutes: prevMins } : prev));
      toast({
        type: "error",
        title: "Gagal mengubah interval update",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleApplyUpdate = async () => {
    setApplying(true);
    const nextCommit = status?.remoteCommit || "";
    const fromCommit = status?.currentCommit || "";
    const pendingCommits = status?.commits ?? [];
    try {
      const res = await api.applySystemUpdate();
      if (!res.updated) {
        toast({
          type: "info",
          title: res.message || "Aplikasi sudah versi terbaru.",
        });
        setApplying(false);
        void loadStatus(false);
        return;
      }
      const startedAt = res.startedAt || Date.now();
      const updateId = res.updateId || `upd-${startedAt}`;
      saveUpdateSession({
        startedAt,
        fromCommit,
        targetCommit: nextCommit,
        pendingCommits,
      });
      launchDedicatedUpdateScreen({
        fromCommit,
        targetCommit: nextCommit,
        pendingCommits,
        startedAt,
        initialProgress: {
          id: updateId,
          active: true,
          trigger: "manual",
          phase: "stopping",
          step: 1,
          progress: 5,
          label: "Memulai proses pembaruan di server...",
          detail: "Menjadwalkan penghentian aman antrean WA...",
          fromCommit,
          targetCommit: nextCommit,
          startedAt,
          updatedAt: startedAt,
        },
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memulai update",
        description: err instanceof Error ? err.message : undefined,
      });
      saveUpdateSession(null);
      setApplying(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="flex items-center gap-2 py-8 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" />
        Memeriksa status versi &amp; catatan pembaruan...
      </div>
    );
  }

  return (
    <div className="grid max-w-6xl gap-6 lg:grid-cols-12">
      {/* Left: Status, Pengaturan Auto-Update, & Log Update */}
      <div className="space-y-6 lg:col-span-5">
        <Card>
          <CardHeader className="flex flex-row items-start gap-2.5">
            <GitBranch className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div className="flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle>Status &amp; Pengaturan Update</CardTitle>
                <Badge variant={status?.behindCount ? "default" : "secondary"}>
                  {status?.behindCount ? `${status.behindCount} Update Baru` : "Terbaru"}
                </Badge>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Cek &amp; terapkan pembaruan dari GitHub secara aman saat antrean pengiriman sedang idle.
              </p>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5 rounded-md border border-border bg-secondary/20 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Commit Terpasang:</span>
                <span className="font-mono font-semibold">{status?.currentCommit || "-"}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Status GitHub:</span>
                <span
                  className={
                    status?.error
                      ? "font-semibold text-destructive"
                      : (status?.behindCount ?? 0) > 0
                        ? "font-semibold text-amber-600 dark:text-amber-400"
                        : "font-semibold text-emerald-600 dark:text-emerald-400"
                  }
                >
                  {status?.error
                    ? "Gagal cek"
                    : (status?.behindCount ?? 0) > 0
                      ? `${status?.behindCount} commit baru (${status?.remoteCommit})`
                      : "Sudah versi terbaru"}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Mode Supervisor:</span>
                <span className="font-medium">
                  {status?.supervised ? "Aktif (Supervisor)" : "Tidak aktif (Manual)"}
                </span>
              </div>
              {status?.checkedAt && (
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Dicek Terakhir:</span>
                  <span>{formatIsoWib(status.checkedAt)}</span>
                </div>
              )}
              {!status?.supervised && (
                <p className="pt-1 text-[11px] text-amber-600 dark:text-amber-400">
                  Jalankan server lewat <code>start-minai.sh</code> / <code>start-minai.bat</code> agar auto-pull, auto-build, &amp; auto-restart aktif.
                </p>
              )}
              {status?.commits && status.commits.length > 0 && (
                <div className="mt-2 space-y-1 border-t border-border/60 pt-2 font-mono text-[10px] text-muted-foreground">
                  <p className="font-sans text-[11px] font-medium text-foreground">
                    Commit baru menunggu:
                  </p>
                  {status.commits.map((c, idx) => (
                    <p key={idx} className="truncate">
                      • {c}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-3 rounded-md border border-border bg-secondary/10 p-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-medium">Auto-Update Otomatis</p>
                  <p className="text-[11px] text-muted-foreground">
                    Otomatis tarik update &amp; restart aman saat ada commit baru.
                  </p>
                </div>
                <Switch
                  checked={status?.autoUpdateEnabled ?? true}
                  onCheckedChange={(v) => void handleToggleAutoUpdate(v)}
                />
              </div>

              <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                <span className="text-xs font-medium">Interval Cek GitHub</span>
                <div className="w-full sm:w-40">
                  <CustomSelect
                    value={String(status?.intervalMinutes ?? 5)}
                    onChange={(val) => void handleChangeInterval(val)}
                    options={[
                      { value: "1", label: "Setiap 1 menit" },
                      { value: "5", label: "Setiap 5 menit" },
                      { value: "15", label: "Setiap 15 menit" },
                      { value: "30", label: "Setiap 30 menit" },
                      { value: "60", label: "Setiap 1 jam" },
                    ]}
                  />
                </div>
              </div>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                type="button"
                variant="outline"
                disabled={checking || applying}
                onClick={() => void loadStatus(true)}
              >
                {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
                Cek Update
              </Button>
              <Button
                type="button"
                disabled={
                  applying ||
                  checking ||
                  !status?.supervised ||
                  (status?.behindCount ?? 0) <= 0
                }
                onClick={() => void handleApplyUpdate()}
              >
                {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {applying ? "Memperbarui..." : "Update & Restart"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-start gap-2.5">
            <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div>
              <CardTitle>Log Aktivitas Update</CardTitle>
              <p className="text-xs text-muted-foreground">
                Riwayat proses update otomatis &amp; manual yang dijalankan server.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            {!status?.updateLogs?.length ? (
              <p className="rounded-md border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                Belum ada riwayat restart update otomatis tercatat.
              </p>
            ) : (
              <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                {status.updateLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-md border border-border bg-secondary/20 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <Badge variant="outline" className="text-[10px]">
                        {log.actor === "admin" ? "Admin Manual" : "Sistem Otomatis"}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        {formatIsoWib(log.ts)}
                      </span>
                    </div>
                    <p className="mt-1 font-medium text-foreground">{log.summary}</p>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Right: Riwayat & Catatan Commit GitHub */}
      <div className="space-y-6 lg:col-span-7">
        <Card>
          <CardHeader className="flex flex-row items-start gap-2.5">
            <History className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
            <div>
              <CardTitle>Catatan Update (Commit GitHub)</CardTitle>
              <p className="text-xs text-muted-foreground">
                30 commit terakhir beserta catatan pembaruan yang terpasang di server ini.
              </p>
            </div>
          </CardHeader>
          <CardContent>
            {!status?.recentCommits?.length ? (
              <p className="text-xs text-muted-foreground">Riwayat git tidak tersedia.</p>
            ) : (
              <div className="max-h-[620px] space-y-2 overflow-y-auto pr-1">
                {status.recentCommits.map((c) => (
                  <div
                    key={c.hash}
                    className="rounded-lg border border-border/80 bg-secondary/15 px-3 py-2.5 text-xs"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-2">
                        <span className="mt-0.5 shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[11px] font-semibold">
                          {c.hash}
                        </span>
                        <span className="font-medium text-foreground">{c.message}</span>
                      </div>
                      <span className="shrink-0 text-[11px] text-muted-foreground">{c.date}</span>
                    </div>
                    {c.notes && (
                      <p className="mt-1.5 whitespace-pre-line border-t border-border/50 pt-1.5 text-[11px] leading-relaxed text-muted-foreground">
                        {c.notes}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
