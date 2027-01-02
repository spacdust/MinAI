/// <reference types="vite/client" />
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bookmark,
  BookOpen,
  Bot,
  CalendarClock,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Filter,
  History,
  ImagePlus,
  ListChecks,
  Loader2,
  Megaphone,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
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
import { CrmCatalogPanel } from "@/components/CrmCatalogPanel";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { DateTime24Picker, formatDisplayDateTime24 } from "@/components/ui/datetime-24-picker";
import { ImageZoomModal } from "@/components/ui/image-zoom-modal";
import { Input } from "@/components/ui/input";
import { NumericInput } from "@/components/ui/numeric-input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { isMobileBackNavEligible, useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { getSocket } from "@/lib/socket";
import {
  api,
  getActiveAccountId,
  type BroadcastFilterCriteria,
  type BroadcastStatusSnapshot,
  type BroadcastTargetRecipient,
} from "@/services/api";
import { cn } from "@/lib/utils";
import {
  computeBroadcastEstimate,
  computeDefaultNightBroadcastStart,
  formatCompactDurationId,
  formatDurationRangeId,
  formatFinishEstimateLabel,
  renderBroadcastAdaptiveMessage,
  type NightBroadcastWindowInput,
} from "@/utils/broadcastEstimate";
import { LEAD_STATUS_LABELS } from "@/utils/labels";
import {
  fromLocalDateTimeInputToIso,
  parseBroadcastLastConfigFromSettings,
  parseBroadcastPresetsFromSettings,
  parseBroadcastPromoProfilesFromSettings,
} from "@/utils/catalogRules";
import type {
  BroadcastPreset,
  BroadcastPromoCatalogProfile,
  BroadcastPromoValidityMode,
  Lead,
  LeadStatus,
  WaLabel,
} from "@/types";

interface BroadcastPageProps {
  leads: Lead[];
  waLabels: WaLabel[];
}

type BroadcastSubTab = "compose" | "queue" | "promo" | "history";

const BROADCAST_STATUS_OPTIONS: LeadStatus[] = [
  "NEW_LEAD",
  "ASKING",
  "INTERESTED",
  "CLOSING",
  "ORDERED",
  "SCHEDULED",
  "NEED_HUMAN",
  "CRM_NEED_HUMAN",
];

