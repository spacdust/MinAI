import { useCallback, useEffect, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LogOut,
  QrCode,
  RefreshCw,
  Save,
  Smartphone,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import { api } from "@/services/api";
import { WA_STATUS_LABELS } from "@/utils/labels";
import type { WaStatusSnapshot } from "@/types";

const DEFAULT_BASE_URL = "https://api.deepseek.com";

interface SettingsPageProps {
  waState: WaStatusSnapshot;
  onConnectWa: () => void;
  onLogoutWa: () => void;
}

export function SettingsPage({ waState, onConnectWa, onLogoutWa }: SettingsPageProps) {
  const { toast } = useToast();
  const [botEnabled, setBotEnabled] = useState(true);
  const [fbAutoDetect, setFbAutoDetect] = useState(true);
  const [autoSaveContactEnabled, setAutoSaveContactEnabled] = useState(false);
  const [autoSaveContactTrigger, setAutoSaveContactTrigger] = useState<
    "on_order" | "on_name_known" | "on_new_chat"
  >("on_order");
  const [autoSaveContactFormat, setAutoSaveContactFormat] = useState("SD - {nama}");
  const [autoSaveContactAddressbook, setAutoSaveContactAddressbook] = useState(true);
  const [debounceMs, setDebounceMs] = useState("2800");
  const [autoPauseMinutes, setAutoPauseMinutes] = useState("60");

  const [hasEnvDefaultKey, setHasEnvDefaultKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);

  const [endpointMode, setEndpointMode] = useState<"default" | "manual">("default");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);

  const [model, setModel] = useState("deepseek-chat");
  const [scannedModels, setScannedModels] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [saving, setSaving] = useState(false);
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
      if (settings.debounce_ms) setDebounceMs(settings.debounce_ms);
      if (settings.auto_pause_minutes) setAutoPauseMinutes(settings.auto_pause_minutes);

      setHasEnvDefaultKey(Boolean(meta?.hasEnvDefaultKey));
      setApiKey(settings.llm_api_key ?? "");

      const savedUrl = settings.llm_base_url || meta?.defaultBaseUrl || DEFAULT_BASE_URL;
      setBaseUrl(savedUrl);
      setEndpointMode(savedUrl !== DEFAULT_BASE_URL ? "manual" : "default");

      if (settings.llm_model) setModel(settings.llm_model);
      initialLoadedRef.current = true;
    });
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
        fb_auto_detect: String(fbAutoDetect),
        auto_save_contact_enabled: String(autoSaveContactEnabled),
        auto_save_contact_trigger: autoSaveContactTrigger,
        auto_save_contact_format: autoSaveContactFormat.trim() || "SD - {nama}",
        auto_save_contact_addressbook: String(autoSaveContactAddressbook),
        debounce_ms: debounceMs,
        auto_pause_minutes: autoPauseMinutes,
        llm_api_key: apiKey.trim(),
        llm_base_url:
          endpointMode === "manual" ? baseUrl.trim() || DEFAULT_BASE_URL : DEFAULT_BASE_URL,
        llm_model: model.trim() || "deepseek-chat",
      });
      toast({
        type: "success",
        title: "Pengaturan disimpan",
        description: "Konfigurasi LLM dan perilaku bot langsung aktif.",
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

  const keyReady = Boolean(apiKey.trim() || hasEnvDefaultKey);

  return (
    <div className="grid w-full gap-6 lg:grid-cols-12 lg:items-start">
      <form onSubmit={handleSave} className="space-y-6 lg:col-span-7">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <CardTitle>Konfigurasi AI (DeepSeek / OpenAI-Compatible)</CardTitle>
            </div>
            <Badge variant={keyReady ? "default" : "destructive"}>
              {keyReady ? "Kunci API Siap" : "Kunci API Wajib Diisi"}
            </Badge>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">
                Kunci API (API Key) <span className="text-destructive">*</span>
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showKey ? "text" : "password"}
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      hasEnvDefaultKey
                        ? "Terisi dari .env (atau ketik kunci API baru di sini)"
                        : "sk-xxxxxxxxxxxxxxxxxxxxxxxx"
                    }
                    required={!hasEnvDefaultKey}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-2.5 top-2.5 text-muted-foreground hover:text-foreground"
                    aria-label="Tampilkan atau sembunyikan kunci API"
                  >
                    {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void runModelScan()}
                  disabled={scanning || (!apiKey.trim() && !hasEnvDefaultKey)}
                >
                  {scanning ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <RefreshCw className="h-4 w-4" />
                  )}
                  Pindai Model
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                Setelah kunci API diisi atau ditempel, daftar model yang tersedia otomatis dipindai dari endpoint.
              </p>
            </div>

            <div className="space-y-2">
              <label className="text-sm font-medium">URL Endpoint API</label>
              <div>
                <SegmentedControl
                  value={endpointMode}
                  onChange={handleEndpointModeChange}
                  options={[
                    { value: "default", label: `Bawaan DeepSeek (${DEFAULT_BASE_URL})` },
                    { value: "manual", label: "URL Endpoint Manual" },
                  ]}
                />
              </div>
              {endpointMode === "manual" && (
                <Input
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com atau URL custom OpenAI-compatible"
                />
              )}
            </div>

            <div className="space-y-1.5">
              <label className="text-sm font-medium">Model AI Aktif</label>
              {scannedModels.length > 0 ? (
                <select
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-2xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {!scannedModels.includes(model) && model && (
                    <option value={model}>{model} (saat ini)</option>
                  )}
                  {scannedModels.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="deepseek-chat"
                />
              )}

              {scanning && (
                <p className="text-xs text-muted-foreground">Sedang memindai model tersedia...</p>
              )}
              {!scanning && scannedModels.length > 0 && (
                <p className="text-xs text-primary">
                  Ditemukan {scannedModels.length} model dari{" "}
                  {endpointMode === "manual" ? baseUrl : DEFAULT_BASE_URL}.
                </p>
              )}
              {scanError && <p className="text-xs text-destructive">{scanError}</p>}
            </div>
          </CardContent>
        </Card>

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

            <div className="space-y-3 rounded-md border border-border p-3.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Auto-Simpan Kontak ke WhatsApp Device Utama</p>
                  <p className="text-xs text-muted-foreground">
                    Otomatis menyinkronkan nomor &amp; nama pelanggan ke kontak WhatsApp HP utama.
                  </p>
                </div>
                <Switch
                  checked={autoSaveContactEnabled}
                  onCheckedChange={setAutoSaveContactEnabled}
                />
              </div>

              <div className="space-y-2 border-t border-border pt-3">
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

              <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium">Format Nama Kontak</label>
                  <Input
                    value={autoSaveContactFormat}
                    onChange={(e) => setAutoSaveContactFormat(e.target.value)}
                    placeholder="SD - {nama}"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Gunakan <code>{"{nama}"}</code> atau <code>{"{nomor}"}</code>. Contoh: <code>SD - {"{nama}"}</code>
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
                <label className="text-sm font-medium">Durasi Auto-Pause Admin (menit)</label>
                <Input
                  type="number"
                  min={1}
                  max={1440}
                  value={autoPauseMinutes}
                  onChange={(e) => setAutoPauseMinutes(e.target.value)}
                />
                <p className="text-xs text-muted-foreground">
                  Lama pause otomatis saat admin membalas manual.
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <Button type="submit" disabled={saving}>
          <Save className="h-4 w-4" />
          {saving ? "Menyimpan..." : "Simpan Semua Pengaturan"}
        </Button>
      </form>

      {/* Right: Koneksi WhatsApp & QR */}
      <div className="space-y-6 lg:col-span-5">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <div className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-primary" />
              <div>
                <CardTitle>Koneksi WhatsApp &amp; QR (Baileys)</CardTitle>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Buka WhatsApp di HP &rarr; Perangkat Tertaut &rarr; Tautkan Perangkat.
                </p>
              </div>
            </div>
            <Badge
              variant={
                waState.status === "connected"
                  ? "default"
                  : waState.status === "disconnected"
                    ? "destructive"
                    : "secondary"
              }
            >
              {WA_STATUS_LABELS[waState.status]}
            </Badge>
          </CardHeader>
          <CardContent className="flex flex-col items-center justify-center gap-4 py-6">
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
                <Button type="button" variant="outline" size="sm" onClick={onLogoutWa}>
                  <LogOut className="h-4 w-4" />
                  Putuskan &amp; Ganti Nomor
                </Button>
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
                  <Button type="button" size="sm" variant="outline" onClick={onLogoutWa}>
                    <LogOut className="h-4 w-4" />
                    Reset Sesi
                  </Button>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
