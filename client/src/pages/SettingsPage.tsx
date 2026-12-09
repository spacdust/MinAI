import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { QRCodeSVG } from "qrcode.react";
import {
  CheckCircle2,
  Clock,
  Copy,
  Database,
  Download,
  Eye,
  EyeOff,
  FileJson,
  GripVertical,
  KeyRound,
  Loader2,
  LogOut,
  Plus,
  QrCode,
  RefreshCw,
  Save,
  Smartphone,
  Sparkles,
  Tag,
  Trash2,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import { LEAD_STATUS_LABELS, WA_STATUS_LABELS } from "@/utils/labels";
import type { Account, LeadStatus, WaLabel, WaStatusSnapshot } from "@/types";

const DEFAULT_BASE_URL = "https://api.deepseek.com";

type SettingsTab =
  | "connection_ai"
  | "automation"
  | "contacts"
  | "auto_labeling"
  | "backup";

type AutoLabelTrigger =
  | "on_new_chat"
  | "on_keyword"
  | "on_status"
  | "on_order"
  | "on_followup_layer"
  | "on_crm_layer"
  | "on_label_assigned";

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
  const [loginMode, setLoginMode] = useState<"qr" | "pairing">("qr");
  const [pairingPhone, setPairingPhone] = useState("");
  const [requestingCode, setRequestingCode] = useState(false);
  const [accountsList, setAccountsList] = useState<Account[]>([]);
  const [copySourceId, setCopySourceId] = useState<number>(0);
  const [copyingSettings, setCopyingSettings] = useState(false);
  const [fbAutoDetect, setFbAutoDetect] = useState(true);
  const [debounceMs, setDebounceMs] = useState("2800");
  const [autoPauseEnabled, setAutoPauseEnabled] = useState(true);
  const [autoPauseMinutes, setAutoPauseMinutes] = useState("60");
  const [sendCooldownEnabled, setSendCooldownEnabled] = useState(true);
  const [sendCooldownSeconds, setSendCooldownSeconds] = useState("3");
  const [followUpCooldownSeconds, setFollowUpCooldownSeconds] = useState("8");
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState("7");
  const [adminNotifyPhones, setAdminNotifyPhones] = useState("");
  const [adminNotifyTemplateOrder, setAdminNotifyTemplateOrder] = useState(
    "*[Order Masuk — Dialihkan ke Admin]*\nPemesan: {nama} ({phone})\nPesanan: {pesanan}\nAlamat: {alamat}"
  );
  const [adminNotifyTemplateEscalation, setAdminNotifyTemplateEscalation] = useState(
    "*[Eskalasi CS Bot]*\nCustomer: {nama} ({phone})\nAlasan: {alasan}\nBot otomatis dijeda untuk nomor ini."
  );
  const [adminNotifyTemplateNontext, setAdminNotifyTemplateNontext] = useState(
    "*[Eskalasi Pesan Non-Teks]*\nCustomer: {nama} ({phone})\nPesan: {pesan}\nBot otomatis dijeda untuk nomor ini."
  );

  // Simpan Kontak WA
  const [autoSaveContactEnabled, setAutoSaveContactEnabled] = useState(false);
  const [autoSaveContactTrigger, setAutoSaveContactTrigger] = useState<
    "on_order" | "on_name_known" | "on_new_chat"
  >("on_order");
  const [autoSaveContactFormat, setAutoSaveContactFormat] = useState("CS - {nama}");
  const [autoSaveContactAddressbook, setAutoSaveContactAddressbook] = useState(true);
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [autoLabelRules, setAutoLabelRules] = useState<AutoLabelRule[]>([]);
  const [draggedRuleId, setDraggedRuleId] = useState<string | null>(null);
  const [dragOverRuleId, setDragOverRuleId] = useState<string | null>(null);
  const [applyingPreset, setApplyingPreset] = useState(false);
  const allowRuleDragRef = useRef<string | null>(null);

  // LLM Config
  const [hasEnvDefaultKey, setHasEnvDefaultKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [endpointMode, setEndpointMode] = useState<"default" | "manual">("default");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [model, setModel] = useState("deepseek-chat");
  const [llmTemperature, setLlmTemperature] = useState("0.4");
  const [llmMaxTokens, setLlmMaxTokens] = useState("600");
  const [llmFollowUpMaxTokens, setLlmFollowUpMaxTokens] = useState("220");
  const [orderCompletionLabels, setOrderCompletionLabels] = useState(
    "Order Selesai, RO 1, RO 2, RO 3"
  );
  const [scannedModels, setScannedModels] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);

  // Backup & Save
  const [saving, setSaving] = useState(false);
  const [includeMediaBackup, setIncludeMediaBackup] = useState(true);
  const [downloadingBackup, setDownloadingBackup] = useState(false);
  const [downloadingConfigBackup, setDownloadingConfigBackup] = useState(false);
  const [restoringConfig, setRestoringConfig] = useState(false);
  const [pendingRestorePayload, setPendingRestorePayload] = useState<{
    filename: string;
    settings?: Record<string, unknown>;
    knowledge?: Record<string, unknown>;
  } | null>(null);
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

      if (settings.debounce_ms) setDebounceMs(settings.debounce_ms);
      setAutoPauseEnabled(settings.auto_pause_enabled !== "false");
      if (settings.auto_pause_minutes) setAutoPauseMinutes(settings.auto_pause_minutes);
      setSendCooldownEnabled(settings.send_cooldown_enabled !== "false");
      if (settings.send_cooldown_seconds) setSendCooldownSeconds(settings.send_cooldown_seconds);
      if (settings.followup_cooldown_seconds) {
        setFollowUpCooldownSeconds(settings.followup_cooldown_seconds);
      }
      if (settings.timezone_offset_hours !== undefined) {
        setTimezoneOffsetHours(settings.timezone_offset_hours);
      }
      if (settings.admin_notify_phones !== undefined) {
        setAdminNotifyPhones(settings.admin_notify_phones);
      }
      if (settings.admin_notify_template_order !== undefined) {
        setAdminNotifyTemplateOrder(settings.admin_notify_template_order);
      }
      if (settings.admin_notify_template_escalation !== undefined) {
        setAdminNotifyTemplateEscalation(settings.admin_notify_template_escalation);
      }
      if (settings.admin_notify_template_nontext !== undefined) {
        setAdminNotifyTemplateNontext(settings.admin_notify_template_nontext);
      }

      setHasEnvDefaultKey(Boolean(meta?.hasEnvDefaultKey));
      setApiKey(settings.llm_api_key ?? "");

      const savedUrl = settings.llm_base_url || meta?.defaultBaseUrl || DEFAULT_BASE_URL;
      setBaseUrl(savedUrl);
      setEndpointMode(savedUrl !== DEFAULT_BASE_URL ? "manual" : "default");

      if (settings.llm_model) setModel(settings.llm_model);
      if (settings.llm_temperature !== undefined) setLlmTemperature(settings.llm_temperature);
      if (settings.llm_max_tokens !== undefined) setLlmMaxTokens(settings.llm_max_tokens);
      if (settings.llm_followup_max_tokens !== undefined) {
        setLlmFollowUpMaxTokens(settings.llm_followup_max_tokens);
      }
      if (settings.order_completion_labels !== undefined) {
        setOrderCompletionLabels(settings.order_completion_labels);
      }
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
    void api
      .getAccounts()
      .then((res) => {
        setAccountsList(res.accounts);
        const currentId = getActiveAccountId();
        const firstOther = res.accounts.find((a) => a.id !== currentId);
        if (firstOther) setCopySourceId(firstOther.id);
      })
      .catch(() => {});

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
    const onDataCleared = () => {
      void api.getBackupInfo().then(setBackupInfo).catch(() => {});
    };

    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("data:cleared", onDataCleared);
    socket.on("connect", onConnect);

    return () => {
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("data:cleared", onDataCleared);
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
        auto_save_contact_format: autoSaveContactFormat.trim() || "CS - {nama}",
        auto_save_contact_addressbook: String(autoSaveContactAddressbook),
        debounce_ms: debounceMs,
        auto_pause_enabled: String(autoPauseEnabled),
        auto_pause_permanent: String(!autoPauseEnabled),
        auto_pause_minutes: autoPauseMinutes,
        send_cooldown_enabled: String(sendCooldownEnabled),
        send_cooldown_seconds: sendCooldownSeconds,
        followup_cooldown_seconds: followUpCooldownSeconds,
        timezone_offset_hours: timezoneOffsetHours,
        admin_notify_phones: adminNotifyPhones.trim(),
        admin_notify_template_order: adminNotifyTemplateOrder,
        admin_notify_template_escalation: adminNotifyTemplateEscalation,
        admin_notify_template_nontext: adminNotifyTemplateNontext,
        llm_api_key: apiKey.trim(),
        llm_base_url:
          endpointMode === "manual" ? baseUrl.trim() || DEFAULT_BASE_URL : DEFAULT_BASE_URL,
        llm_model: model.trim() || "deepseek-chat",
        llm_temperature: llmTemperature.trim() || "0.4",
        llm_max_tokens: llmMaxTokens.trim() || "600",
        llm_followup_max_tokens: llmFollowUpMaxTokens.trim() || "220",
        order_completion_labels: orderCompletionLabels.trim() || "Order Selesai, RO 1, RO 2, RO 3",
        auto_labeling_rules: JSON.stringify(
          autoLabelRules
            .map((r) => ({
              ...r,
              triggerValue: r.triggerValue.trim(),
              labelName: r.labelName.trim(),
              removeLabelName: r.removeLabelName.trim(),
            }))
            .filter((r) => r.labelName.length > 0 || r.removeLabelName.length > 0)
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

  const handleApplyRecommendedPreset = async () => {
    const resolveLabel = (target: string) =>
      waLabels.find((lb) => lb.name.trim().toLowerCase() === target.toLowerCase())?.name ?? target;

    const orderMasuk = resolveLabel("Order masuk");
    const orderSelesai = resolveLabel("Order Selesai");
    const ro1 = resolveLabel("RO 1");
    const ro2 = resolveLabel("RO 2");
    const ro3 = resolveLabel("RO 3");

    const preset: AutoLabelRule[] = [
      {
        id: "preset-order-masuk",
        enabled: true,
        trigger: "on_order",
        triggerValue: "",
        labelName: orderMasuk,
        removeLabelName: "",
      },
      {
        id: "preset-order-selesai",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: orderSelesai,
        labelName: "",
        removeLabelName: orderMasuk,
      },
      {
        id: "preset-ro1-clear-order",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: ro1,
        labelName: "",
        removeLabelName: orderMasuk,
      },
      {
        id: "preset-ro2-clear-order",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: ro2,
        labelName: "",
        removeLabelName: orderMasuk,
      },
      {
        id: "preset-ro2-clear-ro1",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: ro2,
        labelName: "",
        removeLabelName: ro1,
      },
      {
        id: "preset-ro3-clear-order",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: ro3,
        labelName: "",
        removeLabelName: orderMasuk,
      },
      {
        id: "preset-ro3-clear-ro2",
        enabled: true,
        trigger: "on_label_assigned",
        triggerValue: ro3,
        labelName: "",
        removeLabelName: ro2,
      },
    ];

    setApplyingPreset(true);
    try {
      await api.updateSettings({
        auto_labeling_rules: JSON.stringify(preset),
      });
      setAutoLabelRules(preset);
      toast({
        type: "success",
        title: "Preset rekomendasi diterapkan & disimpan",
        description: "7 aturan Auto-Labeling Order & Repeat Order langsung aktif.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menerapkan preset",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setApplyingPreset(false);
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
            { value: "contacts", label: "Simpan Kontak WA" },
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
                <CardHeader className="flex flex-row items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-primary" />
                    <div>
                      <CardTitle>Konfigurasi AI (DeepSeek / OpenAI-Compatible)</CardTitle>
                      <p className="text-xs text-muted-foreground">
                        Pengaturan level aplikasi — 1 API key &amp; model dipakai bersama oleh semua nomor WA (dengan antrean otomatis anti-limit).
                      </p>
                    </div>
                  </div>
                  <Badge variant="secondary" className="shrink-0 text-[10px]">
                    Global &bull; Semua Nomor
                  </Badge>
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
                    <CustomSelect
                      value={model}
                      onChange={setModel}
                      className="h-9 w-full px-3 text-sm"
                      options={modelOptions.map((m) => ({ value: m, label: m }))}
                    />
                  </div>

                  <div className="grid gap-3 border-t border-border pt-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Temperature (0–1.5)</label>
                      <Input
                        type="number"
                        step="0.1"
                        min={0}
                        max={1.5}
                        value={llmTemperature}
                        onChange={(e) => setLlmTemperature(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Kreativitas jawaban (default 0.4).
                      </p>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Max Tokens CS Utama</label>
                      <Input
                        type="number"
                        min={100}
                        max={4000}
                        value={llmMaxTokens}
                        onChange={(e) => setLlmMaxTokens(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Panjang maks balasan CS (default 600).
                      </p>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Max Tokens Follow-Up/CRM</label>
                      <Input
                        type="number"
                        min={60}
                        max={2000}
                        value={llmFollowUpMaxTokens}
                        onChange={(e) => setLlmFollowUpMaxTokens(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Panjang maks pesan terjadwal (default 220).
                      </p>
                    </div>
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
                  {waState.status !== "connected" && (
                    <div className="grid w-full grid-cols-2 gap-1.5 rounded-lg border border-border bg-secondary/30 p-1">
                      <button
                        type="button"
                        onClick={() => setLoginMode("qr")}
                        className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          loginMode === "qr"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        Scan QR Code
                      </button>
                      <button
                        type="button"
                        onClick={() => setLoginMode("pairing")}
                        className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                          loginMode === "pairing"
                            ? "bg-background text-foreground shadow-xs"
                            : "text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        <KeyRound className="h-3.5 w-3.5" />
                        Kode Pairing
                      </button>
                    </div>
                  )}

                  {waState.status !== "connected" && loginMode === "pairing" && (
                    <div className="w-full space-y-3 rounded-lg border border-border bg-secondary/20 p-3.5">
                      <div className="space-y-1">
                        <label className="text-xs font-medium text-foreground">
                          Nomor WhatsApp yang akan dihubungkan
                        </label>
                        <div className="flex gap-2">
                          <Input
                            type="tel"
                            placeholder="081234567890 atau 6281234567890"
                            value={pairingPhone}
                            onChange={(e) => setPairingPhone(e.target.value)}
                            className="h-9 text-xs"
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={requestingCode || !pairingPhone.trim()}
                            onClick={async () => {
                              setRequestingCode(true);
                              try {
                                await api.requestPairingCode(pairingPhone.trim());
                                toast({
                                  type: "success",
                                  title: "Kode Pairing dibuat",
                                  description: "Masukkan kode 8 digit di WhatsApp HP Anda.",
                                });
                              } catch (err) {
                                toast({
                                  type: "error",
                                  title: "Gagal meminta Kode Pairing",
                                  description: err instanceof Error ? err.message : undefined,
                                });
                              } finally {
                                setRequestingCode(false);
                              }
                            }}
                          >
                            {requestingCode ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <KeyRound className="h-3.5 w-3.5" />
                            )}
                            Minta Kode
                          </Button>
                        </div>
                      </div>

                      {waState.pairingCode && (
                        <div className="flex flex-col items-center gap-2 rounded-lg border border-primary/30 bg-background p-3 text-center">
                          <span className="text-[11px] font-medium text-muted-foreground">
                            Kode Pairing Anda:
                          </span>
                          <div className="flex items-center gap-2">
                            <code className="font-mono text-2xl font-bold tracking-[0.2em] text-primary">
                              {waState.pairingCode.length === 8
                                ? `${waState.pairingCode.slice(0, 4)}-${waState.pairingCode.slice(4)}`
                                : waState.pairingCode}
                            </code>
                            <Button
                              type="button"
                              size="icon"
                              variant="outline"
                              className="h-8 w-8"
                              onClick={() => {
                                void navigator.clipboard?.writeText(waState.pairingCode ?? "");
                                toast({ type: "success", title: "Kode Pairing disalin" });
                              }}
                              title="Salin kode"
                            >
                              <Copy className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                      )}

                      <div className="space-y-0.5 text-[11px] text-muted-foreground">
                        <p className="font-medium text-foreground">Cara Tautkan dengan Kode:</p>
                        <p>1. Buka WhatsApp di HP &rarr; Perangkat Tertaut &rarr; Tautkan Perangkat.</p>
                        <p>2. Ketuk &ldquo;Tautkan dengan nomor telepon saja&rdquo; di bagian bawah.</p>
                        <p>3. Masukkan kode 8 karakter di atas.</p>
                      </div>
                    </div>
                  )}

                  {loginMode === "qr" && waState.status === "qr" && waState.qr && (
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

                  {loginMode === "qr" && waState.status === "connecting" && (
                    <div className="flex items-center gap-2 py-4 text-sm text-muted-foreground">
                      <Loader2 className="h-5 w-5 animate-spin text-primary" />
                      Menghubungkan ke server WhatsApp...
                    </div>
                  )}

                  {loginMode === "qr" && waState.status === "disconnected" && (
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

              {accountsList.filter((a) => a.id !== getActiveAccountId()).length > 0 && (
                <Card className="mt-6">
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2 text-sm">
                      <Copy className="h-4 w-4 text-primary" />
                      Salin Pengaturan dari Akun Lain
                    </CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Salin seluruh aturan bot, Follow-Up, CRM, &amp; Auto-Labeling dari akun lain ke akun yang sedang aktif sekarang.
                    </p>
                  </CardHeader>
                  <CardContent className="flex flex-wrap items-center gap-2">
                    <CustomSelect
                      value={String(copySourceId)}
                      onChange={(val) => setCopySourceId(Number(val))}
                      className="h-9 min-w-0 flex-1"
                      options={accountsList
                        .filter((a) => a.id !== getActiveAccountId())
                        .map((a) => ({
                          value: String(a.id),
                          label: `${a.name}${a.waState?.phone ? ` (+${a.waState.phone})` : ""}`,
                        }))}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={copyingSettings || !copySourceId}
                      onClick={async () => {
                        const targetId = getActiveAccountId();
                        const src = accountsList.find((a) => a.id === copySourceId);
                        if (
                          !window.confirm(
                            `Salin seluruh pengaturan dari "${src?.name ?? "akun sumber"}" ke akun aktif saat ini? Pengaturan per-akun saat ini akan ditimpa.`
                          )
                        ) {
                          return;
                        }
                        setCopyingSettings(true);
                        try {
                          const res = await api.copyAccountSettings(targetId, copySourceId);
                          toast({
                            type: "success",
                            title: "Pengaturan berhasil disalin",
                            description: `${res.copiedCount} pengaturan disalin dari ${src?.name ?? "akun lain"}.`,
                          });
                          window.location.reload();
                        } catch (err) {
                          toast({
                            type: "error",
                            title: "Gagal menyalin pengaturan",
                            description: err instanceof Error ? err.message : undefined,
                          });
                        } finally {
                          setCopyingSettings(false);
                        }
                      }}
                    >
                      {copyingSettings ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Salin ke Akun Ini
                    </Button>
                  </CardContent>
                </Card>
              )}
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

                <div className="space-y-3 border-t border-border pt-4">
                  <div>
                    <p className="text-sm font-medium">Zona Waktu Akun (Scheduler &amp; Filter Tanggal)</p>
                    <p className="text-xs text-muted-foreground">
                      Menentukan jam aktif Follow-Up, CRM, dan pengelompokan tanggal dashboard untuk akun ini.
                    </p>
                  </div>
                  <div className="max-w-xs">
                    <CustomSelect
                      value={timezoneOffsetHours}
                      onChange={setTimezoneOffsetHours}
                      className="w-full"
                      options={[
                        { value: "7", label: "WIB (UTC+7 — Jakarta/Sumatra/Jawa)" },
                        { value: "8", label: "WITA (UTC+8 — Bali/Kalimantan/Sulawesi)" },
                        { value: "9", label: "WIT (UTC+9 — Maluku/Papua)" },
                        { value: "0", label: "UTC (UTC+0)" },
                        { value: "6", label: "UTC+6" },
                        { value: "10", label: "UTC+10" },
                      ]}
                    />
                  </div>
                </div>

                <div className="space-y-3 border-t border-border pt-4">
                  <div>
                    <p className="text-sm font-medium">Nomor Admin &amp; Template Notifikasi WhatsApp</p>
                    <p className="text-xs text-muted-foreground">
                      Jika diisi, notifikasi order, eskalasi AI, dan pesan non-teks akan dikirim ke semua nomor di bawah (pisahkan dengan koma). Jika kosong, memakai daftar default dari server.
                    </p>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Nomor WA Admin (pisahkan dengan koma)</label>
                    <Input
                      value={adminNotifyPhones}
                      onChange={(e) => setAdminNotifyPhones(e.target.value)}
                      placeholder="Contoh: 6281234567890, 6289876543210"
                    />
                  </div>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Template Order Masuk</label>
                      <Textarea
                        rows={4}
                        value={adminNotifyTemplateOrder}
                        onChange={(e) => setAdminNotifyTemplateOrder(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Variabel: <code>{"{nama}"}</code>, <code>{"{phone}"}</code>, <code>{"{pesanan}"}</code>, <code>{"{alamat}"}</code>
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Template Eskalasi AI</label>
                      <Textarea
                        rows={4}
                        value={adminNotifyTemplateEscalation}
                        onChange={(e) => setAdminNotifyTemplateEscalation(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Variabel: <code>{"{nama}"}</code>, <code>{"{phone}"}</code>, <code>{"{alasan}"}</code>
                      </p>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Template Pesan Non-Teks</label>
                      <Textarea
                        rows={4}
                        value={adminNotifyTemplateNontext}
                        onChange={(e) => setAdminNotifyTemplateNontext(e.target.value)}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Variabel: <code>{"{nama}"}</code>, <code>{"{phone}"}</code>, <code>{"{pesan}"}</code>
                      </p>
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-border pt-4">
                  <label className="text-sm font-medium">Label Penyelesaian Order (pisahkan dengan koma)</label>
                  <Input
                    value={orderCompletionLabels}
                    onChange={(e) => setOrderCompletionLabels(e.target.value)}
                    placeholder="Order Selesai, RO 1, RO 2, RO 3"
                  />
                  <p className="text-xs text-muted-foreground">
                    Daftar nama label WA yang otomatis dianggap menandai transaksi selesai (selain label pemicu CRM).
                  </p>
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {activeSubTab === "contacts" && (
          <div className="max-w-2xl">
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
                      placeholder="CS - {nama}"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Gunakan <code>{"{nama}"}</code> atau <code>{"{nomor}"}</code>. Contoh:{" "}
                      <code>CS - {"{nama}"}</code>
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
          </div>
        )}

        {activeSubTab === "auto_labeling" && (
          <div className="max-w-4xl">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-primary" />
                  <div>
                    <CardTitle>Aturan Auto-Labeling (Label WA)</CardTitle>
                    <p className="text-xs text-muted-foreground">
                      Atur kapan sistem otomatis memasang atau melepas label WhatsApp Business berdasarkan trigger tertentu.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    disabled={applyingPreset}
                    onClick={() => void handleApplyRecommendedPreset()}
                  >
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    {applyingPreset ? "Menerapkan..." : "Terapkan Preset Rekomendasi"}
                  </Button>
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
                </div>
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
                      draggable
                      onDragStart={(e) => {
                        if (allowRuleDragRef.current !== rule.id) {
                          e.preventDefault();
                          return;
                        }
                        setDraggedRuleId(rule.id);
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", rule.id);
                      }}
                      onDragOver={(e) => {
                        if (!draggedRuleId || draggedRuleId === rule.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = "move";
                        if (dragOverRuleId !== rule.id) {
                          setDragOverRuleId(rule.id);
                        }
                      }}
                      onDragLeave={() => {
                        if (dragOverRuleId === rule.id) {
                          setDragOverRuleId(null);
                        }
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const fromId = draggedRuleId || e.dataTransfer.getData("text/plain");
                        if (fromId && fromId !== rule.id) {
                          setAutoLabelRules((prev) => {
                            const fromIdx = prev.findIndex((r) => r.id === fromId);
                            const toIdx = prev.findIndex((r) => r.id === rule.id);
                            if (fromIdx === -1 || toIdx === -1) return prev;
                            const next = [...prev];
                            const [moved] = next.splice(fromIdx, 1);
                            next.splice(toIdx, 0, moved);
                            return next;
                          });
                        }
                        setDraggedRuleId(null);
                        setDragOverRuleId(null);
                        allowRuleDragRef.current = null;
                      }}
                      onDragEnd={() => {
                        setDraggedRuleId(null);
                        setDragOverRuleId(null);
                        allowRuleDragRef.current = null;
                      }}
                      className={`space-y-3 rounded-lg border p-3.5 transition-all ${
                        draggedRuleId === rule.id
                          ? "opacity-50 border-primary/50 bg-secondary/40"
                          : dragOverRuleId === rule.id
                            ? "border-primary bg-primary/5 ring-2 ring-primary/30"
                            : "border-border bg-secondary/20"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <span
                            title="Tahan & geser untuk mengurutkan"
                            onMouseDown={() => {
                              allowRuleDragRef.current = rule.id;
                            }}
                            onMouseUp={() => {
                              allowRuleDragRef.current = null;
                            }}
                            className="inline-flex cursor-grab items-center rounded p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground active:cursor-grabbing"
                          >
                            <GripVertical className="h-4 w-4" />
                          </span>
                          <span className="text-xs font-semibold">Aturan #{idx + 1}</span>
                        </div>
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

                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Trigger Pemicu
                          </label>
                          <CustomSelect
                            value={rule.trigger}
                            onChange={(val) => {
                              const nextTrig = val as AutoLabelTrigger;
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
                            className="w-full"
                            options={[
                              { value: "on_new_chat", label: "Chat Baru Masuk" },
                              { value: "on_keyword", label: "Kata Kunci Pesan" },
                              { value: "on_status", label: "Perubahan Status Funnel" },
                              { value: "on_order", label: "Order Masuk (save_order)" },
                              { value: "on_followup_layer", label: "Auto Follow-Up Layer #" },
                              { value: "on_crm_layer", label: "CRM Layer # Terkirim" },
                              { value: "on_label_assigned", label: "Saat Label WA Dipasang" },
                            ]}
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            {rule.trigger === "on_keyword"
                              ? "Kata Kunci (pisah koma)"
                              : rule.trigger === "on_status"
                                ? "Pilih Status"
                                : rule.trigger === "on_order"
                                  ? "Order ke- (kosong = semua)"
                                  : rule.trigger === "on_followup_layer" ||
                                      rule.trigger === "on_crm_layer"
                                    ? "Nomor Layer (kosong = semua)"
                                    : rule.trigger === "on_label_assigned"
                                      ? "Ketika Label Dipasang"
                                      : "Kondisi"}
                          </label>
                          {rule.trigger === "on_status" ? (
                            <CustomSelect
                              value={rule.triggerValue}
                              onChange={(val) =>
                                setAutoLabelRules((prev) =>
                                  prev.map((r) =>
                                    r.id === rule.id ? { ...r, triggerValue: val } : r
                                  )
                                )
                              }
                              className="w-full"
                              options={(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => ({
                                value: s,
                                label: LEAD_STATUS_LABELS[s],
                              }))}
                            />
                          ) : rule.trigger === "on_label_assigned" ? (
                            <CustomSelect
                              value={rule.triggerValue}
                              onChange={(val) =>
                                setAutoLabelRules((prev) =>
                                  prev.map((r) =>
                                    r.id === rule.id ? { ...r, triggerValue: val } : r
                                  )
                                )
                              }
                              className="w-full"
                              options={[
                                { value: "", label: "-- Pilih Label Pemicu --" },
                                ...waLabels.map((lb) => ({ value: lb.name, label: lb.name })),
                              ]}
                            />
                          ) : rule.trigger === "on_new_chat" ? (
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
                                  : rule.trigger === "on_order"
                                    ? "Kosong = semua (1, 2=RO1, 3=RO2)"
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
                          <CustomSelect
                            value={rule.labelName}
                            onChange={(val) =>
                              setAutoLabelRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id ? { ...r, labelName: val } : r
                                )
                              )
                            }
                            className="w-full"
                            options={[
                              { value: "", label: "Tidak ada (hanya lepas label)" },
                              ...waLabels.map((lb) => ({ value: lb.name, label: lb.name })),
                            ]}
                          />
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Lepas Label (opsional)
                          </label>
                          <CustomSelect
                            value={rule.removeLabelName}
                            onChange={(val) =>
                              setAutoLabelRules((prev) =>
                                prev.map((r) =>
                                  r.id === rule.id
                                    ? { ...r, removeLabelName: val }
                                    : r
                                )
                              )
                            }
                            className="w-full"
                            options={[
                              { value: "", label: "Tidak ada" },
                              ...waLabels.map((lb) => ({ value: lb.name, label: lb.name })),
                            ]}
                          />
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
          <div className="grid max-w-5xl gap-6 lg:grid-cols-2">
            <Card>
              <CardHeader className="flex flex-row items-center gap-2">
                <FileJson className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>Backup &amp; Restore Pengaturan &amp; Knowledge</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Ekspor atau pulihkan seluruh pengaturan bot (AI, CRM, Auto-Labeling, Follow-Up) &amp; Produk Knowledge dalam 1 file <code>.json</code>.
                  </p>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-md border border-border bg-secondary/20 p-3 text-xs text-muted-foreground">
                  <p className="font-medium text-foreground">Isi file konfigurasi (.json):</p>
                  <p className="mt-1">• Seluruh pengaturan AI, Perilaku Bot, Follow-Up, CRM 1–30 Hari, &amp; Auto-Labeling</p>
                  <p>• Seluruh file Knowledge (<code>products.md</code>, <code>system-rules.md</code>, <code>faq.md</code>, <code>ads-mapping.json</code>)</p>
                  <p className="mt-2 text-[11px]">
                    Restore hanya mengganti pengaturan &amp; knowledge — riwayat chat, kontak, dan sesi WA tetap aman.
                  </p>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={downloadingConfigBackup}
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

                  <label className="inline-flex h-9 cursor-pointer items-center justify-center gap-2 rounded-md border border-input bg-background px-3 text-xs font-medium transition-colors hover:bg-accent">
                    <Upload className="h-4 w-4 text-primary" />
                    <span>Restore (.json)</span>
                    <input
                      type="file"
                      accept=".json,application/json"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        e.target.value = "";
                        if (!file) return;
                        try {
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
                    <p>
                      &bull; Pengaturan ditemukan:{" "}
                      <strong>{Object.keys(pendingRestorePayload.settings ?? {}).length}</strong> item
                    </p>
                    <p>
                      &bull; File Knowledge ditemukan:{" "}
                      <strong>{Object.keys(pendingRestorePayload.knowledge ?? {}).length}</strong> file
                    </p>
                  </div>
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
                    try {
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
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal restore konfigurasi",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setRestoringConfig(false);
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
    </div>
  );
}
