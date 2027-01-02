import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Database,
  FileText,
  HardDrive,
  Image as ImageIcon,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { NumericInput } from "@/components/ui/numeric-input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api, type StorageCleanupResult, type StorageMediaCategory, type StorageOverview } from "@/services/api";
import { buildStorageSegments, formatStorageBytes } from "@/utils/storageSegments";

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const TYPE_LABELS: Record<StorageMediaCategory, string> = {
  image: "Foto",
  video: "Video",
  audio: "Audio",
  document: "Dokumen",
  other: "Lainnya",
};

export function SettingsStoragePanel({
  onStorageChanged,
}: {
  onStorageChanged?: () => void;
}) {
  const { toast } = useToast();
  const [overview, setOverview] = useState<StorageOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Cleaner controls
  const [cleanMode, setCleanMode] = useState<"older_than_days" | "orphans_only" | "all_chat_media">("older_than_days");
  const [cleanDays, setCleanDays] = useState<number>(30);
  const [cleanType, setCleanType] = useState<"all" | StorageMediaCategory>("all");
  const [preview, setPreview] = useState<StorageCleanupResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [confirmDeleteMedia, setConfirmDeleteMedia] = useState(false);

  // Auto-cleanup config state
  const [autoCleanupEnabled, setAutoCleanupEnabled] = useState(false);
  const [mediaRetentionDays, setMediaRetentionDays] = useState(30);
  const [logsRetentionDays, setLogsRetentionDays] = useState(14);
  const [emergencyThresholdPercent, setEmergencyThresholdPercent] = useState(85);
  const [maxIncomingMediaMb, setMaxIncomingMediaMb] = useState(0);
  const [showLargest, setShowLargest] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getStorageOverview();
      setOverview(data);
      setAutoCleanupEnabled(data.config.autoCleanupEnabled);
      setMediaRetentionDays(data.config.mediaRetentionDays);
      setLogsRetentionDays(data.config.logsRetentionDays);
      setEmergencyThresholdPercent(data.config.emergencyThresholdPercent);
      setMaxIncomingMediaMb(data.config.maxIncomingMediaMb);
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memuat info storage",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setLoading(false);
    }
  }, [toast]);

  const runPreview = useCallback(async () => {
    setPreviewLoading(true);
    try {
      const res = await api.cleanupStorageMedia({
        mode: cleanMode,
        days: cleanDays,
        types: cleanType === "all" ? undefined : [cleanType],
        dryRun: true,
      });
      setPreview(res);
    } catch {
      setPreview(null);
    } finally {
      setPreviewLoading(false);
    }
  }, [cleanMode, cleanDays, cleanType]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    setConfirmDeleteMedia(false);
    void runPreview();
  }, [runPreview]);

  const handleAfterMutation = async () => {
    await loadOverview();
    await runPreview();
    onStorageChanged?.();
  };

  const handleCleanupMedia = async () => {
    setBusyAction("media");
    try {
      const res = await api.cleanupStorageMedia({
        mode: cleanMode,
        days: cleanDays,
        types: cleanType === "all" ? undefined : [cleanType],
        dryRun: false,
      });
      toast({
        type: "success",
        title: "Media chat dibersihkan",
        description: `${res.deletedCount} file dihapus, membebaskan ${formatSize(res.freedBytes)}.`,
      });
      setConfirmDeleteMedia(false);
      await handleAfterMutation();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal membersihkan media",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteSingleFile = async (fileName: string) => {
    setBusyAction(`file:${fileName}`);
    try {
      const res = await api.cleanupStorageMedia({
        mode: "specific_files",
        fileNames: [fileName],
        dryRun: false,
      });
      toast({
        type: "success",
        title: "File dihapus",
        description: `${fileName} (${formatSize(res.freedBytes)}) dihapus.`,
      });
      await handleAfterMutation();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus file",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleOptimizeDb = async () => {
    setBusyAction("db");
    try {
      const res = await api.optimizeStorageDb();
      toast({
        type: "success",
        title: "Database dioptimasi",
        description:
          res.savedBytes > 0
            ? `Berhasil menghemat ${formatSize(res.savedBytes)} (${formatSize(res.beforeBytes)} → ${formatSize(res.afterBytes)}).`
            : `Database sudah optimal (${formatSize(res.afterBytes)}).`,
      });
      await handleAfterMutation();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal optimasi database",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanupLogs = async () => {
    setBusyAction("logs");
    try {
      const res = await api.cleanupStorageLogs({ olderThanDays: logsRetentionDays, dryRun: false });
      toast({
        type: "success",
        title: "Log aktivitas lama dibersihkan",
        description:
          res.deletedCount > 0
            ? `${res.deletedCount} file log dihapus (${formatSize(res.freedBytes)}).`
            : `Tidak ada log lebih tua dari ${logsRetentionDays} hari.`,
      });
      await handleAfterMutation();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal membersihkan log",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCleanupTemp = async () => {
    setBusyAction("temp");
    try {
      const res = await api.cleanupStorageTemp({ dryRun: false });
      toast({
        type: "success",
        title: "File sementara dibersihkan",
        description:
          res.deletedCount > 0
            ? `${res.deletedCount} item temp dihapus (${formatSize(res.freedBytes)}).`
            : "Tidak ada file sementara yang tertinggal.",
      });
      await handleAfterMutation();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal membersihkan temp",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSaveConfig = async () => {
    setBusyAction("config");
    try {
      const res = await api.updateStorageConfig({
        autoCleanupEnabled,
        mediaRetentionDays,
        logsRetentionDays,
        emergencyThresholdPercent,
        maxIncomingMediaMb,
      });
      setOverview(res.overview);
      toast({
        type: "success",
        title: "Pengaturan storage disimpan",
        description: autoCleanupEnabled
          ? `Auto-cleanup aktif: media > ${mediaRetentionDays}h, log > ${logsRetentionDays}h, darurat >= ${emergencyThresholdPercent}%.`
          : "Auto-cleanup terjadwal dimatikan.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan",
        description: err instanceof Error ? err.message : "Error",
      });
    } finally {
      setBusyAction(null);
    }
  };

  const diskStatusBadge =
    overview?.disk.status === "critical" ? (
      <Badge variant="destructive" className="text-[11px]">
        Kritis (&ge; 85%)
      </Badge>
    ) : overview?.disk.status === "warning" ? (
      <Badge variant="secondary" className="bg-amber-500/15 text-amber-400 text-[11px]">
        Perlu Perhatian (&ge; 70%)
      </Badge>
    ) : (
      <Badge variant="secondary" className="bg-emerald-500/15 text-emerald-400 text-[11px]">
        Aman
      </Badge>
    );

  const storageSegments = overview ? buildStorageSegments(overview) : [];

  return (
    <Card className="mb-6 max-w-5xl border-primary/25">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <HardDrive className="h-5 w-5 text-primary" />
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>Manajemen Storage VPS</CardTitle>
              {overview?.disk.supported && diskStatusBadge}
            </div>
            <p className="text-xs text-muted-foreground">
              Monitor kapasitas disk VPS, bersihkan media chat lama tanpa menyentuh foto produk/FU/CRM, dan optimasi SQLite.
            </p>
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => void handleAfterMutation()}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </Button>
      </CardHeader>

      <CardContent className="space-y-5">
        {loading && !overview ? (
          <div className="flex items-center gap-2 py-6 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Memindai disk &amp; folder MinAI...
          </div>
        ) : overview ? (
          <>
            {/* VPS Disk Bar */}
            {overview.disk.supported && (
              <div className="rounded-lg border border-border bg-secondary/20 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-medium">
                    Kapasitas Disk Server ({formatSize(overview.disk.totalBytes)})
                  </span>
                  <span className="text-muted-foreground">
                    Terpakai <strong className="text-foreground">{formatSize(overview.disk.usedBytes)}</strong> ({overview.disk.usedPercent}%) &bull; Sisa{" "}
                    <strong className="text-emerald-500 dark:text-emerald-400">{formatSize(overview.disk.freeBytes)}</strong>
                  </span>
                </div>
                <div className="flex h-3 w-full gap-px overflow-hidden rounded-full bg-secondary">
                  {storageSegments.map((seg) => (
                    <div
                      key={seg.key}
                      title={`${seg.label}: ${formatStorageBytes(seg.bytes)} (${seg.percentOfDisk.toFixed(1)}% disk)`}
                      className={`h-full min-w-[3px] transition-all duration-300 ${seg.barColorClass}`}
                      style={{ width: `${Math.max(0.2, seg.percentOfDisk)}%` }}
                    />
                  ))}
                  <div className="h-full flex-1 bg-transparent" />
                </div>

                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {storageSegments.map((seg) => (
                    <div
                      key={seg.key}
                      className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                        seg.isCurrent
                          ? "border-primary/40 bg-primary/5"
                          : "border-border/70 bg-background/60"
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${seg.dotColorClass}`} />
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate font-medium text-foreground">{seg.label}</span>
                            {seg.isCurrent && (
                              <span className="rounded bg-primary/15 px-1 py-0.2 text-[9px] font-semibold text-primary">
                                Port ini
                              </span>
                            )}
                          </div>
                          {!seg.isSystem && seg.dataBytes !== undefined && (
                            <p className="truncate text-[10px] text-muted-foreground">
                              Data (DB/Media/Log): {formatStorageBytes(seg.dataBytes)}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="shrink-0 text-right tabular-nums">
                        <p className="font-semibold text-foreground">{formatStorageBytes(seg.bytes)}</p>
                        <p className="text-[10px] text-muted-foreground">{seg.percentOfDisk.toFixed(1)}%</p>
                      </div>
                    </div>
                  ))}

                  <div className="flex items-center justify-between gap-2 rounded-md border border-dashed border-border/70 bg-background/40 px-2.5 py-1.5 text-[11px]">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="h-2.5 w-2.5 shrink-0 rounded-full border border-border bg-secondary" />
                      <span className="truncate font-medium text-muted-foreground">Sisa Kosong</span>
                    </div>
                    <div className="shrink-0 text-right tabular-nums">
                      <p className="font-semibold text-emerald-500 dark:text-emerald-400">
                        {formatStorageBytes(overview.disk.freeBytes)}
                      </p>
                      <p className="text-[10px] text-muted-foreground">
                        {Math.max(0, 100 - overview.disk.usedPercent).toFixed(1)}%
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 4 Breakdown Cards */}
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <Database className="h-3.5 w-3.5 text-primary" />
                    Database SQLite
                  </span>
                  <span className="text-xs font-semibold">{formatSize(overview.database.totalBytes)}</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {overview.database.messagesCount.toLocaleString("id-ID")} pesan &bull;{" "}
                  {overview.database.leadsCount.toLocaleString("id-ID")} kontak
                </p>
                <p className="text-[11px] text-muted-foreground">
                  WAL: {formatSize(overview.database.walBytes)} &bull; Bisa dihemat:{" "}
                  <strong className="text-foreground">{formatSize(overview.database.freelistBytes)}</strong>
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full h-7 text-[11px]"
                  disabled={busyAction !== null}
                  onClick={() => void handleOptimizeDb()}
                >
                  {busyAction === "db" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Sparkles className="h-3 w-3" />
                  )}
                  Optimasi DB (VACUUM)
                </Button>
              </div>

              <div className="rounded-lg border border-border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <ImageIcon className="h-3.5 w-3.5 text-primary" />
                    Media Chat
                  </span>
                  <span className="text-xs font-semibold">{formatSize(overview.media.chatBytes)}</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {overview.media.chatCount} file chat &bull; {overview.media.orphanCount} orphan ({formatSize(overview.media.orphanBytes)})
                </p>
                <p className="flex items-center gap-1 text-[11px] text-emerald-400">
                  <ShieldCheck className="h-3 w-3 shrink-0" />
                  {overview.media.protectedCount} file terproteksi ({formatSize(overview.media.protectedBytes)})
                </p>
                <p className="text-[10px] text-muted-foreground">
                  Foto: {formatSize(overview.media.byType.image.bytes)} &bull; Video: {formatSize(overview.media.byType.video.bytes)}
                </p>
              </div>

              <div className="rounded-lg border border-border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <FileText className="h-3.5 w-3.5 text-primary" />
                    Log Aktivitas
                  </span>
                  <span className="text-xs font-semibold">{formatSize(overview.logs.totalBytes)}</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  {overview.logs.fileCount} file log harian (<code>.jsonl</code>)
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full h-7 text-[11px]"
                  disabled={busyAction !== null}
                  onClick={() => void handleCleanupLogs()}
                >
                  {busyAction === "logs" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  Hapus Log &gt; {logsRetentionDays} Hari
                </Button>
              </div>

              <div className="rounded-lg border border-border p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-medium">
                    <Trash2 className="h-3.5 w-3.5 text-primary" />
                    Temp &amp; Knowledge
                  </span>
                  <span className="text-xs font-semibold">{formatSize(overview.temp.totalBytes)}</span>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Temp sisa backup/upload: {overview.temp.fileCount} item
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Knowledge: {overview.knowledge.fileCount} file ({formatSize(overview.knowledge.totalBytes)})
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full h-7 text-[11px]"
                  disabled={busyAction !== null}
                  onClick={() => void handleCleanupTemp()}
                >
                  {busyAction === "temp" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  Bersihkan Temp
                </Button>
              </div>
            </div>

            {/* Smart Chat Media Cleaner */}
            <div className="rounded-lg border border-border p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-xs font-semibold">Pembersih Media Chat Cerdas (Aman untuk Produk/FU/CRM)</h4>
                  <p className="text-[11px] text-muted-foreground">
                    Foto produk di Knowledge, gambar layer Follow-Up, CRM, dan Quick Reply otomatis dikunci &amp; tidak akan pernah terhapus.
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11px]"
                  onClick={() => setShowLargest((v) => !v)}
                >
                  {showLargest ? "Tutup File Terbesar" : `Lihat ${overview.media.largestFiles.length} File Terbesar`}
                </Button>
              </div>

              <div className={`grid gap-3 ${cleanMode === "older_than_days" ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-muted-foreground">Target Pembersihan</label>
                  <CustomSelect
                    value={cleanMode}
                    onChange={(v) => setCleanMode(v as typeof cleanMode)}
                    ariaLabel="Target Pembersihan"
                    className="h-9 w-full rounded-lg px-3 text-[13px] sm:text-xs"
                    options={[
                      {
                        value: "older_than_days",
                        label: "Media chat lebih tua dari...",
                        description: "Hanya hapus media kiriman/terima chat sesuai umur",
                      },
                      {
                        value: "orphans_only",
                        label: "Hanya file orphan (tidak ada di chat)",
                        description: "File yatim yang sudah tidak terpasang di riwayat chat",
                      },
                      {
                        value: "all_chat_media",
                        label: "Semua media chat",
                        description: "Aman — foto produk, shortcut, FU & CRM tetap disisakan",
                      },
                    ]}
                  />
                </div>

                {cleanMode === "older_than_days" && (
                  <div className="space-y-1.5">
                    <label className="text-[11px] font-medium text-muted-foreground">Umur Minimal</label>
                    <CustomSelect
                      value={String(cleanDays)}
                      onChange={(v) => setCleanDays(Number(v))}
                      ariaLabel="Umur Minimal"
                      className="h-9 w-full rounded-lg px-3 text-[13px] sm:text-xs"
                      options={[
                        { value: "7", label: `> 7 hari (${overview.media.byAge.gt7dCount} file)` },
                        { value: "14", label: "> 14 hari" },
                        { value: "30", label: `> 30 hari (${overview.media.byAge.gt30dCount} file)` },
                        { value: "60", label: "> 60 hari" },
                        { value: "90", label: `> 90 hari (${overview.media.byAge.gt90dCount} file)` },
                      ]}
                    />
                  </div>
                )}

                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-muted-foreground">Filter Tipe File</label>
                  <CustomSelect
                    value={cleanType}
                    onChange={(v) => setCleanType(v as typeof cleanType)}
                    ariaLabel="Filter Tipe File"
                    className="h-9 w-full rounded-lg px-3 text-[13px] sm:text-xs"
                    options={[
                      { value: "all", label: "Semua Tipe" },
                      { value: "video", label: `Video Saja (${formatSize(overview.media.byType.video.bytes)})` },
                      { value: "image", label: `Foto Saja (${formatSize(overview.media.byType.image.bytes)})` },
                      { value: "audio", label: `Audio / Voice Note (${formatSize(overview.media.byType.audio.bytes)})` },
                      { value: "document", label: `Dokumen (${formatSize(overview.media.byType.document.bytes)})` },
                    ]}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-secondary/20 px-3 py-2.5">
                <div className="text-xs">
                  {previewLoading ? (
                    <span className="text-muted-foreground">Menghitung simulasi...</span>
                  ) : preview ? (
                    <span>
                      Simulasi: <strong className="text-foreground">{preview.deletedCount} file</strong> akan dihapus, membebaskan{" "}
                      <strong className="text-emerald-400">{formatSize(preview.freedBytes)}</strong>
                    </span>
                  ) : (
                    <span className="text-muted-foreground">Tidak ada preview.</span>
                  )}
                </div>

                {!confirmDeleteMedia ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busyAction !== null || !preview || preview.deletedCount === 0}
                    onClick={() => setConfirmDeleteMedia(true)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Bersihkan Media
                  </Button>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1 text-[11px] text-destructive font-medium">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Yakin hapus {preview?.deletedCount ?? 0} file?
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDeleteMedia(false)}
                    >
                      Batal
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busyAction !== null}
                      onClick={() => void handleCleanupMedia()}
                    >
                      {busyAction === "media" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                      Ya, Hapus Permanen
                    </Button>
                  </div>
                )}
              </div>

              {showLargest && overview.media.largestFiles.length > 0 && (
                <div className="overflow-x-auto rounded-md border border-border">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-secondary/30 text-[11px] text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2">Nama File</th>
                        <th className="px-3 py-2">Tipe</th>
                        <th className="px-3 py-2">Umur</th>
                        <th className="px-3 py-2">Ukuran</th>
                        <th className="px-3 py-2">Status</th>
                        <th className="px-3 py-2 text-right">Aksi</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {overview.media.largestFiles.map((f) => (
                        <tr key={f.fileName}>
                          <td className="max-w-[200px] truncate px-3 py-1.5 font-mono text-[11px]" title={f.fileName}>
                            {f.fileName}
                          </td>
                          <td className="px-3 py-1.5">{TYPE_LABELS[f.category]}</td>
                          <td className="px-3 py-1.5">{f.ageDays} hari</td>
                          <td className="px-3 py-1.5 font-medium">{formatSize(f.sizeBytes)}</td>
                          <td className="px-3 py-1.5">
                            {f.protected ? (
                              <Badge variant="secondary" className="bg-emerald-500/15 text-emerald-400 text-[10px]">
                                Terproteksi
                              </Badge>
                            ) : f.referencedInChat ? (
                              <Badge variant="outline" className="text-[10px]">
                                Dipakai Chat
                              </Badge>
                            ) : (
                              <Badge variant="secondary" className="text-[10px]">
                                Orphan
                              </Badge>
                            )}
                          </td>
                          <td className="px-3 py-1.5 text-right">
                            {!f.protected && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 px-2 text-destructive hover:text-destructive"
                                disabled={busyAction !== null}
                                onClick={() => void handleDeleteSingleFile(f.fileName)}
                              >
                                <Trash2 className="h-3 w-3" />
                              </Button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Auto-Cleanup & Mode Hemat VPS */}
            <div className="rounded-lg border border-border p-4 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h4 className="text-xs font-semibold">Auto-Cleanup Terjadwal &amp; Penjaga Disk VPS</h4>
                  <p className="text-[11px] text-muted-foreground">
                    Jalan otomatis setiap 6 jam untuk mencegah disk VPS penuh mendadak.
                  </p>
                </div>
                <Switch
                  checked={autoCleanupEnabled}
                  onCheckedChange={setAutoCleanupEnabled}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Retensi Media Chat (hari)
                  </label>
                  <NumericInput
                    min={1}
                    max={3650}
                    fallbackValue={30}
                    value={mediaRetentionDays}
                    onValueChange={setMediaRetentionDays}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Retensi Log Aktivitas (hari)
                  </label>
                  <NumericInput
                    min={1}
                    max={3650}
                    fallbackValue={14}
                    value={logsRetentionDays}
                    onValueChange={setLogsRetentionDays}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Ambang Darurat Disk (%)
                  </label>
                  <NumericInput
                    min={50}
                    max={99}
                    fallbackValue={85}
                    value={emergencyThresholdPercent}
                    onValueChange={setEmergencyThresholdPercent}
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Maks. Auto-Download Media (MB)
                  </label>
                  <NumericInput
                    min={0}
                    max={500}
                    fallbackValue={0}
                    value={maxIncomingMediaMb}
                    onValueChange={setMaxIncomingMediaMb}
                    className="h-8 text-xs"
                  />
                  <p className="text-[10px] text-muted-foreground">0 = tanpa batas ukuran</p>
                </div>
              </div>

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleSaveConfig()}
                >
                  {busyAction === "config" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : null}
                  Simpan Pengaturan Storage
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}
