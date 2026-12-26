/// <reference types="vite/client" />
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Bot,
  CheckCheck,
  CheckCircle2,
  Clock,
  Construction,
  FlaskConical,
  History,
  ImagePlus,
  ListChecks,
  Loader2,
  Lock,
  Megaphone,
  Pause,
  Play,
  RotateCcw,
  Send,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Square,
  Trash2,
  UserCheck,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { LeadAvatar } from "@/components/LeadAvatar";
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
  getActiveAccountId,
  type BroadcastStatusSnapshot,
} from "@/services/api";
import { cn } from "@/lib/utils";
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
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const [imageAttachment, setImageAttachment] = useState<{
    mediaUrl: string;
    mediaMime: string;
    mediaName: string;
  } | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [replyMode, setReplyMode] = useState<"ai" | "admin">("ai");
  const [delaySeconds, setDelaySeconds] = useState(12);
  const [randomizeDelay, setRandomizeDelay] = useState(true);
  const [maxBatch, setMaxBatch] = useState(50);
  const [batchSize, setBatchSize] = useState(15);
  const [batchPauseSec, setBatchPauseSec] = useState(45);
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
      if (data.accountId !== getActiveAccountId()) return;
      setSnapshot(data);
    };
    socket.on("broadcast:progress", onProgress);
    return () => {
      active = false;
      socket.off("broadcast:progress", onProgress);
    };
  }, [isDev]);

  useEffect(() => {
    if (!isDev || snapshot?.status !== "running") return;
    const timer = window.setInterval(() => {
      void api
        .getBroadcastStatus()
        .then((res) => setSnapshot(res))
        .catch(() => {});
    }, 2000);
    return () => window.clearInterval(timer);
  }, [isDev, snapshot?.status]);

  const resolvedRecipients = useMemo(() => {
    const validLeads = leads.filter(
      (l) => !l.jid.endsWith("@g.us") && l.status !== "WHITELIST" && l.status !== "HISTORY_CHAT"
    );
    let list: Array<{ name: string; phone: string; avatarUrl?: string | null }> = [];
    if (targetType === "all") {
      list = validLeads.map((l) => ({
        name: l.custom_name || l.push_name || l.phone,
        phone: l.phone,
        avatarUrl: l.avatar_url,
      }));
    } else if (targetType === "label") {
      list = selectedLabelId
        ? validLeads
            .filter((l) => (l.labels ?? []).some((lb) => lb.id === selectedLabelId))
            .map((l) => ({
              name: l.custom_name || l.push_name || l.phone,
              phone: l.phone,
              avatarUrl: l.avatar_url,
            }))
        : [];
    } else if (targetType === "status") {
      list = validLeads
        .filter((l) => l.status === selectedStatus)
        .map((l) => ({
          name: l.custom_name || l.push_name || l.phone,
          phone: l.phone,
          avatarUrl: l.avatar_url,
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

  const sampleRecipientName = resolvedRecipients[0]?.name || "Budi";
  const previewMessage = (messageText || "").replace(
    /\{\{\s*nama\s*\}\}|\{\s*nama\s*\}/gi,
    sampleRecipientName
  );
  const batchRestTotalSec =
    batchSize > 0 && batchPauseSec > 0
      ? Math.floor(Math.max(0, resolvedRecipients.length - 1) / batchSize) * batchPauseSec
      : 0;
  const estimatedMinutes = Math.max(
    1,
    Math.ceil(
      (resolvedRecipients.length * (randomizeDelay ? delaySeconds + 0.5 : delaySeconds) +
        batchRestTotalSec) /
        60
    )
  );

  const handleUploadImage = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImage(true);
    try {
      const uploaded = await api.uploadBroadcastImage(file);
      setImageAttachment({
        mediaUrl: uploaded.mediaUrl,
        mediaMime: uploaded.mediaMime,
        mediaName: uploaded.mediaName,
      });
      toast({ type: "success", title: "Gambar broadcast siap digunakan" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengunggah gambar",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingImage(false);
    }
  };

  const applyOptimalAntiBanPreset = () => {
    setDelaySeconds(12);
    setRandomizeDelay(true);
    setMaxBatch(50);
    setBatchSize(15);
    setBatchPauseSec(45);
    toast({
      type: "success",
      title: "Setingan Optimal Anti-Ban diterapkan",
      description: "Jeda 10–15 detik, maks 50/sesi, istirahat 45 detik setiap 15 pesan.",
    });
  };

  const handleStartBroadcast = async () => {
    if (resolvedRecipients.length === 0 || (!messageText.trim() && !imageAttachment) || busy) return;
    setBusy(true);
    try {
      const delayMinSec = randomizeDelay ? Math.max(2, delaySeconds - 2) : delaySeconds;
      const delayMaxSec = randomizeDelay ? delaySeconds + 3 : delaySeconds;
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
        mediaUrl: imageAttachment?.mediaUrl ?? null,
        mediaMime: imageAttachment?.mediaMime ?? null,
        mediaName: imageAttachment?.mediaName ?? null,
        replyMode,
        delayMinSec,
        delayMaxSec,
        batchSize,
        batchPauseSec,
        targetType,
        targetStatus: targetType === "status" ? selectedStatus : undefined,
        targetLabelId: targetType === "label" ? selectedLabelId : undefined,
        recipients: resolvedRecipients.map(({ name, phone }) => ({ name, phone })),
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
    <div className="space-y-5">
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
        <div className="flex items-center gap-2">
          {(runnerState === "running" || runnerState === "paused") && (
            <button
              type="button"
              onClick={() => setSubTab("queue")}
              className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20"
            >
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
              {runnerState === "running" ? `Mengirim ${done}/${total}` : `Dijeda (${done}/${total})`}
            </button>
          )}
          <Badge variant="secondary" className="gap-1 bg-amber-500/15 text-amber-500 text-[11px]">
            <FlaskConical className="h-3.5 w-3.5" />
            DEV ONLY • Terkunci di Build
          </Badge>
        </div>
      </div>

      {subTab === "compose" && (
        <div className="grid gap-5 lg:grid-cols-12">
          {/* Left Column: Campaign Composer */}
          <div className="space-y-5 lg:col-span-7">
            <Card>
              <CardHeader className="border-b border-border/60 pb-4">
                <div className="flex items-center gap-3">
                  <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/15 text-primary">
                    <Megaphone className="h-4 w-4" />
                  </div>
                  <div>
                    <CardTitle className="text-base">Pengaturan Kampanye</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Atur target pelanggan, isi pesan, serta aturan saat pelanggan membalas.
                    </p>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-5 pt-5">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">Nama Kampanye (Opsional)</label>
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Misal: Promo Akhir Pekan / Info Restock Durian"
                    className="h-9 text-xs"
                  />
                </div>

                {/* Target Audience Selector */}
                <div className="space-y-2">
                  <label className="text-xs font-medium">Target Penerima</label>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {[
                      { id: "all", label: "Semua Aktif", desc: "Lead aktif" },
                      { id: "label", label: "Label WA", desc: "Filter label" },
                      { id: "status", label: "Status Funnel", desc: "Tahap chat" },
                      { id: "manual", label: "Manual", desc: "Input nomor" },
                    ].map((opt) => {
                      const active = targetType === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTargetType(opt.id as typeof targetType)}
                          className={cn(
                            "flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors",
                            active
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                          )}
                        >
                          <span className="text-xs font-semibold">{opt.label}</span>
                          <span className="text-[10px] opacity-80">{opt.desc}</span>
                        </button>
                      );
                    })}
                  </div>

                  {targetType === "label" && (
                    <select
                      value={selectedLabelId}
                      onChange={(e) => setSelectedLabelId(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                    >
                      {waLabels.length === 0 ? (
                        <option value="">Belum ada label WA</option>
                      ) : (
                        waLabels.map((lb) => (
                          <option key={lb.id} value={lb.id}>
                            {lb.name}
                          </option>
                        ))
                      )}
                    </select>
                  )}

                  {targetType === "status" && (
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
                  )}

                  {targetType === "manual" && (
                    <Textarea
                      rows={3}
                      value={manualPhones}
                      onChange={(e) => setManualPhones(e.target.value)}
                      placeholder={"Masukkan nomor WA (pisahkan baris/koma):\n081234567890\n6289876543210"}
                      className="font-mono text-xs"
                    />
                  )}
                </div>

                {/* Message Composer + Optional Image */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium">Isi Pesan / Caption Broadcast</label>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {messageText.length} karakter
                      </span>
                      <button
                        type="button"
                        onClick={() => setMessageText((prev) => `${prev} {nama}`)}
                        className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[11px] font-medium hover:bg-accent"
                      >
                        <Sparkles className="h-3 w-3 text-primary" />
                        Sisipkan {"{nama}"}
                      </button>
                    </div>
                  </div>
                  <Textarea
                    rows={5}
                    value={messageText}
                    onChange={(e) => setMessageText(e.target.value)}
                    placeholder="Gunakan {nama} untuk menyapa nama pelanggan secara otomatis..."
                    className="text-xs leading-relaxed"
                  />

                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => {
                      void handleUploadImage(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />

                  {imageAttachment ? (
                    <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 p-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <img
                          src={imageAttachment.mediaUrl}
                          alt={imageAttachment.mediaName}
                          className="h-12 w-12 shrink-0 rounded-md object-cover border border-border"
                        />
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium">{imageAttachment.mediaName}</p>
                          <p className="text-[11px] text-muted-foreground">
                            Teks di atas akan dikirim sebagai caption gambar ini.
                          </p>
                        </div>
                      </div>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => setImageAttachment(null)}
                        title="Hapus gambar"
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-2">
                      <span className="text-[11px] text-muted-foreground">
                        Lampiran Gambar (Opsional) — kirim foto promo + caption sekaligus
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-xs"
                        disabled={uploadingImage}
                        onClick={() => imageInputRef.current?.click()}
                      >
                        {uploadingImage ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="h-3.5 w-3.5" />
                        )}
                        Pilih Gambar
                      </Button>
                    </div>
                  )}
                </div>

                {/* Reply Handling Mode */}
                <div className="space-y-2">
                  <label className="text-xs font-medium">Jika Pelanggan Membalas Broadcast</label>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setReplyMode("ai")}
                      className={cn(
                        "flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                        replyMode === "ai"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card hover:bg-accent/40"
                      )}
                    >
                      <Bot className={cn("mt-0.5 h-4 w-4 shrink-0", replyMode === "ai" ? "text-primary" : "text-muted-foreground")} />
                      <div>
                        <p className="text-xs font-semibold">Dijawab AI Otomatis</p>
                        <p className="text-[11px] text-muted-foreground">
                          Saat dibalas, chat masuk ke Kotak Masuk dan langsung ditangani AI.
                        </p>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => setReplyMode("admin")}
                      className={cn(
                        "flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors",
                        replyMode === "admin"
                          ? "border-primary bg-primary/10"
                          : "border-border bg-card hover:bg-accent/40"
                      )}
                    >
                      <UserCheck className={cn("mt-0.5 h-4 w-4 shrink-0", replyMode === "admin" ? "text-primary" : "text-muted-foreground")} />
                      <div>
                        <p className="text-xs font-semibold">Teruskan ke Admin</p>
                        <p className="text-[11px] text-muted-foreground">
                          Saat dibalas, AI dijeda &amp; chat langsung masuk tab Butuh Admin.
                        </p>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Anti-Ban Safety Settings */}
                <div className="space-y-3.5 rounded-xl border border-border bg-secondary/20 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <ShieldCheck className="h-4 w-4 text-emerald-500" />
                      <span>Pengaturan Keamanan Anti-Banned</span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 text-[11px]"
                      onClick={applyOptimalAntiBanPreset}
                    >
                      <RotateCcw className="h-3 w-3" />
                      Setingan Optimal Anti-Ban
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Jeda Antar Pesan (detik)</label>
                      <Input
                        type="number"
                        min={2}
                        max={120}
                        value={delaySeconds}
                        onChange={(e) => setDelaySeconds(Math.max(2, Number(e.target.value) || 12))}
                        className="h-8 bg-background text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Waktu tunggu sebelum mengirim ke kontak berikutnya. Rekomendasi aman: <strong>10–15 detik</strong> (hindari &lt; 5 detik).
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">Maks. Penerima / Sesi</label>
                      <Input
                        type="number"
                        min={1}
                        max={1000}
                        value={maxBatch}
                        onChange={(e) => setMaxBatch(Math.max(1, Number(e.target.value) || 50))}
                        className="h-8 bg-background text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Batas jumlah target sekali jalan. Aman: <strong>30–50 kontak</strong> (15–25 jika nomor WA baru).
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">Istirahat Tiap (pesan)</label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={batchSize}
                        onChange={(e) => setBatchSize(Math.max(0, Number(e.target.value) || 0))}
                        className="h-8 bg-background text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Setiap N pesan terkirim, sistem berhenti sejenak. Rekomendasi: <strong>15 pesan</strong> (0 = nonaktif).
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">Durasi Istirahat Batch (detik)</label>
                      <Input
                        type="number"
                        min={0}
                        max={300}
                        value={batchPauseSec}
                        onChange={(e) => setBatchPauseSec(Math.max(0, Number(e.target.value) || 0))}
                        className="h-8 bg-background text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Lama jeda istirahat antar batch agar ritme mirip manusia. Rekomendasi: <strong>30–60 detik</strong>.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                    <div>
                      <p className="text-xs font-medium">Acak Jeda Pengiriman (Jitter)</p>
                      <p className="text-[11px] text-muted-foreground">
                        Mengacak jeda otomatis (<strong>{Math.max(2, delaySeconds - 2)}–{delaySeconds + 3} detik</strong>) supaya tidak terbaca pola robot oleh WhatsApp.
                      </p>
                    </div>
                    <Switch checked={randomizeDelay} onCheckedChange={setRandomizeDelay} />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Column: Live WhatsApp Preview & Target Summary */}
          <div className="space-y-5 lg:col-span-5">
            {/* Live WA Preview */}
            <Card className="overflow-hidden">
              <CardHeader className="border-b border-border/60 pb-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Smartphone className="h-4 w-4 text-emerald-500" />
                    <CardTitle className="text-sm">Pratinjau Pesan WhatsApp</CardTitle>
                  </div>
                  <Badge variant="outline" className="text-[10px]">
                    Contoh: {sampleRecipientName}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="bg-[#0b141a] p-4">
                <div className="mx-auto max-w-sm space-y-2">
                  <div className="ml-auto max-w-[88%] overflow-hidden rounded-xl rounded-tr-xs bg-[#005c4b] p-1.5 text-xs text-white shadow-sm">
                    {imageAttachment && (
                      <img
                        src={imageAttachment.mediaUrl}
                        alt={imageAttachment.mediaName}
                        className="mb-1.5 h-auto max-h-80 w-full rounded-lg bg-black/20 object-contain"
                      />
                    )}
                    <div className="px-1.5 pb-0.5">
                      <p className="whitespace-pre-wrap break-words leading-relaxed">
                        {previewMessage || (imageAttachment ? "" : "Ketik isi pesan broadcast untuk melihat pratinjau...")}
                      </p>
                      <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-white/70">
                        <span>{new Date().toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" })}</span>
                        <CheckCheck className="h-3.5 w-3.5 text-sky-300" />
                      </div>
                    </div>
                  </div>
                  <p className="text-center text-[10px] text-zinc-400">
                    Masuk ke filter <strong>Broadcast</strong> di Kotak Masuk hingga dibalas pelanggan
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* Target Recipients Preview & Launch CTA */}
            <Card>
              <CardHeader className="border-b border-border/60 pb-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-primary" />
                    <CardTitle className="text-sm">Ringkasan Target ({resolvedRecipients.length})</CardTitle>
                  </div>
                  <span className="text-[11px] text-muted-foreground tabular-nums">
                    Estimasi ~{estimatedMinutes} menit
                  </span>
                </div>
              </CardHeader>
              <CardContent className="space-y-4 pt-4">
                {resolvedRecipients.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    Belum ada kontak yang cocok dengan filter target ini.
                  </div>
                ) : (
                  <div className="max-h-52 space-y-2 overflow-y-auto pr-1">
                    {resolvedRecipients.slice(0, 8).map((r, idx) => (
                      <div
                        key={`${r.phone}-${idx}`}
                        className="flex items-center justify-between gap-2 rounded-lg border border-border/60 bg-secondary/20 px-2.5 py-1.5"
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <LeadAvatar name={r.name || r.phone} avatarUrl={r.avatarUrl} size="sm" />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-medium">{r.name || "Tanpa Nama"}</p>
                            <p className="font-mono text-[10px] text-muted-foreground">+{r.phone}</p>
                          </div>
                        </div>
                        <Badge variant="outline" className="shrink-0 text-[10px]">
                          Siap
                        </Badge>
                      </div>
                    ))}
                    {resolvedRecipients.length > 8 && (
                      <p className="pt-1 text-center text-[11px] text-muted-foreground">
                        +{resolvedRecipients.length - 8} kontak lainnya siap dikirim
                      </p>
                    )}
                  </div>
                )}

                <Button
                  type="button"
                  className="w-full gap-2"
                  disabled={
                    resolvedRecipients.length === 0 ||
                    (!messageText.trim() && !imageAttachment) ||
                    runnerState === "running" ||
                    runnerState === "paused" ||
                    busy
                  }
                  onClick={() => void handleStartBroadcast()}
                >
                  {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  Mulai Broadcast ke {resolvedRecipients.length} Kontak
                </Button>
              </CardContent>
            </Card>
          </div>
        </div>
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
