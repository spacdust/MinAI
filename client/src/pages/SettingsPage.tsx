import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  CheckCircle2,
  Clock,
  Database,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Save,
  Smartphone,
  Tag,
  Trash2,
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
import { api } from "@/services/api";
import { LEAD_STATUS_LABELS, WA_STATUS_LABELS } from "@/utils/labels";
import type { LeadStatus, WaLabel, WaStatusSnapshot } from "@/types";

const DEFAULT_BASE_URL = "https://api.deepseek.com";

type SettingsTab =
  | "connection_ai"
  | "automation"
  | "contacts_followup"
  | "auto_labeling"
  | "backup";

type AutoLabelTrigger =
  | "on_new_chat"
  | "on_keyword"
  | "on_status"
  | "on_order"
  | "on_followup_layer"
  | "on_crm_layer";

interface AutoLabelRule {
  id: string;
  enabled: boolean;
  trigger: AutoLabelTrigger;
  triggerValue: string;
  labelName: string;
  removeLabelName: string;
}

interface SettingsPageProps {
  waState: WaStatusSnapshot;
  onConnectWa: () => void | Promise<void>;
  onLogoutWa: (clearData?: boolean) => void | Promise<void>;
}

export function SettingsPage({ waState, onConnectWa, onLogoutWa }: SettingsPageProps) {
  const { toast } = useToast();
  const [activeSubTab, setActiveSubTab] = useState<SettingsTab>("connection_ai");

  // Kontrol Bot
  const [botEnabled, setBotEnabled] = useState(true);
  const [syncFullHistory, setSyncFullHistory] = useState(true);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [clearDataOnLogout, setClearDataOnLogout] = useState(false);
  const [loggingOutWa, setLoggingOutWa] = useState(false);
  const [fbAutoDetect, setFbAutoDetect] = useState(true);
  const [debounceMs, setDebounceMs] = useState("2800");
  const [autoPauseEnabled, setAutoPauseEnabled] = useState(true);
  const [autoPauseMinutes, setAutoPauseMinutes] = useState("60");
  const [sendCooldownEnabled, setSendCooldownEnabled] = useState(true);
  const [sendCooldownSeconds, setSendCooldownSeconds] = useState("3");
  const [followUpCooldownSeconds, setFollowUpCooldownSeconds] = useState("8");

  // Kontak & Follow-Up
  const [autoSaveContactEnabled, setAutoSaveContactEnabled] = useState(false);
  const [autoSaveContactTrigger, setAutoSaveContactTrigger] = useState<
    "on_order" | "on_name_known" | "on_new_chat"
  >("on_order");
  const [autoSaveContactFormat, setAutoSaveContactFormat] = useState("SD - {nama}");
  const [autoSaveContactAddressbook, setAutoSaveContactAddressbook] = useState(true);
  const [autoFollowUpEnabled, setAutoFollowUpEnabled] = useState(false);
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [autoLabelRules, setAutoLabelRules] = useState<AutoLabelRule[]>([]);
  const [followUpLayers, setFollowUpLayers] = useState<
    Array<{ id: string; delayMinutes: number; mode: "manual" | "ai"; message: string }>
  >([
    {
      id: "layer-1",
      delayMinutes: 30,
      mode: "ai",
      message: "Tanyakan dengan ramah apakah ada yang ingin ditanyakan sesuai pertanyaan terakhir customer.",
    },
    {
      id: "layer-2",
      delayMinutes: 180,
      mode: "manual",
      message:
        "Halo Kak {nama}, stoknya hari ini masih ready ya. Kalau mau dikirim hari ini boleh kabari aja 🙏🏻",
    },
  ]);

  // LLM Config
  const [hasEnvDefaultKey, setHasEnvDefaultKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [endpointMode, setEndpointMode] = useState<"default" | "manual">("default");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [model, setModel] = useState("deepseek-chat");
  const [scannedModels, setScannedModels] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Backup & Save
  const [saving, setSaving] = useState(false);
  const [includeMediaBackup, setIncludeMediaBackup] = useState(true);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [clearingContactsChats, setClearingContactsChats] = useState(false);
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [backupInfo, setBackupInfo] = useState<{
    dbSizeBytes: number;
    knowledgeCount: number;
    mediaCount: number;
    mediaSizeBytes: number;
  } | null>(null);
  const initialLoadedRef = useRef(false);

  const runModelScan = useCallback(
    async (opts?: { key?: string; url?: string; silent?: boolean }) => {
      setScanning(true);
      setScanError(null);
      try {
        const res = await api.scanModels({
          apiKey: opts?.key ?? apiKey,
          baseUrl: opts?.url ?? baseUrl,
        });
        setScannedModels(res.models);
        if (res.models.length > 0 && !res.models.includes(model)) {
          const preferred = res.models.includes("deepseek-chat")
            ? "deepseek-chat"
            : res.models[0];
          setModel(preferred);
        }
        if (!opts?.silent) {
          toast({
            type: "success",
            title: `Ditemukan ${res.models.length} model`,
            description: "Daftar model berhasil diperbarui dari endpoint.",
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Gagal scan model";
        setScanError(msg);
      } finally {
        setScanning(false);
      }
    },
    [apiKey, baseUrl, model, toast]
  );

  useEffect(() => {
    void api.getSettings().then(({ settings, meta }) => {
      setBotEnabled(settings.bot_enabled !== "false");
      setSyncFullHistory(settings.sync_full_history !== "false");
      setFbAutoDetect(settings.fb_auto_detect !== "false");

      setAutoSaveContactEnabled(settings.auto_save_contact_enabled === "true");
      const trig = settings.auto_save_contact_trigger;
      if (trig === "on_order" || trig === "on_name_known" || trig === "on_new_chat") {
        setAutoSaveContactTrigger(trig);
      }
      if (settings.auto_save_contact_format) {
        setAutoSaveContactFormat(settings.auto_save_contact_format);
      }
      setAutoSaveContactAddressbook(settings.auto_save_contact_addressbook !== "false");

      setAutoFollowUpEnabled(settings.auto_followup_enabled === "true");
      if (settings.auto_followup_rules) {
        try {
          const parsed = JSON.parse(settings.auto_followup_rules) as Array<{
            id?: string;
            delayMinutes?: number;
            mode?: "manual" | "ai";
            message?: string;
          }>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            setFollowUpLayers(
              parsed.map((item, idx) => ({
                id: String(item.id ?? `layer-${idx + 1}`),
                delayMinutes: Math.min(1440, Math.max(1, Number(item.delayMinutes ?? 30) || 30)),
                mode: item.mode === "ai" ? "ai" : "manual",
                message: String(item.message ?? ""),
              }))
            );
          }
        } catch {
          // keep default layers
        }
      }

      if (settings.debounce_ms) setDebounceMs(settings.debounce_ms);
      setAutoPauseEnabled(settings.auto_pause_enabled !== "false");
      if (settings.auto_pause_minutes) setAutoPauseMinutes(settings.auto_pause_minutes);
      setSendCooldownEnabled(settings.send_cooldown_enabled !== "false");
      if (settings.send_cooldown_seconds) setSendCooldownSeconds(settings.send_cooldown_seconds);
      if (settings.followup_cooldown_seconds) {
        setFollowUpCooldownSeconds(settings.followup_cooldown_seconds);
      }

      setHasEnvDefaultKey(Boolean(meta?.hasEnvDefaultKey));
      setApiKey(settings.llm_api_key ?? "");

      const savedUrl = settings.llm_base_url || meta?.defaultBaseUrl || DEFAULT_BASE_URL;
      setBaseUrl(savedUrl);
      setEndpointMode(savedUrl !== DEFAULT_BASE_URL ? "manual" : "default");

      if (settings.llm_model) setModel(settings.llm_model);
      if (settings.auto_labeling_rules) {
        try {
          const parsed = JSON.parse(settings.auto_labeling_rules) as Array<Partial<AutoLabelRule>>;
          if (Array.isArray(parsed)) {
            setAutoLabelRules(
              parsed.map((r, idx) => ({
                id: String(r.id ?? `rule-${idx + 1}`),
                enabled: r.enabled !== false,
                trigger: (r.trigger ?? "on_keyword") as AutoLabelTrigger,
                triggerValue: String(r.triggerValue ?? ""),
                labelName: String(r.labelName ?? ""),
                removeLabelName: String(r.removeLabelName ?? ""),
              }))
            );
          }
        } catch {
          // ignore
        }
      }
      initialLoadedRef.current = true;
    });
    void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    void api.getBackupInfo().then(setBackupInfo).catch(() => {});

    const socket = getSocket();
    const onLabelsUpdated = ({ labels }: { labels: WaLabel[] }) => {
      setWaLabels(labels);
    };
    const onSettingsUpdated = ({ settings }: { settings: Record<string, string> }) => {
      setBotEnabled(settings.bot_enabled !== "false");
      setFbAutoDetect(settings.fb_auto_detect !== "false");
      if (settings.auto_labeling_rules) {
        try {
          const parsed = JSON.parse(settings.auto_labeling_rules) as Array<Partial<AutoLabelRule>>;
          if (Array.isArray(parsed)) {
            setAutoLabelRules(
              parsed.map((r, idx) => ({
                id: String(r.id ?? `rule-${idx + 1}`),
                enabled: r.enabled !== false,
                trigger: (r.trigger ?? "on_keyword") as AutoLabelTrigger,
                triggerValue: String(r.triggerValue ?? ""),
                labelName: String(r.labelName ?? ""),
                removeLabelName: String(r.removeLabelName ?? ""),
              }))
            );
          }
        } catch {
          // ignore
        }
      }
    };
    const onConnect = () => {
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
      void api.getBackupInfo().then(setBackupInfo).catch(() => {});
    };

    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("connect", onConnect);

    return () => {
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("connect", onConnect);
    };
  }, []);

  useEffect(() => {
    if (!initialLoadedRef.current) return;
    if (apiKey.trim().length < 12) return;

    const timer = setTimeout(() => {
      void runModelScan({ key: apiKey, url: baseUrl, silent: true });
    }, 700);

    return () => clearTimeout(timer);
  }, [apiKey, baseUrl, runModelScan]);

  const handleEndpointModeChange = (mode: "default" | "manual") => {
    setEndpointMode(mode);
    if (mode === "default") {
      setBaseUrl(DEFAULT_BASE_URL);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await api.updateSettings({
        bot_enabled: String(botEnabled),
        sync_full_history: String(syncFullHistory),
        fb_auto_detect: String(fbAutoDetect),
        auto_save_contact_enabled: String(autoSaveContactEnabled),
        auto_save_contact_trigger: autoSaveContactTrigger,
        auto_save_contact_format: autoSaveContactFormat.trim() || "SD - {nama}",
        auto_save_contact_addressbook: String(autoSaveContactAddressbook),
        auto_followup_enabled: String(autoFollowUpEnabled),
        auto_followup_rules: JSON.stringify(
          followUpLayers
            .map((l) => ({
              id: l.id,
              delayMinutes: Math.min(1440, Math.max(1, l.delayMinutes || 1)),
              mode: l.mode,
              message: l.message.trim(),
            }))
            .filter((l) => l.mode === "ai" || l.message.length > 0)
        ),
        debounce_ms: debounceMs,
        auto_pause_enabled: String(autoPauseEnabled),
        auto_pause_minutes: autoPauseMinutes,
        send_cooldown_enabled: String(sendCooldownEnabled),
        send_cooldown_seconds: sendCooldownSeconds,
        followup_cooldown_seconds: followUpCooldownSeconds,
        llm_api_key: apiKey.trim(),
        llm_base_url:
          endpointMode === "manual" ? baseUrl.trim() || DEFAULT_BASE_URL : DEFAULT_BASE_URL,
        llm_model: model.trim() || "deepseek-chat",
        auto_labeling_rules: JSON.stringify(
          autoLabelRules
            .map((r) => ({
              ...r,
              triggerValue: r.triggerValue.trim(),
              labelName: r.labelName.trim(),
              removeLabelName: r.removeLabelName.trim(),
            }))
            .filter((r) => r.labelName.length > 0)
        ),
      });
      toast({
        type: "success",
        title: "Pengaturan disimpan",
        description: "Semua konfigurasi langsung aktif.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const modelOptions = Array.from(
    new Set([...(scannedModels.length > 0 ? scannedModels : ["deepseek-chat", "deepseek-reasoner"]), model])
  ).filter(Boolean);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={activeSubTab}
          onChange={setActiveSubTab}
          options={[
            { value: "connection_ai", label: "Koneksi & AI" },
            { value: "automation", label: "Perilaku Bot" },
            { value: "contacts_followup", label: "Kontak & Follow-Up" },
            { value: "auto_labeling", label: "Auto-Labeling" },
            { value: "backup", label: "Backup & Data" },
          ]}
        />
      </div>

      <form onSubmit={handleSave} className="space-y-6">
        {activeSubTab === "connection_ai" && (
          <div className="grid gap-6 lg:grid-cols-12">
            {/* Left: Konfigurasi AI */}
            <div className="lg:col-span-7">
              <Card>
                <CardHeader className="flex flex-row items-center gap-2">
                  <KeyRound className="h-4 w-4 text-primary" />
                  <div>
                    <CardTitle>Konfigurasi AI (DeepSeek / OpenAI-Compatible)</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Masukkan API key Anda, daftar model akan terdeteksi otomatis.
                    </p>
                  </div>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium">API Key</label>
                      {hasEnvDefaultKey && !apiKey.trim() && (
                        <Badge variant="secondary" className="text-[11px]">
                          Menggunakan key default dari .env
                        </Badge>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <div className="relative flex-1">
                        <Input
                          type={showKey ? "text" : "password"}
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="pr-10 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                          title={showKey ? "Sembunyikan" : "Tampilkan"}
                        >
                          {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => void runModelScan()}
                        disabled={scanning}
                      >
                        {scanning ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                          <RefreshCw className="h-4 w-4" />
                        )}
                        Scan Model
                      </Button>
                    </div>
                    {scanError && <p className="text-xs text-destructive">{scanError}</p>}
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Endpoint Base URL</label>
                    <div className="flex items-center justify-between gap-3">
                      <SegmentedControl
                        value={endpointMode}
                        onChange={handleEndpointModeChange}
                        options={[
                          { value: "default", label: "DeepSeek Default" },
                          { value: "manual", label: "Manual URL" },
                        ]}
                      />
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {endpointMode === "default" ? DEFAULT_BASE_URL : baseUrl}
                      </span>
                    </div>

                    {endpointMode === "manual" && (
                      <Input
                        value={baseUrl}
                        onChange={(e) => setBaseUrl(e.target.value)}
                        placeholder="https://api.deepseek.com"
                        className="font-mono text-xs"
                      />
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <label className="text-sm font-medium">Pilih Model</label>
                      {scannedModels.length > 0 && (
                        <span className="text-xs text-primary">
                          {scannedModels.length} model tersedia
                        </span>
                      )}
                    </div>
                    <select
                      value={model}
                      onChange={(e) => setModel(e.target.value)}
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {modelOptions.map((m) => (
                        <option key={m} value={m}>
                          {m}
                        </option>
                      ))}
                    </select>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Right: Koneksi WhatsApp & QR */}
            <div className="lg:col-span-5">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Smartphone className="h-4 w-4 text-primary" />
                    <div>
                      <CardTitle>Koneksi WhatsApp &amp; QR (Baileys)</CardTitle>
                      <p className="text-xs text-muted-foreground">
                        Hubungkan nomor CS WhatsApp toko.
                      </p>
                    </div>
                  </div>
                  <Badge variant={waState.status === "connected" ? "default" : "secondary"}>
                    {WA_STATUS_LABELS[waState.status]}
                  </Badge>
                </CardHeader>
                <CardContent className="flex flex-col items-center gap-4">
                  {waState.status === "qr" && waState.qr && (
                    <>
                      <div className="rounded-xl border border-border bg-white p-4 shadow-xs">
                        <QRCodeSVG value={waState.qr} size={230} />
                      </div>
                      <div className="space-y-1 text-center text-xs text-muted-foreground">
                        <p className="font-medium text-foreground">Cara Scan QR Code:</p>
                        <p>1. Buka WhatsApp di HP &rarr; Perangkat Tertaut.</p>
                        <p>2. Ketuk &ldquo;Tautkan Perangkat&rdquo; lalu arahkan kamera ke QR.</p>
                      </div>
                    </>
                  )}

                  {waState.status === "connected" && (
                    <div className="flex w-full flex-col items-center gap-3 rounded-md border border-border p-4 text-center">
                      <CheckCircle2 className="h-10 w-10 text-primary" />
                      <div>
                        <p className="text-sm font-semibold">{waState.name ?? "WhatsApp Terhubung"}</p>
                        <p className="text-xs text-muted-foreground">Nomor: {waState.phone ?? "-"}</p>
                      </div>

                      {!confirmLogoutOpen ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            setClearDataOnLogout(false);
                            setConfirmLogoutOpen(true);
                          }}
                        >
                          <LogOut className="h-4 w-4" />
                          Putuskan &amp; Ganti Nomor
                        </Button>
                      ) : (
                        <div className="w-full space-y-2.5 rounded-md border border-border bg-secondary/20 p-3 text-left">
                          <p className="text-xs font-semibold">Konfirmasi Putuskan WhatsApp</p>
                          <label className="flex cursor-pointer items-start gap-2 text-xs">
                            <input
                              type="checkbox"
                              checked={clearDataOnLogout}
                              onChange={(e) => setClearDataOnLogout(e.target.checked)}
                              className="mt-0.5 h-3.5 w-3.5 rounded border-input accent-destructive"
                            />
                            <span className="text-muted-foreground">
                              <strong className="text-foreground">Sekaligus bersihkan data kontak &amp; chat</strong>{" "}
                              (hapus riwayat chat &amp; kontak lama di aplikasi sebelum ganti nomor).
                            </span>
                          </label>
                          <div className="flex gap-2 pt-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="flex-1"
                              disabled={loggingOutWa}
                              onClick={() => setConfirmLogoutOpen(false)}
                            >
                              Batal
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              className={
                                clearDataOnLogout
                                  ? "flex-1 bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                  : "flex-1"
                              }
                              disabled={loggingOutWa}
                              onClick={async () => {
                                setLoggingOutWa(true);
                                try {
                                  await onLogoutWa(clearDataOnLogout);
                                  setConfirmLogoutOpen(false);
                                } finally {
                                  setLoggingOutWa(false);
                                }
                              }}
                            >
                              {loggingOutWa ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <LogOut className="h-4 w-4" />
                              )}
                              {clearDataOnLogout ? "Putuskan & Hapus Data" : "Putuskan Saja"}
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {waState.status === "connecting" && (
                    <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                      Menghubungkan ke server WhatsApp...
                    </div>
                  )}

                  {waState.status === "disconnected" && (
                    <div className="flex w-full flex-col items-center gap-3 rounded-md border border-border p-4 text-center">
                      <QrCode className="h-10 w-10 text-muted-foreground/60" />
                      <p className="text-sm text-muted-foreground">WhatsApp belum terhubung.</p>
                      <div className="flex flex-wrap justify-center gap-2">
                        <Button type="button" size="sm" onClick={onConnectWa}>
                          <RefreshCw className="h-4 w-4" />
                          Buat QR &amp; Hubungkan
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => void onLogoutWa(false)}
                        >
                          <LogOut className="h-4 w-4" />
                          Reset Sesi
                        </Button>
                      </div>
                    </div>
                  )}

                  <div className="flex w-full items-center justify-between gap-3 rounded-md border border-border bg-muted/20 p-3">
                    <div className="space-y-0.5">
                      <p className="text-xs font-medium">Sinkronisasi Kontak &amp; Riwayat Chat Penuh</p>
                      <p className="text-[11px] text-muted-foreground">
                        Menarik kontak &amp; riwayat chat dari HP utama saat scan QR (tidak memicu balasan AI). Jika sudah terhubung sebelumnya, klik Putuskan lalu scan QR ulang.
                      </p>
                    </div>
                    <Switch
                      checked={syncFullHistory}
                      onCheckedChange={setSyncFullHistory}
                    />
                  </div>
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {activeSubTab === "automation" && (
          <div className="max-w-2xl">
            <Card>
              <CardHeader>
                <CardTitle>Perilaku Bot WhatsApp</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Aktifkan Auto-Reply AI</p>
                    <p className="text-xs text-muted-foreground">
                      Matikan sementara jika seluruh CS ditangani manual.
                    </p>
                  </div>
                  <Switch checked={botEnabled} onCheckedChange={setBotEnabled} />
                </div>

                <div className="flex items-center justify-between rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Deteksi Otomatis Iklan FB (CTWA)</p>
                    <p className="text-xs text-muted-foreground">
                      Otomatis membaca metadata iklan Facebook dari pesan masuk pelanggan.
                    </p>
                  </div>
                  <Switch checked={fbAutoDetect} onCheckedChange={setFbAutoDetect} />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Jeda Debouncer (ms)</label>
                    <Input
                      type="number"
                      min={0}
                      max={15000}
                      value={debounceMs}
                      onChange={(e) => setDebounceMs(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      Penggabungan chat beruntun (rekomendasi: 2500–3500 ms).
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-sm font-medium">Auto-Aktifkan AI Kembali (menit)</label>
                      <Switch
                        checked={autoPauseEnabled}
                        onCheckedChange={setAutoPauseEnabled}
                      />
                    </div>
                    <Input
                      type="number"
                      min={1}
                      max={1440}
                      disabled={!autoPauseEnabled}
                      value={autoPauseMinutes}
                      onChange={(e) => setAutoPauseMinutes(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      {autoPauseEnabled
                        ? "Setelah admin membalas manual, AI otomatis aktif kembali setelah durasi ini."
                        : "Nonaktif — AI tetap dijeda permanen sampai admin menekan Lanjutkan AI."}
                    </p>
                  </div>
                </div>

                <div className="space-y-3 border-t border-border pt-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">Cooldown &amp; Antrean Pengiriman Global</p>
                      <p className="text-xs text-muted-foreground">
                        Beri jeda antar pengiriman AI &amp; follow-up (Auto-Reply diprioritaskan) agar aman dari spam WA dan rate-limit API.
                      </p>
                    </div>
                    <Switch
                      checked={sendCooldownEnabled}
                      onCheckedChange={setSendCooldownEnabled}
                    />
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Jeda Antar Auto-Reply AI (detik)</label>
                      <Input
                        type="number"
                        min={0}
                        max={60}
                        disabled={!sendCooldownEnabled}
                        value={sendCooldownSeconds}
                        onChange={(e) => setSendCooldownSeconds(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Rekomendasi: 2–5 detik (+ jitter acak).
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Jeda Antar Auto Follow-Up (detik)</label>
                      <Input
                        type="number"
                        min={1}
                        max={120}
                        disabled={!sendCooldownEnabled}
                        value={followUpCooldownSeconds}
                        onChange={(e) => setFollowUpCooldownSeconds(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Rekomendasi: 5–15 detik agar tidak mengirim massal bersamaan.
                      </p>
                    </div>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {activeSubTab === "contacts_followup" && (
          <div className="grid gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Auto-Simpan Kontak ke WhatsApp Device Utama</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Aktifkan Auto-Simpan Kontak</p>
                    <p className="text-xs text-muted-foreground">
                      Otomatis menyinkronkan nomor &amp; nama pelanggan ke kontak WhatsApp HP utama.
                    </p>
                  </div>
                  <Switch
                    checked={autoSaveContactEnabled}
                    onCheckedChange={setAutoSaveContactEnabled}
                  />
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-medium text-foreground">
                    Pilihan Trigger Penyimpanan (pilih salah satu)
                  </p>
                  <div className="grid gap-2">
                    {(
                      [
                        {
                          id: "on_order",
                          title: "Saat Order Masuk",
                          desc: "Disarankan — simpan otomatis saat data pesanan pelanggan lengkap & tercatat.",
                        },
                        {
                          id: "on_name_known",
                          title: "Saat Nama Customer Diketahui",
                          desc: "Simpan otomatis saat pelanggan punya nama profil WA atau diubah oleh admin.",
                        },
                        {
                          id: "on_new_chat",
                          title: "Setiap Chat Baru Masuk",
                          desc: "Langsung simpan otomatis begitu ada chat pertama kali masuk dari nomor baru.",
                        },
                      ] as const
                    ).map((opt) => {
                      const selected = autoSaveContactTrigger === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAutoSaveContactTrigger(opt.id)}
                          className={`flex items-start gap-2.5 rounded-md border p-2.5 text-left transition-colors ${
                            selected
                              ? "border-primary bg-primary/5"
                              : "border-border hover:bg-accent/50"
                          }`}
                        >
                          <span
                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                              selected ? "border-primary" : "border-muted-foreground/50"
                            }`}
                          >
                            {selected && <span className="h-2 w-2 rounded-full bg-primary" />}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-foreground">
                              {opt.title}
                            </span>
                            <span className="block text-[11px] text-muted-foreground">
                              {opt.desc}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-3 border-t border-border pt-3">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Format Nama Kontak</label>
                    <Input
                      value={autoSaveContactFormat}
                      onChange={(e) => setAutoSaveContactFormat(e.target.value)}
                      placeholder="SD - {nama}"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Gunakan <code>{"{nama}"}</code> atau <code>{"{nomor}"}</code>. Contoh:{" "}
                      <code>SD - {"{nama}"}</code>
                    </p>
                  </div>

                  <div className="flex items-center justify-between rounded-md border border-border/70 bg-secondary/20 px-3 py-2">
                    <div className="pr-2">
                      <p className="text-xs font-medium">Sinkronkan ke Buku Telepon HP</p>
                      <p className="text-[11px] text-muted-foreground">
                        Aktifkan <code>saveOnPrimaryAddressbook</code> di WA HP utama.
                      </p>
                    </div>
                    <Switch
                      checked={autoSaveContactAddressbook}
                      onCheckedChange={setAutoSaveContactAddressbook}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-primary" />
                  <div>
                    <CardTitle>Auto Follow-Up Terjadwal</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Follow-up bertahap otomatis jika pelanggan belum membalas (maks 24 jam/layer).
                    </p>
                  </div>
                </div>
                <Switch
                  checked={autoFollowUpEnabled}
                  onCheckedChange={setAutoFollowUpEnabled}
                />
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-muted-foreground">
                    Total {followUpLayers.length} layer follow-up
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setFollowUpLayers((prev) => [
                        ...prev,
                        {
                          id: `layer-${Date.now().toString(36)}`,
                          delayMinutes: 60,
                          mode: "ai",
                          message:
                            "Ingatkan dengan ramah sesuai konteks percakapan terakhir customer.",
                        },
                      ])
                    }
                  >
                    <Plus className="h-3.5 w-3.5" /> Tambah Layer
                  </Button>
                </div>

                <div className="space-y-3">
                  {followUpLayers.map((layer, idx) => {
                    const hours = Math.floor(layer.delayMinutes / 60);
                    const mins = layer.delayMinutes % 60;
                    const updateDelay = (newHours: number, newMins: number) => {
                      const h = Math.min(24, Math.max(0, Number.isFinite(newHours) ? newHours : 0));
                      const m =
                        h === 24
                          ? 0
                          : Math.min(59, Math.max(0, Number.isFinite(newMins) ? newMins : 0));
                      const total = Math.min(1440, Math.max(1, h * 60 + m));
                      setFollowUpLayers((prev) =>
                        prev.map((item) =>
                          item.id === layer.id ? { ...item, delayMinutes: total } : item
                        )
                      );
                    };

                    return (
                      <div
                        key={layer.id}
                        className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold">
                            Layer #{idx + 1}{" "}
                            <span className="font-normal text-muted-foreground">
                              ({idx === 0 ? "setelah balasan bot terakhir" : `setelah Layer #${idx}`})
                            </span>
                          </span>
                          {followUpLayers.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setFollowUpLayers((prev) =>
                                  prev.filter((item) => item.id !== layer.id)
                                )
                              }
                              className="inline-flex items-center gap-1 text-xs text-destructive hover:underline"
                            >
                              <Trash2 className="h-3.5 w-3.5" /> Hapus
                            </button>
                          )}
                        </div>

                        <div className="grid grid-cols-2 gap-2 sm:max-w-xs">
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Jam (0–24)
                            </label>
                            <Input
                              type="number"
                              min={0}
                              max={24}
                              value={hours}
                              onChange={(e) => updateDelay(Number(e.target.value), mins)}
                              className="h-8 text-xs"
                            />
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-muted-foreground">
                              Menit (0–59)
                            </label>
                            <Input
                              type="number"
                              min={0}
                              max={59}
                              disabled={hours >= 24}
                              value={mins}
                              onChange={(e) => updateDelay(hours, Number(e.target.value))}
                              className="h-8 text-xs"
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Mode Pesan Follow-Up
                          </label>
                          <div>
                            <SegmentedControl
                              value={layer.mode}
                              onChange={(val) =>
                                setFollowUpLayers((prev) =>
                                  prev.map((item) =>
                                    item.id === layer.id ? { ...item, mode: val } : item
                                  )
                                )
                              }
                              options={[
                                { value: "ai", label: "AI (Sesuai Konteks)" },
                                { value: "manual", label: "Manual (Template)" },
                              ]}
                            />
                          </div>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {layer.mode === "ai" ? (
                              "Arahan / Fokus Follow-Up AI (opsional)"
                            ) : (
                              <>
                                Pesan Template (gunakan <code>{"{nama}"}</code> untuk nama customer)
                              </>
                            )}
                          </label>
                          <Textarea
                            value={layer.message}
                            onChange={(e) =>
                              setFollowUpLayers((prev) =>
                                prev.map((item) =>
                                  item.id === layer.id ? { ...item, message: e.target.value } : item
                                )
                              )
                            }
                            className="min-h-[64px] text-xs"
                            placeholder={
                              layer.mode === "ai"
                                ? "Contoh: Ingatkan promo atau paket yang sempat ditanyakan customer..."
                                : "Halo Kak {nama}, ..."
                            }
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>

                <p className="text-[11px] text-muted-foreground">
                  Berhenti otomatis jika pelanggan membalas, chat dijeda admin, atau status sudah{" "}
                  <strong>Sudah Pesan</strong> / <strong>Butuh Admin</strong> (aktif 48 jam terakhir).
                </p>
              </CardContent>
            </Card>
          </div>
        )}

        {activeSubTab === "auto_labeling" && (
          <div className="max-w-4xl">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-primary" />
                  <div>
                    <CardTitle>Aturan Auto-Labeling (Daftar WA)</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Atur kapan sistem otomatis memasang atau melepas label WhatsApp Business berdasarkan trigger tertentu.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setAutoLabelRules((prev) => [
                      ...prev,
                      {
                        id: `rule-${Date.now().toString(36)}`,
                        enabled: true,
                        trigger: "on_keyword",
                        triggerValue: "",
                        labelName: waLabels[0]?.name ?? "",
                        removeLabelName: "",
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Tambah Aturan
                </Button>
              </CardHeader>
              <CardContent className="space-y-3">
                {autoLabelRules.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    Belum ada aturan auto-labeling. Klik <strong>Tambah Aturan</strong> untuk membuat trigger labeling otomatis.
                  </div>
                ) : (
                  autoLabelRules.map((rule, idx) => (
                    <div
                      key={rule.id}
                      className="space-y-3 rounded-lg border border-border bg-secondary/20 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold">Aturan #{idx + 1}</span>
                        <div className="flex items-center gap-3">
                          <Switch
                            checked={rule.enabled}
                            onCheckedChange={(val) =>
                              setAutoLabelRules((prev) =>
                                prev.map((r) => (r.id === rule.id ? { ...r, enabled: val } : r))
                              )
                            }
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setAutoLabelRules((prev) => prev.filter((r) => r.id !== rule.id))
                            }
                            className="inline-flex items-center gap-1 text-xs text-destructive hover:underline"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Hapus
                          </button>
                        </div>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Trigger Pemicu
                          </label>
                          <select
                            value={rule.trigger}
                            onChange={(e) => {
                              const nextTrig = e.target.value as AutoLabelTrigger;
                              setAutoLabelRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id
                                    ? {
                                        ...r,
                                        trigger: nextTrig,
                                        triggerValue:
                                          nextTrig === "on_status"
                                            ? "ORDERED"
                                            : nextTrig === "on_followup_layer" ||
                                                nextTrig === "on_crm_layer"
                                              ? "1"
                                              : "",
                                      }
                                    : r
                                )
                              );
                            }}
                            className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="on_new_chat">Chat Baru Masuk</option>
                            <option value="on_keyword">Kata Kunci Pesan</option>
                            <option value="on_status">Perubahan Status Funnel</option>
                            <option value="on_order">Order Masuk (save_order)</option>
                            <option value="on_followup_layer">Auto Follow-Up Layer #</option>
                            <option value="on_crm_layer">CRM Layer # Terkirim</option>
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {rule.trigger === "on_keyword"
                              ? "Kata Kunci (pisah koma)"
                              : rule.trigger === "on_status"
                                ? "Pilih Status"
                                : rule.trigger === "on_followup_layer" ||
                                    rule.trigger === "on_crm_layer"
                                  ? "Nomor Layer (kosong = semua)"
                                  : "Kondisi"}
                          </label>
                          {rule.trigger === "on_status" ? (
                            <select
                              value={rule.triggerValue}
                              onChange={(e) =>
                                setAutoLabelRules((prev) =>
                                  prev.map((r) =>
                                    r.id === rule.id ? { ...r, triggerValue: e.target.value } : r
                                  )
                                )
                              }
                              className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                            >
                              {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => (
                                <option key={s} value={s}>
                                  {LEAD_STATUS_LABELS[s]}
                                </option>
                              ))}
                            </select>
                          ) : rule.trigger === "on_new_chat" || rule.trigger === "on_order" ? (
                            <Input
                              disabled
                              value="Otomatis saat kejadian"
                              className="h-8 text-xs opacity-70"
                            />
                          ) : (
                            <Input
                              value={rule.triggerValue}
                              onChange={(e) =>
                                setAutoLabelRules((prev) =>
                                  prev.map((r) =>
                                    r.id === rule.id ? { ...r, triggerValue: e.target.value } : r
                                  )
                                )
                              }
                              placeholder={
                                rule.trigger === "on_keyword"
                                  ? "beli, pesan, cod, harga"
                                  : "1"
                              }
                              className="h-8 text-xs"
                            />
                          )}
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Pasang Label WA
                          </label>
                          <select
                            value={rule.labelName}
                            onChange={(e) =>
                              setAutoLabelRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id ? { ...r, labelName: e.target.value } : r
                                )
                              )
                            }
                            className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="">-- Pilih Label --</option>
                            {waLabels.map((lb) => (
                              <option key={lb.id} value={lb.name}>
                                {lb.name}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Lepas Label (opsional)
                          </label>
                          <select
                            value={rule.removeLabelName}
                            onChange={(e) =>
                              setAutoLabelRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id
                                    ? { ...r, removeLabelName: e.target.value }
                                    : r
                                )
                              )
                            }
                            className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                          >
                            <option value="">Tidak ada</option>
                            {waLabels.map((lb) => (
                              <option key={lb.id} value={lb.name}>
                                {lb.name}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </CardContent>
            </Card>
          </div>
        )}

        {activeSubTab === "backup" && (
          <div className="grid max-w-4xl gap-6 lg:grid-cols-2">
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

                <Button
                  type="button"
                  variant="outline"
                  className="w-full"
                  disabled={downloadingBackup}
                  onClick={async () => {
                    setDownloadingBackup(true);
                    try {
                      const res = await fetch(
                        `/api/backup/download?includeMedia=${String(includeMediaBackup)}`
                      );
                      if (!res.ok) throw new Error("Gagal mengunduh backup");
                      const blob = await res.blob();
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
                    }
                  }}
                >
                  {downloadingBackup ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Download className="h-4 w-4" />
                  )}
                  {downloadingBackup ? "Menyiapkan ZIP..." : "Unduh Backup (.zip)"}
                </Button>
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
                  <p className="mt-1">• Semua kontak/prospek &amp; label chat di aplikasi</p>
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
        )}

        {activeSubTab !== "backup" && (
          <div>
            <Button type="submit" disabled={saving}>
              <Save className="h-4 w-4" />
              {saving ? "Menyimpan..." : "Simpan Semua Pengaturan"}
            </Button>
          </div>
        )}
      </form>
    </div>
  );
}
