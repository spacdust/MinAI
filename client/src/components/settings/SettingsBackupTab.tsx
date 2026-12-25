import { useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Database, Download, FileJson, HardDriveDownload, Loader2, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api, getActiveAccountId } from "@/services/api";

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
  const [downloadProgress, setDownloadProgress] = useState<{ pct: number; loaded: number; total: number } | null>(null);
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

  return (
    <>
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
                        const res = await fetch(`/api/backup/config-zip?accountId=${accId}`);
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
                        const res = await fetch(`/api/backup/config?accountId=${getActiveAccountId()}`);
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
                    onClick={async () => {
                      setDownloadingBackup(true);
                      setDownloadProgress(null);
                      try {
                        const res = await fetch(
                          `/api/backup/download?includeMedia=${String(includeMediaBackup)}`
                        );
                        if (!res.ok) throw new Error("Gagal mengunduh backup");
                        const total = Number(res.headers.get("Content-Length") ?? 0);
                        let blob: Blob;
                        if (res.body) {
                          const reader = res.body.getReader();
                          const chunks: Uint8Array<ArrayBuffer>[] = [];
                          let loaded = 0;
                          while (true) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            if (value) {
                              chunks.push(new Uint8Array(value));
                              loaded += value.byteLength;
                              const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
                              setDownloadProgress({ pct, loaded, total });
                            }
                          }
                          blob = new Blob(chunks, { type: "application/zip" });
                        } else {
                          blob = await res.blob();
                        }
                        const url = URL.createObjectURL(blob);
                        const a = document.createElement("a");
                        a.href = url;
                        a.download = `minai-backup-${new Date().toISOString().slice(0, 10)}.zip`;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        URL.revokeObjectURL(url);
                        toast({
                          type: "success",
                          title: "Backup berhasil diunduh",
                          description: "Simpan file .zip di tempat aman.",
                        });
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal membuat backup",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setDownloadingBackup(false);
                        setDownloadProgress(null);
                      }
                    }}
                  >
                    {downloadingBackup ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Download className="h-4 w-4" />
                    )}
                    {downloadingBackup
                      ? downloadProgress && downloadProgress.total > 0
                        ? `Mengunduh ${downloadProgress.pct}%`
                        : "Menyiapkan ZIP..."
                      : "Unduh Backup (.zip)"}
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

                {downloadingBackup && downloadProgress && (
                  <div className="space-y-1 rounded-md border border-border bg-secondary/20 p-2.5 text-[11px]">
                    <div className="flex items-center justify-between text-muted-foreground">
                      <span>Mengunduh arsip Full Backup...</span>
                      <span className="font-mono font-semibold text-foreground">
                        {formatBytes(downloadProgress.loaded)}
                        {downloadProgress.total > 0 ? ` / ${formatBytes(downloadProgress.total)} (${downloadProgress.pct}%)` : ""}
                      </span>
                    </div>
                    {downloadProgress.total > 0 && (
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all duration-200"
                          style={{ width: `${downloadProgress.pct}%` }}
                        />
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="border-destructive/30">
              <CardHeader className="flex flex-row items-center gap-2">
                <Trash2 className="h-4 w-4 text-destructive" />
                <div>
                  <CardTitle>Bersihkan Data Kontak &amp; Chat</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Hapus seluruh daftar kontak dan riwayat percakapan di database (misal sebelum ganti nomor atau sinkron ulang).
                  </p>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-md border border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Yang akan dihapus:</p>
                  <p className="mt-1">• Semua data pelanggan &amp; label chat di aplikasi</p>
                  <p>• Semua riwayat pesan di Kotak Masuk</p>
                  <p className="mt-2 font-medium text-foreground">Yang tetap aman:</p>
                  <p className="mt-1">• Pengaturan AI, Knowledge, CRM, &amp; sesi login WhatsApp</p>
                </div>

                {!confirmClearData ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full border-destructive/40 text-destructive hover:bg-destructive/10"
                    onClick={() => setConfirmClearData(true)}
                  >
                    <Trash2 className="h-4 w-4" />
                    Bersihkan Data Kontak &amp; Chat
                  </Button>
                ) : (
                  <div className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                    <p className="text-xs font-medium text-destructive">
                      Yakin hapus semua kontak dan riwayat chat di database? Tindakan ini tidak bisa dibatalkan.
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
                            const res = await api.clearContactsAndChats();
                            setConfirmClearData(false);
                            void api.getBackupInfo().then(setBackupInfo).catch(() => {});
                            toast({
                              type: "success",
                              title: "Data kontak & chat dibersihkan",
                              description: `${res.leadsDeleted} kontak dan ${res.messagesDeleted} pesan dihapus.`,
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
                        {clearingContactsChats ? "Menghapus..." : "Ya, Hapus Semua"}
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => !restoringConfig && setPendingRestorePayload(null)}
          >
            <div
              className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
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
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => !restoringFull && setPendingFullRestoreFile(null)}
          >
            <div
              className="w-full max-w-md rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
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
