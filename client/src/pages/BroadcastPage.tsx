/// <reference types="vite/client" />
import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Clock,
  Construction,
  FlaskConical,
  History,
  ListChecks,
  Loader2,
  Lock,
  Megaphone,
  Pause,
  Play,
  Send,
  Square,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import {
  api,
  type BroadcastStatusSnapshot,
} from "@/services/api";
import { LEAD_STATUS_LABELS } from "@/utils/labels";
import type { Lead, LeadStatus, WaLabel } from "@/types";

interface BroadcastPageProps {
  leads: Lead[];
  waLabels: WaLabel[];
}

type BroadcastSubTab = "compose" | "queue" | "history";

export function BroadcastPage({ leads, waLabels }: BroadcastPageProps) {
  const isDev = import.meta.env.DEV;
  const { toast } = useToast();

  const [subTab, setSubTab] = useState<BroadcastSubTab>("compose");
  const [title, setTitle] = useState("");
  const [targetType, setTargetType] = useState<"all" | "label" | "status" | "manual">("all");
  const [selectedLabelId, setSelectedLabelId] = useState<string>(waLabels[0]?.id ?? "");
  const [selectedStatus, setSelectedStatus] = useState<LeadStatus>("ORDERED");
  const [manualPhones, setManualPhones] = useState("");
  const [messageText, setMessageText] = useState(
    "Halo Kak {nama} 😊 Ada promo spesial hari ini, yuk cek katalog kami!"
  );
  const [replyMode, setReplyMode] = useState<"ai" | "admin">("ai");
  const [delaySeconds, setDelaySeconds] = useState(5);
  const [randomizeDelay, setRandomizeDelay] = useState(true);
  const [maxBatch, setMaxBatch] = useState(100);
  const [busy, setBusy] = useState(false);

  const [snapshot, setSnapshot] = useState<BroadcastStatusSnapshot | null>(null);

  useEffect(() => {
    if (!isDev) return;
    let active = true;
    void api
      .getBroadcastStatus()
      .then((res) => {
        if (active) setSnapshot(res);
      })
      .catch(() => {
        // ignore initial fetch errors
      });

    const socket = getSocket();
    const onProgress = (data: BroadcastStatusSnapshot) => {
      setSnapshot(data);
    };
    socket.on("broadcast:progress", onProgress);
    return () => {
      active = false;
      socket.off("broadcast:progress", onProgress);
    };
  }, [isDev]);

  const resolvedRecipients = useMemo(() => {
    const validLeads = leads.filter(
      (l) => !l.jid.endsWith("@g.us") && l.status !== "WHITELIST" && l.status !== "HISTORY_CHAT"
    );
    let list: Array<{ name: string; phone: string }> = [];
    if (targetType === "all") {
      list = validLeads.map((l) => ({
        name: l.custom_name || l.push_name || l.phone,
        phone: l.phone,
      }));
    } else if (targetType === "label") {
      list = selectedLabelId
        ? validLeads
            .filter((l) => (l.labels ?? []).some((lb) => lb.id === selectedLabelId))
            .map((l) => ({
              name: l.custom_name || l.push_name || l.phone,
              phone: l.phone,
            }))
        : [];
    } else if (targetType === "status") {
      list = validLeads
        .filter((l) => l.status === selectedStatus)
        .map((l) => ({
          name: l.custom_name || l.push_name || l.phone,
          phone: l.phone,
        }));
    } else {
      list = manualPhones
        .split(/[\n,;]+/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((phone) => ({
          name: "",
          phone,
        }));
    }
    return list.slice(0, Math.max(1, maxBatch));
  }, [leads, targetType, selectedLabelId, selectedStatus, manualPhones, maxBatch]);

  if (!isDev) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
        <Card className="w-full max-w-lg border-dashed">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
              <Lock className="h-6 w-6" />
            </div>
            <div className="space-y-1">
              <div className="flex items-center justify-center gap-2">
                <Construction className="h-4 w-4 text-amber-500" />
                <h3 className="text-base font-semibold">Dalam Pengembangan</h3>
              </div>
              <p className="max-w-md text-xs text-muted-foreground">
                Fitur Broadcasting sedang dalam tahap pengembangan dan dikunci pada versi build produksi.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const queue = snapshot?.queue ?? [];
  const logs = snapshot?.logs ?? [];
  const history = snapshot?.history ?? [];
  const runnerState = snapshot?.status ?? "idle";
  const total = snapshot?.total ?? 0;
  const sent = snapshot?.sent ?? 0;
  const failed = snapshot?.failed ?? 0;
  const skipped = snapshot?.skipped ?? 0;
  const done = sent + failed + skipped;
  const pending = Math.max(0, total - done);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  const handleStartBroadcast = async () => {
    if (resolvedRecipients.length === 0 || !messageText.trim() || busy) return;
    setBusy(true);
    try {
      const delayMinSec = randomizeDelay ? Math.max(1, delaySeconds - 1) : delaySeconds;
      const delayMaxSec = randomizeDelay ? delaySeconds + 2 : delaySeconds;
      const campaignTitle =
        title.trim() ||
        (targetType === "all"
          ? "Semua Pelanggan"
          : targetType === "label"
            ? `Label: ${waLabels.find((l) => l.id === selectedLabelId)?.name ?? "-"}`
            : targetType === "status"
              ? `Status: ${LEAD_STATUS_LABELS[selectedStatus]}`
              : "Nomor Manual");

      const res = await api.startBroadcast({
        title: campaignTitle,
        message: messageText.trim(),
        replyMode,
        delayMinSec,
        delayMaxSec,
        targetType,
        targetStatus: targetType === "status" ? selectedStatus : undefined,
        targetLabelId: targetType === "label" ? selectedLabelId : undefined,
        recipients: resolvedRecipients,
      });
      setSnapshot(res);
      setSubTab("queue");
      toast({
        type: "success",
        title: "Antrian Broadcast Dimulai",
        description: `${res.total} pesan masuk antrian dengan jeda ${delayMinSec}-${delayMaxSec} detik.`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memulai broadcast",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (fn: () => Promise<BroadcastStatusSnapshot>, errorTitle: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fn();
      setSnapshot(res);
    } catch (err) {
      toast({
        type: "error",
        title: errorTitle,
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "compose", label: "Buat Broadcast" },
            {
              value: "queue",
              label: total > 0 ? `Antrian & Progress (${done}/${total})` : "Antrian & Progress",
            },
            {
              value: "history",
              label: history.length > 0 ? `Riwayat (${history.length})` : "Riwayat",
            },
          ]}
        />
        <Badge variant="secondary" className="gap-1 bg-amber-500/15 text-amber-500 text-[11px]">
          <FlaskConical className="h-3.5 w-3.5" />
          DEV ONLY • Terkunci di Build
        </Badge>
      </div>

      {subTab === "compose" && (
        <Card className="max-w-3xl border-amber-500/30">
          <CardHeader className="flex flex-row items-center gap-2.5">
            <Megaphone className="h-5 w-5 text-primary" />
            <div>
              <CardTitle>Buat Kampanye Broadcast</CardTitle>
              <p className="text-xs text-muted-foreground">
                Pesan terkirim otomatis masuk ke filter <strong>Broadcast</strong> di Kotak Masuk sampai pelanggan membalas.
              </p>
            </div>
          </CardHeader>

          <CardContent className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Nama Kampanye (Opsional)</label>
                <Input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Misal: Promo Akhir Pekan"
                  className="h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium">Penanganan Jika Pelanggan Membalas</label>
                <select
                  value={replyMode}
                  onChange={(e) => setReplyMode(e.target.value as "ai" | "admin")}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="ai">Dijawab AI Otomatis</option>
                  <option value="admin">Teruskan ke Admin (Butuh Admin)</option>
                </select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Target Penerima</label>
                <select
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as typeof targetType)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  <option value="all">Semua Pelanggan Aktif</option>
                  <option value="label">Berdasarkan Label WA</option>
                  <option value="status">Berdasarkan Status Funnel</option>
                  <option value="manual">Daftar Nomor Manual</option>
                </select>
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium">Jeda Kirim (detik)</label>
                <Input
                  type="number"
                  min={1}
                  max={120}
                  value={delaySeconds}
                  onChange={(e) => setDelaySeconds(Math.max(1, Number(e.target.value) || 5))}
                  className="h-9 text-xs"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-xs font-medium">Maks. Penerima / Sesi</label>
                <Input
                  type="number"
                  min={1}
                  max={1000}
                  value={maxBatch}
                  onChange={(e) => setMaxBatch(Math.max(1, Number(e.target.value) || 100))}
                  className="h-9 text-xs"
                />
              </div>
            </div>

            {targetType === "label" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Pilih Label WA</label>
                <select
                  value={selectedLabelId}
                  onChange={(e) => setSelectedLabelId(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  {waLabels.length === 0 ? (
                    <option value="">Belum ada label</option>
                  ) : (
                    waLabels.map((lb) => (
                      <option key={lb.id} value={lb.id}>
                        {lb.name}
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            {targetType === "status" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Pilih Status Pelanggan</label>
                <select
                  value={selectedStatus}
                  onChange={(e) => setSelectedStatus(e.target.value as LeadStatus)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                >
                  {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((st) => (
                    <option key={st} value={st}>
                      {LEAD_STATUS_LABELS[st]}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {targetType === "manual" && (
              <div className="space-y-1.5">
                <label className="text-xs font-medium">Daftar Nomor WA (pisahkan baris/koma)</label>
                <Textarea
                  rows={3}
                  value={manualPhones}
                  onChange={(e) => setManualPhones(e.target.value)}
                  placeholder={"6281234567890\n6289876543210"}
                  className="text-xs"
                />
              </div>
            )}

            <div className="flex items-center justify-between rounded-lg border border-border px-3 py-2">
              <div>
                <p className="text-xs font-medium">Acak Jeda Pengiriman (Jitter Anti-Ban)</p>
                <p className="text-[11px] text-muted-foreground">
                  Membuat pola kirim lebih natural agar aman dari deteksi spam WhatsApp.
                </p>
              </div>
              <Switch checked={randomizeDelay} onCheckedChange={setRandomizeDelay} />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium">Isi Pesan Broadcast</label>
                <button
                  type="button"
                  onClick={() => setMessageText((prev) => `${prev} {nama}`)}
                  className="rounded border border-border px-2 py-0.5 text-[11px] font-medium hover:bg-accent"
                >
                  + Sisipkan {"{nama}"}
                </button>
              </div>
              <Textarea
                rows={4}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder="Gunakan {nama} untuk memanggil nama pelanggan..."
                className="text-xs"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 px-3 py-2.5">
              <div className="flex items-center gap-2 text-xs">
                <Users className="h-4 w-4 text-primary" />
                <span>
                  Target: <strong>{resolvedRecipients.length}</strong> kontak &bull; Estimasi durasi:{" "}
                  <strong>~{Math.max(1, Math.ceil((resolvedRecipients.length * delaySeconds) / 60))} menit</strong>
                </span>
              </div>
              <Button
                type="button"
                size="sm"
                disabled={
                  resolvedRecipients.length === 0 ||
                  !messageText.trim() ||
                  runnerState === "running" ||
                  runnerState === "paused" ||
                  busy
                }
                onClick={() => void handleStartBroadcast()}
              >
                {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                Masukkan Antrian &amp; Mulai
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      {subTab === "queue" && (
        <div className="space-y-4">
          <Card>
            <CardContent className="space-y-3 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <ListChecks className="h-4 w-4 text-primary" />
                    <span className="text-sm font-semibold">
                      {snapshot?.title ? `Progress: ${snapshot.title}` : "Progress Pengiriman Broadcast"}
                    </span>
                    <Badge
                      variant={
                        runnerState === "running"
                          ? "default"
                          : runnerState === "completed"
                            ? "secondary"
                            : "outline"
                      }
                      className={
                        runnerState === "running"
                          ? "bg-emerald-600 text-white"
                          : runnerState === "paused"
                            ? "border-amber-500/50 text-amber-500"
                            : ""
                      }
                    >
                      {runnerState === "running"
                        ? "Berjalan"
                        : runnerState === "paused"
                          ? "Dijeda"
                          : runnerState === "completed"
                            ? "Selesai"
                            : runnerState === "stopped"
                              ? "Dihentikan"
                              : "Siap"}
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground tabular-nums">
                    {sent} terkirim &bull; {pending} menunggu &bull; {failed} gagal
                    {skipped > 0 ? ` • ${skipped} dilewati` : ""} (Total {total} pesan)
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {runnerState === "running" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => void runAction(() => api.pauseBroadcast(), "Gagal menjeda broadcast")}
                    >
                      <Pause className="h-3.5 w-3.5" />
                      Jeda
                    </Button>
                  ) : runnerState === "paused" && pending > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void runAction(() => api.resumeBroadcast(), "Gagal melanjutkan broadcast")}
                    >
                      <Play className="h-3.5 w-3.5" />
                      Lanjutkan
                    </Button>
                  ) : null}

                  {(runnerState === "running" || runnerState === "paused") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() => void runAction(() => api.stopBroadcast(), "Gagal menghentikan broadcast")}
                    >
                      <Square className="h-3.5 w-3.5" />
                      Hentikan
                    </Button>
                  )}

                  {queue.length > 0 && runnerState !== "running" && runnerState !== "paused" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void runAction(() => api.clearBroadcast(), "Gagal membersihkan antrian")}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Bersihkan
                    </Button>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <div className="h-2.5 w-full overflow-hidden rounded-full bg-secondary">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${percent}%` }}
                  />
                </div>
                <div className="flex justify-between text-[11px] text-muted-foreground tabular-nums">
                  <span>{done} dari {total} diproses</span>
                  <span className="font-semibold text-foreground">{percent}%</span>
                </div>
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-12">
            <Card className="lg:col-span-8">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Detail Antrian Penerima</CardTitle>
              </CardHeader>
              <CardContent>
                {queue.length === 0 ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    Belum ada antrian. Buat kampanye di tab <strong>Buat Broadcast</strong> untuk memulai.
                  </p>
                ) : (
                  <div className="max-h-96 overflow-auto rounded-md border border-border">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-secondary/30 text-[11px] text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Penerima</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Keterangan Proses</th>
                          <th className="px-3 py-2 text-right">Waktu</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {queue.map((item) => (
                          <tr key={item.id}>
                            <td className="px-3 py-2">
                              <p className="font-medium">{item.name || `+${item.phone}`}</p>
                              <p className="text-[11px] text-muted-foreground">+{item.phone}</p>
                            </td>
                            <td className="px-3 py-2">
                              {item.status === "sent" ? (
                                <Badge variant="secondary" className="gap-1 bg-emerald-500/15 text-emerald-500 text-[10px]">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Terkirim
                                </Badge>
                              ) : item.status === "sending" ? (
                                <Badge variant="secondary" className="gap-1 bg-sky-500/15 text-sky-500 text-[10px]">
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  Mengirim
                                </Badge>
                              ) : item.status === "failed" ? (
                                <Badge variant="destructive" className="gap-1 text-[10px]">
                                  <XCircle className="h-3 w-3" />
                                  Gagal
                                </Badge>
                              ) : item.status === "skipped" ? (
                                <Badge variant="outline" className="gap-1 text-[10px] text-amber-500">
                                  Dilewati
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="gap-1 text-[10px]">
                                  <Clock className="h-3 w-3" />
                                  Menunggu
                                </Badge>
                              )}
                            </td>
                            <td className="max-w-[240px] truncate px-3 py-2 text-muted-foreground" title={item.error || ""}>
                              {item.error || (item.status === "sent" ? "Berhasil dikirim ke WhatsApp" : "Menunggu giliran")}
                            </td>
                            <td className="px-3 py-2 text-right text-[11px] text-muted-foreground tabular-nums">
                              {item.sentAt
                                ? new Date(item.sentAt).toLocaleTimeString("id-ID")
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-4">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">Log Proses Detail</CardTitle>
              </CardHeader>
              <CardContent>
                {logs.length === 0 ? (
                  <p className="py-8 text-center text-xs text-muted-foreground">
                    Log proses real-time akan muncul di sini saat broadcast berjalan.
                  </p>
                ) : (
                  <div className="max-h-96 space-y-1.5 overflow-y-auto rounded-md border border-border bg-secondary/20 p-2.5 font-mono text-[11px]">
                    {logs.map((line) => (
                      <p
                        key={line.id}
                        className={
                          line.type === "error"
                            ? "leading-relaxed text-rose-500"
                            : line.type === "success"
                              ? "leading-relaxed text-emerald-500"
                              : line.type === "warn"
                                ? "leading-relaxed text-amber-500"
                                : "leading-relaxed text-muted-foreground"
                        }
                      >
                        [{line.time}] {line.text}
                      </p>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {subTab === "history" && (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="h-4 w-4 text-primary" />
              <CardTitle className="text-sm">Riwayat Broadcast</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            {history.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                Belum ada riwayat broadcast yang selesai.
              </p>
            ) : (
              <div className="divide-y divide-border">
                {history.map((h) => (
                  <div key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="font-semibold">{h.title}</p>
                      <p className="truncate text-muted-foreground">{h.messagePreview}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {new Date(h.startedAt).toLocaleString("id-ID")} &bull; Mode balasan:{" "}
                        {h.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 tabular-nums">
                      <Badge variant="secondary" className="bg-emerald-500/15 text-emerald-500">
                        {h.sent}/{h.total} Terkirim
                      </Badge>
                      {h.failed > 0 && <Badge variant="destructive">{h.failed} Gagal</Badge>}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