function toLocalDateTimeInputValue(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours()
  )}:${pad(d.getMinutes())}`;
}

export function BroadcastPage({ leads, waLabels }: BroadcastPageProps) {
  const { toast } = useToast();

  const [subTab, setSubTab] = useState<BroadcastSubTab>("compose");
  const subTabRef = useRef<BroadcastSubTab>("compose");
  subTabRef.current = subTab;
  const lastServerPromoJsonRef = useRef<string | null>(null);
  const [title, setTitle] = useState("");
  const [targetMode, setTargetMode] = useState<"filter" | "manual">("filter");
  const [manualPhones, setManualPhones] = useState("");

  // Specific DB filter states
  const [filterSearch, setFilterSearch] = useState("");
  const [selectedStatuses, setSelectedStatuses] = useState<LeadStatus[]>([]);
  const [includeHistoryChat, setIncludeHistoryChat] = useState(false);
  const [selectedLabelIds, setSelectedLabelIds] = useState<string[]>([]);
  const [labelMatchMode, setLabelMatchMode] = useState<"any" | "all">("any");
  const [excludeLabelIds, setExcludeLabelIds] = useState<string[]>([]);
  const [showExcludeLabels, setShowExcludeLabels] = useState(false);
  const [crmFilter, setCrmFilter] = useState<"all" | "only" | "exclude">("all");
  const [minCrmLayer, setMinCrmLayer] = useState<number>(0);
  const [maxCrmLayerInput, setMaxCrmLayerInput] = useState<string>("");
  const [minFollowUpLayer, setMinFollowUpLayer] = useState<number>(0);
  const [orderFilter, setOrderFilter] = useState<"all" | "ordered" | "never_ordered">("all");
  const [replyFilter, setReplyFilter] = useState<
    "all" | "replied" | "replied_never_ordered" | "no_reply"
  >("all");
  const [interestFilter, setInterestFilter] = useState<"all" | "interested_not_closed">("all");
  const [excludeOutsideJabodetabek, setExcludeOutsideJabodetabek] = useState(false);
  const [adSourceFilter, setAdSourceFilter] = useState<"all" | "fb_ads" | "non_fb_ads">("all");
  const [maxBatch, setMaxBatch] = useState(50);
  const [visibleChecklistCount, setVisibleChecklistCount] = useState(100);

  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewTotalMatched, setPreviewTotalMatched] = useState(0);
  const [matchedRecipients, setMatchedRecipients] = useState<BroadcastTargetRecipient[]>([]);
  const [excludedPhones, setExcludedPhones] = useState<Set<string>>(() => new Set());

  // Composer & media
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
  const [previewZoomImage, setPreviewZoomImage] = useState<{ url: string; title: string } | null>(
    null
  );
  const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);

  useBackHandler(mobilePreviewOpen && isMobileBackNavEligible(), () => setMobilePreviewOpen(false));
  useBackHandler(Boolean(previewZoomImage) && isMobileBackNavEligible(), () =>
    setPreviewZoomImage(null)
  );
  const [replyMode, setReplyMode] = useState<"ai" | "admin">("ai");

  // Delay & anti-ban settings
  const [delaySeconds, setDelaySeconds] = useState(12);
  const [randomizeDelay, setRandomizeDelay] = useState(true);
  const [batchSize, setBatchSize] = useState(15);
  const [batchPauseSec, setBatchPauseSec] = useState(45);

  // Schedule settings (default: terjadwal malam di luar jam CRM & Follow-Up, tetap bisa di-custom)
  const nightSettingsRef = useRef<NightBroadcastWindowInput>({});
  const userEditedScheduleRef = useRef(false);
  const [scheduleWindowInfo, setScheduleWindowInfo] = useState(() =>
    computeDefaultNightBroadcastStart()
  );
  const [scheduleMode, setScheduleMode] = useState<"now" | "scheduled">("scheduled");
  const [scheduledLocalInput, setScheduledLocalInput] = useState(() =>
    toLocalDateTimeInputValue(computeDefaultNightBroadcastStart().startMs)
  );
  const [nowMs, setNowMs] = useState(() => Date.now());

  const [busy, setBusy] = useState(false);
  const [snapshot, setSnapshot] = useState<BroadcastStatusSnapshot | null>(null);
  const [aiGreetWithWaName, setAiGreetWithWaName] = useState(false);
  const [aiNameCallMode, setAiNameCallMode] = useState<"full" | "first">("full");
  const [promoCatalogEnabled, setPromoCatalogEnabled] = useState(false);
  const [promoCatalogMarkdown, setPromoCatalogMarkdown] = useState("");
  const [promoProfiles, setPromoProfiles] = useState<BroadcastPromoCatalogProfile[]>([]);
  const [selectedPromoId, setSelectedPromoId] = useState<string>("__none__");
  const [promoValidityMode, setPromoValidityMode] =
    useState<BroadcastPromoValidityMode>("duration_hours");
  const [promoUntilLocal, setPromoUntilLocal] = useState("");
  const [promoDurationHours, setPromoDurationHours] = useState(24);
  const [promoAiGuideline, setPromoAiGuideline] = useState("");
  const [crmLayerCount, setCrmLayerCount] = useState(3);
  const userSelectedPromoRef = useRef(false);
  const [presets, setPresets] = useState<BroadcastPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState<string>("");
  const [savePresetOpen, setSavePresetOpen] = useState(false);
  const [presetNameInput, setPresetNameInput] = useState("");
  const [savingPreset, setSavingPreset] = useState(false);
  const lastConfigLoadedRef = useRef(false);
  const skipNextAutoSaveRef = useRef(true);
  const [editingScheduleId, setEditingScheduleId] = useState<string | null>(null);
  const [editingScheduleLocal, setEditingScheduleLocal] = useState("");
  const [historyFilter, setHistoryFilter] = useState<
    "all" | "active" | "completed" | "stopped" | "cancelled"
  >("all");

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    let active = true;
    void api
      .getBroadcastStatus()
      .then((res) => {
        if (active) setSnapshot(res);
      })
      .catch(() => {
        // ignore initial fetch errors
      });

    void api
      .getSettings()
      .then((res) => {
        if (!active) return;
        const s = res.settings ?? {};
        setAiGreetWithWaName(s.ai_greet_with_wa_name === "true");
        setAiNameCallMode(s.ai_name_call_mode === "first" ? "first" : "full");
        const parsedPromos = parseBroadcastPromoProfilesFromSettings(s);
        lastServerPromoJsonRef.current = `${s.broadcast_promo_catalog_rules_json ?? ""}|${s.broadcast_promo_catalog_enabled ?? ""}|${s.broadcast_promo_catalog ?? ""}`;
        setPromoProfiles(parsedPromos);
        setPresets(parseBroadcastPresetsFromSettings(s));
        setPromoCatalogEnabled(
          parsedPromos.some((p) => p.enabled) || s.broadcast_promo_catalog_enabled === "true"
        );
        setPromoCatalogMarkdown(s.broadcast_promo_catalog ?? "");

        const lastCfg = parseBroadcastLastConfigFromSettings(s);
        if (!lastConfigLoadedRef.current && lastCfg) {
          lastConfigLoadedRef.current = true;
          skipNextAutoSaveRef.current = true;
          if (lastCfg.replyMode === "ai" || lastCfg.replyMode === "admin") {
            setReplyMode(lastCfg.replyMode);
          }
          if (typeof lastCfg.delaySeconds === "number" && Number.isFinite(lastCfg.delaySeconds)) {
            setDelaySeconds(Math.max(2, Math.min(120, lastCfg.delaySeconds)));
          }
          if (typeof lastCfg.randomizeDelay === "boolean") {
            setRandomizeDelay(lastCfg.randomizeDelay);
          }
          if (typeof lastCfg.batchSize === "number" && Number.isFinite(lastCfg.batchSize)) {
            setBatchSize(Math.max(0, Math.min(100, lastCfg.batchSize)));
          }
          if (typeof lastCfg.batchPauseSec === "number" && Number.isFinite(lastCfg.batchPauseSec)) {
            setBatchPauseSec(Math.max(0, Math.min(300, lastCfg.batchPauseSec)));
          }
          if (typeof lastCfg.maxBatch === "number" && Number.isFinite(lastCfg.maxBatch)) {
            setMaxBatch(Math.max(0, Math.min(50000, lastCfg.maxBatch)));
          }
          if (lastCfg.scheduleMode === "now" || lastCfg.scheduleMode === "scheduled") {
            setScheduleMode(lastCfg.scheduleMode);
          }
          if (
            lastCfg.promoValidityMode === "always" ||
            lastCfg.promoValidityMode === "duration_hours" ||
            lastCfg.promoValidityMode === "until_datetime"
          ) {
            setPromoValidityMode(lastCfg.promoValidityMode);
          }
          if (
            typeof lastCfg.promoDurationHours === "number" &&
            Number.isFinite(lastCfg.promoDurationHours)
          ) {
            setPromoDurationHours(Math.max(1, Math.min(720, lastCfg.promoDurationHours)));
          }
        } else {
          lastConfigLoadedRef.current = true;
        }

        if (!userSelectedPromoRef.current) {
          const savedPromo =
            lastCfg?.selectedPromoId === "__none__"
              ? null
              : lastCfg?.selectedPromoId
                ? parsedPromos.find((p) => p.id === lastCfg.selectedPromoId)
                : undefined;
          if (lastCfg?.selectedPromoId === "__none__") {
            setSelectedPromoId("__none__");
          } else if (savedPromo) {
            setSelectedPromoId(savedPromo.id);
            setPromoAiGuideline(savedPromo.aiGuideline ?? "");
          } else {
            const firstActive = parsedPromos.find((p) => p.enabled);
            if (firstActive) {
              setSelectedPromoId(firstActive.id);
              setPromoAiGuideline(firstActive.aiGuideline ?? "");
            } else {
              setSelectedPromoId("__none__");
            }
          }
        }
        try {
          if (s.auto_crm_rules) {
            const parsedLayers = JSON.parse(s.auto_crm_rules);
            if (Array.isArray(parsedLayers) && parsedLayers.length > 0) {
              setCrmLayerCount(parsedLayers.length);
            }
          }
        } catch {
          // ignore
        }
        const nextCfg: NightBroadcastWindowInput = {
          crmHoursEnabled: s.auto_crm_hours_enabled !== "false",
          crmStartTime: s.auto_crm_start_time,
          crmEndTime: s.auto_crm_end_time,
          followUpHoursEnabled: s.auto_followup_hours_enabled !== "false",
          followUpStartTime: s.auto_followup_start_time,
          followUpEndTime: s.auto_followup_end_time,
        };
        nightSettingsRef.current = nextCfg;
        const computed = computeDefaultNightBroadcastStart(nextCfg);
        setScheduleWindowInfo(computed);
        if (!userEditedScheduleRef.current) {
          setScheduledLocalInput(toLocalDateTimeInputValue(computed.startMs));
        }
      })
      .catch(() => {
        // ignore settings fetch error and keep default 21:15 window
      });

    const socket = getSocket();
    const onProgress = (data: BroadcastStatusSnapshot) => {
      if (data.accountId !== getActiveAccountId()) return;
      setSnapshot(data);
    };
    const onSettingsUpdated = (payload: {
      accountId: number;
      settings: Record<string, string>;
    }) => {
      if (payload.accountId !== getActiveAccountId()) return;
      const s = payload.settings ?? {};
      setAiGreetWithWaName(s.ai_greet_with_wa_name === "true");
      setAiNameCallMode(s.ai_name_call_mode === "first" ? "first" : "full");
      const incomingPromoSignature = `${s.broadcast_promo_catalog_rules_json ?? ""}|${s.broadcast_promo_catalog_enabled ?? ""}|${s.broadcast_promo_catalog ?? ""}`;
      setPresets(parseBroadcastPresetsFromSettings(s));
      if (incomingPromoSignature !== lastServerPromoJsonRef.current) {
        lastServerPromoJsonRef.current = incomingPromoSignature;
        if (subTabRef.current !== "promo") {
          const parsedPromos = parseBroadcastPromoProfilesFromSettings(s);
          setPromoProfiles(parsedPromos);
          setPromoCatalogEnabled(
            parsedPromos.some((p) => p.enabled) || s.broadcast_promo_catalog_enabled === "true"
          );
          if (typeof s.broadcast_promo_catalog === "string") {
            setPromoCatalogMarkdown(s.broadcast_promo_catalog);
          }
        }
      }
    };
    socket.on("broadcast:progress", onProgress);
    socket.on("settings:updated", onSettingsUpdated);
    return () => {
      active = false;
      socket.off("broadcast:progress", onProgress);
      socket.off("settings:updated", onSettingsUpdated);
    };
  }, []);

  useAppRefresh("broadcast", () => {
    void api.getBroadcastStatus().then((res) => setSnapshot(res)).catch(() => {});
  });

  useEffect(() => {
    const hasScheduled = (snapshot?.scheduledJobs?.length ?? 0) > 0;
    if (
      snapshot?.status !== "running" &&
      snapshot?.status !== "scheduled" &&
      !hasScheduled
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      void api
        .getBroadcastStatus()
        .then((res) => setSnapshot(res))
        .catch(() => {});
    }, snapshot?.status === "running" ? 2000 : 3000);
    return () => window.clearInterval(timer);
  }, [snapshot?.status, snapshot?.scheduledJobs?.length]);

  const filterCriteria = useMemo<BroadcastFilterCriteria>(() => {
    const parsedMaxCrm = maxCrmLayerInput.trim() ? Number(maxCrmLayerInput.trim()) : null;
    return {
      statuses: selectedStatuses.length > 0 ? selectedStatuses : undefined,
      includeHistoryChat,
      labelIds: selectedLabelIds.length > 0 ? selectedLabelIds : undefined,
      labelMatchMode,
      excludeLabelIds: excludeLabelIds.length > 0 ? excludeLabelIds : undefined,
      crmFilter,
      minCrmLayer: crmFilter !== "exclude" && minCrmLayer > 0 ? minCrmLayer : null,
      maxCrmLayer:
        crmFilter !== "exclude" && parsedMaxCrm !== null && Number.isFinite(parsedMaxCrm)
          ? Math.max(0, Math.floor(parsedMaxCrm))
          : null,
      minFollowUpLayer: minFollowUpLayer > 0 ? minFollowUpLayer : null,
      orderFilter,
      replyFilter,
      interestFilter,
      excludeOutsideJabodetabek,
      adSourceFilter,
      search: filterSearch.trim() || undefined,
      limit: maxBatch <= 0 ? 0 : Math.min(50000, Math.floor(maxBatch)),
    };
  }, [
    selectedStatuses,
    includeHistoryChat,
    selectedLabelIds,
    labelMatchMode,
    excludeLabelIds,
    crmFilter,
    minCrmLayer,
    maxCrmLayerInput,
    minFollowUpLayer,
    orderFilter,
    replyFilter,
    interestFilter,
    excludeOutsideJabodetabek,
    adSourceFilter,
    filterSearch,
    maxBatch,
  ]);

  const fetchFilteredTargets = useCallback(async () => {
    if (targetMode !== "filter") return;
    setPreviewLoading(true);
    try {
      const res = await api.previewBroadcastTargets(filterCriteria);
      setPreviewTotalMatched(res.totalMatched);
      setMatchedRecipients(res.recipients);
      setVisibleChecklistCount(100);
      setExcludedPhones(new Set());
    } catch {
      // ignore transient preview error
    } finally {
      setPreviewLoading(false);
    }
  }, [targetMode, filterCriteria]);

  useEffect(() => {
    if (targetMode !== "filter") return;
    const timer = window.setTimeout(() => {
      void fetchFilteredTargets();
    }, 220);
    return () => window.clearTimeout(timer);
  }, [targetMode, fetchFilteredTargets, leads.length]);

  const manualRecipients = useMemo<BroadcastTargetRecipient[]>(() => {
    if (targetMode !== "manual") return [];
    const seen = new Set<string>();
    const out: BroadcastTargetRecipient[] = [];
    for (const raw of manualPhones.split(/[\n,;]+/)) {
      const trimmed = raw.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push({
        leadId: 0,
        name: "",
        phone: trimmed,
        jid: `${trimmed}@s.whatsapp.net`,
        status: "HISTORY_CHAT",
        avatarUrl: null,
        labels: [],
        crmStep: null,
        crmEnabled: null,
        followUpStep: 0,
        orderCount: 0,
        adSource: null,
        adTitle: null,
        lastMessageAt: "",
      });
    }
    return maxBatch <= 0 ? out.slice(0, 50000) : out.slice(0, Math.max(1, maxBatch));
  }, [targetMode, manualPhones, maxBatch]);

  const candidateRecipients =
    targetMode === "manual" ? manualRecipients : matchedRecipients;

  const selectedRecipients = useMemo(
    () => candidateRecipients.filter((r) => !excludedPhones.has(r.phone)),
    [candidateRecipients, excludedPhones]
  );

  const delayMinSec = randomizeDelay ? Math.max(2, delaySeconds - 2) : delaySeconds;
  const delayMaxSec = randomizeDelay ? delaySeconds + 3 : delaySeconds;

  const scheduledStartMs = useMemo(() => {
    if (scheduleMode !== "scheduled" || !scheduledLocalInput) return null;
    const parsed = Date.parse(scheduledLocalInput);
    return Number.isFinite(parsed) ? parsed : null;
  }, [scheduleMode, scheduledLocalInput]);

  const isScheduleInvalid =
    scheduleMode === "scheduled" &&
    (scheduledStartMs === null || scheduledStartMs <= nowMs - 60_000);

  const estimate = useMemo(
    () =>
      computeBroadcastEstimate({
        count: selectedRecipients.length,
        delayMinSec,
        delayMaxSec,
        batchSize,
        batchPauseSec,
        startTimeMs: scheduleMode === "scheduled" ? scheduledStartMs ?? nowMs : nowMs,
      }),
    [
      selectedRecipients.length,
      delayMinSec,
      delayMaxSec,
      batchSize,
      batchPauseSec,
      scheduleMode,
      scheduledStartMs,
      nowMs,
    ]
  );

  const queue = snapshot?.queue ?? [];
  const logs = snapshot?.logs ?? [];
  const scheduledJobs = snapshot?.scheduledJobs ?? [];
  const history = snapshot?.history ?? [];
  const runnerState = snapshot?.status ?? "idle";
  const total = snapshot?.total ?? 0;
  const sent = snapshot?.sent ?? 0;
  const failed = snapshot?.failed ?? 0;
  const skipped = snapshot?.skipped ?? 0;
  const done = sent + failed + skipped;
  const pending = Math.max(0, total - done);
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;

  const isRunningOrPaused = runnerState === "running" || runnerState === "paused";
  const isActiveCampaign = isRunningOrPaused || runnerState === "scheduled";
  const isBlockingNowStart = scheduleMode === "now" && isRunningOrPaused;

  const selectedPromoProfile = useMemo(
    () =>
      selectedPromoId !== "__none__"
        ? promoProfiles.find((p) => p.id === selectedPromoId) ?? null
        : null,
    [promoProfiles, selectedPromoId]
  );

  const effectiveMessageText = selectedPromoProfile
    ? (selectedPromoProfile.broadcastCaption ?? "").trim()
    : messageText.trim();
  const effectiveImageAttachment = selectedPromoProfile
    ? selectedPromoProfile.broadcastMediaUrl
      ? {
          mediaUrl: selectedPromoProfile.broadcastMediaUrl,
          mediaMime: selectedPromoProfile.broadcastMediaMime ?? "image/jpeg",
          mediaName: selectedPromoProfile.broadcastMediaName ?? "Gambar Promo",
        }
      : null
    : imageAttachment;

  const promoDeadlinePreviewLabel = useMemo(() => {
    if (!selectedPromoProfile) return "";
    if (promoValidityMode === "duration_hours") {
      return `${promoDurationHours} jam setelah pesan diterima`;
    }
    if (promoValidityMode === "until_datetime" && promoUntilLocal) {
      return formatDisplayDateTime24(promoUntilLocal).replace(" • ", " ") + " WIB";
    }
    return "selama masa promo aktif";
  }, [selectedPromoProfile, promoValidityMode, promoDurationHours, promoUntilLocal]);

  const firstSelectedRecipient = selectedRecipients[0];
  const sampleRawName = firstSelectedRecipient
    ? firstSelectedRecipient.savedName?.trim() ||
      (aiGreetWithWaName ? firstSelectedRecipient.name?.trim() : "") ||
      ""
    : "Budi";
  const sampleRecipientName =
    sampleRawName && aiNameCallMode === "first"
      ? sampleRawName.split(/\s+/)[0] || sampleRawName
      : sampleRawName;
  const previewBadgeLabel = firstSelectedRecipient
    ? sampleRecipientName
      ? `${sampleRecipientName} (tersimpan)`
      : `Tanpa nama tersimpan → "Kak"`
    : "Contoh: Budi";
  const previewMessage = renderBroadcastAdaptiveMessage(
    (effectiveMessageText || "").replace(
      /\{\s*promo_sampai\s*\}/gi,
      promoDeadlinePreviewLabel || "selama promo aktif"
    ),
    sampleRecipientName,
    "CS"
  );

  const activeFilterCount =
    selectedStatuses.length +
    selectedLabelIds.length +
    excludeLabelIds.length +
    (includeHistoryChat ? 1 : 0) +
    (crmFilter !== "all" ? 1 : 0) +
    (minCrmLayer > 0 ? 1 : 0) +
    (maxCrmLayerInput.trim() ? 1 : 0) +
    (minFollowUpLayer > 0 ? 1 : 0) +
    (orderFilter !== "all" ? 1 : 0) +
    (replyFilter !== "all" ? 1 : 0) +
    (interestFilter !== "all" ? 1 : 0) +
    (excludeOutsideJabodetabek ? 1 : 0) +
    (adSourceFilter !== "all" ? 1 : 0) +
    (filterSearch.trim() ? 1 : 0);

  const resetAllFilters = () => {
    setFilterSearch("");
    setSelectedStatuses([]);
    setIncludeHistoryChat(false);
    setSelectedLabelIds([]);
    setLabelMatchMode("any");
    setExcludeLabelIds([]);
    setCrmFilter("all");
    setMinCrmLayer(0);
    setMaxCrmLayerInput("");
    setMinFollowUpLayer(0);
    setOrderFilter("all");
    setReplyFilter("all");
    setInterestFilter("all");
    setExcludeOutsideJabodetabek(false);
    setAdSourceFilter("all");
  };

  const toggleStatusFilter = (st: LeadStatus) => {
    setSelectedStatuses((prev) =>
      prev.includes(st) ? prev.filter((item) => item !== st) : [...prev, st]
    );
  };

  const toggleIncludeLabel = (id: string) => {
    setSelectedLabelIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
    setExcludeLabelIds((prev) => prev.filter((item) => item !== id));
  };

  const toggleExcludeLabel = (id: string) => {
    setExcludeLabelIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
    setSelectedLabelIds((prev) => prev.filter((item) => item !== id));
  };

  const toggleRecipientCheck = (phone: string) => {
    setExcludedPhones((prev) => {
      const next = new Set(prev);
      if (next.has(phone)) next.delete(phone);
      else next.add(phone);
      return next;
    });
  };

  const selectAllRecipients = () => setExcludedPhones(new Set());
  const clearAllRecipients = () =>
    setExcludedPhones(new Set(candidateRecipients.map((r) => r.phone)));

  const applySchedulePreset = (
    preset: "tonight" | "15m" | "1h" | "3h" | "tomorrow_9am"
  ) => {
    userEditedScheduleRef.current = true;
    setScheduleMode("scheduled");
    if (preset === "tonight") {
      const computed = computeDefaultNightBroadcastStart(nightSettingsRef.current);
      setScheduleWindowInfo(computed);
      setScheduledLocalInput(toLocalDateTimeInputValue(computed.startMs));
      return;
    }
    const base = new Date();
    if (preset === "15m") base.setMinutes(base.getMinutes() + 15);
    else if (preset === "1h") base.setHours(base.getHours() + 1);
    else if (preset === "3h") base.setHours(base.getHours() + 3);
    else {
      base.setDate(base.getDate() + 1);
      base.setHours(9, 0, 0, 0);
    }
    setScheduledLocalInput(toLocalDateTimeInputValue(base.getTime()));
  };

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

  useEffect(() => {
    if (!lastConfigLoadedRef.current) return;
    if (skipNextAutoSaveRef.current) {
      skipNextAutoSaveRef.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      const cfg = {
        selectedPromoId,
        promoValidityMode,
        promoDurationHours,
        replyMode,
        scheduleMode,
        delaySeconds,
        randomizeDelay,
        batchSize,
        batchPauseSec,
        maxBatch,
      };
      void api
        .updateSettings({ broadcast_last_config_json: JSON.stringify(cfg) })
        .catch(() => {
          // ignore silent background preference save errors
        });
    }, 550);
    return () => window.clearTimeout(timer);
  }, [
    selectedPromoId,
    promoValidityMode,
    promoDurationHours,
    replyMode,
    scheduleMode,
    delaySeconds,
    randomizeDelay,
    batchSize,
    batchPauseSec,
    maxBatch,
  ]);

  const applyOptimalAntiBanPreset = () => {
    setDelaySeconds(12);
    setRandomizeDelay(true);
    setBatchSize(15);
    setBatchPauseSec(45);
    toast({
      type: "success",
      title: "Setingan Optimal Anti-Ban diterapkan",
      description: "Jeda 10–15 detik, istirahat 45 detik setiap 15 pesan.",
    });
  };

  const buildCurrentPresetPayload = (id: string, name: string): BroadcastPreset => ({
    id,
    name: name.trim(),
    updatedAt: new Date().toISOString(),
    title,
    targetMode,
    manualPhones,
    filterSearch,
    selectedStatuses,
    includeHistoryChat,
    selectedLabelIds,
    labelMatchMode,
    excludeLabelIds,
    crmFilter,
    minCrmLayer,
    maxCrmLayerInput,
    minFollowUpLayer,
    orderFilter,
    replyFilter,
    interestFilter,
    excludeOutsideJabodetabek,
    adSourceFilter,
    maxBatch,
    selectedPromoId,
    promoValidityMode,
    promoUntilLocal,
    promoDurationHours,
    promoAiGuideline,
    replyMode,
    scheduleMode,
    delaySeconds,
    randomizeDelay,
    batchSize,
    batchPauseSec,
    messageText,
    imageAttachment,
  });

  const handleSavePreset = async (mode: "new" | "overwrite") => {
    const existing = presets.find((p) => p.id === activePresetId);
    const targetName =
      mode === "overwrite" && existing
        ? presetNameInput.trim() || existing.name
        : presetNameInput.trim();
    if (!targetName) {
      toast({ type: "error", title: "Masukkan nama preset setingan terlebih dahulu" });
      return;
    }
    setSavingPreset(true);
    try {
      const nextId =
        mode === "overwrite" && existing ? existing.id : `bc-preset-${Date.now()}`;
      const nextItem = buildCurrentPresetPayload(nextId, targetName);
      const nextList =
        mode === "overwrite" && existing
          ? presets.map((p) => (p.id === existing.id ? nextItem : p))
          : [nextItem, ...presets].slice(0, 30);
      await api.updateSettings({ broadcast_presets_json: JSON.stringify(nextList) });
      setPresets(nextList);
      setActivePresetId(nextItem.id);
      setSavePresetOpen(false);
      setPresetNameInput("");
      toast({
        type: "success",
        title: mode === "overwrite" ? "Preset Setingan Diperbarui" : "Preset Setingan Disimpan",
        description: `"${nextItem.name}" siap dipakai ulang kapan saja.`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan preset setingan",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingPreset(false);
    }
  };

  const handleApplyPreset = (presetId: string) => {
    setActivePresetId(presetId);
    if (!presetId) return;
    const p = presets.find((item) => item.id === presetId);
    if (!p) return;
    userSelectedPromoRef.current = true;
    setTitle(p.title ?? "");
    setTargetMode(p.targetMode === "manual" ? "manual" : "filter");
    setManualPhones(p.manualPhones ?? "");
    setFilterSearch(p.filterSearch ?? "");
    setSelectedStatuses(Array.isArray(p.selectedStatuses) ? p.selectedStatuses : []);
    setIncludeHistoryChat(Boolean(p.includeHistoryChat));
    setSelectedLabelIds(Array.isArray(p.selectedLabelIds) ? p.selectedLabelIds : []);
    setLabelMatchMode(p.labelMatchMode === "all" ? "all" : "any");
    setExcludeLabelIds(Array.isArray(p.excludeLabelIds) ? p.excludeLabelIds : []);
    setCrmFilter(
      p.crmFilter === "only" || p.crmFilter === "exclude" ? p.crmFilter : "all"
    );
    setMinCrmLayer(Math.max(0, Number(p.minCrmLayer ?? 0) || 0));
    setMaxCrmLayerInput(p.maxCrmLayerInput ?? "");
    setMinFollowUpLayer(Math.max(0, Number(p.minFollowUpLayer ?? 0) || 0));
    setOrderFilter(
      p.orderFilter === "ordered" || p.orderFilter === "never_ordered"
        ? p.orderFilter
        : "all"
    );
    setReplyFilter(
      p.replyFilter === "replied" ||
        p.replyFilter === "replied_never_ordered" ||
        p.replyFilter === "no_reply"
        ? p.replyFilter
        : "all"
    );
    setInterestFilter(
      p.interestFilter === "interested_not_closed" ? "interested_not_closed" : "all"
    );
    setExcludeOutsideJabodetabek(Boolean(p.excludeOutsideJabodetabek));
    setAdSourceFilter(
      p.adSourceFilter === "fb_ads" || p.adSourceFilter === "non_fb_ads"
        ? p.adSourceFilter
        : "all"
    );
    setMaxBatch(Math.max(0, Math.min(50000, Number(p.maxBatch ?? 50) || 0)));
    const matchedPromo =
      p.selectedPromoId && p.selectedPromoId !== "__none__"
        ? promoProfiles.find((prof) => prof.id === p.selectedPromoId)
        : null;
    if (matchedPromo) {
      setSelectedPromoId(matchedPromo.id);
      setPromoAiGuideline(p.promoAiGuideline ?? matchedPromo.aiGuideline ?? "");
    } else {
      setSelectedPromoId("__none__");
      setPromoAiGuideline(p.promoAiGuideline ?? "");
    }
    if (
      p.promoValidityMode === "always" ||
      p.promoValidityMode === "duration_hours" ||
      p.promoValidityMode === "until_datetime"
    ) {
      setPromoValidityMode(p.promoValidityMode);
    }
    setPromoUntilLocal(p.promoUntilLocal ?? "");
    setPromoDurationHours(Math.max(1, Number(p.promoDurationHours ?? 24) || 24));
    setReplyMode(p.replyMode === "admin" ? "admin" : "ai");
    setScheduleMode(p.scheduleMode === "now" ? "now" : "scheduled");
    setDelaySeconds(Math.max(2, Math.min(120, Number(p.delaySeconds ?? 12) || 12)));
    setRandomizeDelay(p.randomizeDelay !== false);
    setBatchSize(Math.max(0, Math.min(100, Number(p.batchSize ?? 15) || 0)));
    setBatchPauseSec(Math.max(0, Math.min(300, Number(p.batchPauseSec ?? 45) || 0)));
    if (typeof p.messageText === "string") setMessageText(p.messageText);
    setImageAttachment(p.imageAttachment ?? null);
    toast({
      type: "success",
      title: `Preset "${p.name}" dimuat`,
      description: "Filter target, promo, jeda anti-ban, & pengaturan sudah diterapkan.",
    });
  };

  const handleDeletePreset = async (presetId: string) => {
    const target = presets.find((p) => p.id === presetId);
    if (!target) return;
    setSavingPreset(true);
    try {
      const nextList = presets.filter((p) => p.id !== presetId);
      await api.updateSettings({ broadcast_presets_json: JSON.stringify(nextList) });
      setPresets(nextList);
      if (activePresetId === presetId) setActivePresetId("");
      toast({ type: "success", title: `Preset "${target.name}" dihapus` });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus preset",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingPreset(false);
    }
  };

  const buildCampaignSummaryTitle = () => {
    if (title.trim()) return title.trim();
    if (targetMode === "manual") return "Nomor Manual";
    const parts: string[] = [];
    if (crmFilter === "only") {
      parts.push(minCrmLayer > 0 ? `CRM L${minCrmLayer}+` : "Kontak CRM");
    } else if (minCrmLayer > 0) {
      parts.push(`CRM Layer ${minCrmLayer}+`);
    }
    if (selectedStatuses.length === 1) parts.push(LEAD_STATUS_LABELS[selectedStatuses[0]]);
    else if (selectedStatuses.length > 1) parts.push(`${selectedStatuses.length} Status`);
    if (selectedLabelIds.length === 1) {
      const lbName =
        selectedLabelIds[0] === "NONE"
          ? "Tanpa Label"
          : waLabels.find((l) => l.id === selectedLabelIds[0])?.name ?? "Label";
      parts.push(lbName);
    } else if (selectedLabelIds.length > 1) {
      parts.push(`${selectedLabelIds.length} Label`);
    }
    if (orderFilter === "ordered") parts.push("Pernah Order");
    else if (orderFilter === "never_ordered") parts.push("Belum Order");
    if (replyFilter === "replied_never_ordered") parts.push("Balas Chat • Belum Beli");
    else if (replyFilter === "replied") parts.push("Pernah Balas");
    else if (replyFilter === "no_reply") parts.push("Belum Balas");
    if (interestFilter === "interested_not_closed") parts.push("Tertarik Belum Closing");
    if (excludeOutsideJabodetabek) parts.push("Area Jabodetabek");
    if (adSourceFilter === "fb_ads") parts.push("FB Ads");
    else if (adSourceFilter === "non_fb_ads") parts.push("Non-FB Ads");
    return parts.length > 0 ? parts.slice(0, 3).join(" • ") : "Broadcast Terfilter";
  };

  const handleSelectPromoForCampaign = (nextId: string) => {
    userSelectedPromoRef.current = true;
    setSelectedPromoId(nextId);
    if (nextId === "__none__") return;
    const found = promoProfiles.find((p) => p.id === nextId);
    if (found) {
      setPromoAiGuideline(found.aiGuideline ?? "");
    }
  };

  const handleStartBroadcast = async () => {
    if (selectedRecipients.length === 0 || (!effectiveMessageText && !effectiveImageAttachment) || busy) {
      return;
    }
    if (scheduleMode === "scheduled") {
      if (!scheduledStartMs || scheduledStartMs <= Date.now() - 60_000) {
        toast({
          type: "error",
          title: "Jadwal mulai belum valid",
          description: "Pilih tanggal dan jam mulai di masa mendatang.",
        });
        return;
      }
    }
    const promoExpiresIso =
      selectedPromoProfile && promoValidityMode === "until_datetime"
        ? fromLocalDateTimeInputToIso(promoUntilLocal)
        : null;
    if (selectedPromoProfile && promoValidityMode === "until_datetime" && !promoExpiresIso) {
      toast({
        type: "error",
        title: "Batas waktu berakhir promo belum valid",
        description: "Pilih tanggal & jam berakhirnya promo broadcast terlebih dahulu.",
      });
      return;
    }

    setBusy(true);
    try {
      const campaignTitle = buildCampaignSummaryTitle();
      const scheduledAtIso =
        scheduleMode === "scheduled" && scheduledStartMs
          ? new Date(scheduledStartMs).toISOString()
          : null;

      const res = await api.startBroadcast({
        title: campaignTitle,
        message: effectiveMessageText,
        mediaUrl: effectiveImageAttachment?.mediaUrl ?? null,
        mediaMime: effectiveImageAttachment?.mediaMime ?? null,
        mediaName: effectiveImageAttachment?.mediaName ?? null,
        replyMode,
        delayMinSec,
        delayMaxSec,
        batchSize,
        batchPauseSec,
        scheduledAt: scheduledAtIso,
        targetType: targetMode === "manual" ? "manual" : "filter",
        filterCriteria: targetMode === "filter" ? filterCriteria : undefined,
        recipients: selectedRecipients.map(({ name, phone }) => ({ name, phone })),
        promoCatalogId: selectedPromoProfile ? selectedPromoProfile.id : "__none__",
        promoValidityMode: selectedPromoProfile ? promoValidityMode : "always",
        promoExpiresAt: promoExpiresIso,
        promoDurationHours:
          selectedPromoProfile && promoValidityMode === "duration_hours"
            ? promoDurationHours
            : null,
        promoAiGuideline: selectedPromoProfile ? promoAiGuideline.trim() || null : null,
      });
      setSnapshot(res);
      setSubTab("queue");
      toast({
        type: "success",
        title:
          res.status === "scheduled" ? "Broadcast Terjadwal" : "Antrian Broadcast Dimulai",
        description:
          res.status === "scheduled" && res.scheduledAt
            ? `${res.total} kontak dijadwalkan mulai ${new Date(res.scheduledAt).toLocaleString("id-ID", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false })}.`
            : `${res.total} pesan masuk antrian dengan jeda ${delayMinSec}-${delayMaxSec} detik.`,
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

  const queueScheduledMs =
    snapshot?.scheduledAt && Number.isFinite(Date.parse(snapshot.scheduledAt))
      ? Date.parse(snapshot.scheduledAt)
      : null;
  const queueEstFinishLabel = formatFinishEstimateLabel(
    snapshot?.estimatedFinishMinAt ? Date.parse(snapshot.estimatedFinishMinAt) : null,
    snapshot?.estimatedFinishMaxAt ? Date.parse(snapshot.estimatedFinishMaxAt) : null,
    nowMs
  );

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        {/* Mobile App-Style 4-Tab Segmented Bar */}
        <div
          role="tablist"
          aria-label="Navigasi Broadcast"
          className="grid grid-cols-4 gap-1 rounded-xl border border-border bg-muted/60 p-1 sm:hidden"
        >
          {(
            [
              { value: "compose", label: "Buat", dot: false, badge: null as string | null },
              {
                value: "promo",
                label: "Promo",
                dot: promoCatalogEnabled,
                badge: promoCatalogEnabled ? "ON" : null,
              },
              {
                value: "queue",
                label: "Antrian",
                dot: isRunningOrPaused,
                badge:
                  scheduledJobs.length > 0
                    ? String(scheduledJobs.length)
                    : total > 0
                      ? `${done}/${total}`
                      : null,
              },
              {
                value: "history",
                label: "Riwayat",
                dot: false,
                badge:
                  history.length + (isRunningOrPaused ? 1 : 0) + scheduledJobs.length > 0
                    ? String(history.length + (isRunningOrPaused ? 1 : 0) + scheduledJobs.length)
                    : null,
              },
            ] as const
          ).map((tab) => {
            const active = subTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSubTab(tab.value)}
                className={cn(
                  "flex min-h-[38px] items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 text-[11px] font-semibold transition-all active:scale-[0.97]",
                  active
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {tab.dot && (
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500" />
                )}
                <span className="truncate">{tab.label}</span>
                {tab.badge && (
                  <span
                    className={cn(
                      "rounded-full px-1 py-0.2 text-[9px] leading-none tabular-nums",
                      tab.value === "promo"
                        ? "bg-emerald-500/15 text-emerald-500"
                        : active
                          ? "bg-primary/15 text-primary"
                          : "bg-background/80 text-muted-foreground"
                    )}
                  >
                    {tab.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Desktop Segmented Control */}
        <div className="hidden sm:block">
          <SegmentedControl
            value={subTab}
            onChange={setSubTab}
            options={[
              { value: "compose", label: "Buat Broadcast" },
              {
                value: "promo",
                label: promoCatalogEnabled ? "Katalog Promo • ON" : "Katalog Promo",
              },
              {
                value: "queue",
                label:
                  scheduledJobs.length > 0
                    ? `Antrian & Jadwal (${scheduledJobs.length})`
                    : total > 0
                      ? `Antrian & Progress (${done}/${total})`
                      : "Antrian & Progress",
              },
              {
                value: "history",
                label:
                  history.length + (isRunningOrPaused ? 1 : 0) + scheduledJobs.length > 0
                    ? `Riwayat (${history.length + (isRunningOrPaused ? 1 : 0) + scheduledJobs.length})`
                    : "Riwayat",
              },
            ]}
          />
        </div>
        {(isRunningOrPaused || scheduledJobs.length > 0) && (
          <div className="flex flex-wrap items-center gap-2">
            {isRunningOrPaused && (
              <button
                type="button"
                onClick={() => setSubTab("queue")}
                className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/20"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                {runnerState === "running" ? `Mengirim ${done}/${total}` : `Dijeda (${done}/${total})`}
              </button>
            )}
            {scheduledJobs.length > 0 && (
              <button
                type="button"
                onClick={() => setSubTab("queue")}
                className="inline-flex items-center gap-1.5 rounded-full border border-sky-500/30 bg-sky-500/10 px-3 py-1 text-[11px] font-medium text-sky-500 hover:bg-sky-500/20"
              >
                <CalendarClock className="h-3.5 w-3.5" />
                {scheduledJobs.length} Jadwal Menunggu
              </button>
            )}
          </div>
        )}
      </div>

      {subTab === "compose" && (
        <div className="grid gap-4 pb-20 sm:gap-5 sm:pb-0 lg:grid-cols-12">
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
                      Filter target spesifik langsung dari database, jadwalkan waktu mulai, dan atur jeda aman.
                    </p>
                  </div>
                </div>
              </CardHeader>

              <CardContent className="space-y-5 pt-5">
                {/* Preset & Save Settings Bar */}
                <div className="space-y-2.5 rounded-xl border border-border bg-secondary/20 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Bookmark className="h-3.5 w-3.5 text-primary" />
                      <span className="text-xs font-semibold">Preset &amp; Setingan Kampanye</span>
                      <Badge variant="outline" className="text-[10px] text-muted-foreground">
                        Auto-simpan aktif
                      </Badge>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant={savePresetOpen ? "secondary" : "outline"}
                        className="h-7 gap-1 px-2.5 text-[11px]"
                        onClick={() => {
                          setSavePresetOpen((v) => !v);
                          if (!savePresetOpen && !presetNameInput.trim()) {
                            setPresetNameInput(buildCampaignSummaryTitle());
                          }
                        }}
                      >
                        <Save className="h-3 w-3" />
                        Save Setingan
                      </Button>
                      {activePresetId && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={savingPreset}
                          className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                          title="Hapus preset terpilih"
                          onClick={() => void handleDeletePreset(activePresetId)}
                        >
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {presets.length > 0 && (
                    <div className="flex items-center gap-2">
                      <CustomSelect
                        allowReselect
                        value={activePresetId}
                        onChange={handleApplyPreset}
                        ariaLabel="Pilih Preset Setingan Broadcast"
                        placeholder={`Muat preset tersimpan (${presets.length})...`}
                        className="w-full"
                        options={[
                          { value: "", label: `— Pilih Preset Tersimpan (${presets.length}) —` },
                          ...presets.map((p) => ({
                            value: p.id,
                            label: p.name,
                          })),
                        ]}
                      />
                    </div>
                  )}

                  {savePresetOpen && (
                    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/80 bg-background/80 p-2.5">
                      <Input
                        value={presetNameInput}
                        onChange={(e) => setPresetNameInput(e.target.value)}
                        placeholder="Nama preset setingan (mis. Promo Malam CRM L2+)"
                        className="h-9 w-full min-w-0 flex-1 text-[13px] sm:h-8 sm:min-w-[180px] sm:text-xs"
                      />
                      {activePresetId && presets.some((p) => p.id === activePresetId) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={savingPreset}
                          className="h-8 text-[11px]"
                          onClick={() => void handleSavePreset("overwrite")}
                        >
                          Perbarui Preset
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingPreset}
                        className="h-8 gap-1 text-[11px]"
                        onClick={() => void handleSavePreset("new")}
                      >
                        {savingPreset && <Loader2 className="h-3 w-3 animate-spin" />}
                        Simpan Baru
                      </Button>
                    </div>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label className="text-xs font-medium">Nama Kampanye (Opsional)</label>
                  <Input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Misal: Promo Repeat Order CRM L2 / Restock Akhir Pekan"
                    className="h-9 text-[13px] sm:text-xs"
                  />
                </div>

                {/* Target Audience Mode + Specific Multi-Filters */}
                <div className="space-y-3 rounded-xl border border-border bg-secondary/15 p-3 sm:p-4">
                  <div className="flex flex-col items-stretch gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <Filter className="h-3.5 w-3.5 text-primary" />
                      <span>Filter Target Penerima</span>
                      {targetMode === "filter" && activeFilterCount > 0 && (
                        <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">
                          {activeFilterCount} filter aktif
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5 sm:justify-end">
                      {targetMode === "filter" && activeFilterCount > 0 && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 px-2 text-[11px] text-muted-foreground"
                          onClick={resetAllFilters}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Reset
                        </Button>
                      )}
                      <SegmentedControl
                        value={targetMode}
                        onChange={(v) => {
                          setTargetMode(v);
                          setExcludedPhones(new Set());
                        }}
                        options={[
                          { value: "filter", label: "Filter Pelanggan" },
                          { value: "manual", label: "Input Manual" },
                        ]}
                      />
                    </div>
                  </div>

                  {targetMode === "manual" ? (
                    <div className="space-y-1.5">
                      <Textarea
                        rows={4}
                        value={manualPhones}
                        onChange={(e) => setManualPhones(e.target.value)}
                        placeholder={
                          "Masukkan nomor WA (pisahkan baris/koma):\n081234567890\n6289876543210"
                        }
                        className="font-mono text-[13px] leading-snug sm:text-xs"
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Nomor otomatis dinormalisasi ke format 628xxx dan duplikat digabung.
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3.5">
                      {/* Search + Max Batch */}
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <div className="relative sm:col-span-2">
                          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
                          <Input
                            value={filterSearch}
                            onChange={(e) => setFilterSearch(e.target.value)}
                            placeholder="Cari nama, no HP, kota, catatan, atau judul iklan..."
                            className="h-8 bg-background pl-8 text-[13px] sm:text-xs"
                          />
                        </div>
                        <div className="flex flex-col gap-0.5">
                          <div className="flex items-center gap-2">
                            <label className="shrink-0 text-[11px] text-muted-foreground">
                              Maks./sesi:
                            </label>
                            <NumericInput
                              min={0}
                              max={50000}
                              fallbackValue={0}
                              value={maxBatch}
                              onValueChange={setMaxBatch}
                              title="Isi 0 untuk mengirim ke semua kontak cocok (maks. 50.000)"
                              className="h-8 bg-background text-[13px] sm:text-xs"
                            />
                          </div>
                          <span className="text-[10px] text-muted-foreground">
                            {maxBatch === 0 ? "Semua cocok (maks. 50.000)" : "0 = semua • maks. 50.000"}
                          </span>
                        </div>
                      </div>

                      {/* Filter Interaksi Chat, Minat Beli & Jabodetabek */}
                      <div className="space-y-2.5 rounded-lg border border-border/70 bg-background/60 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-foreground">
                            Filter Interaksi Chat, Minat Beli &amp; Wilayah
                          </span>
                          <span className="text-[10px] text-muted-foreground">
                            Bisa digabung bebas (AND)
                          </span>
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              setReplyFilter((prev) =>
                                prev === "replied_never_ordered" ? "all" : "replied_never_ordered"
                              )
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                              replyFilter === "replied_never_ordered"
                                ? "border-primary bg-primary/15 text-primary"
                                : "border-border bg-card text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {replyFilter === "replied_never_ordered" && (
                              <Check className="h-3 w-3" />
                            )}
                            Pernah Balas Chat • Belum Beli
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setInterestFilter((prev) =>
                                prev === "interested_not_closed" ? "all" : "interested_not_closed"
                              )
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                              interestFilter === "interested_not_closed"
                                ? "border-primary bg-primary/15 text-primary"
                                : "border-border bg-card text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {interestFilter === "interested_not_closed" && (
                              <Check className="h-3 w-3" />
                            )}
                            Tertarik Beli • Belum Closing
                          </button>
                          <button
                            type="button"
                            onClick={() => setExcludeOutsideJabodetabek((prev) => !prev)}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                              excludeOutsideJabodetabek
                                ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-500"
                                : "border-border bg-card text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {excludeOutsideJabodetabek && <Check className="h-3 w-3" />}
                            Kecuali Diluar Jabodetabek
                          </button>
                        </div>

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <div className="space-y-1">
                            <label className="text-[11px] text-muted-foreground">
                              Interaksi Balasan Chat
                            </label>
                            <select
                              aria-label="Interaksi Balasan Chat"
                              value={replyFilter}
                              onChange={(e) =>
                                setReplyFilter(
                                  e.target.value as
                                    | "all"
                                    | "replied"
                                    | "replied_never_ordered"
                                    | "no_reply"
                                )
                              }
                              className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 text-[13px] sm:h-8 sm:px-2 sm:text-xs"
                            >
                              <option value="all">Semua Interaksi</option>
                              <option value="replied_never_ordered">
                                Pernah Balas Chat, Belum Beli
                              </option>
                              <option value="replied">Pernah Balas Chat (Dialog 2 Arah)</option>
                              <option value="no_reply">Belum Pernah Balas Balik</option>
                            </select>
                          </div>

                          <div className="space-y-1">
                            <label className="text-[11px] text-muted-foreground">
                              Minat Beli dari Chat / Funnel
                            </label>
                            <select
                              aria-label="Minat Beli dari Chat"
                              value={interestFilter}
                              onChange={(e) =>
                                setInterestFilter(
                                  e.target.value as "all" | "interested_not_closed"
                                )
                              }
                              className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 text-[13px] sm:h-8 sm:px-2 sm:text-xs"
                            >
                              <option value="all">Semua Minat</option>
                              <option value="interested_not_closed">
                                Pernah Tertarik Beli, Belum Closing
                              </option>
                            </select>
                          </div>
                        </div>

                        <p className="text-[10px] leading-snug text-muted-foreground">
                          <strong>Kecuali Diluar Jabodetabek</strong> otomatis mengecualikan chat berlabel/berkota luar kota atau pernah ditolak karena di luar jangkauan Jabodetabek.
                        </p>
                      </div>

                      {/* CRM Segment & Minimal CRM Layer */}
                      <div className="space-y-2 rounded-lg border border-border/70 bg-background/60 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold text-foreground">
                            Segmen &amp; Layer CRM
                          </span>
                          <div className="flex flex-wrap gap-1">
                            {(
                              [
                                { id: "all", label: "Semua" },
                                { id: "only", label: "Khusus CRM" },
                                { id: "exclude", label: "Bukan CRM" },
                              ] as const
                            ).map((opt) => (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => setCrmFilter(opt.id)}
                                className={cn(
                                  "rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors",
                                  crmFilter === opt.id
                                    ? "border-primary bg-primary/15 text-primary"
                                    : "border-border bg-card text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        </div>

                        {crmFilter !== "exclude" && (
                          <div className="grid gap-2.5 pt-1 sm:grid-cols-2">
                            <div className="space-y-1">
                              <label className="text-[11px] text-muted-foreground">
                                Minimal CRM Layer ke-N
                              </label>
                              <div className="flex items-center gap-1.5">
                                <NumericInput
                                  min={0}
                                  max={50}
                                  fallbackValue={0}
                                  value={minCrmLayer}
                                  onValueChange={setMinCrmLayer}
                                  className="h-8 bg-background text-[13px] sm:text-xs"
                                />
                                <div className="flex shrink-0 gap-1">
                                  {[0, 1, 2, 3, 5].map((lv) => (
                                    <button
                                      key={lv}
                                      type="button"
                                      onClick={() => setMinCrmLayer(lv)}
                                      className={cn(
                                        "rounded border px-1.5 py-1 text-[10px] font-medium tabular-nums",
                                        minCrmLayer === lv
                                          ? "border-primary bg-primary/15 text-primary"
                                          : "border-border bg-card text-muted-foreground hover:text-foreground"
                                      )}
                                    >
                                      {lv === 0 ? "All" : `L${lv}+`}
                                    </button>
                                  ))}
                                </div>
                              </div>
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] text-muted-foreground">
                                Maks. CRM Layer (Opsional)
                              </label>
                              <Input
                                type="number"
                                min={0}
                                max={50}
                                value={maxCrmLayerInput}
                                onChange={(e) => setMaxCrmLayerInput(e.target.value)}
                                placeholder="Kosong = tanpa batas"
                                className="h-8 bg-background text-[13px] sm:text-xs"
                              />
                            </div>
                          </div>
                        )}
                        <p className="text-[10px] leading-snug text-muted-foreground">
                          Misal <strong>Minimal CRM Layer 2</strong> hanya memilih kontak CRM yang sudah menerima minimal pesan CRM Layer #2.
                        </p>
                      </div>

                      {/* Follow-Up Layer, Order Status, Ad Source */}
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Min. Layer Follow-Up
                          </label>
                          <select
                            value={minFollowUpLayer}
                            onChange={(e) => setMinFollowUpLayer(Number(e.target.value) || 0)}
                            className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 text-[13px] sm:h-8 sm:px-2 sm:text-xs"
                          >
                            <option value={0}>Semua (0+)</option>
                            {[1, 2, 3, 4, 5, 6, 8, 10].map((lv) => (
                              <option key={lv} value={lv}>
                                Min. Layer #{lv}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Riwayat Order
                          </label>
                          <select
                            value={orderFilter}
                            onChange={(e) =>
                              setOrderFilter(e.target.value as "all" | "ordered" | "never_ordered")
                            }
                            className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 text-[13px] sm:h-8 sm:px-2 sm:text-xs"
                          >
                            <option value="all">Semua</option>
                            <option value="ordered">Pernah Order</option>
                            <option value="never_ordered">Belum Pernah Order</option>
                          </select>
                        </div>

                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Sumber Chat
                          </label>
                          <select
                            value={adSourceFilter}
                            onChange={(e) =>
                              setAdSourceFilter(e.target.value as "all" | "fb_ads" | "non_fb_ads")
                            }
                            className="flex h-10 w-full rounded-md border border-input bg-background px-2.5 text-[13px] sm:h-8 sm:px-2 sm:text-xs"
                          >
                            <option value="all">Semua Sumber</option>
                            <option value="fb_ads">FB / IG Ads</option>
                            <option value="non_fb_ads">Non-FB Ads</option>
                          </select>
                        </div>
                      </div>

                      {/* Multi-select Funnel Status */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Status Funnel (Multi-Pilih • kosong = semua aktif)
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
                            <input
                              type="checkbox"
                              checked={includeHistoryChat}
                              onChange={(e) => setIncludeHistoryChat(e.target.checked)}
                              className="h-3.5 w-3.5 rounded border-border accent-primary"
                            />
                            Sertakan History Chat
                          </label>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {BROADCAST_STATUS_OPTIONS.map((st) => {
                            const active = selectedStatuses.includes(st);
                            return (
                              <button
                                key={st}
                                type="button"
                                onClick={() => toggleStatusFilter(st)}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                                  active
                                    ? "border-primary bg-primary/15 text-primary"
                                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {active && <Check className="h-3 w-3" />}
                                {LEAD_STATUS_LABELS[st]}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      {/* Multi-select WA Labels + Exclude Labels */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Label WhatsApp (Multi-Pilih)
                          </label>
                          {selectedLabelIds.filter((id) => id !== "NONE").length > 1 && (
                            <div className="flex items-center gap-1 text-[10px]">
                              <button
                                type="button"
                                onClick={() => setLabelMatchMode("any")}
                                className={cn(
                                  "rounded border px-1.5 py-0.5",
                                  labelMatchMode === "any"
                                    ? "border-primary bg-primary/15 text-primary font-medium"
                                    : "border-border text-muted-foreground"
                                )}
                              >
                                Salah Satu (OR)
                              </button>
                              <button
                                type="button"
                                onClick={() => setLabelMatchMode("all")}
                                className={cn(
                                  "rounded border px-1.5 py-0.5",
                                  labelMatchMode === "all"
                                    ? "border-primary bg-primary/15 text-primary font-medium"
                                    : "border-border text-muted-foreground"
                                )}
                              >
                                Harus Semua (AND)
                              </button>
                            </div>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => toggleIncludeLabel("NONE")}
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                              selectedLabelIds.includes("NONE")
                                ? "border-primary bg-primary/15 text-primary"
                                : "border-border bg-background text-muted-foreground hover:text-foreground"
                            )}
                          >
                            {selectedLabelIds.includes("NONE") && <Check className="h-3 w-3" />}
                            Tanpa Label
                          </button>
                          {waLabels.map((lb) => {
                            const active = selectedLabelIds.includes(lb.id);
                            return (
                              <button
                                key={lb.id}
                                type="button"
                                onClick={() => toggleIncludeLabel(lb.id)}
                                className={cn(
                                  "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                                  active
                                    ? "border-primary bg-primary/15 text-primary"
                                    : "border-border bg-background text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {active && <Check className="h-3 w-3" />}
                                {lb.name}
                              </button>
                            );
                          })}
                        </div>

                          <div className="pt-1">
                            <button
                              type="button"
                              onClick={() => setShowExcludeLabels((v) => !v)}
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                            >
                              {showExcludeLabels ? (
                                <ChevronUp className="h-3 w-3" />
                              ) : (
                                <ChevronDown className="h-3 w-3" />
                              )}
                              Kecualikan Label Tertentu
                              {excludeLabelIds.length > 0 && (
                                <span className="rounded bg-rose-500/15 px-1.5 py-0.2 text-[10px] text-rose-500">
                                  {excludeLabelIds.length}
                                </span>
                              )}
                            </button>
                            {showExcludeLabels && (
                              <div className="mt-1.5 flex flex-wrap gap-1.5 rounded-lg border border-dashed border-border p-2">
                                <button
                                  type="button"
                                  onClick={() => toggleExcludeLabel("NONE")}
                                  className={cn(
                                    "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                                    excludeLabelIds.includes("NONE")
                                      ? "border-rose-500/60 bg-rose-500/15 font-medium text-rose-500"
                                      : "border-border bg-background text-muted-foreground hover:text-foreground"
                                  )}
                                >
                                  {excludeLabelIds.includes("NONE") && <X className="h-3 w-3" />}
                                  Tanpa Label
                                </button>
                                {waLabels.map((lb) => {
                                  const excluded = excludeLabelIds.includes(lb.id);
                                  return (
                                    <button
                                      key={lb.id}
                                      type="button"
                                      onClick={() => toggleExcludeLabel(lb.id)}
                                      className={cn(
                                        "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition-colors",
                                        excluded
                                          ? "border-rose-500/60 bg-rose-500/15 text-rose-500 font-medium"
                                          : "border-border bg-background text-muted-foreground hover:text-foreground"
                                      )}
                                    >
                                      {excluded && <X className="h-3 w-3" />}
                                      {lb.name}
                                    </button>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* Message Composer + Optional Image (ONLY shown when Tanpa Katalog Promo) */}
                {!selectedPromoProfile && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <label className="text-xs font-medium">Isi Pesan / Caption Broadcast</label>
                      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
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
                        <button
                          type="button"
                          onClick={() => setMessageText((prev) => `${prev} {cs}`)}
                          className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary/40 px-2 py-0.5 text-[11px] font-medium hover:bg-accent"
                        >
                          <Sparkles className="h-3 w-3 text-primary" />
                          Sisipkan {"{cs}"}
                        </button>
                      </div>
                    </div>
                    <Textarea
                      rows={5}
                      value={messageText}
                      onChange={(e) => setMessageText(e.target.value)}
                      placeholder="Gunakan {nama} untuk sapa nama pelanggan & {cs} untuk nama CS otomatis..."
                      className="text-[13px] leading-relaxed sm:text-xs"
                    />
                    <p className="text-[11px] text-muted-foreground">
                      Mengikuti Aturan CS Global: jika kontak <strong>belum disimpan</strong>
                      {aiGreetWithWaName ? " & nama profil WA kosong" : ""},{" "}
                      <code className="rounded bg-muted px-1">{"{nama}"}</code> otomatis dilewati (contoh: &quot;Halo Kak {"{nama}"}&quot; menjadi &quot;Halo Kak&quot;).
                    </p>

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
                          <button
                            type="button"
                            title="Klik untuk cek & perbesar gambar"
                            aria-label="Perbesar gambar lampiran broadcast"
                            onClick={() =>
                              setPreviewZoomImage({
                                url: imageAttachment.mediaUrl,
                                title: imageAttachment.mediaName || "Gambar Broadcast",
                              })
                            }
                            className="shrink-0 cursor-zoom-in rounded-md transition-transform hover:scale-105"
                          >
                            <img
                              src={imageAttachment.mediaUrl}
                              alt={imageAttachment.mediaName}
                              className="h-12 w-12 rounded-md border border-border object-cover"
                            />
                          </button>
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
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-3 py-2">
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
                )}

                {/* Optional Broadcast Promo Catalog Selector */}
                <div
                  className={cn(
                    "space-y-3 rounded-xl border p-3.5 transition-colors",
                    selectedPromoProfile && selectedPromoProfile.enabled
                      ? "border-emerald-500/40 bg-emerald-500/5"
                      : "border-border bg-secondary/20"
                  )}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <BookOpen className="h-4 w-4 text-emerald-500" />
                        <span className="text-xs font-semibold">
                          Katalog Promo &amp; Instruksi AI Campaign Ini (Opsional)
                        </span>
                        <Badge
                          variant={
                            selectedPromoProfile && selectedPromoProfile.enabled
                              ? "default"
                              : "secondary"
                          }
                          className="text-[10px]"
                        >
                          {selectedPromoProfile
                            ? selectedPromoProfile.enabled
                              ? `PROMO AKTIF: ${selectedPromoProfile.name}`
                              : `DRAFT NONAKTIF: ${selectedPromoProfile.name}`
                            : "TANPA KATALOG PROMO"}
                        </Badge>
                      </div>
                      <p className="text-[11px] text-muted-foreground">
                        Pilih profil katalog promo yang dipakai AI untuk menjawab pelanggan yang
                        merespons broadcast ini, beserta batas waktu berlakunya per customer.
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-8 shrink-0 text-[11px]"
                      onClick={() => setSubTab("promo")}
                    >
                      Kelola Profil Promo
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-12">
                    <div className="space-y-1 sm:col-span-6">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Profil Katalog Promo
                      </label>
                      <CustomSelect
                        ariaLabel="Profil Katalog Promo"
                        value={selectedPromoId}
                        onChange={handleSelectPromoForCampaign}
                        options={[
                          {
                            value: "__none__",
                            label: "Tanpa Katalog Promo (Pakai Katalog Utama / CRM)",
                          },
                          ...promoProfiles.map((p) => ({
                            value: p.id,
                            label: `${p.name} [${p.enabled ? "Aktif" : "Nonaktif"}]`,
                          })),
                        ]}
                      />
                    </div>

                    {selectedPromoProfile && (
                      <div className="space-y-1 sm:col-span-6">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Masa Berlaku Promo (Per Customer)
                        </label>
                        <SegmentedControl
                          value={promoValidityMode}
                          onChange={(v) =>
                            setPromoValidityMode(v as BroadcastPromoValidityMode)
                          }
                          options={[
                            { value: "always", label: "Sampai Dimatikan" },
                            { value: "duration_hours", label: "Durasi (Jam)" },
                            { value: "until_datetime", label: "Tgl & Jam" },
                          ]}
                        />
                      </div>
                    )}
                  </div>

                  {selectedPromoProfile && promoValidityMode === "duration_hours" && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Berlaku Berapa Jam Sejak Pesan Terkirim ke Pelanggan?
                        </label>
                        <NumericInput
                          min={1}
                          max={720}
                          fallbackValue={24}
                          value={promoDurationHours}
                          onValueChange={(v) => setPromoDurationHours(Math.max(1, v))}
                        />
                      </div>
                      <div className="flex items-end pb-1.5 text-[11px] text-muted-foreground">
                        Setiap customer mendapat batas waktu {promoDurationHours} jam sejak broadcast
                        terkirim ke nomornya. Lewat batas itu AI otomatis kembali ke harga normal.
                      </div>
                    </div>
                  )}

                  {selectedPromoProfile && promoValidityMode === "until_datetime" && (
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Promo Berlaku Sampai Tanggal &amp; Jam (24 Jam)
                        </label>
                        <DateTime24Picker
                          value={promoUntilLocal}
                          onChange={setPromoUntilLocal}
                          defaultHour={18}
                          defaultMinute={0}
                          ariaLabel="Promo Berlaku Sampai Tanggal dan Jam"
                        />
                      </div>
                      <div className="flex items-end pb-1.5 text-[11px] text-muted-foreground">
                        Setelah melewati waktu di atas, AI otomatis menjelaskan promo berakhir dan
                        kembali memakai Katalog Utama / CRM.
                      </div>
                    </div>
                  )}

                  {selectedPromoProfile && (
                    <div className="space-y-2 rounded-lg border border-emerald-500/30 bg-background/70 p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-foreground">
                          Caption &amp; Gambar Mengikuti Profil &quot;{selectedPromoProfile.name}&quot;
                        </span>
                        <button
                          type="button"
                          onClick={() => setSubTab("promo")}
                          className="text-[11px] font-medium text-emerald-500 hover:underline"
                        >
                          Ubah di Katalog Promo →
                        </button>
                      </div>
                      {effectiveMessageText || effectiveImageAttachment ? (
                        <div className="flex items-start gap-2.5">
                          {effectiveImageAttachment && (
                            <button
                              type="button"
                              title="Klik untuk cek & perbesar gambar promo"
                              aria-label="Perbesar gambar promo profil"
                              onClick={() =>
                                setPreviewZoomImage({
                                  url: effectiveImageAttachment.mediaUrl,
                                  title:
                                    effectiveImageAttachment.mediaName || "Gambar Promo Broadcast",
                                })
                              }
                              className="shrink-0 cursor-zoom-in rounded transition-transform hover:scale-105"
                            >
                              <img
                                src={effectiveImageAttachment.mediaUrl}
                                alt={effectiveImageAttachment.mediaName}
                                className="h-10 w-10 rounded border border-border object-cover"
                              />
                            </button>
                          )}
                          <p className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap text-[11px] text-muted-foreground">
                            {effectiveMessageText || "(Hanya lampiran gambar tanpa teks)"}
                          </p>
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-500">
                          Caption &amp; gambar belum diisi pada profil ini. Klik{" "}
                          <button
                            type="button"
                            onClick={() => setSubTab("promo")}
                            className="font-semibold underline"
                          >
                            Kelola Profil Promo
                          </button>{" "}
                          untuk mengisinya sebelum mengirim.
                        </p>
                      )}
                    </div>
                  )}

                  {selectedPromoProfile && (
                    <div className="space-y-1">
                      <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                        <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
                        Instruksi AI Tambahan untuk Campaign Ini (Opsional)
                      </label>
                      <Textarea
                        rows={2}
                        value={promoAiGuideline}
                        onChange={(e) => setPromoAiGuideline(e.target.value)}
                        placeholder="Instruksi khusus AI saat membalas pelanggan (mis. aturan PO, pengiriman besok, kuota). Gunakan {promo_sampai} bila perlu menyebut batas jam resmi..."
                        className="text-xs"
                      />
                      <p className="text-[10.5px] text-muted-foreground">
                        Prioritas: bila <strong>Masa Berlaku Promo</strong> di atas diset (Durasi Jam atau Tgl &amp; Jam), AI otomatis memprioritaskan jam/tanggal resmi tersebut bila berbeda dari teks di atas.
                      </p>
                      {!selectedPromoProfile.enabled && (
                        <p className="text-[11px] text-amber-500">
                          Catatan: Profil "{selectedPromoProfile.name}" saat ini statusnya NONAKTIF
                          di tab Katalog Promo — aktifkan di sana agar AI memakai katalog promonya.
                        </p>
                      )}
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
                      <Bot
                        className={cn(
                          "mt-0.5 h-4 w-4 shrink-0",
                          replyMode === "ai" ? "text-primary" : "text-muted-foreground"
                        )}
                      />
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
                      <UserCheck
                        className={cn(
                          "mt-0.5 h-4 w-4 shrink-0",
                          replyMode === "admin" ? "text-primary" : "text-muted-foreground"
                        )}
                      />
                      <div>
                        <p className="text-xs font-semibold">Teruskan ke Admin</p>
                        <p className="text-[11px] text-muted-foreground">
                          Saat dibalas, AI dijeda &amp; chat langsung masuk tab Butuh Admin.
                        </p>
                      </div>
                    </button>
                  </div>
                </div>

                {/* Schedule Start Section */}
                <div className="space-y-3 rounded-xl border border-border bg-secondary/20 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <CalendarClock className="h-4 w-4 text-sky-500" />
                      <span>Jadwal Mulai Pengiriman</span>
                    </div>
                    <SegmentedControl
                      value={scheduleMode}
                      onChange={(mode) => {
                        setScheduleMode(mode);
                        if (mode === "scheduled" && (!scheduledStartMs || scheduledStartMs <= Date.now())) {
                          const computed = computeDefaultNightBroadcastStart(nightSettingsRef.current);
                          setScheduleWindowInfo(computed);
                          setScheduledLocalInput(toLocalDateTimeInputValue(computed.startMs));
                        }
                      }}
                      options={[
                        { value: "now", label: "Kirim Sekarang" },
                        { value: "scheduled", label: "Jadwalkan Mulai" },
                      ]}
                    />
                  </div>

                  {scheduleMode === "scheduled" ? (
                    <div className="space-y-2.5">
                      <div className="grid gap-2.5 sm:grid-cols-2 sm:items-end">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            Tanggal &amp; Jam Mulai (24 Jam • WIB / Lokal)
                          </label>
                          <DateTime24Picker
                            value={scheduledLocalInput}
                            onChange={(val) => {
                              userEditedScheduleRef.current = true;
                              setScheduledLocalInput(val);
                            }}
                            defaultHour={22}
                            defaultMinute={15}
                            ariaLabel="Tanggal dan Jam Mulai"
                          />
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            onClick={() => applySchedulePreset("tonight")}
                            className="rounded-md border border-sky-500/40 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-medium text-sky-400 hover:bg-sky-500/20"
                          >
                            Malam {scheduleWindowInfo.nightClockLabel}
                          </button>
                          <button
                            type="button"
                            onClick={() => applySchedulePreset("15m")}
                            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px] font-medium hover:bg-accent"
                          >
                            +15 mnt
                          </button>
                          <button
                            type="button"
                            onClick={() => applySchedulePreset("1h")}
                            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px] font-medium hover:bg-accent"
                          >
                            +1 jam
                          </button>
                          <button
                            type="button"
                            onClick={() => applySchedulePreset("3h")}
                            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px] font-medium hover:bg-accent"
                          >
                            +3 jam
                          </button>
                          <button
                            type="button"
                            onClick={() => applySchedulePreset("tomorrow_9am")}
                            className="rounded-md border border-border bg-background px-2.5 py-1.5 text-[11px] font-medium hover:bg-accent"
                          >
                            Besok 09:00
                          </button>
                        </div>
                      </div>
                      {isScheduleInvalid ? (
                        <p className="text-[11px] text-rose-500">
                          Pilih waktu mulai yang valid di masa mendatang.
                        </p>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          Default otomatis diset malam (mulai{" "}
                          <strong>{scheduleWindowInfo.nightClockLabel}</strong>, di luar jam aktif CRM &amp; Follow-Up s/d {scheduleWindowInfo.activeEndLabel}). Bebas diubah kapan saja; tersimpan di SQLite &amp; aman saat server restart.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-[11px] text-muted-foreground">
                      Broadcast langsung masuk antrian pengiriman begitu kamu menekan tombol mulai.
                    </p>
                  )}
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

                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Jeda Antar Pesan (detik)</label>
                      <NumericInput
                        min={2}
                        max={120}
                        fallbackValue={12}
                        value={delaySeconds}
                        onValueChange={setDelaySeconds}
                        className="h-8 bg-background text-[13px] sm:text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Aman: <strong>10–15 detik</strong>.
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">Istirahat Tiap (pesan)</label>
                      <NumericInput
                        min={0}
                        max={100}
                        fallbackValue={0}
                        value={batchSize}
                        onValueChange={setBatchSize}
                        className="h-8 bg-background text-[13px] sm:text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        0 = tanpa jeda batch.
                      </p>
                    </div>

                    <div className="space-y-1">
                      <label className="text-xs font-medium">Durasi Istirahat (detik)</label>
                      <NumericInput
                        min={0}
                        max={300}
                        fallbackValue={0}
                        value={batchPauseSec}
                        onValueChange={setBatchPauseSec}
                        className="h-8 bg-background text-[13px] sm:text-xs"
                      />
                      <p className="text-[11px] leading-snug text-muted-foreground">
                        Aman: <strong>30–60 detik</strong>.
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                    <div>
                      <p className="text-xs font-medium">Acak Jeda Pengiriman (Jitter)</p>
                      <p className="text-[11px] text-muted-foreground">
                        Mengacak jeda otomatis (<strong>{delayMinSec}–{delayMaxSec} detik</strong>) agar ritme mirip manusia.
                      </p>
                    </div>
                    <Switch checked={randomizeDelay} onCheckedChange={setRandomizeDelay} />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Right Column: Live WhatsApp Preview & Target Checklist + Finish ETA */}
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
                    {previewBadgeLabel}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="bg-[#0b141a] p-4">
                <div className="mx-auto max-w-sm space-y-2">
                  <div className="ml-auto max-w-[88%] overflow-hidden rounded-xl rounded-tr-xs bg-[#005c4b] p-1.5 text-xs text-white shadow-sm">
                    {effectiveImageAttachment && (
                      <button
                        type="button"
                        title="Klik untuk cek & perbesar gambar"
                        aria-label="Perbesar gambar pratinjau WhatsApp"
                        onClick={() =>
                          setPreviewZoomImage({
                            url: effectiveImageAttachment.mediaUrl,
                            title: effectiveImageAttachment.mediaName || "Pratinjau Gambar Broadcast",
                          })
                        }
                        className="mb-1.5 block w-full cursor-zoom-in overflow-hidden rounded-lg"
                      >
                        <img
                          src={effectiveImageAttachment.mediaUrl}
                          alt={effectiveImageAttachment.mediaName}
                          className="h-auto max-h-80 w-full rounded-lg bg-black/20 object-contain"
                        />
                      </button>
                    )}
                    <div className="px-1.5 pb-0.5">
                      <p className="whitespace-pre-wrap break-words leading-relaxed">
                        {previewMessage ||
                          (effectiveImageAttachment
                            ? ""
                            : selectedPromoProfile
                              ? "Isi caption broadcast di tab Katalog Promo untuk melihat pratinjau..."
                              : "Ketik isi pesan broadcast untuk melihat pratinjau...")}
                      </p>
                      <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-white/70">
                        <span>
                          {new Date().toLocaleTimeString("id-ID", {
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })}
                        </span>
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

            {/* Target Checklist & Real-Time Finish Estimate */}
            <Card>
              <CardHeader className="border-b border-border/60 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Users className="h-4 w-4 text-primary" />
                    <CardTitle className="text-sm">
                      Target Dipilih ({selectedRecipients.length}/{candidateRecipients.length})
                    </CardTitle>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {targetMode === "filter" && (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => void fetchFilteredTargets()}
                        title="Muat ulang hasil filter"
                      >
                        <RefreshCw
                          className={cn("h-3.5 w-3.5", previewLoading && "animate-spin")}
                        />
                      </Button>
                    )}
                    {candidateRecipients.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={selectAllRecipients}
                          className="rounded border border-border px-2 py-0.5 text-[10px] font-medium hover:bg-accent"
                        >
                          Pilih Semua
                        </button>
                        <button
                          type="button"
                          onClick={clearAllRecipients}
                          className="rounded border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                        >
                          Kosongkan
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {targetMode === "filter" && previewTotalMatched > matchedRecipients.length && (
                  <p className="pt-1 text-[11px] text-amber-500">
                    Ditemukan {previewTotalMatched} kontak cocok di database; dibatasi {matchedRecipients.length} teratas sesuai Maks./sesi.
                  </p>
                )}
              </CardHeader>

              <CardContent className="space-y-4 pt-4">
                {previewLoading && matchedRecipients.length === 0 ? (
                  <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-border py-8 text-xs text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Memfilter kontak dari database...
                  </div>
                ) : candidateRecipients.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
                    Belum ada kontak yang cocok dengan filter target ini.
                  </div>
                ) : (
                  <div className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                    {candidateRecipients.slice(0, visibleChecklistCount).map((r, idx) => {
                      const checked = !excludedPhones.has(r.phone);
                      return (
                        <label
                          key={`${r.phone}-${idx}`}
                          className={cn(
                            "flex cursor-pointer items-center justify-between gap-2 rounded-lg border px-2.5 py-2 transition-colors",
                            checked
                              ? "border-primary/40 bg-primary/5"
                              : "border-border/60 bg-secondary/10 opacity-60"
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRecipientCheck(r.phone)}
                              className="h-3.5 w-3.5 shrink-0 rounded border-border accent-primary"
                            />
                            <LeadAvatar
                              name={r.name || r.phone}
                              avatarUrl={r.avatarUrl}
                              size="sm"
                            />
                            <div className="min-w-0">
                              <p className="truncate text-xs font-medium">
                                {r.name || "Tanpa Nama"}
                              </p>
                              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                <span className="font-mono text-[10px] text-muted-foreground">
                                  +{r.phone}
                                </span>
                                {r.crmStep !== null && (
                                  <span className="rounded bg-violet-500/15 px-1 py-0.2 text-[9px] font-medium text-violet-400">
                                    CRM L{r.crmStep}
                                  </span>
                                )}
                                {r.followUpStep > 0 && (
                                  <span className="rounded bg-sky-500/15 px-1 py-0.2 text-[9px] font-medium text-sky-400">
                                    FU L{r.followUpStep}
                                  </span>
                                )}
                                {r.orderCount > 0 && (
                                  <span className="rounded bg-emerald-500/15 px-1 py-0.2 text-[9px] font-medium text-emerald-400">
                                    {r.orderCount}x order
                                  </span>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1">
                            {targetMode === "filter" && (
                              <Badge variant="outline" className="text-[9px]">
                                {LEAD_STATUS_LABELS[r.status] ?? r.status}
                              </Badge>
                            )}
                            {r.labels.length > 0 && (
                              <span className="max-w-[96px] truncate text-[9px] text-muted-foreground">
                                {r.labels.map((lb) => lb.name).join(", ")}
                              </span>
                            )}
                          </div>
                        </label>
                      );
                    })}
                    {candidateRecipients.length > visibleChecklistCount && (
                      <button
                        type="button"
                        onClick={() => setVisibleChecklistCount((c) => c + 100)}
                        className="w-full rounded-lg border border-dashed border-border py-1.5 text-[11px] font-medium text-primary hover:bg-accent"
                      >
                        Tampilkan +100 kontak lagi ({candidateRecipients.length - visibleChecklistCount} tersisa)
                      </button>
                    )}
                  </div>
                )}

                {/* Real-Time Estimation Card */}
                <div className="space-y-2 rounded-xl border border-border bg-secondary/30 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Kontak dipilih</span>
                    <span className="font-semibold tabular-nums">
                      {selectedRecipients.length} kontak
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Jeda &amp; istirahat</span>
                    <span className="text-right tabular-nums">
                      {delayMinSec}–{delayMaxSec} dtk/chat
                      {batchSize > 0 && batchPauseSec > 0
                        ? ` • +${batchPauseSec} dtk/${batchSize}`
                        : ""}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Waktu mulai</span>
                    <span className="font-medium tabular-nums">
                      {scheduleMode === "scheduled" && scheduledStartMs
                        ? formatFinishEstimateLabel(scheduledStartMs, scheduledStartMs, nowMs)
                        : "Sekarang"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Estimasi durasi</span>
                    <span className="font-medium tabular-nums">
                      {selectedRecipients.length === 0
                        ? "0 detik"
                        : formatDurationRangeId(estimate.durationMinSec, estimate.durationMaxSec)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between border-t border-border/60 pt-2">
                    <span className="font-medium text-foreground">Perkiraan selesai</span>
                    <span className="font-semibold text-emerald-500 tabular-nums">
                      {selectedRecipients.length === 0
                        ? "—"
                        : `${formatFinishEstimateLabel(estimate.finishMinMs, estimate.finishMaxMs, nowMs)} WIB`}
                    </span>
                  </div>
                </div>

                <Button
                  type="button"
                  className="w-full gap-2"
                  disabled={
                    selectedRecipients.length === 0 ||
                    (!effectiveMessageText && !effectiveImageAttachment) ||
                    isBlockingNowStart ||
                    isScheduleInvalid ||
                    busy
                  }
                  onClick={() => void handleStartBroadcast()}
                >
                  {busy ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : scheduleMode === "scheduled" ? (
                    <CalendarClock className="h-4 w-4" />
                  ) : (
                    <Send className="h-4 w-4" />
                  )}
                  {scheduleMode === "scheduled"
                    ? `Tambah Jadwal Broadcast (${selectedRecipients.length} Kontak)`
                    : `Mulai Broadcast ke ${selectedRecipients.length} Kontak`}
                </Button>
                {isBlockingNowStart && (
                  <p className="text-center text-[11px] text-amber-500">
                    Sedang ada broadcast aktif — pilih <strong>Jadwalkan Mulai</strong> di sebelah kiri untuk mengantrekan jadwal tambahan.
                  </p>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}

      {subTab === "queue" && (
        <div className="space-y-4">
          {scheduledJobs.length > 0 && (
            <Card>
              <CardHeader className="border-b border-border/60 pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CalendarClock className="h-4 w-4 text-sky-500" />
                    <CardTitle className="text-sm">
                      Daftar Jadwal Broadcast ({scheduledJobs.length})
                    </CardTitle>
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    Berjalan berurutan otomatis &amp; tersimpan di SQLite
                  </span>
                </div>
              </CardHeader>
              <CardContent className="divide-y divide-border pt-2">
                {scheduledJobs.map((sj, idx) => {
                  const sjStartMs = Date.parse(sj.scheduledAt);
                  const sjFinishLabel = formatFinishEstimateLabel(
                    sj.estimatedFinishMinAt ? Date.parse(sj.estimatedFinishMinAt) : null,
                    sj.estimatedFinishMaxAt ? Date.parse(sj.estimatedFinishMaxAt) : null,
                    nowMs
                  );
                  const isEditingThis = editingScheduleId === sj.id;
                  return (
                    <div key={sj.id} className="space-y-2.5 py-3">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <Badge variant="outline" className="font-mono text-[10px]">
                              #{idx + 1}
                            </Badge>
                            <span className="truncate text-xs font-semibold">{sj.title}</span>
                            <Badge
                              variant="secondary"
                              className={cn(
                                "text-[10px]",
                                sj.waitingForActive
                                  ? "bg-amber-500/15 text-amber-500"
                                  : "bg-sky-500/15 text-sky-500"
                              )}
                            >
                              {sj.waitingForActive ? "Menunggu broadcast aktif selesai" : "Terjadwal"}
                            </Badge>
                            {sj.promoCatalogName && (
                              <Badge
                                variant="secondary"
                                className="bg-emerald-500/15 text-emerald-500 text-[10px]"
                              >
                                Promo: {sj.promoCatalogName}
                              </Badge>
                            )}
                            <span className="text-[11px] text-muted-foreground tabular-nums">
                              {sj.total} kontak &bull;{" "}
                              {sj.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}
                            </span>
                          </div>
                          <p className="truncate text-[11px] text-muted-foreground">
                            {sj.messageTemplate || "(Gambar saja)"}
                          </p>
                          <p className="text-[11px] text-sky-500 tabular-nums">
                            Mulai:{" "}
                            {new Date(sjStartMs).toLocaleString("id-ID", {
                              day: "2-digit",
                              month: "short",
                              year: "numeric",
                              hour: "2-digit",
                              minute: "2-digit",
                              hour12: false,
                            })}{" "}
                            WIB (
                            {sjStartMs > nowMs
                              ? `dalam ${formatCompactDurationId(Math.ceil((sjStartMs - nowMs) / 1000))}`
                              : "segera mulai"}
                            ) &bull; Durasi{" "}
                            {formatDurationRangeId(
                              sj.estimatedDurationMinSec,
                              sj.estimatedDurationMaxSec
                            )}{" "}
                            &bull; Selesai <strong>~{sjFinishLabel} WIB</strong>
                          </p>
                        </div>

                        <div className="grid w-full grid-cols-3 gap-1.5 sm:flex sm:w-auto sm:flex-wrap sm:items-center">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-8 px-2 text-[11px] sm:h-7 sm:px-2.5"
                            disabled={busy}
                            onClick={() => {
                              if (isEditingThis) {
                                setEditingScheduleId(null);
                              } else {
                                setEditingScheduleId(sj.id);
                                setEditingScheduleLocal(toLocalDateTimeInputValue(sjStartMs));
                              }
                            }}
                          >
                            Ubah Jam
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 px-2 text-[11px] sm:h-7 sm:px-2.5"
                            disabled={busy || isRunningOrPaused}
                            title={
                              isRunningOrPaused
                                ? "Hentikan atau tunggu broadcast yang sedang berjalan selesai"
                                : "Mulai jadwal ini sekarang"
                            }
                            onClick={() =>
                              void runAction(
                                () => api.startBroadcastNow(sj.id),
                                "Gagal memulai jadwal broadcast"
                              )
                            }
                          >
                            <Play className="h-3 w-3" />
                            Mulai
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="destructive"
                            className="h-8 px-2 text-[11px] sm:h-7 sm:px-2.5"
                            disabled={busy}
                            onClick={() =>
                              void runAction(
                                () => api.cancelScheduledBroadcast(sj.id),
                                "Gagal membatalkan jadwal"
                              )
                            }
                          >
                            <Trash2 className="h-3 w-3" />
                            Batalkan
                          </Button>
                        </div>
                      </div>

                      {isEditingThis && (
                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-secondary/25 p-2.5">
                          <div className="w-full sm:w-64">
                            <DateTime24Picker
                              value={editingScheduleLocal}
                              onChange={setEditingScheduleLocal}
                              defaultHour={22}
                              defaultMinute={15}
                              ariaLabel="Ubah Tanggal dan Jam Mulai Jadwal"
                            />
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            className="h-8 text-xs"
                            disabled={
                              busy ||
                              !editingScheduleLocal ||
                              !Number.isFinite(Date.parse(editingScheduleLocal)) ||
                              Date.parse(editingScheduleLocal) <= Date.now()
                            }
                            onClick={() => {
                              const iso = new Date(Date.parse(editingScheduleLocal)).toISOString();
                              setEditingScheduleId(null);
                              void runAction(
                                () => api.rescheduleBroadcast(sj.id, iso),
                                "Gagal mengubah jadwal"
                              );
                            }}
                          >
                            Simpan Jadwal
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-8 text-xs"
                            onClick={() => setEditingScheduleId(null)}
                          >
                            Batal
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </CardContent>
            </Card>
          )}

          <Card>
            <CardContent className="space-y-3 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <ListChecks className="h-4 w-4 text-primary" />
                    <span className="text-sm font-semibold">
                      {snapshot?.title
                        ? `Progress: ${snapshot.title}`
                        : "Progress Pengiriman Broadcast"}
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
                          : runnerState === "scheduled"
                            ? "border-sky-500/50 bg-sky-500/10 text-sky-500"
                            : runnerState === "paused"
                              ? "border-amber-500/50 text-amber-500"
                              : ""
                      }
                    >
                      {runnerState === "scheduled"
                        ? "Terjadwal"
                        : runnerState === "running"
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
                  {runnerState === "scheduled" && queueScheduledMs && (
                    <p className="text-xs font-medium text-sky-500 tabular-nums">
                      Jadwal mulai:{" "}
                      {new Date(queueScheduledMs).toLocaleString("id-ID", {
                        day: "2-digit",
                        month: "short",
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}{" "}
                      WIB ({queueScheduledMs > nowMs
                        ? `dalam ${formatCompactDurationId(Math.ceil((queueScheduledMs - nowMs) / 1000))}`
                        : "segera mulai"}
                      ) &bull; Perkiraan selesai ~{queueEstFinishLabel} WIB
                    </p>
                  )}
                  {(runnerState === "running" || runnerState === "paused") && pending > 0 && (
                    <p className="text-xs text-emerald-500 tabular-nums">
                      Perkiraan selesai sisa antrian: ~{queueEstFinishLabel} WIB
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {runnerState === "scheduled" && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() => api.startBroadcastNow(), "Gagal memulai broadcast terjadwal")
                      }
                    >
                      <Play className="h-3.5 w-3.5" />
                      Mulai Sekarang
                    </Button>
                  )}

                  {runnerState === "running" ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() => api.pauseBroadcast(), "Gagal menjeda broadcast")
                      }
                    >
                      <Pause className="h-3.5 w-3.5" />
                      Jeda
                    </Button>
                  ) : runnerState === "paused" && pending > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() => api.resumeBroadcast(), "Gagal melanjutkan broadcast")
                      }
                    >
                      <Play className="h-3.5 w-3.5" />
                      Lanjutkan
                    </Button>
                  ) : null}

                  {isActiveCampaign && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() =>
                        void runAction(
                          () => api.stopBroadcast(),
                          runnerState === "scheduled"
                            ? "Gagal membatalkan jadwal"
                            : "Gagal menghentikan broadcast"
                        )
                      }
                    >
                      <Square className="h-3.5 w-3.5" />
                      {runnerState === "scheduled" ? "Batalkan Jadwal" : "Hentikan"}
                    </Button>
                  )}

                  {queue.length > 0 && !isActiveCampaign && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() =>
                        void runAction(() => api.clearBroadcast(), "Gagal membersihkan antrian")
                      }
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
                  <span>
                    {done} dari {total} diproses
                  </span>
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
                  <>
                    {/* Mobile Native Recipient Cards */}
                    <div className="max-h-96 divide-y divide-border overflow-y-auto rounded-lg border border-border sm:hidden">
                      {queue.map((item) => (
                        <div key={`mob-${item.id}`} className="space-y-1 p-3 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <p className="truncate font-semibold">
                                {item.name || `+${item.phone}`}
                              </p>
                              <p className="font-mono text-[11px] text-muted-foreground">
                                +{item.phone}
                              </p>
                            </div>
                            <div className="flex shrink-0 flex-col items-end gap-1">
                              {item.status === "sent" ? (
                                <Badge
                                  variant="secondary"
                                  className="gap-1 bg-emerald-500/15 text-emerald-500 text-[10px]"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Terkirim
                                </Badge>
                              ) : item.status === "sending" ? (
                                <Badge
                                  variant="secondary"
                                  className="gap-1 bg-sky-500/15 text-sky-500 text-[10px]"
                                >
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  Mengirim
                                </Badge>
                              ) : item.status === "failed" ? (
                                <Badge variant="destructive" className="gap-1 text-[10px]">
                                  <XCircle className="h-3 w-3" />
                                  Gagal
                                </Badge>
                              ) : item.status === "skipped" ? (
                                <Badge
                                  variant="outline"
                                  className="gap-1 text-[10px] text-amber-500"
                                >
                                  Dilewati
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="gap-1 text-[10px]">
                                  <Clock className="h-3 w-3" />
                                  Menunggu
                                </Badge>
                              )}
                              {item.sentAt && (
                                <span className="text-[10px] text-muted-foreground tabular-nums">
                                  {new Date(item.sentAt).toLocaleTimeString("id-ID", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    second: "2-digit",
                                    hour12: false,
                                  })}
                                </span>
                              )}
                            </div>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            {item.error ||
                              (item.status === "sent"
                                ? "Berhasil dikirim ke WhatsApp"
                                : runnerState === "scheduled"
                                  ? "Menunggu jadwal mulai"
                                  : "Menunggu giliran")}
                          </p>
                        </div>
                      ))}
                    </div>

                    {/* Desktop Table */}
                    <div className="hidden max-h-96 overflow-auto rounded-md border border-border sm:block">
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
                                <Badge
                                  variant="secondary"
                                  className="gap-1 bg-emerald-500/15 text-emerald-500 text-[10px]"
                                >
                                  <CheckCircle2 className="h-3 w-3" />
                                  Terkirim
                                </Badge>
                              ) : item.status === "sending" ? (
                                <Badge
                                  variant="secondary"
                                  className="gap-1 bg-sky-500/15 text-sky-500 text-[10px]"
                                >
                                  <Loader2 className="h-3 w-3 animate-spin" />
                                  Mengirim
                                </Badge>
                              ) : item.status === "failed" ? (
                                <Badge variant="destructive" className="gap-1 text-[10px]">
                                  <XCircle className="h-3 w-3" />
                                  Gagal
                                </Badge>
                              ) : item.status === "skipped" ? (
                                <Badge
                                  variant="outline"
                                  className="gap-1 text-[10px] text-amber-500"
                                >
                                  Dilewati
                                </Badge>
                              ) : (
                                <Badge variant="outline" className="gap-1 text-[10px]">
                                  <Clock className="h-3 w-3" />
                                  Menunggu
                                </Badge>
                              )}
                            </td>
                            <td
                              className="max-w-[240px] truncate px-3 py-2 text-muted-foreground"
                              title={item.error || ""}
                            >
                              {item.error ||
                                (item.status === "sent"
                                  ? "Berhasil dikirim ke WhatsApp"
                                  : runnerState === "scheduled"
                                    ? "Menunggu jadwal mulai"
                                    : "Menunggu giliran")}
                            </td>
                            <td className="px-3 py-2 text-right text-[11px] text-muted-foreground tabular-nums">
                              {item.sentAt
                                ? new Date(item.sentAt).toLocaleTimeString("id-ID", {
                                    hour: "2-digit",
                                    minute: "2-digit",
                                    second: "2-digit",
                                    hour12: false,
                                  })
                                : "—"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </>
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
                    Log proses real-time akan muncul di sini saat broadcast berjalan atau terjadwal.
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

      {subTab === "promo" && (
        <CrmCatalogPanel
          mode="broadcast_promo"
          enabled={promoCatalogEnabled}
          onChangeEnabled={setPromoCatalogEnabled}
          layerCount={crmLayerCount}
          catalogMarkdown={promoCatalogMarkdown}
          onChangeCatalogMarkdown={setPromoCatalogMarkdown}
          waLabels={waLabels}
          promoProfiles={promoProfiles}
          onChangePromoProfiles={setPromoProfiles}
        />
      )}

      {subTab === "history" && (() => {
        const normalizeHistoryStatus = (
          h: BroadcastStatusSnapshot["history"][number]
        ): "completed" | "stopped" | "cancelled" => {
          if (h.status === "cancelled") return "cancelled";
          if (h.status === "stopped" && h.sent === 0 && h.failed === 0 && Boolean(h.scheduledAt)) {
            return "cancelled";
          }
          return h.status;
        };

        const activeCount = (isRunningOrPaused ? 1 : 0) + scheduledJobs.length;
        const completedCount = history.filter((h) => normalizeHistoryStatus(h) === "completed").length;
        const stoppedCount = history.filter((h) => normalizeHistoryStatus(h) === "stopped").length;
        const cancelledCount = history.filter((h) => normalizeHistoryStatus(h) === "cancelled").length;
        const totalItems = activeCount + history.length;

        const filteredHistory =
          historyFilter === "active"
            ? []
            : historyFilter === "all"
              ? history
              : history.filter((h) => normalizeHistoryStatus(h) === historyFilter);
        const showLiveSection = historyFilter === "all" || historyFilter === "active";
        const visibleCount = (showLiveSection ? activeCount : 0) + filteredHistory.length;

        return (
          <Card>
            <CardHeader className="flex flex-col gap-3 border-b border-border/60 pb-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-2">
                <History className="h-4 w-4 text-primary" />
                <CardTitle className="text-sm">Riwayat &amp; Status Broadcast</CardTitle>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: "all", label: `Semua (${totalItems})` },
                    { id: "active", label: `Berjalan & Terjadwal (${activeCount})` },
                    { id: "completed", label: `Selesai (${completedCount})` },
                    { id: "stopped", label: `Dihentikan (${stoppedCount})` },
                    { id: "cancelled", label: `Dibatalkan (${cancelledCount})` },
                  ] as const
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setHistoryFilter(chip.id)}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                      historyFilter === chip.id
                        ? "border-primary bg-primary/15 text-primary"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </CardHeader>
            <CardContent className="pt-2">
              {visibleCount === 0 ? (
                <p className="py-8 text-center text-xs text-muted-foreground">
                  {totalItems === 0
                    ? "Belum ada riwayat atau jadwal broadcast."
                    : "Tidak ada broadcast pada filter status ini."}
                </p>
              ) : (
                <div className="divide-y divide-border">
                  {showLiveSection && isRunningOrPaused && snapshot && (
                    <div className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-semibold">{snapshot.title || "Broadcast Aktif"}</p>
                          <Badge
                            variant="secondary"
                            className={
                              runnerState === "running"
                                ? "bg-emerald-600 text-white text-[10px]"
                                : "border-amber-500/50 bg-amber-500/15 text-amber-500 text-[10px]"
                            }
                          >
                            {runnerState === "running" ? "Dikirim (Berjalan)" : "Dijeda"}
                          </Badge>
                        </div>
                        <p className="truncate text-muted-foreground">
                          {snapshot.messageTemplate || "(Gambar saja)"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          {snapshot.startedAt
                            ? `Mulai: ${new Date(snapshot.startedAt).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })}`
                            : "Sedang aktif"}{" "}
                          &bull; Mode balasan: {snapshot.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 tabular-nums">
                        <Badge variant="secondary" className="bg-emerald-500/15 text-emerald-500">
                          {sent}/{total} Terkirim
                        </Badge>
                        {pending > 0 && <Badge variant="outline">{pending} Menunggu</Badge>}
                        {failed > 0 && <Badge variant="destructive">{failed} Gagal</Badge>}
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2.5 text-[11px]"
                          onClick={() => setSubTab("queue")}
                        >
                          Lihat Antrian
                        </Button>
                      </div>
                    </div>
                  )}

                  {showLiveSection &&
                    scheduledJobs.map((sj) => (
                      <div
                        key={`hist-sched-${sj.id}`}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold">{sj.title}</p>
                            <Badge
                              variant="secondary"
                              className={
                                sj.waitingForActive
                                  ? "bg-amber-500/15 text-amber-500 text-[10px]"
                                  : "bg-sky-500/15 text-sky-500 text-[10px]"
                              }
                            >
                              {sj.waitingForActive ? "Menunggu Antrean" : "Terjadwal"}
                            </Badge>
                          </div>
                          <p className="truncate text-muted-foreground">
                            {sj.messageTemplate || "(Gambar saja)"}
                          </p>
                          <p className="text-[11px] text-sky-500">
                            Jadwal mulai: {new Date(sj.scheduledAt).toLocaleString("id-ID", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false })} WIB &bull; Mode
                            balasan: {sj.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 tabular-nums">
                          <Badge variant="outline" className="border-sky-500/40 text-sky-500">
                            {sj.total} Target Siap
                          </Badge>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-[11px]"
                            onClick={() => setSubTab("queue")}
                          >
                            Kelola Jadwal
                          </Button>
                        </div>
                      </div>
                    ))}

                  {filteredHistory.map((h) => {
                    const st = normalizeHistoryStatus(h);
                    const allFailed = st === "completed" && h.sent === 0 && h.failed > 0;
                    const fmt = (iso?: string | null) =>
                      iso
                        ? new Date(iso).toLocaleString("id-ID", {
                            day: "2-digit",
                            month: "short",
                            year: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })
                        : "—";
                    return (
                      <div
                        key={h.id}
                        className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                      >
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-semibold">{h.title}</p>
                            {h.promoCatalogName && (
                              <Badge
                                variant="secondary"
                                className="bg-emerald-500/15 text-emerald-500 text-[10px]"
                              >
                                Promo: {h.promoCatalogName}
                              </Badge>
                            )}
                            {st === "cancelled" ? (
                              <Badge
                                variant="secondary"
                                className="bg-rose-500/15 text-rose-500 text-[10px]"
                              >
                                Dibatalkan
                              </Badge>
                            ) : st === "stopped" ? (
                              <Badge
                                variant="secondary"
                                className="bg-amber-500/15 text-amber-500 text-[10px]"
                              >
                                Dihentikan
                              </Badge>
                            ) : allFailed ? (
                              <Badge variant="destructive" className="text-[10px]">
                                Gagal Kirim
                              </Badge>
                            ) : (
                              <Badge
                                variant="secondary"
                                className="bg-emerald-500/15 text-emerald-500 text-[10px]"
                              >
                                Selesai
                              </Badge>
                            )}
                          </div>
                          <p className="truncate text-muted-foreground">{h.messagePreview}</p>
                          <p className="text-[11px] text-muted-foreground">
                            {st === "cancelled" && h.scheduledAt
                              ? `Jadwal: ${fmt(h.scheduledAt)} • Dibatalkan: ${fmt(h.finishedAt)}`
                              : st === "stopped"
                                ? `Mulai: ${fmt(h.startedAt)} • Dihentikan: ${fmt(h.finishedAt)}`
                                : `Mulai: ${fmt(h.startedAt)} • Selesai: ${fmt(h.finishedAt)}`}{" "}
                            &bull; Mode balasan: {h.replyMode === "admin" ? "Ke Admin" : "Dijawab AI"}
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 tabular-nums">
                          {st === "cancelled" ? (
                            <Badge variant="outline" className="text-muted-foreground">
                              {h.total} Target Dibatalkan
                            </Badge>
                          ) : (
                            <>
                              <Badge
                                variant="secondary"
                                className={
                                  h.sent > 0
                                    ? "bg-emerald-500/15 text-emerald-500"
                                    : "bg-secondary text-muted-foreground"
                                }
                              >
                                {h.sent}/{h.total} Terkirim
                              </Badge>
                              {h.failed > 0 && <Badge variant="destructive">{h.failed} Gagal</Badge>}
                              {h.skipped > 0 && (
                                <Badge variant="outline" className="text-amber-500">
                                  {h.skipped} Dilewati
                                </Badge>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        );
      })()}
      {/* Sticky Mobile Action Dock on Compose Tab */}
      {subTab === "compose" && (
        <div
          data-testid="mobile-broadcast-dock"
          className="animate-sheet-up fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 flex items-center justify-between gap-2 rounded-2xl border border-primary/30 bg-card/95 p-2.5 shadow-2xl backdrop-blur-md sm:hidden"
        >
          <div className="min-w-0 flex-1 pl-1">
            <p className="truncate text-xs font-semibold tabular-nums">
              {selectedRecipients.length} target
              {selectedRecipients.length > 0 && (
                <span className="ml-1.5 font-normal text-emerald-500">
                  ~{formatFinishEstimateLabel(estimate.finishMinMs, estimate.finishMaxMs, nowMs)} WIB
                </span>
              )}
            </p>
            <p className="truncate text-[10px] text-muted-foreground">
              {scheduleMode === "scheduled" && scheduledStartMs
                ? `Jadwal ${formatFinishEstimateLabel(scheduledStartMs, scheduledStartMs, nowMs)}`
                : "Kirim langsung"}
              {selectedPromoProfile ? ` • ${selectedPromoProfile.name}` : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-9 gap-1 px-2.5 text-xs"
              onClick={() => setMobilePreviewOpen(true)}
            >
              <Smartphone className="h-3.5 w-3.5 text-emerald-500" />
              Preview
            </Button>
            <Button
              type="button"
              size="sm"
              className="h-9 gap-1.5 px-3 text-xs font-semibold active:scale-[0.98]"
              disabled={
                selectedRecipients.length === 0 ||
                (!effectiveMessageText && !effectiveImageAttachment) ||
                isBlockingNowStart ||
                isScheduleInvalid ||
                busy
              }
              onClick={() => void handleStartBroadcast()}
            >
              {busy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : scheduleMode === "scheduled" ? (
                <CalendarClock className="h-3.5 w-3.5" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              {scheduleMode === "scheduled" ? "Jadwalkan" : "Kirim"}
            </Button>
          </div>
        </div>
      )}

      {/* Mobile Native Bottom Sheet for WhatsApp Preview */}
      {mobilePreviewOpen && (
        <div
          className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
          onClick={() => setMobilePreviewOpen(false)}
        >
          <div
            className="animate-sheet-up max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl border border-border bg-card p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-muted-foreground/30" />
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Smartphone className="h-4 w-4 text-emerald-500" />
                <span className="text-sm font-semibold">Pratinjau Pesan WhatsApp</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" className="text-[10px]">
                  {previewBadgeLabel}
                </Badge>
                <button
                  type="button"
                  onClick={() => setMobilePreviewOpen(false)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                  aria-label="Tutup pratinjau"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="overflow-hidden rounded-xl bg-[#0b141a] p-3.5">
              <div className="ml-auto max-w-[92%] overflow-hidden rounded-xl rounded-tr-xs bg-[#005c4b] p-1.5 text-xs text-white shadow-sm">
                {effectiveImageAttachment && (
                  <button
                    type="button"
                    onClick={() =>
                      setPreviewZoomImage({
                        url: effectiveImageAttachment.mediaUrl,
                        title: effectiveImageAttachment.mediaName || "Pratinjau Gambar Broadcast",
                      })
                    }
                    className="mb-1.5 block w-full overflow-hidden rounded-lg"
                  >
                    <img
                      src={effectiveImageAttachment.mediaUrl}
                      alt={effectiveImageAttachment.mediaName}
                      className="h-auto max-h-72 w-full rounded-lg bg-black/20 object-contain"
                    />
                  </button>
                )}
                <div className="px-1.5 pb-0.5">
                  <p className="whitespace-pre-wrap break-words leading-relaxed">
                    {previewMessage ||
                      (effectiveImageAttachment
                        ? ""
                        : selectedPromoProfile
                          ? "Isi caption broadcast di tab Promo untuk melihat pratinjau..."
                          : "Ketik isi pesan broadcast untuk melihat pratinjau...")}
                  </p>
                  <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-white/70">
                    <span>
                      {new Date().toLocaleTimeString("id-ID", {
                        hour: "2-digit",
                        minute: "2-digit",
                        hour12: false,
                      })}
                    </span>
                    <CheckCheck className="h-3.5 w-3.5 text-sky-300" />
                  </div>
                </div>
              </div>
            </div>

            <div className="mt-3 space-y-1.5 rounded-xl border border-border bg-secondary/25 p-3 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Target dipilih</span>
                <span className="font-semibold">{selectedRecipients.length} kontak</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Estimasi durasi</span>
                <span className="font-medium">
                  {selectedRecipients.length === 0
                    ? "0 detik"
                    : formatDurationRangeId(estimate.durationMinSec, estimate.durationMaxSec)}
                </span>
              </div>
              <div className="flex justify-between border-t border-border/60 pt-1.5">
                <span className="font-medium">Perkiraan selesai</span>
                <span className="font-semibold text-emerald-500">
                  {selectedRecipients.length === 0
                    ? "—"
                    : `${formatFinishEstimateLabel(estimate.finishMinMs, estimate.finishMaxMs, nowMs)} WIB`}
                </span>
              </div>
            </div>

            <Button
              type="button"
              className="mt-3 h-10 w-full gap-2 text-xs font-semibold"
              disabled={
                selectedRecipients.length === 0 ||
                (!effectiveMessageText && !effectiveImageAttachment) ||
                isBlockingNowStart ||
                isScheduleInvalid ||
                busy
              }
              onClick={() => {
                setMobilePreviewOpen(false);
                void handleStartBroadcast();
              }}
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : scheduleMode === "scheduled" ? (
                <CalendarClock className="h-4 w-4" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {scheduleMode === "scheduled"
                ? `Tambah Jadwal Broadcast (${selectedRecipients.length} Kontak)`
                : `Mulai Broadcast ke ${selectedRecipients.length} Kontak`}
            </Button>
          </div>
        </div>
      )}

      <ImageZoomModal
        src={previewZoomImage?.url ?? null}
        title={previewZoomImage?.title}
        onClose={() => setPreviewZoomImage(null)}
      />
    </div>
  );
}
