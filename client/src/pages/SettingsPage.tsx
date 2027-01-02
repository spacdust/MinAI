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
  Lock,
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
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { Input } from "@/components/ui/input";
import { SettingsAutoLabelTab, type AutoLabelRule, type AutoLabelTrigger } from "@/components/settings/SettingsAutoLabelTab";
import { SettingsBackupTab } from "@/components/settings/SettingsBackupTab";
import { SettingsCourierGroupCard } from "@/components/settings/SettingsCourierGroupCard";
import { SettingsUpdatesTab } from "@/components/settings/SettingsUpdatesTab";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh } from "@/lib/mobileBackNav";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import { LEAD_STATUS_LABELS, WA_STATUS_LABELS } from "@/utils/labels";
import { copyTextToClipboard } from "@/utils/clipboard";
import type { Account, LeadStatus, WaEngineInfo, WaEngineType, WaLabel, WaStatusSnapshot } from "@/types";

const DEFAULT_BASE_URL = "https://api.deepseek.com";

type SettingsTab =
  | "connection_ai"
  | "automation"
  | "contacts"
  | "auto_labeling"
  | "backup"
  | "updates";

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
  const [crmAiEnabled, setCrmAiEnabled] = useState(true);
  const [syncFullHistory, setSyncFullHistory] = useState(true);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);
  const [clearDataOnLogout, setClearDataOnLogout] = useState(false);
  const [loggingOutWa, setLoggingOutWa] = useState(false);
  const [loginMode, setLoginMode] = useState<"qr" | "pairing">("qr");
  const [waEngineInfo, setWaEngineInfo] = useState<WaEngineInfo | null>(null);
  const [switchingEngine, setSwitchingEngine] = useState(false);
  const [pendingSwitchEngine, setPendingSwitchEngine] = useState<WaEngineType | null>(null);
  const [pairingPhone, setPairingPhone] = useState("");
  const [requestingCode, setRequestingCode] = useState(false);
  const [accountsList, setAccountsList] = useState<Account[]>([]);
  const [copySourceId, setCopySourceId] = useState<number>(0);
  const [copyingSettings, setCopyingSettings] = useState(false);
  const [fbAutoDetect, setFbAutoDetect] = useState(true);
  const [adminTypingPresenceEnabled, setAdminTypingPresenceEnabled] = useState(true);
  const [inboxConfirmPauseToggle, setInboxConfirmPauseToggle] = useState(true);
  const [debounceMs, setDebounceMs] = useState("2800");
  const [autoPauseEnabled, setAutoPauseEnabled] = useState(true);
  const [autoPauseMinutes, setAutoPauseMinutes] = useState("60");
  const [sendCooldownEnabled, setSendCooldownEnabled] = useState(true);
  const [sendCooldownSeconds, setSendCooldownSeconds] = useState("3");
  const [followUpCooldownSeconds, setFollowUpCooldownSeconds] = useState("8");
  const [backgroundBatchPauseEnabled, setBackgroundBatchPauseEnabled] = useState(true);
  const [backgroundBatchSize, setBackgroundBatchSize] = useState("15");
  const [backgroundBatchPauseMinutes, setBackgroundBatchPauseMinutes] = useState("4");
  const [timezoneOffsetHours, setTimezoneOffsetHours] = useState("7");
  const [adminNotifyPhones, setAdminNotifyPhones] = useState("");
  const [adminNotifyOrderEnabled, setAdminNotifyOrderEnabled] = useState(true);
  const [adminNotifyCrmOrderEnabled, setAdminNotifyCrmOrderEnabled] = useState(true);
  const [adminNotifyEscalationEnabled, setAdminNotifyEscalationEnabled] = useState(true);
  const [adminNotifyCrmEscalationEnabled, setAdminNotifyCrmEscalationEnabled] = useState(true);
  const [adminNotifyNontextEnabled, setAdminNotifyNontextEnabled] = useState(true);
  const [adminNotifyCrmNontextEnabled, setAdminNotifyCrmNontextEnabled] = useState(true);
  const [adminNotifyTemplateOrder, setAdminNotifyTemplateOrder] = useState(
    "*[Order Masuk — Dialihkan ke Admin]*\nPemesan: {nama} ({phone})\nPesanan: {pesanan}\nAlamat: {alamat}"
  );
  const [adminNotifyTemplateCrmOrder, setAdminNotifyTemplateCrmOrder] = useState(
    "*[Order CRM (Repeat Order) — Dialihkan ke Admin]*\nPemesan: {nama} ({phone})\nPesanan: {pesanan}\nAlamat: {alamat}"
  );
  const [adminNotifyTemplateEscalation, setAdminNotifyTemplateEscalation] = useState(
    "*[Eskalasi CS Bot]*\nCustomer: {nama} ({phone})\nAlasan: {alasan}\nBot otomatis dijeda untuk nomor ini."
  );
  const [adminNotifyTemplateCrmEscalation, setAdminNotifyTemplateCrmEscalation] = useState(
    "*[Eskalasi CRM — Butuh Admin]*\nPelanggan CRM: {nama} ({phone})\nAlasan: {alasan}\nBot otomatis dijeda untuk nomor ini."
  );
  const [adminNotifyTemplateNontext, setAdminNotifyTemplateNontext] = useState(
    "*[Eskalasi Pesan Non-Teks]*\nCustomer: {nama} ({phone})\nPesan: {pesan}\nBot otomatis dijeda untuk nomor ini."
  );
  const [adminNotifyTemplateCrmNontext, setAdminNotifyTemplateCrmNontext] = useState(
    "*[Eskalasi Pesan Non-Teks CRM]*\nPelanggan CRM: {nama} ({phone})\nPesan: {pesan}\nBot otomatis dijeda untuk nomor ini."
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
  const [applyingPreset, setApplyingPreset] = useState(false);
  const [confirmCopyOpen, setConfirmCopyOpen] = useState(false);
  // LLM Config
  const [hasEnvDefaultKey, setHasEnvDefaultKey] = useState(false);
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [endpointMode, setEndpointMode] = useState<"default" | "manual">("default");
  const [baseUrl, setBaseUrl] = useState(DEFAULT_BASE_URL);
  const [model, setModel] = useState("deepseek-chat");
  const [llmPriceCacheHitPer1m, setLlmPriceCacheHitPer1m] = useState("");
  const [llmPriceInputPer1m, setLlmPriceInputPer1m] = useState("");
  const [llmPriceOutputPer1m, setLlmPriceOutputPer1m] = useState("");
  const [llmTemperature, setLlmTemperature] = useState("0.4");
  const [llmMaxTokens, setLlmMaxTokens] = useState("1500");
  const [llmFollowUpMaxTokens, setLlmFollowUpMaxTokens] = useState("800");
  const [llmContextMessages, setLlmContextMessages] = useState("20");
  const [llmCrmContextMessages, setLlmCrmContextMessages] = useState("10");
  const [autoProvisionStandardLabels, setAutoProvisionStandardLabels] = useState(true);
  const [standardWaLabels, setStandardWaLabels] = useState(
    "Order baru, Order Selesai, CRM, RO 1, RO 2, RO 3"
  );
  const [orderCompletionLabels, setOrderCompletionLabels] = useState(
    "Order Selesai, RO 1, RO 2, RO 3"
  );
  const [inProgressOrderLabels, setInProgressOrderLabels] = useState(
    "Order baru, Orderan baru"
  );
  const [scannedModels, setScannedModels] = useState<string[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [llmBalance, setLlmBalance] = useState<{
    supported: boolean;
    provider: string;
    isAvailable?: boolean;
    currency?: string;
    totalBalance?: string;
    grantedBalance?: string;
    toppedUpBalance?: string;
    message?: string;
  } | null>(null);
  const [checkingBalance, setCheckingBalance] = useState(false);
  const [balanceError, setBalanceError] = useState<string | null>(null);

  // Backup & Save
  const [saving, setSaving] = useState(false);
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

  const runBalanceCheck = useCallback(
    async (opts?: { key?: string; url?: string }) => {
      setCheckingBalance(true);
      setBalanceError(null);
      try {
        const res = await api.checkLlmBalance({
          apiKey: opts?.key ?? apiKey,
          baseUrl: opts?.url ?? (endpointMode === "manual" ? baseUrl : DEFAULT_BASE_URL),
        });
        setLlmBalance(res);
      } catch (err) {
        setLlmBalance(null);
        setBalanceError(err instanceof Error ? err.message : "Gagal memeriksa saldo AI");
      } finally {
        setCheckingBalance(false);
      }
    },
    [apiKey, baseUrl, endpointMode]
  );

  useAppRefresh("settings", () => {
    void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    void api.getBackupInfo().then(setBackupInfo).catch(() => {});
  });

  useEffect(() => {
    void api.getSettings().then(({ settings, meta }) => {
      setBotEnabled(settings.bot_enabled !== "false");
      setCrmAiEnabled(settings.crm_ai_enabled !== "false");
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
      setBackgroundBatchPauseEnabled(settings.background_batch_pause_enabled !== "false");
      if (settings.background_batch_size) {
        setBackgroundBatchSize(settings.background_batch_size);
      }
      if (settings.background_batch_pause_minutes) {
        setBackgroundBatchPauseMinutes(settings.background_batch_pause_minutes);
      }
      if (settings.timezone_offset_hours !== undefined) {
        setTimezoneOffsetHours(settings.timezone_offset_hours);
      }
      if (settings.admin_notify_phones !== undefined) {
        setAdminNotifyPhones(settings.admin_notify_phones);
      }
      setAdminNotifyOrderEnabled(settings.admin_notify_order_enabled !== "false");
      setAdminNotifyCrmOrderEnabled(settings.admin_notify_crm_order_enabled !== "false");
      setAdminNotifyEscalationEnabled(settings.admin_notify_escalation_enabled !== "false");
      setAdminNotifyCrmEscalationEnabled(settings.admin_notify_crm_escalation_enabled !== "false");
      setAdminNotifyNontextEnabled(settings.admin_notify_nontext_enabled !== "false");
      setAdminNotifyCrmNontextEnabled(settings.admin_notify_crm_nontext_enabled !== "false");
      setAdminTypingPresenceEnabled(settings.admin_typing_presence_enabled !== "false");
      setInboxConfirmPauseToggle(settings.inbox_confirm_pause_toggle !== "false");
      if (settings.admin_notify_template_order !== undefined) {
        setAdminNotifyTemplateOrder(settings.admin_notify_template_order);
      }
      if (settings.admin_notify_template_crm_order !== undefined) {
        setAdminNotifyTemplateCrmOrder(settings.admin_notify_template_crm_order);
      }
      if (settings.admin_notify_template_escalation !== undefined) {
        setAdminNotifyTemplateEscalation(settings.admin_notify_template_escalation);
      }
      if (settings.admin_notify_template_crm_escalation !== undefined) {
        setAdminNotifyTemplateCrmEscalation(settings.admin_notify_template_crm_escalation);
      }
      if (settings.admin_notify_template_nontext !== undefined) {
        setAdminNotifyTemplateNontext(settings.admin_notify_template_nontext);
      }
      if (settings.admin_notify_template_crm_nontext !== undefined) {
        setAdminNotifyTemplateCrmNontext(settings.admin_notify_template_crm_nontext);
      }

      setHasEnvDefaultKey(Boolean(meta?.hasEnvDefaultKey));
      setApiKey(settings.llm_api_key ?? "");

      const savedUrl = settings.llm_base_url || meta?.defaultBaseUrl || DEFAULT_BASE_URL;
      setBaseUrl(savedUrl);
      setEndpointMode(savedUrl !== DEFAULT_BASE_URL ? "manual" : "default");

      if (settings.llm_model) setModel(settings.llm_model);
      if (settings.llm_price_cache_hit_per_1m !== undefined) {
        setLlmPriceCacheHitPer1m(settings.llm_price_cache_hit_per_1m);
      }
      if (settings.llm_price_input_per_1m !== undefined) {
        setLlmPriceInputPer1m(settings.llm_price_input_per_1m);
      }
      if (settings.llm_price_output_per_1m !== undefined) {
        setLlmPriceOutputPer1m(settings.llm_price_output_per_1m);
      }
      if (settings.llm_temperature !== undefined) setLlmTemperature(settings.llm_temperature);
      if (settings.llm_max_tokens !== undefined) setLlmMaxTokens(settings.llm_max_tokens);
      if (settings.llm_followup_max_tokens !== undefined) {
        setLlmFollowUpMaxTokens(settings.llm_followup_max_tokens);
      }
      if (settings.llm_context_messages !== undefined) {
        setLlmContextMessages(settings.llm_context_messages);
      }
      if (settings.llm_crm_context_messages !== undefined) {
        setLlmCrmContextMessages(settings.llm_crm_context_messages);
      }
      setAutoProvisionStandardLabels(settings.auto_provision_standard_labels !== "false");
      if (settings.standard_wa_labels !== undefined) {
        setStandardWaLabels(settings.standard_wa_labels);
      }
      if (settings.order_completion_labels !== undefined) {
        setOrderCompletionLabels(settings.order_completion_labels);
      }
      if (settings.in_progress_order_labels !== undefined) {
        setInProgressOrderLabels(settings.in_progress_order_labels);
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
      if (meta?.hasEnvDefaultKey || settings.llm_api_key) {
        void runBalanceCheck({
          key: settings.llm_api_key ?? "",
          url: savedUrl,
        });
      }
    });
    void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    void api.getWaEngine().then(setWaEngineInfo).catch(() => {});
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
    const onLabelsUpdated = ({ accountId, labels }: { accountId?: number; labels: WaLabel[] }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      setWaLabels(labels);
    };
    const onSettingsUpdated = ({
      accountId,
      settings,
    }: {
      accountId?: number;
      settings: Record<string, string>;
    }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      setBotEnabled(settings.bot_enabled !== "false");
      setCrmAiEnabled(settings.crm_ai_enabled !== "false");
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
    const onDataCleared = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      void api.getBackupInfo().then(setBackupInfo).catch(() => {});
    };
    const onWaEngineUpdated = (payload?: WaEngineInfo) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (payload) setWaEngineInfo(payload);
    };

    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("data:cleared", onDataCleared);
    socket.on("wa:engine_updated", onWaEngineUpdated);
    socket.on("connect", onConnect);

    return () => {
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("data:cleared", onDataCleared);
      socket.off("wa:engine_updated", onWaEngineUpdated);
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
        crm_ai_enabled: String(crmAiEnabled),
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
        background_batch_pause_enabled: String(backgroundBatchPauseEnabled),
        background_batch_size: String(
          Math.min(100, Math.max(3, Math.round(Number(backgroundBatchSize) || 15)))
        ),
        background_batch_pause_minutes: String(
          Math.min(30, Math.max(1, Math.round(Number(backgroundBatchPauseMinutes) || 4)))
        ),
        timezone_offset_hours: timezoneOffsetHours,
        admin_notify_phones: adminNotifyPhones.trim(),
        admin_notify_order_enabled: String(adminNotifyOrderEnabled),
        admin_notify_crm_order_enabled: String(adminNotifyCrmOrderEnabled),
        admin_notify_escalation_enabled: String(adminNotifyEscalationEnabled),
        admin_notify_crm_escalation_enabled: String(adminNotifyCrmEscalationEnabled),
        admin_notify_nontext_enabled: String(adminNotifyNontextEnabled),
        admin_notify_crm_nontext_enabled: String(adminNotifyCrmNontextEnabled),
        admin_typing_presence_enabled: String(adminTypingPresenceEnabled),
        inbox_confirm_pause_toggle: String(inboxConfirmPauseToggle),
        admin_notify_template_order: adminNotifyTemplateOrder,
        admin_notify_template_crm_order: adminNotifyTemplateCrmOrder,
        admin_notify_template_escalation: adminNotifyTemplateEscalation,
        admin_notify_template_crm_escalation: adminNotifyTemplateCrmEscalation,
        admin_notify_template_nontext: adminNotifyTemplateNontext,
        admin_notify_template_crm_nontext: adminNotifyTemplateCrmNontext,
        llm_api_key: apiKey.trim(),
        llm_base_url:
          endpointMode === "manual" ? baseUrl.trim() || DEFAULT_BASE_URL : DEFAULT_BASE_URL,
        llm_model: model.trim() || "deepseek-chat",
        llm_price_cache_hit_per_1m: llmPriceCacheHitPer1m.trim(),
        llm_price_input_per_1m: llmPriceInputPer1m.trim(),
        llm_price_output_per_1m: llmPriceOutputPer1m.trim(),
        llm_temperature: llmTemperature.trim() || "0.4",
        llm_max_tokens: llmMaxTokens.trim() || "1500",
        llm_followup_max_tokens: llmFollowUpMaxTokens.trim() || "800",
        llm_context_messages: llmContextMessages.trim() || "20",
        llm_crm_context_messages: llmCrmContextMessages.trim() || "10",
        auto_provision_standard_labels: String(autoProvisionStandardLabels),
        standard_wa_labels:
          standardWaLabels.trim() || "Order baru, Order Selesai, CRM, RO 1, RO 2, RO 3",
        order_completion_labels: orderCompletionLabels.trim() || "Order Selesai, RO 1, RO 2, RO 3",
        in_progress_order_labels: inProgressOrderLabels.trim() || "Order baru, Orderan baru",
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

    const orderMasuk = resolveLabel("Order baru");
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
    <div className="space-y-4 sm:space-y-6">
      <div className="hidden sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <SegmentedControl
          value={activeSubTab}
          onChange={setActiveSubTab}
          options={[
            { value: "connection_ai", label: "Koneksi & AI" },
            { value: "automation", label: "Perilaku Bot" },
            { value: "contacts", label: "Simpan Kontak WA" },
            { value: "auto_labeling", label: "Auto-Labeling" },
            { value: "backup", label: "Backup & Data" },
            { value: "updates", label: "Update & Changelog" },
          ]}
        />
      </div>

      {/* Mobile Native 2x3 Symmetrical Tab Grid */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-muted/60 p-1 sm:hidden">
        {(
          [
            { value: "connection_ai", label: "Koneksi & AI" },
            { value: "automation", label: "Perilaku Bot" },
            { value: "contacts", label: "Kontak WA" },
            { value: "auto_labeling", label: "Auto-Label" },
            { value: "backup", label: "Backup" },
            { value: "updates", label: "Update" },
          ] as const
        ).map((t) => {
          const active = activeSubTab === t.value;
          return (
            <button
              key={t.value}
              type="button"
              onClick={() => setActiveSubTab(t.value)}
              className={`rounded-lg px-1.5 py-2 text-center text-[11px] font-semibold leading-tight transition-all ${
                active
                  ? "bg-card text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <form onSubmit={handleSave} className="space-y-4 sm:space-y-6">
        {activeSubTab === "connection_ai" && (
          <div className="grid gap-4 sm:gap-6 lg:grid-cols-12">
            {/* Left: Konfigurasi AI */}
            <div className="lg:col-span-7">
              <Card>
                <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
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
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <div className="relative min-w-0 flex-1">
                        <Input
                          type={showKey ? "text" : "password"}
                          value={apiKey}
                          onChange={(e) => setApiKey(e.target.value)}
                          placeholder="sk-..."
                          className="pr-10 font-mono text-[13px] sm:text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => setShowKey((v) => !v)}
                          className="absolute right-2.5 top-2 text-muted-foreground hover:text-foreground sm:top-2.5"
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
                        className="w-full sm:w-auto"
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

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-secondary/25 px-3 py-2">
                      <div className="min-w-0">
                        <p className="text-[11px] font-medium text-muted-foreground">
                          Sisa Saldo API Key AI
                          {llmBalance?.provider ? ` (${llmBalance.provider})` : ""}
                        </p>
                        {checkingBalance ? (
                          <p className="text-xs text-muted-foreground">Memeriksa saldo...</p>
                        ) : balanceError ? (
                          <p className="text-xs text-destructive">{balanceError}</p>
                        ) : llmBalance ? (
                          llmBalance.supported ? (
                            <p className="text-sm font-bold text-emerald-600 tabular-nums dark:text-emerald-400">
                              {llmBalance.currency ?? "USD"} {llmBalance.totalBalance ?? "0.00"}
                              {llmBalance.grantedBalance && Number(llmBalance.grantedBalance) > 0
                                ? ` (Bonus: ${llmBalance.grantedBalance})`
                                : ""}
                            </p>
                          ) : (
                            <p className="text-xs text-muted-foreground">
                              {llmBalance.message || "Cek saldo otomatis tidak didukung provider ini."}
                            </p>
                          )
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            Klik Cek Saldo untuk melihat sisa kredit API Key.
                          </p>
                        )}
                      </div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={checkingBalance}
                        onClick={() => void runBalanceCheck()}
                        className="h-7 px-2.5 text-xs"
                      >
                        {checkingBalance ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        Cek Saldo
                      </Button>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Endpoint Base URL</label>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <SegmentedControl
                        value={endpointMode}
                        onChange={handleEndpointModeChange}
                        options={[
                          { value: "default", label: "DeepSeek Default" },
                          { value: "manual", label: "Manual URL" },
                        ]}
                      />
                      <span className="max-w-full truncate font-mono text-[11px] text-muted-foreground sm:text-xs">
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

                  <div className="space-y-2 rounded-lg border border-border bg-secondary/20 p-3">
                    <div>
                      <p className="text-xs font-semibold text-foreground">
                        Tarif Biaya AI Custom ($ USD per 1M Token, Opsional)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Kosongkan untuk hitung otomatis tarif resmi DeepSeek (termasuk Peak/Off-Peak UTC) atau isi manual jika memakai model/provider lain.
                      </p>
                    </div>
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Cache Hit ($/1M)
                        </label>
                        <Input
                          type="number"
                          step="0.0001"
                          min={0}
                          value={llmPriceCacheHitPer1m}
                          onChange={(e) => setLlmPriceCacheHitPer1m(e.target.value)}
                          placeholder="Auto (0.003)"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Input / Miss ($/1M)
                        </label>
                        <Input
                          type="number"
                          step="0.0001"
                          min={0}
                          value={llmPriceInputPer1m}
                          onChange={(e) => setLlmPriceInputPer1m(e.target.value)}
                          placeholder="Auto (0.15)"
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Output ($/1M)
                        </label>
                        <Input
                          type="number"
                          step="0.0001"
                          min={0}
                          value={llmPriceOutputPer1m}
                          onChange={(e) => setLlmPriceOutputPer1m(e.target.value)}
                          placeholder="Auto (0.60)"
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="space-y-3 border-t border-border pt-3">
                    <div>
                      <p className="text-xs font-semibold text-foreground">
                        Parameter Perilaku AI (Opsional)
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        Atur gaya bahasa, batas panjang balasan, dan seberapa jauh AI mengingat riwayat percakapan. Biarkan nilai default jika sudah cocok.
                      </p>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-3">
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          Gaya Jawaban / Temperature (0–1.5)
                        </label>
                        <Input
                          type="number"
                          step="0.1"
                          min={0}
                          max={1.5}
                          value={llmTemperature}
                          onChange={(e) => setLlmTemperature(e.target.value)}
                        />
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          Makin kecil (0.1–0.4) = patuh pada data toko &amp; minim ngarang. Makin besar (0.7–1.2) = lebih luwes/bervariasi. Rekomendasi: <strong>0.4</strong>.
                        </p>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          Batas Panjang Balasan CS (Token)
                        </label>
                        <Input
                          type="number"
                          min={100}
                          max={8000}
                          value={llmMaxTokens}
                          onChange={(e) => setLlmMaxTokens(e.target.value)}
                        />
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          Panjang maks 1x balasan AI saat chat masuk (termasuk token berpikir model). Jangan terlalu kecil agar balasan tidak kosong/terpotong. Rekomendasi: <strong>1500</strong>.
                        </p>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          Batas Panjang Follow-Up / CRM (Token)
                        </label>
                        <Input
                          type="number"
                          min={60}
                          max={4000}
                          value={llmFollowUpMaxTokens}
                          onChange={(e) => setLlmFollowUpMaxTokens(e.target.value)}
                        />
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          Batas panjang pesan otomatis Follow-Up &amp; CRM mode AI (sudah termasuk token berpikir model). Rekomendasi: <strong>800</strong>.
                        </p>
                      </div>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          Memori Chat CS &amp; Follow-Up (pesan)
                        </label>
                        <Input
                          type="number"
                          min={4}
                          max={50}
                          value={llmContextMessages}
                          onChange={(e) => setLlmContextMessages(e.target.value)}
                        />
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          Jumlah chat terakhir yang dibaca AI sebelum membalas. Makin besar makin ingat konteks lama, tapi pemakaian token lebih banyak. Default: <strong>20</strong>.
                        </p>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Memori Chat CRM (pesan)</label>
                        <Input
                          type="number"
                          min={2}
                          max={30}
                          value={llmCrmContextMessages}
                          onChange={(e) => setLlmCrmContextMessages(e.target.value)}
                        />
                        <p className="text-[11px] leading-relaxed text-muted-foreground">
                          Jumlah chat terakhir yang dibaca AI saat menyusun pesan repeat order CRM agar lebih relevan dengan obrolan sebelumnya. Default: <strong>10</strong>.
                        </p>
                      </div>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>

            {/* Right: Koneksi WhatsApp & QR */}
            <div className="lg:col-span-5">
              <Card>
                <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Smartphone className="h-4 w-4 text-primary" />
                    <div>
                      <CardTitle>
                        Koneksi WhatsApp &amp; QR (
                        {(waState.engine ??
                          waEngineInfo?.runningEngine ??
                          waEngineInfo?.effectiveEngine ??
                          "whatsmeow") === "whatsmeow"
                          ? "Whatsmeow"
                          : "Baileys"}
                        )
                      </CardTitle>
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
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Input
                            type="tel"
                            placeholder="081234567890 atau 6281234567890"
                            value={pairingPhone}
                            onChange={(e) => setPairingPhone(e.target.value)}
                          />
                          <Button
                            type="button"
                            size="sm"
                            disabled={requestingCode || !pairingPhone.trim()}
                            className="w-full sm:w-auto"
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
                              onClick={async () => {
                                const ok = await copyTextToClipboard(waState.pairingCode ?? "");
                                toast(
                                  ok
                                    ? { type: "success", title: "Kode Pairing disalin" }
                                    : { type: "error", title: "Gagal menyalin kode pairing" }
                                );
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

                  {waEngineInfo &&
                    (() => {
                      const activeEngine =
                        waState.engine ?? waEngineInfo.runningEngine ?? waEngineInfo.effectiveEngine;
                      const isEngineLocked = waState.status === "connected";
                      return (
                        <div className="w-full space-y-2.5 rounded-md border border-border bg-muted/20 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <p className="text-xs font-medium">Engine WhatsApp (Akun Ini)</p>
                              <p className="text-[11px] text-muted-foreground">
                                {isEngineLocked
                                  ? "Engine terkunci selama WhatsApp terhubung. Putuskan dulu bila ingin mengganti."
                                  : "Pilih engine koneksi WhatsApp tanpa menghapus sesi masing-masing."}
                              </p>
                            </div>
                            <div className="flex items-center gap-1.5">
                              {isEngineLocked && (
                                <Badge variant="secondary" className="gap-1 text-[10px]">
                                  <Lock className="h-2.5 w-2.5" />
                                  Terkunci
                                </Badge>
                              )}
                              <Badge variant="outline" className="text-[10px]">
                                Aktif:{" "}
                                {activeEngine === "whatsmeow" ? "Whatsmeow (Go)" : "Baileys (Node)"}
                              </Badge>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {(
                              [
                                {
                                  id: "whatsmeow" as const,
                                  title: "Whatsmeow (Go Sidecar)",
                                  badge: waEngineInfo.whatsmeowReady ? "Disarankan" : "Binary Belum Ada",
                                  desc: "Anti-logout stabil, retry & app-state native Go, hemat RAM Node.",
                                  disabled: !waEngineInfo.whatsmeowReady,
                                },
                                {
                                  id: "baileys" as const,
                                  title: "Baileys (Node.js)",
                                  badge: "Klasik",
                                  desc: "Engine JavaScript bawaan sebagai cadangan atau fallback cepat.",
                                  disabled: false,
                                },
                              ] as const
                            ).map((opt) => {
                              const isSelected = activeEngine === opt.id;
                              const isOptionDisabled =
                                switchingEngine || opt.disabled || (isEngineLocked && !isSelected);
                              return (
                                <button
                                  key={opt.id}
                                  type="button"
                                  disabled={isOptionDisabled}
                                  onClick={() => {
                                    if (isEngineLocked || opt.id === activeEngine) return;
                                    setPendingSwitchEngine(opt.id);
                                  }}
                                  className={`flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-colors ${
                                    isSelected
                                      ? "border-primary bg-primary/5"
                                      : "border-border bg-background hover:bg-secondary/40"
                                  } ${isOptionDisabled && !isSelected ? "cursor-not-allowed opacity-55" : ""}`}
                                >
                                  <div className="flex w-full items-center justify-between gap-1.5">
                                    <span className="flex items-center gap-1 text-xs font-semibold text-foreground">
                                      {isEngineLocked && !isSelected && (
                                        <Lock className="h-3 w-3 text-muted-foreground" />
                                      )}
                                      {opt.title}
                                    </span>
                                    <span
                                      className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
                                        opt.id === "whatsmeow"
                                          ? waEngineInfo.whatsmeowReady
                                            ? "bg-primary/15 text-primary"
                                            : "bg-amber-500/15 text-amber-600 dark:text-amber-400"
                                          : "bg-secondary text-muted-foreground"
                                      }`}
                                    >
                                      {opt.badge}
                                    </span>
                                  </div>
                                  <p className="text-[11px] leading-snug text-muted-foreground">{opt.desc}</p>
                                </button>
                              );
                            })}
                          </div>

                          {!isEngineLocked && pendingSwitchEngine && (
                            <div className="space-y-2 rounded-md border border-primary/30 bg-background p-2.5 text-xs">
                              <p className="font-medium text-foreground">
                                Pindah engine ke{" "}
                                <span className="text-primary">
                                  {pendingSwitchEngine === "whatsmeow" ? "Whatsmeow (Go)" : "Baileys (Node)"}
                                </span>
                                ?
                              </p>
                              <p className="text-[11px] text-muted-foreground">
                                Koneksi akun ini akan dimuat ulang memakai engine baru. Sesi login masing-masing engine tetap tersimpan (scan QR/Pairing 1x jika engine tersebut belum pernah ditautkan).
                              </p>
                              <div className="flex justify-end gap-2">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={switchingEngine}
                                  onClick={() => setPendingSwitchEngine(null)}
                                >
                                  Batal
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={switchingEngine}
                                  onClick={async () => {
                                    const target = pendingSwitchEngine;
                                    setSwitchingEngine(true);
                                    try {
                                      const res = await api.switchWaEngine(target, true);
                                      setWaEngineInfo(res);
                                      setPendingSwitchEngine(null);
                                      toast({
                                        type: "success",
                                        title: `Engine diubah ke ${target === "whatsmeow" ? "Whatsmeow" : "Baileys"}`,
                                        description: "Koneksi WhatsApp akun ini sedang dimuat ulang.",
                                      });
                                    } catch (err) {
                                      toast({
                                        type: "error",
                                        title: "Gagal mengganti WA engine",
                                        description: err instanceof Error ? err.message : undefined,
                                      });
                                    } finally {
                                      setSwitchingEngine(false);
                                    }
                                  }}
                                >
                                  {switchingEngine ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <RefreshCw className="h-3.5 w-3.5" />
                                  )}
                                  Terapkan &amp; Muat Ulang
                                </Button>
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })()}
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
                      onClick={() => setConfirmCopyOpen(true)}
                    >
                      {copyingSettings ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      Salin ke Akun Ini
                    </Button>
                    <ConfirmDialog
                      open={confirmCopyOpen}
                      title="Salin Pengaturan Akun?"
                      description={`Salin seluruh pengaturan dari "${accountsList.find((a) => a.id === copySourceId)?.name ?? "akun sumber"}" ke akun aktif saat ini? Pengaturan per-akun saat ini akan ditimpa.`}
                      confirmLabel="Ya, Salin Pengaturan"
                      variant="default"
                      loading={copyingSettings}
                      onCancel={() => setConfirmCopyOpen(false)}
                      onConfirm={async () => {
                        const targetId = getActiveAccountId();
                        const src = accountsList.find((a) => a.id === copySourceId);
                        setCopyingSettings(true);
                        try {
                          const res = await api.copyAccountSettings(targetId, copySourceId);
                          setConfirmCopyOpen(false);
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
                    />
                  </CardContent>
                </Card>
              )}
            </div>
          </div>
        )}

        {activeSubTab === "automation" && (
          <div className="grid items-start gap-6 lg:grid-cols-12">
            <div className="space-y-6 lg:col-span-6">
              <Card>
              <CardHeader>
                <CardTitle>Perilaku Bot WhatsApp</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Aktifkan AI Akuisisi (Non-CRM)</p>
                    <p className="text-xs text-muted-foreground">
                      Matikan sementara jika chat prospek baru / iklan FB ditangani manual oleh admin.
                    </p>
                  </div>
                  <Switch compactOnMobile checked={botEnabled} onCheckedChange={setBotEnabled} />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Aktifkan AI CRM (Pelanggan Pasca-Order)</p>
                    <p className="text-xs text-muted-foreground">
                      Kontrol terpisah untuk balasan otomatis AI khusus kontak yang terdaftar di CRM.
                    </p>
                  </div>
                  <Switch compactOnMobile checked={crmAiEnabled} onCheckedChange={setCrmAiEnabled} />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Deteksi Otomatis Iklan FB (CTWA)</p>
                    <p className="text-xs text-muted-foreground">
                      Otomatis membaca metadata iklan Facebook dari pesan masuk pelanggan.
                    </p>
                  </div>
                  <Switch compactOnMobile checked={fbAutoDetect} onCheckedChange={setFbAutoDetect} />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Status &ldquo;Sedang Mengetik...&rdquo; ke Pelanggan</p>
                    <p className="text-xs text-muted-foreground">
                      Saat CS mengetik balasan di Kotak Masuk, WhatsApp pelanggan menampilkan status typing.
                    </p>
                  </div>
                  <Switch
                    compactOnMobile
                    checked={adminTypingPresenceEnabled}
                    onCheckedChange={setAdminTypingPresenceEnabled}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                  <div>
                    <p className="text-sm font-medium">Konfirmasi Tombol Jeda / Lanjut AI, FU, &amp; CRM</p>
                    <p className="text-xs text-muted-foreground">
                      Saat aktif (default), menekan tombol Jeda/Lanjut AI, FU, atau CRM di Kotak Masuk menampilkan popup konfirmasi dulu. Matikan agar eksekusi langsung tanpa popup.
                    </p>
                  </div>
                  <Switch
                    compactOnMobile
                    checked={inboxConfirmPauseToggle}
                    onCheckedChange={setInboxConfirmPauseToggle}
                  />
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

                  <div className="mt-2 space-y-3 rounded-lg border border-border/80 bg-secondary/20 p-3">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs font-semibold">
                          Jeda Istirahat Per Gelombang (Follow-Up &amp; CRM)
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          Setelah mengirim sejumlah pesan Follow-Up/CRM beruntun, bot otomatis istirahat sebentar sebelum lanjut gelombang berikutnya (balasan AI chat masuk tetap diprioritaskan).
                        </p>
                      </div>
                      <Switch
                        disabled={!sendCooldownEnabled}
                        checked={backgroundBatchPauseEnabled}
                        onCheckedChange={setBackgroundBatchPauseEnabled}
                      />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Pesan per Gelombang</label>
                        <Input
                          type="number"
                          min={3}
                          max={100}
                          disabled={!sendCooldownEnabled || !backgroundBatchPauseEnabled}
                          value={backgroundBatchSize}
                          onChange={(e) => setBackgroundBatchSize(e.target.value)}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Istirahat setiap kirim X pesan Follow-Up/CRM (rekomendasi: 12–20).
                        </p>
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Lama Istirahat (menit)</label>
                        <Input
                          type="number"
                          min={1}
                          max={30}
                          disabled={!sendCooldownEnabled || !backgroundBatchPauseEnabled}
                          value={backgroundBatchPauseMinutes}
                          onChange={(e) => setBackgroundBatchPauseMinutes(e.target.value)}
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Durasi jeda antar gelombang (rekomendasi: 3–5 menit).
                        </p>
                      </div>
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
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>Label WA &amp; Penyelesaian Order</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <label className="text-sm font-medium">Label Order Dalam Proses (pisahkan dengan koma)</label>
                  <Input
                    value={inProgressOrderLabels}
                    onChange={(e) => setInProgressOrderLabels(e.target.value)}
                    placeholder="Order baru, Orderan baru"
                  />
                  <p className="text-xs text-muted-foreground">
                    Daftar nama label WA yang dipakai untuk filter &ldquo;Order Akuisisi&rdquo; &amp; &ldquo;Order CRM&rdquo; di Kotak Masuk.
                  </p>
                </div>

                <div className="space-y-1.5">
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

                <div className="space-y-3 border-t border-border pt-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">Auto-Buat Label Baku Saat Connect WA</p>
                      <p className="text-xs text-muted-foreground">
                        Otomatis memastikan daftar label baku di bawah tersedia saat WhatsApp terhubung.
                      </p>
                    </div>
                    <Switch
                      checked={autoProvisionStandardLabels}
                      onCheckedChange={setAutoProvisionStandardLabels}
                    />
                  </div>
                  {autoProvisionStandardLabels && (
                    <div className="space-y-1.5">
                      <label className="text-xs font-medium">Daftar Label Baku WA (pisahkan dengan koma)</label>
                      <Input
                        value={standardWaLabels}
                        onChange={(e) => setStandardWaLabels(e.target.value)}
                        placeholder="Order baru, Order Selesai, CRM, RO 1, RO 2, RO 3"
                      />
                    </div>
                  )}
                </div>
              </CardContent>
            </Card>
            </div>

            <div className="space-y-6 lg:col-span-6">
              <Card>
                <CardHeader>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>Nomor Admin &amp; Template Notifikasi WhatsApp</CardTitle>
                    <Badge variant="secondary" className="text-[11px]">
                      {[
                        adminNotifyOrderEnabled,
                        adminNotifyEscalationEnabled,
                        adminNotifyNontextEnabled,
                        adminNotifyCrmOrderEnabled,
                        adminNotifyCrmEscalationEnabled,
                        adminNotifyCrmNontextEnabled,
                      ].filter(Boolean).length}
                      /6 aktif
                    </Badge>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Pilih jenis notifikasi yang ingin dikirim ke nomor WA admin di bawah (pisahkan nomor dengan koma). Notifikasi <strong>Akuisisi</strong> dan <strong>CRM</strong> dipisah penuh untuk Order, Eskalasi AI, dan Pesan Non-Teks.
                  </p>
                </CardHeader>
                <CardContent className="space-y-5">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Nomor WA Admin (pisahkan dengan koma)</label>
                    <Input
                      value={adminNotifyPhones}
                      onChange={(e) => setAdminNotifyPhones(e.target.value)}
                      placeholder="Contoh: 6281234567890, 6289876543210"
                    />
                  </div>

                  {[
                    {
                      groupTitle: "Notifikasi Akuisisi (Lead Baru)",
                      items: [
                        {
                          key: "order",
                          label: "Order Masuk",
                          enabled: adminNotifyOrderEnabled,
                          setEnabled: setAdminNotifyOrderEnabled,
                          value: adminNotifyTemplateOrder,
                          setValue: setAdminNotifyTemplateOrder,
                          vars: ["{nama}", "{cs}", "{phone}", "{pesanan}", "{alamat}"],
                        },
                        {
                          key: "escalation",
                          label: "Eskalasi AI",
                          enabled: adminNotifyEscalationEnabled,
                          setEnabled: setAdminNotifyEscalationEnabled,
                          value: adminNotifyTemplateEscalation,
                          setValue: setAdminNotifyTemplateEscalation,
                          vars: ["{nama}", "{cs}", "{phone}", "{alasan}"],
                        },
                        {
                          key: "nontext",
                          label: "Pesan Non-Teks",
                          enabled: adminNotifyNontextEnabled,
                          setEnabled: setAdminNotifyNontextEnabled,
                          value: adminNotifyTemplateNontext,
                          setValue: setAdminNotifyTemplateNontext,
                          vars: ["{nama}", "{cs}", "{phone}", "{pesan}"],
                        },
                      ],
                    },
                    {
                      groupTitle: "Notifikasi CRM (Pelanggan Repeat Order)",
                      items: [
                        {
                          key: "crm_order",
                          label: "Order Masuk CRM",
                          enabled: adminNotifyCrmOrderEnabled,
                          setEnabled: setAdminNotifyCrmOrderEnabled,
                          value: adminNotifyTemplateCrmOrder,
                          setValue: setAdminNotifyTemplateCrmOrder,
                          vars: ["{nama}", "{cs}", "{phone}", "{pesanan}", "{alamat}"],
                        },
                        {
                          key: "crm_escalation",
                          label: "Eskalasi AI CRM",
                          enabled: adminNotifyCrmEscalationEnabled,
                          setEnabled: setAdminNotifyCrmEscalationEnabled,
                          value: adminNotifyTemplateCrmEscalation,
                          setValue: setAdminNotifyTemplateCrmEscalation,
                          vars: ["{nama}", "{cs}", "{phone}", "{alasan}"],
                        },
                        {
                          key: "crm_nontext",
                          label: "Pesan Non-Teks CRM",
                          enabled: adminNotifyCrmNontextEnabled,
                          setEnabled: setAdminNotifyCrmNontextEnabled,
                          value: adminNotifyTemplateCrmNontext,
                          setValue: setAdminNotifyTemplateCrmNontext,
                          vars: ["{nama}", "{cs}", "{phone}", "{pesan}"],
                        },
                      ],
                    },
                  ].map((group) => (
                    <div key={group.groupTitle} className="space-y-2.5">
                      <div className="flex items-center justify-between border-b border-border/60 pb-1">
                        <p className="text-xs font-semibold text-foreground">{group.groupTitle}</p>
                        <span className="text-[11px] text-muted-foreground">
                          {group.items.filter((i) => i.enabled).length}/{group.items.length} aktif
                        </span>
                      </div>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {group.items.map((item) => (
                          <div
                            key={item.key}
                            className={`space-y-2 rounded-lg border p-3 transition-opacity ${
                              item.enabled
                                ? "border-border bg-background/40"
                                : "border-border/50 bg-muted/20 opacity-65"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <label className="truncate text-xs font-medium">{item.label}</label>
                              <label className="flex shrink-0 cursor-pointer items-center gap-1.5 text-[11px] font-medium">
                                <input
                                  type="checkbox"
                                  checked={item.enabled}
                                  onChange={(e) => item.setEnabled(e.target.checked)}
                                  className="h-3.5 w-3.5 accent-primary"
                                />
                                <span>{item.enabled ? "Aktif" : "Nonaktif"}</span>
                              </label>
                            </div>
                            <Textarea
                              rows={4}
                              value={item.value}
                              onChange={(e) => item.setValue(e.target.value)}
                            />
                            <p className="text-[11px] text-muted-foreground">
                              Variabel:{" "}
                              {item.vars.map((v, idx) => (
                                <span key={v}>
                                  {idx > 0 ? ", " : ""}
                                  <code>{v}</code>
                                </span>
                              ))}
                            </p>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <SettingsCourierGroupCard />
            </div>
          </div>
        )}

        {activeSubTab === "contacts" && (
          <div className="grid items-start gap-6 lg:grid-cols-12">
            <div className="lg:col-span-6">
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
                            desc: "Simpan otomatis saat customer menyerahkan nama lewat chat/pesanan atau diubah oleh admin.",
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
                </CardContent>
              </Card>
            </div>

            <div className="lg:col-span-6">
              <Card>
                <CardHeader>
                  <CardTitle>Format &amp; Sinkronisasi Buku Telepon</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Atur pola penamaan kontak otomatis dan sinkronisasi ke buku telepon HP utama.
                  </p>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium">Format Nama Kontak</label>
                    <Input
                      value={autoSaveContactFormat}
                      onChange={(e) => setAutoSaveContactFormat(e.target.value)}
                      placeholder="CS - {nama}"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Gunakan <code>{"{nama}"}</code>, <code>{"{cs}"}</code>, atau{" "}
                      <code>{"{nomor}"}</code>. Contoh: <code>CS {"{cs}"} - {"{nama}"}</code>
                    </p>
                  </div>

                  <div className="flex items-center justify-between rounded-md border border-border/70 bg-secondary/20 px-3 py-2.5">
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
                </CardContent>
              </Card>
            </div>
          </div>
        )}

        {activeSubTab === "auto_labeling" && (
          <SettingsAutoLabelTab
            autoLabelRules={autoLabelRules}
            setAutoLabelRules={setAutoLabelRules}
            waLabels={waLabels}
            applyingPreset={applyingPreset}
            onApplyRecommendedPreset={handleApplyRecommendedPreset}
          />
        )}

        {activeSubTab === "backup" && (
          <SettingsBackupTab backupInfo={backupInfo} setBackupInfo={setBackupInfo} />
        )}

        {activeSubTab === "updates" && <SettingsUpdatesTab />}

        {activeSubTab !== "backup" && activeSubTab !== "updates" && (
          <div>
            <Button type="submit" disabled={saving} className="w-full sm:w-auto">
              <Save className="h-4 w-4" />
              {saving ? "Menyimpan..." : "Simpan Semua Pengaturan"}
            </Button>
          </div>
        )}
      </form>

    </div>
  );
}
