import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Database, Download, FileJson, HardDriveDownload, Loader2, ShieldCheck, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { resolveServerUrl } from "@/lib/serverConfig";
import { api, apiFetch, getActiveAccountId, type ClearDataPreview, type ClearDataScope } from "@/services/api";
import { SettingsStoragePanel } from "./SettingsStoragePanel";

export interface BackupInfo {
  dbSizeBytes: number;
  knowledgeCount: number;
  mediaCount: number;
  mediaSizeBytes: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsBackupTab({
  backupInfo,
  setBackupInfo,
}: {
  backupInfo: BackupInfo | null;
  setBackupInfo: (info: BackupInfo | null) => void;
}) {
  const { toast } = useToast();
  const [includeMediaBackup, setIncludeMediaBackup] = useState(true);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [downloadingConfigBackup, setDownloadingConfigBackup] = useState(false);
  const [downloadingConfigZip, setDownloadingConfigZip] = useState(false);
  const [restoringConfig, setRestoringConfig] = useState(false);
  const [configUploadProgress, setConfigUploadProgress] = useState<{ pct: number; loaded: number; total: number } | null>(null);
  const [pendingFullRestoreFile, setPendingFullRestoreFile] = useState<File | null>(null);
  const [restoringFull, setRestoringFull] = useState(false);
  const [fullUploadProgress, setFullUploadProgress] = useState<{ pct: number; loaded: number; total: number } | null>(null);
  const [pendingRestorePayload, setPendingRestorePayload] = useState<{
    filename: string;
    settings?: Record<string, unknown>;
    knowledge?: Record<string, unknown>;
    zipFile?: File;
  } | null>(null);
  const [clearingContactsChats, setClearingContactsChats] = useState(false);
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [clearScope, setClearScope] = useState<ClearDataScope>("non_crm");
  const [clearPreview, setClearPreview] = useState<ClearDataPreview | null>(null);
  const [loadingClearPreview, setLoadingClearPreview] = useState(false);

  const loadClearPreview = useCallback(async (scope: ClearDataScope) => {
    setLoadingClearPreview(true);
    try {
      const res = await api.previewClearContactsAndChats(scope);
      setClearPreview(res);
    } catch {
      setClearPreview(null);
    } finally {
      setLoadingClearPreview(false);
    }
  }, []);

  useEffect(() => {
    setConfirmClearData(false);
    void loadClearPreview(clearScope);
  }, [clearScope, loadClearPreview]);

  return (
    <>
          <SettingsStoragePanel
            onStorageChanged={() => {
              void api.getBackupInfo().then(setBackupInfo).catch(() => {});
            }}
          />
          <div className="grid max-w-5xl gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex flex-row items-start gap-2.5">
                <FileJson className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                <div>
                  <CardTitle>Backup &amp; Restore Pengaturan &amp; Knowledge</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Ekspor atau pulihkan template pengaturan bot (AI, CRM, Auto-Labeling, Follow-Up), Produk Knowledge, beserta foto produk untuk nomor CS baru.
                  </p>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-md border border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Isi template bersih (tanpa chat &amp; kontak):</p>
                  <p className="mt-1">• Seluruh pengaturan AI, Perilaku Bot, Follow-Up, CRM, &amp; Auto-Labeling</p>
                  <p>• Seluruh file Knowledge (<code>products.md</code>, <code>system-rules.md</code>, <code>faq.md</code>, <code>ads-mapping.json</code>)</p>
                  <p>• <strong>Backup (.zip + Foto)</strong> juga menyertakan foto produk &amp; gambar layer Follow-Up/CRM</p>
                  <p className="mt-2 text-[11px]">
                    Restore hanya mengganti pengaturan, knowledge, &amp; foto produk — riwayat chat, kontak, dan sesi WA tetap aman.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <Button
                      type="button"
                      className="w-full whitespace-nowrap"
                      disabled={downloadingConfigZip || downloadingConfigBackup}
                    onClick={async () => {
                      setDownloadingConfigZip(true);
                      try {
                        const accId = getActiveAccountId();
                        const res = await apiFetch(`/api/backup/config-zip?accountId=${accId}`);
                        if (!res.ok) throw new Error("Gagal mengunduh template backup ZIP");
                        const blob = await res.blob();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `minai-template-cs${accId}-${new Date().toISOString().slice(0, 10)}.zip`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                        toast({
                          type: "success",
                          title: "Template ZIP (+ Foto Produk) diunduh",
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal mengunduh template ZIP",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setDownloadingConfigZip(false);
                      }
                    }}
                  >
                    {downloadingConfigZip ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    Backup (.zip + Foto)
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    className="w-full whitespace-nowrap"
                    disabled={downloadingConfigBackup || downloadingConfigZip}
                    onClick={async () => {
                      setDownloadingConfigBackup(true);
                      try {
                        const res = await apiFetch(`/api/backup/config?accountId=${getActiveAccountId()}`);
                        if (!res.ok) throw new Error("Gagal mengunduh backup konfigurasi");
                        const blob = await res.blob();
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `minai-config-${new Date().toISOString().slice(0, 10)}.json`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                        toast({
                          type: "success",
                          title: "Backup Pengaturan & Knowledge diunduh",
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal mengunduh backup",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setDownloadingConfigBackup(false);
                      }
                    }}
                  >
                    {downloadingConfigBackup ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    Backup (.json)
                  </Button>
                  </div>

                  <label className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md border border-input bg-background px-3 text-xs font-medium transition-colors hover:bg-accent">
                    <Upload className="h-4 w-4 shrink-0 text-primary" />
                    <span>Restore (.zip / .json)</span>
                    <input
                      type="file"
                      accept=".zip,.json,application/zip,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        try {
                          if (file.name.toLowerCase().endsWith(".zip")) {
                            setPendingRestorePayload({
                              filename: file.name,
                              zipFile: file,
                            });
                            return;
                          }
                          const raw = await file.text();
                          const parsed = JSON.parse(raw) as {
                            settings?: Record<string, unknown>;
                            knowledge?: Record<string, unknown>;
                          };
                          if (!parsed || (!parsed.settings && !parsed.knowledge)) {
                            throw new Error("Format file backup JSON tidak dikenali.");
                          }
                          setPendingRestorePayload({
                            filename: file.name,
                            settings: parsed.settings,
                            knowledge: parsed.knowledge,
                          });
                        } catch (err) {
                          toast({
                            type: "error",
                            title: "File backup tidak valid",
                            description: err instanceof Error ? err.message : undefined,
                          });
                        }
                      }}
                    />
                  </label>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center gap-2">
                <Database className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>Backup Database &amp; Knowledge</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Unduh salinan lengkap <code>bot.db</code> &amp; folder <code>knowledge/</code> dalam format <code>.zip</code>.
                  </p>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                {backupInfo && (
                  <div className="grid grid-cols-3 gap-2 rounded-md border border-border bg-secondary/20 p-2.5 text-center text-xs">
                    <div>
                      <p className="text-[11px] text-muted-foreground">Database</p>
                      <p className="font-semibold">
                        {(backupInfo.dbSizeBytes / 1024).toFixed(0)} KB
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-muted-foreground">Knowledge</p>
                      <p className="font-semibold">{backupInfo.knowledgeCount} file</p>
                    </div>
                    <div>
                      <p className="text-[11px] text-muted-foreground">Media Chat</p>
                      <p className="font-semibold">
                        {backupInfo.mediaCount} ({(backupInfo.mediaSizeBytes / (1024 * 1024)).toFixed(1)} MB)
                      </p>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between rounded-md border border-border p-3">
                  <div>
                    <p className="text-xs font-medium">
                      Sertakan folder media (<code>data/media</code>)
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Ikut sertakan foto produk, foto chat, video, dan stiker.
                    </p>
                  </div>
                  <Switch
                    checked={includeMediaBackup}
                    onCheckedChange={setIncludeMediaBackup}
                  />
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    disabled={downloadingBackup}
                    onClick={() => {
                      setDownloadingBackup(true);
                      const a = document.createElement("a");
                      a.href = resolveServerUrl(`/api/backup/download?includeMedia=${String(includeMediaBackup)}`, { withTokenQuery: true });
                      a.download = `minai-backup-${new Date().toISOString().slice(0, 10)}.zip`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      toast({
                        type: "info",
                        title: "Mengunduh Full Backup (.zip)",
                        description: "Download berjalan langsung lewat browser (aman untuk file >1 GB).",
                      });
                      setTimeout(() => setDownloadingBackup(false), 2000);
                    }}
                  >
                    {downloadingBackup ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    {downloadingBackup ? "Menyiapkan ZIP..." : "Unduh Backup (.zip)"}
                  </Button>

                  <label className="inline-flex h-9 w-full cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-md border border-input bg-background px-3 text-xs font-medium transition-colors hover:bg-accent">
                    <Upload className="h-4 w-4 shrink-0 text-primary" />
                    <span>Restore Full (.zip)</span>
                    <input
                      type="file"
                      accept=".zip,application/zip"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        if (!file.name.toLowerCase().endsWith(".zip")) {
                          toast({
                            type: "error",
                            title: "Format tidak didukung",
                            description: "Pilih file Full Backup berformat .zip.",
                          });
                          return;
                        }
                        setPendingFullRestoreFile(file);
                      }}
                    />
                  </label>
                </div>
              </CardContent>
            </Card>

            <Card className="border-destructive/30">
              <CardHeader className="flex flex-row items-center gap-2">
                <Trash2 className="h-4 w-4 text-destructive" />
                <div>
                  <CardTitle>Bersihkan Data Kontak &amp; Chat</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Pilih bersihkan pelanggan Non-CRM saja, arsip lama, atau seluruh kontak &amp; percakapan di database.
                  </p>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Target Data yang Dihapus
                  </label>
                  <CustomSelect
                    value={clearScope}
                    onChange={(v) => setClearScope(v as ClearDataScope)}
                    disabled={clearingContactsChats}
                    ariaLabel="Target Data yang Dihapus"
                    className="h-9 w-full rounded-lg px-3 text-[13px] sm:text-xs"
                    options={[
                      {
                        value: "non_crm",
                        label: "Pelanggan Non-CRM (Kontak & Chat)",
                        description: "Hapus kontak & chat prospek non-CRM; pelanggan CRM & Kurir tetap aman",
                      },
                      {
                        value: "non_crm_messages_only",
                        label: "Hanya Riwayat Chat Non-CRM",
                        description: "Hapus isi pesan chat Non-CRM saja, daftar kontaknya tetap disimpan",
                      },
                      {
                        value: "history_chat",
                        label: "Arsip Chat Pra-Bot (HISTORY_CHAT)",
                        description: "Hapus arsip sync chat lama yang belum pernah bertransaksi / non-CRM",
                      },
                      {
                        value: "all",
                        label: "Semua Data Kontak & Chat",
                        description: "Reset seluruh kontak & chat di Kotak Masuk (kontak CRM tetap tersimpan)",
                      },
                    ]}
                  />
                </div>

                <div className="space-y-1.5 rounded-md border border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-foreground">Simulasi Dampak:</span>
                    {loadingClearPreview ? (
                      <span className="text-[11px]">Menghitung...</span>
                    ) : clearPreview ? (
                      <span className="text-[11px] text-foreground tabular-nums">
                        <strong>{clearPreview.leadsCount.toLocaleString("id-ID")}</strong> kontak &bull;{" "}
                        <strong>{clearPreview.messagesCount.toLocaleString("id-ID")}</strong> pesan akan dihapus
                      </span>
                    ) : null}
                  </div>
                  {clearScope !== "all" ? (
                    <p className="flex items-center gap-1.5 text-[11px] text-emerald-500 dark:text-emerald-400">
                      <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        Aman: <strong>{clearPreview?.protectedCrmCount?.toLocaleString("id-ID") ?? 0}</strong> kontak CRM (beserta chat-nya), Kurir/Whitelist, Pengaturan, &amp; Knowledge tidak disentuh.
                      </span>
                    </p>
                  ) : (
                    <p className="text-[11px]">
                      Seluruh daftar kontak, label chat, &amp; pesan di Kotak Masuk dihapus. Pengaturan AI, Knowledge, daftar CRM, &amp; sesi login WA tetap aman.
                    </p>
                  )}
                </div>

                {!confirmClearData ? (
                  <Button
                    type="button"
                    variant="outline"
                    disabled={
                      loadingClearPreview ||
                      clearingContactsChats ||
                      (clearPreview !== null && clearPreview.leadsCount === 0 && clearPreview.messagesCount === 0)
                    }
                    className="w-full border-destructive/40 text-destructive hover:bg-destructive/10"
                    onClick={() => setConfirmClearData(true)}
                  >
                    <Trash2 className="h-4 w-4" />
                    {clearPreview && clearPreview.leadsCount === 0 && clearPreview.messagesCount === 0
                      ? "Tidak Ada Data yang Cocok Dihapus"
                      : clearScope === "non_crm"
                        ? "Hapus Kontak & Chat Non-CRM"
                        : clearScope === "non_crm_messages_only"
                          ? "Hapus Riwayat Chat Non-CRM"
                          : clearScope === "history_chat"
                            ? "Hapus Arsip Chat Pra-Bot"
                            : "Bersihkan Semua Kontak & Chat"}
                  </Button>
                ) : (
                  <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                    <p className="text-xs font-medium text-destructive">
                      Yakin hapus{" "}
                      {clearPreview
                        ? `${clearPreview.leadsCount.toLocaleString("id-ID")} kontak dan ${clearPreview.messagesCount.toLocaleString("id-ID")} pesan`
                        : "data terpilih"}{" "}
                      di database? Tindakan ini tidak bisa dibatalkan.
                    </p>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        disabled={clearingContactsChats}
                        onClick={() => setConfirmClearData(false)}
                      >
                        Batal
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="flex-1 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        disabled={clearingContactsChats}
                        onClick={async () => {
                          setClearingContactsChats(true);
                          try {
                            const res = await api.clearContactsAndChats(clearScope);
                            setConfirmClearData(false);
                            void api.getBackupInfo().then(setBackupInfo).catch(() => {});
                            void loadClearPreview(clearScope);
                            toast({
                              type: "success",
                              title:
                                clearScope === "non_crm"
                                  ? "Data Non-CRM dibersihkan"
                                  : clearScope === "non_crm_messages_only"
                                    ? "Riwayat chat Non-CRM dihapus"
                                    : clearScope === "history_chat"
                                      ? "Arsip chat pra-bot dibersihkan"
                                      : "Semua kontak & chat dibersihkan",
                              description: `${res.leadsDeleted.toLocaleString("id-ID")} kontak dan ${res.messagesDeleted.toLocaleString("id-ID")} pesan dihapus.`,
                            });
                          } catch (err) {
                            toast({
                              type: "error",
                              title: "Gagal membersihkan data",
                              description: err instanceof Error ? err.message : undefined,
                            });
                          } finally {
                            setClearingContactsChats(false);
                          }
                        }}
                      >
                        {clearingContactsChats ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <Trash2 className="h-4 w-4" />
                        )}
                        {clearingContactsChats ? "Menghapus..." : "Ya, Hapus Sekarang"}
                      </Button>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
      {pendingRestorePayload &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !restoringConfig && setPendingRestorePayload(null)}
          >
            <div
              className="animate-sheet-up sm:animate-popover-up w-full max-w-md rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <Upload className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">Restore Pengaturan &amp; Knowledge?</h4>
                  <p className="text-xs text-muted-foreground">
                    File: <span className="font-mono text-foreground">{pendingRestorePayload.filename}</span>
                  </p>
                  <div className="mt-2 rounded-md border border-border bg-secondary/30 p-2.5 text-xs">
                    {pendingRestorePayload.zipFile ? (
                      <>
                        <p>
                          &bull; Jenis file: <strong>Paket Template ZIP</strong> ({formatBytes(pendingRestorePayload.zipFile.size)})
                        </p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          Catatan: Jika file ini adalah Full Backup (<code>bot.db</code>), gunakan tombol <strong>Restore Full (.zip)</strong> di kartu sebelah kanan.
                        </p>
                      </>
                    ) : (
                      <>
                        <p>
                          &bull; Pengaturan ditemukan:{" "}
                          <strong>{Object.keys(pendingRestorePayload.settings ?? {}).length}</strong> item
                        </p>
                        <p>
                          &bull; File Knowledge ditemukan:{" "}
                          <strong>{Object.keys(pendingRestorePayload.knowledge ?? {}).length}</strong> file
                        </p>
                      </>
                    )}
                  </div>
                  {restoringConfig && configUploadProgress && (
                    <div className="mt-2 space-y-1 rounded-md border border-border bg-secondary/20 p-2.5 text-[11px]">
                      <div className="flex items-center justify-between text-muted-foreground">
                        <span>
                          {configUploadProgress.pct < 100
                            ? "Mengunggah template ZIP..."
                            : "Memulihkan pengaturan di server..."}
                        </span>
                        <span className="font-mono font-semibold text-foreground">
                          {configUploadProgress.pct}% ({formatBytes(configUploadProgress.loaded)})
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-200"
                          style={{ width: `${configUploadProgress.pct}%` }}
                        />
                      </div>
                    </div>
                  )}
                  <p className="pt-1 text-[11px] text-muted-foreground">
                    Pengaturan &amp; knowledge saat ini akan ditimpa. Riwayat chat, kontak, dan sesi WA tidak berubah.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={restoringConfig}
                  onClick={() => setPendingRestorePayload(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={restoringConfig}
                  onClick={async () => {
                    setRestoringConfig(true);
                    setConfigUploadProgress(null);
                    try {
                      if (pendingRestorePayload.zipFile) {
                        const res = await api.restoreConfigZipBackup(
                          pendingRestorePayload.zipFile,
                          (pct, loaded, total) => setConfigUploadProgress({ pct, loaded, total })
                        );
                        setPendingRestorePayload(null);
                        void api.getBackupInfo().then(setBackupInfo).catch(() => {});
                        toast({
                          type: "success",
                          title: "Restore template ZIP berhasil",
                          description: `${res.restoredSettingsCount} pengaturan, ${res.restoredKnowledgeFiles.length} knowledge, & ${res.restoredMediaCount} foto dipulihkan.`,
                        });
                      } else {
                        const res = await api.restoreConfigBackup({
                          settings: pendingRestorePayload.settings,
                          knowledge: pendingRestorePayload.knowledge,
                        });
                        setPendingRestorePayload(null);
                        void api.getBackupInfo().then(setBackupInfo).catch(() => {});
                        toast({
                          type: "success",
                          title: "Restore berhasil",
                          description: `${res.restoredSettingsCount} pengaturan & ${res.restoredKnowledgeFiles.length} file knowledge dipulihkan.`,
                        });
                      }
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal restore konfigurasi",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setRestoringConfig(false);
                      setConfigUploadProgress(null);
                    }
                  }}
                >
                  {restoringConfig ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {restoringConfig ? "Memulihkan..." : "Ya, Restore Sekarang"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
      {pendingFullRestoreFile &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !restoringFull && setPendingFullRestoreFile(null)}
          >
            <div
              className="animate-sheet-up sm:animate-popover-up w-full max-w-md rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-amber-500/15 p-2 text-amber-600 dark:text-amber-400">
                  <Database className="h-5 w-5" />
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <h4 className="text-sm font-semibold">Restore Full Backup Database?</h4>
                  <p className="truncate text-xs text-muted-foreground">
                    File: <span className="font-mono text-foreground">{pendingFullRestoreFile.name}</span>
                  </p>
                  <div className="rounded-md border border-border bg-secondary/30 p-2.5 text-xs">
                    <p>
                      &bull; Ukuran file: <strong>{formatBytes(pendingFullRestoreFile.size)}</strong>
                    </p>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Seluruh database (<code>bot.db</code>: chat, pelanggan, order, CRM, pengaturan &amp; API Key AI), folder <code>knowledge/</code>, dan <code>data/media/</code> akan dipulihkan dari file ini.
                    </p>
                  </div>
                  {restoringFull && (
                    <div className="space-y-1.5 rounded-md border border-primary/30 bg-primary/5 p-2.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-foreground">
                          {fullUploadProgress && fullUploadProgress.pct < 100
                            ? "Mengunggah Full Backup ke server..."
                            : "Mengekstrak & memulihkan database..."}
                        </span>
                        <span className="font-mono font-semibold text-primary">
                          {fullUploadProgress ? `${fullUploadProgress.pct}%` : "0%"}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-200"
                          style={{ width: `${fullUploadProgress?.pct ?? 0}%` }}
                        />
                      </div>
                      {fullUploadProgress && (
                        <p className="text-[11px] text-muted-foreground tabular-nums">
                          {formatBytes(fullUploadProgress.loaded)} / {formatBytes(fullUploadProgress.total)}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={restoringFull}
                  onClick={() => setPendingFullRestoreFile(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={restoringFull}
                  onClick={async () => {
                    setRestoringFull(true);
                    setFullUploadProgress({ pct: 0, loaded: 0, total: pendingFullRestoreFile.size });
                    try {
                      const res = await api.restoreFullBackupZip(
                        pendingFullRestoreFile,
                        (pct, loaded, total) => setFullUploadProgress({ pct, loaded, total })
                      );
                      setPendingFullRestoreFile(null);
                      void api.getBackupInfo().then(setBackupInfo).catch(() => {});
                      toast({
                        type: "success",
                        title: "Full Backup berhasil dipulihkan",
                        description: `DB ${formatBytes(res.dbSizeBytes)}, ${res.knowledgeFilesCount} knowledge, & ${res.mediaFilesCount} media dipulihkan. Memuat ulang...`,
                      });
                      setTimeout(() => window.location.reload(), 1400);
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal memulihkan Full Backup",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setRestoringFull(false);
                      setFullUploadProgress(null);
                    }
                  }}
                >
                  {restoringFull ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Upload className="h-4 w-4" />
                  )}
                  {restoringFull ? "Memulihkan..." : "Ya, Restore Full"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
