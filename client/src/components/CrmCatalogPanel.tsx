import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  CalendarClock,
  Copy,
  Download,
  ImagePlus,
  Loader2,
  Plus,
  Save,
  Sparkles,
  Tag,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { ImageZoomModal } from "@/components/ui/image-zoom-modal";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { DateTime24Picker } from "@/components/ui/datetime-24-picker";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, getActiveAccountId } from "@/services/api";
import type {
  BroadcastPromoCatalogProfile,
  CatalogLabelMode,
  CrmCatalogRule,
  WaLabel,
} from "@/types";
import {
  describeLabelCondition,
  fromLocalDateTimeInputToIso,
  toLocalDateTimeInput,
} from "@/utils/catalogRules";
import {
  parseProductsMarkdown,
  serializeProductsMarkdown,
  type ProductItem,
  type ProductsData,
} from "@/utils/knowledgeParser";
import { downloadProductBackupJson, parseProductBackupFile } from "@/utils/productBackup";
import { getLabelColorHex } from "@/utils/labels";

interface CrmCatalogPanelProps {
  mode?: "crm" | "broadcast_promo";
  enabled: boolean;
  onChangeEnabled: (next: boolean) => void;
  minLayer?: number;
  onChangeMinLayer?: (next: number) => void;
  layerCount?: number;
  catalogMarkdown: string;
  onChangeCatalogMarkdown: (next: string) => void;
  waLabels?: WaLabel[];
  crmRules?: CrmCatalogRule[];
  onChangeCrmRules?: (next: CrmCatalogRule[]) => void;
  promoProfiles?: BroadcastPromoCatalogProfile[];
  onChangePromoProfiles?: (next: BroadcastPromoCatalogProfile[]) => void;
}

const LABEL_MODE_OPTIONS: Array<{ value: CatalogLabelMode; label: string }> = [
  { value: "all", label: "Semua Label Pelanggan" },
  { value: "no_label", label: "Khusus Tanpa Label" },
  { value: "has_any_label", label: "Hanya Label Tertentu" },
  { value: "exclude_labels", label: "Kecualikan Label Tertentu" },
];

export function CrmCatalogPanel({
  mode = "crm",
  enabled,
  onChangeEnabled,
  minLayer = 1,
  onChangeMinLayer,
  layerCount = 1,
  catalogMarkdown,
  onChangeCatalogMarkdown,
  waLabels = [],
  crmRules,
  onChangeCrmRules,
  promoProfiles,
  onChangePromoProfiles,
}: CrmCatalogPanelProps) {
  const isBroadcastPromo = mode === "broadcast_promo";
  const isMultiCrm = !isBroadcastPromo && Boolean(crmRules && onChangeCrmRules);
  const isMultiPromo = isBroadcastPromo && Boolean(promoProfiles && onChangePromoProfiles);
  const isMultiMode = isMultiCrm || isMultiPromo;

  const enabledKey = isBroadcastPromo
    ? "broadcast_promo_catalog_enabled"
    : "auto_crm_custom_catalog_enabled";
  const catalogKey = isBroadcastPromo
    ? "broadcast_promo_catalog"
    : "auto_crm_custom_catalog";
  const scopeTitle = isBroadcastPromo ? "Promo Broadcast" : "CRM";
  const backupSource = isBroadcastPromo ? "broadcast_promo_catalog" : "crm_catalog";
  const { toast } = useToast();
  const [rawMode, setRawMode] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{
    markdown: string;
    productCount: number;
    fileName: string;
  } | null>(null);
  const restoreInputRef = useRef<HTMLInputElement | null>(null);
  const promoMediaInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingProductId, setUploadingProductId] = useState<string | null>(null);
  const [uploadingPromoMedia, setUploadingPromoMedia] = useState(false);
  const [previewImage, setPreviewImage] = useState<{ url: string; title: string } | null>(null);

  const [selectedRuleId, setSelectedRuleId] = useState<string>(() =>
    isMultiCrm
      ? crmRules?.[0]?.id ?? ""
      : isMultiPromo
        ? promoProfiles?.[0]?.id ?? ""
        : ""
  );

  const activeCrmRule = useMemo(() => {
    if (!isMultiCrm || !crmRules || crmRules.length === 0) return null;
    return crmRules.find((r) => r.id === selectedRuleId) ?? crmRules[0];
  }, [isMultiCrm, crmRules, selectedRuleId]);

  const activePromoProfile = useMemo(() => {
    if (!isMultiPromo || !promoProfiles || promoProfiles.length === 0) return null;
    return promoProfiles.find((p) => p.id === selectedRuleId) ?? promoProfiles[0];
  }, [isMultiPromo, promoProfiles, selectedRuleId]);

  useEffect(() => {
    if (isMultiCrm && activeCrmRule && activeCrmRule.id !== selectedRuleId) {
      setSelectedRuleId(activeCrmRule.id);
    } else if (isMultiPromo && activePromoProfile && activePromoProfile.id !== selectedRuleId) {
      setSelectedRuleId(activePromoProfile.id);
    }
  }, [isMultiCrm, isMultiPromo, activeCrmRule, activePromoProfile, selectedRuleId]);

  const activeMarkdown = isMultiCrm
    ? activeCrmRule?.catalogMarkdown ?? ""
    : isMultiPromo
      ? activePromoProfile?.catalogMarkdown ?? ""
      : catalogMarkdown || "";

  const effectiveEnabled = isMultiCrm
    ? Boolean(crmRules?.some((r) => r.enabled))
    : isMultiPromo
      ? Boolean(promoProfiles?.some((p) => p.enabled))
      : enabled;

  const setActiveMarkdown = (nextMd: string) => {
    if (isMultiCrm && crmRules && onChangeCrmRules && activeCrmRule) {
      const nextRules = crmRules.map((r) =>
        r.id === activeCrmRule.id ? { ...r, catalogMarkdown: nextMd } : r
      );
      onChangeCrmRules(nextRules);
      if (nextRules[0]?.id === activeCrmRule.id) {
        onChangeCatalogMarkdown(nextMd);
      }
      return;
    }
    if (isMultiPromo && promoProfiles && onChangePromoProfiles && activePromoProfile) {
      const nextProfiles = promoProfiles.map((p) =>
        p.id === activePromoProfile.id ? { ...p, catalogMarkdown: nextMd } : p
      );
      onChangePromoProfiles(nextProfiles);
      if (nextProfiles[0]?.id === activePromoProfile.id) {
        onChangeCatalogMarkdown(nextMd);
      }
      return;
    }
    onChangeCatalogMarkdown(nextMd);
  };

  const buildSettingsPayload = (
    nextCrmRules?: CrmCatalogRule[],
    nextPromoProfiles?: BroadcastPromoCatalogProfile[],
    overrideLegacyMd?: string
  ): Record<string, string> => {
    if (isMultiCrm) {
      const rules = nextCrmRules ?? crmRules ?? [];
      const primary = rules.find((r) => r.enabled) ?? rules[0];
      const anyActive = rules.some((r) => r.enabled);
      return {
        auto_crm_custom_catalog_rules_json: JSON.stringify(rules),
        auto_crm_custom_catalog_enabled: String(anyActive),
        auto_crm_custom_catalog_min_layer: String(primary?.minLayer ?? 1),
        auto_crm_custom_catalog: primary?.catalogMarkdown ?? "",
      };
    }
    if (isMultiPromo) {
      const profiles = nextPromoProfiles ?? promoProfiles ?? [];
      const primary = profiles.find((p) => p.enabled) ?? profiles[0];
      const anyActive = profiles.some((p) => p.enabled);
      return {
        broadcast_promo_catalog_rules_json: JSON.stringify(profiles),
        broadcast_promo_catalog_enabled: String(anyActive),
        broadcast_promo_catalog: primary?.catalogMarkdown ?? "",
      };
    }
    const md = overrideLegacyMd !== undefined ? overrideLegacyMd : catalogMarkdown;
    return isBroadcastPromo
      ? { [enabledKey]: String(enabled), [catalogKey]: md }
      : {
          [enabledKey]: String(enabled),
          auto_crm_custom_catalog_min_layer: String(minLayer),
          [catalogKey]: md,
        };
  };

  const lastSerializedRef = useRef<string>(activeMarkdown);
  const [productsData, setProductsData] = useState<ProductsData>(() =>
    parseProductsMarkdown(activeMarkdown)
  );

  useEffect(() => {
    if (activeMarkdown !== lastSerializedRef.current) {
      lastSerializedRef.current = activeMarkdown;
      setProductsData(parseProductsMarkdown(activeMarkdown));
    }
  }, [activeMarkdown]);

  const updateVisual = (next: ProductsData) => {
    setProductsData(next);
    const nextMd = serializeProductsMarkdown(next);
    lastSerializedRef.current = nextMd;
    setActiveMarkdown(nextMd);
  };

  const patchActiveCrmRule = (patch: Partial<CrmCatalogRule>) => {
    if (!crmRules || !onChangeCrmRules || !activeCrmRule) return;
    const nextRules = crmRules.map((r) =>
      r.id === activeCrmRule.id ? { ...r, ...patch } : r
    );
    onChangeCrmRules(nextRules);
    onChangeEnabled(nextRules.some((r) => r.enabled));
    const primary = nextRules.find((r) => r.enabled) ?? nextRules[0];
    if (primary) {
      onChangeMinLayer?.(primary.minLayer);
      onChangeCatalogMarkdown(primary.catalogMarkdown);
    }
  };

  const patchActivePromoProfile = (
    patch: Partial<BroadcastPromoCatalogProfile>
  ): BroadcastPromoCatalogProfile[] | null => {
    if (!promoProfiles || !onChangePromoProfiles || !activePromoProfile) return null;
    const nextProfiles = promoProfiles.map((p) =>
      p.id === activePromoProfile.id ? { ...p, ...patch } : p
    );
    onChangePromoProfiles(nextProfiles);
    onChangeEnabled(nextProfiles.some((p) => p.enabled));
    const primary = nextProfiles.find((p) => p.enabled) ?? nextProfiles[0];
    if (primary) {
      onChangeCatalogMarkdown(primary.catalogMarkdown);
    }
    return nextProfiles;
  };

  const handleToggleRuleEnabled = async (ruleId: string, next: boolean) => {
    if (isMultiCrm && crmRules && onChangeCrmRules) {
      const prev = crmRules;
      const nextRules = crmRules.map((r) => (r.id === ruleId ? { ...r, enabled: next } : r));
      onChangeCrmRules(nextRules);
      onChangeEnabled(nextRules.some((r) => r.enabled));
      try {
        await api.updateSettings(buildSettingsPayload(nextRules));
        toast({
          type: "success",
          title: next ? "Aturan Katalog CRM diaktifkan" : "Aturan Katalog CRM dinonaktifkan",
        });
      } catch (err) {
        onChangeCrmRules(prev);
        onChangeEnabled(prev.some((r) => r.enabled));
        toast({
          type: "error",
          title: "Gagal mengubah status aturan CRM",
          description: err instanceof Error ? err.message : undefined,
        });
      }
      return;
    }

    if (isMultiPromo && promoProfiles && onChangePromoProfiles) {
      const prev = promoProfiles;
      const nextProfiles = promoProfiles.map((p) =>
        p.id === ruleId ? { ...p, enabled: next } : p
      );
      onChangePromoProfiles(nextProfiles);
      onChangeEnabled(nextProfiles.some((p) => p.enabled));
      try {
        await api.updateSettings(buildSettingsPayload(undefined, nextProfiles));
        toast({
          type: "success",
          title: next
            ? "Profil Promo Broadcast diaktifkan"
            : "Profil Promo Broadcast dinonaktifkan",
        });
      } catch (err) {
        onChangePromoProfiles(prev);
        onChangeEnabled(prev.some((p) => p.enabled));
        toast({
          type: "error",
          title: "Gagal mengubah status profil promo",
          description: err instanceof Error ? err.message : undefined,
        });
      }
    }
  };

  const handleAddRule = () => {
    if (isMultiCrm && crmRules && onChangeCrmRules) {
      const newRule: CrmCatalogRule = {
        id: `crm-cat-${Date.now()}`,
        name: `Katalog CRM #${crmRules.length + 1}`,
        enabled: true,
        minLayer: 1,
        maxLayer: null,
        labelMode: "all",
        labelIds: [],
        scheduleMode: "always",
        startAt: null,
        endAt: null,
        catalogMarkdown: "",
        aiGuideline: "",
        broadcastCaption: "",
        broadcastMediaUrl: null,
        broadcastMediaMime: null,
        broadcastMediaName: null,
      };
      const nextRules = [...crmRules, newRule];
      onChangeCrmRules(nextRules);
      onChangeEnabled(nextRules.some((r) => r.enabled));
      setSelectedRuleId(newRule.id);
      return;
    }
    if (isMultiPromo && promoProfiles && onChangePromoProfiles) {
      const newProfile: BroadcastPromoCatalogProfile = {
        id: `promo-cat-${Date.now()}`,
        name: `Promo Broadcast #${promoProfiles.length + 1}`,
        enabled: true,
        labelMode: "all",
        labelIds: [],
        crmFilter: "all",
        minCrmLayer: 0,
        validityMode: "duration_hours",
        defaultUntilAt: null,
        defaultDurationHours: 24,
        catalogMarkdown: "",
        aiGuideline: "",
        broadcastCaption: "",
        broadcastMediaUrl: null,
        broadcastMediaMime: null,
        broadcastMediaName: null,
      };
      const nextProfiles = [...promoProfiles, newProfile];
      onChangePromoProfiles(nextProfiles);
      onChangeEnabled(nextProfiles.some((p) => p.enabled));
      setSelectedRuleId(newProfile.id);
    }
  };

  const handleMoveRule = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (isMultiCrm && crmRules && onChangeCrmRules) {
      if (target < 0 || target >= crmRules.length) return;
      const copy = [...crmRules];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      onChangeCrmRules(copy);
      try {
        await api.updateSettings(buildSettingsPayload(copy));
      } catch {
        // user can save manually
      }
      return;
    }
    if (isMultiPromo && promoProfiles && onChangePromoProfiles) {
      if (target < 0 || target >= promoProfiles.length) return;
      const copy = [...promoProfiles];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      onChangePromoProfiles(copy);
      try {
        await api.updateSettings(buildSettingsPayload(undefined, copy));
      } catch {
        // user can save manually
      }
    }
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (isMultiCrm && crmRules && onChangeCrmRules) {
      if (crmRules.length <= 1) return;
      const nextRules = crmRules.filter((r) => r.id !== ruleId);
      onChangeCrmRules(nextRules);
      onChangeEnabled(nextRules.some((r) => r.enabled));
      if (selectedRuleId === ruleId) setSelectedRuleId(nextRules[0]?.id ?? "");
      try {
        await api.updateSettings(buildSettingsPayload(nextRules));
        toast({ type: "success", title: "Aturan Katalog CRM dihapus" });
      } catch (err) {
        toast({
          type: "error",
          title: "Gagal menghapus aturan CRM",
          description: err instanceof Error ? err.message : undefined,
        });
      }
      return;
    }
    if (isMultiPromo && promoProfiles && onChangePromoProfiles) {
      if (promoProfiles.length <= 1) return;
      const nextProfiles = promoProfiles.filter((p) => p.id !== ruleId);
      onChangePromoProfiles(nextProfiles);
      onChangeEnabled(nextProfiles.some((p) => p.enabled));
      if (selectedRuleId === ruleId) setSelectedRuleId(nextProfiles[0]?.id ?? "");
      try {
        await api.updateSettings(buildSettingsPayload(undefined, nextProfiles));
        toast({ type: "success", title: "Profil Promo Broadcast dihapus" });
      } catch (err) {
        toast({
          type: "error",
          title: "Gagal menghapus profil promo",
          description: err instanceof Error ? err.message : undefined,
        });
      }
    }
  };

  const toggleLabelSelection = (labelId: string) => {
    if (isMultiCrm && activeCrmRule) {
      const exists = activeCrmRule.labelIds.includes(labelId);
      patchActiveCrmRule({
        labelIds: exists
          ? activeCrmRule.labelIds.filter((id) => id !== labelId)
          : [...activeCrmRule.labelIds, labelId],
      });
    } else if (isMultiPromo && activePromoProfile) {
      const exists = activePromoProfile.labelIds.includes(labelId);
      patchActivePromoProfile({
        labelIds: exists
          ? activePromoProfile.labelIds.filter((id) => id !== labelId)
          : [...activePromoProfile.labelIds, labelId],
      });
    }
  };

  const handleToggleEnabled = async (next: boolean) => {
    const prev = enabled;
    onChangeEnabled(next);
    try {
      await api.updateSettings(
        isBroadcastPromo
          ? { [enabledKey]: String(next) }
          : {
              [enabledKey]: String(next),
              auto_crm_custom_catalog_min_layer: String(minLayer),
            }
      );
      toast({
        type: "success",
        title: next
          ? `Katalog Khusus ${scopeTitle} diaktifkan`
          : `Katalog Khusus ${scopeTitle} dinonaktifkan`,
        description: next
          ? isBroadcastPromo
            ? "Balasan AI untuk pelanggan yang menerima Broadcast memakai katalog promo ini (pengiriman/garansi tetap ikut Katalog Utama)."
            : minLayer > 1
              ? `Katalog khusus CRM aktif mulai Layer #${minLayer} (Layer #1–#${minLayer - 1} tetap pakai Katalog Utama).`
              : "AI CRM kini hanya memakai produk & harga dari katalog khusus CRM."
          : isBroadcastPromo
            ? "Balasan AI Broadcast kembali memakai Produk & Harga utama aplikasi."
            : "AI CRM kembali memakai Produk & Harga utama aplikasi.",
      });
    } catch (err) {
      onChangeEnabled(prev);
      toast({
        type: "error",
        title: `Gagal mengubah status katalog ${scopeTitle}`,
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleChangeMinLayer = async (nextVal: string) => {
    if (isBroadcastPromo) return;
    const next = Math.max(1, Math.floor(Number(nextVal) || 1));
    const prev = minLayer;
    onChangeMinLayer?.(next);
    try {
      await api.updateSettings({ auto_crm_custom_catalog_min_layer: String(next) });
      toast({
        type: "success",
        title:
          next > 1
            ? `Katalog Khusus CRM aktif mulai Layer #${next}`
            : "Katalog Khusus CRM aktif sejak Layer #1",
        description:
          next > 1
            ? `Layer #1–#${next - 1} tetap memakai Katalog Utama aplikasi.`
            : "Semua layer CRM memakai Katalog Khusus CRM (saat switch aktif).",
      });
    } catch (err) {
      onChangeMinLayer?.(prev);
      toast({
        type: "error",
        title: "Gagal mengubah layer aktivasi katalog CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleCopyFromMain = async () => {
    setCopying(true);
    try {
      const res = await api.getKnowledge();
      const mainProducts = res.rawFiles["products.md"] ?? "";
      setActiveMarkdown(mainProducts);
      toast({
        type: "success",
        title: "Disalin dari Katalog Utama",
        description: `Silakan sesuaikan harga/varian khusus ${scopeTitle} lalu klik tombol Simpan di paling bawah.`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyalin katalog utama",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCopying(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await api.updateSettings(buildSettingsPayload());
      toast({
        type: "success",
        title: `Katalog Khusus ${scopeTitle} disimpan`,
        description: effectiveEnabled
          ? `Perubahan katalog & aturan khusus ${scopeTitle} langsung aktif.`
          : "Katalog tersimpan sebagai draft (belum diaktifkan).",
      });
    } catch (err) {
      toast({
        type: "error",
        title: `Gagal menyimpan katalog ${scopeTitle}`,
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const addProduct = () => {
    const newItem: ProductItem = {
      id: `${isBroadcastPromo ? "promo" : "crm"}-prod-${Date.now()}`,
      name: isBroadcastPromo ? "Produk Promo Broadcast" : "Produk Khusus CRM",
      normalPrice: "Rp 0",
      promoPrice: "",
      stockStatus: "Tersedia",
      description: "",
      variants: [],
    };
    updateVisual({
      ...productsData,
      products: [...productsData.products, newItem],
    });
  };

  const updateProduct = (id: string, patch: Partial<ProductItem>) => {
    updateVisual({
      ...productsData,
      products: productsData.products.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  };

  const removeProduct = (id: string) => {
    updateVisual({
      ...productsData,
      products: productsData.products.filter((p) => p.id !== id),
    });
  };

  return (
    <div className="space-y-4">
      <Card className={effectiveEnabled ? "border-primary/40 bg-primary/5" : ""}>
        <CardContent className="space-y-4 pt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <BookOpen className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">
                  Katalog Produk &amp; Harga Khusus {scopeTitle}
                </h3>
                <Badge variant={effectiveEnabled ? "default" : "secondary"}>
                  {isMultiMode
                    ? isMultiCrm
                      ? `${crmRules!.filter((r) => r.enabled).length}/${crmRules!.length} Aturan Aktif`
                      : `${promoProfiles!.filter((p) => p.enabled).length}/${promoProfiles!.length} Profil Promo Aktif`
                    : enabled
                      ? !isBroadcastPromo && minLayer > 1
                        ? `AKTIF MULAI LAYER #${minLayer}`
                        : isBroadcastPromo
                          ? "AKTIF (Promo Broadcast)"
                          : "AKTIF (Override Aplikasi)"
                      : "OPSIONAL / NONAKTIF"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {isMultiCrm ? (
                  <>
                    Buat beberapa katalog berbeda berdasarkan <strong>layer CRM</strong>,{" "}
                    <strong>label pelanggan (mis. tanpa label)</strong>, dan{" "}
                    <strong>jadwal berlaku</strong>. Sistem mengecek urutan dari atas (#1 terlebih dahulu).
                  </>
                ) : isMultiPromo ? (
                  <>
                    Buat beberapa <strong>profil katalog promo Broadcast</strong> berisi{" "}
                    <strong>daftar produk, caption &amp; gambar broadcast, serta instruksi AI</strong>, lalu pilih
                    profil &amp; batas waktunya di halaman <strong>Buat Broadcast</strong>.
                  </>
                ) : isBroadcastPromo ? (
                  <>
                    Jika diaktifkan, AI membalas pelanggan yang merespons Broadcast menggunakan{" "}
                    <strong>produk &amp; harga promo</strong> di bawah ini (aturan pengiriman &amp;
                    garansi tetap ikut Katalog Utama). Nonaktifkan lagi setelah hari promo selesai.
                  </>
                ) : enabled && minLayer > 1 ? (
                  <>
                    Layer <strong>#1–#{minLayer - 1}</strong> tetap memakai{" "}
                    <strong>Katalog Utama</strong>; mulai <strong>Layer #{minLayer}</strong> dan
                    seterusnya AI CRM memakai katalog khusus di bawah ini.
                  </>
                ) : (
                  <>
                    Jika diaktifkan, AI CRM dan pesan layer AI CRM{" "}
                    <strong>tidak lagi memakai Produk &amp; Harga utama aplikasi</strong> (CS Lead),
                    melainkan hanya menggunakan katalog khusus di bawah ini.
                  </>
                )}
              </p>
            </div>
            {isMultiMode ? (
              <Button type="button" size="sm" variant="outline" onClick={handleAddRule}>
                <Plus className="h-3.5 w-3.5" />
                {isMultiCrm ? "Tambah Aturan Katalog" : "Tambah Profil Promo"}
              </Button>
            ) : (
              <div className="flex shrink-0 items-center gap-2.5">
                <span className="text-xs font-medium text-muted-foreground">
                  Aktifkan Katalog Khusus {scopeTitle}
                </span>
                <Switch
                  compactOnMobile
                  checked={enabled}
                  onCheckedChange={(v) => void handleToggleEnabled(v)}
                />
              </div>
            )}
          </div>

          {!isMultiMode && !isBroadcastPromo && (
            <div className="flex flex-col gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="space-y-0.5">
                <p className="text-xs font-medium text-foreground">
                  Mulai Aktif pada Layer CRM ke-
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Pelanggan sebelum layer ini tetap dilayani dengan Katalog Utama (produk &amp; harga CS Lead).
                </p>
              </div>
              <div className="w-full sm:w-56">
                <CustomSelect
                  value={String(minLayer)}
                  onChange={(val) => void handleChangeMinLayer(val)}
                  options={Array.from(
                    { length: Math.max(layerCount, minLayer, 1) },
                    (_, i) => i + 1
                  ).map((n) => ({
                    value: String(n),
                    label: n === 1 ? "Layer #1 (Langsung aktif)" : `Layer #${n}`,
                  }))}
                />
              </div>
            </div>
          )}

          {isMultiCrm && crmRules && activeCrmRule && (
            <div className="space-y-3 border-t border-border/60 pt-3">
              <div className="flex flex-wrap gap-2">
                {crmRules.map((rule, idx) => {
                  const selected = rule.id === activeCrmRule.id;
                  const rangeLabel =
                    rule.maxLayer && rule.maxLayer >= rule.minLayer
                      ? `L#${rule.minLayer}–#${rule.maxLayer}`
                      : `L#${rule.minLayer}+`;
                  return (
                    <div
                      key={rule.id}
                      onClick={() => setSelectedRuleId(rule.id)}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                        selected
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-card/80 text-muted-foreground hover:bg-accent/50"
                      }`}
                    >
                      <span className="font-mono text-[10px] opacity-70">#{idx + 1}</span>
                      <span className="font-semibold">{rule.name || `Aturan #${idx + 1}`}</span>
                      <Badge
                        variant={rule.enabled ? "default" : "secondary"}
                        className="h-4 px-1.5 text-[9px]"
                      >
                        {rule.enabled ? "ON" : "OFF"}
                      </Badge>
                      <span className="text-[10px] opacity-80">
                        {rangeLabel} • {describeLabelCondition(rule.labelMode, rule.labelIds)}
                        {rule.scheduleMode === "window" ? " • Terjadwal" : ""}
                      </span>
                      <div
                        className="ml-1 flex items-center gap-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={idx === 0}
                          title="Naikkan prioritas"
                          onClick={() => void handleMoveRule(idx, -1)}
                          className="rounded p-0.5 hover:bg-background disabled:opacity-30"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === crmRules.length - 1}
                          title="Turunkan prioritas"
                          onClick={() => void handleMoveRule(idx, 1)}
                          className="rounded p-0.5 hover:bg-background disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-3 rounded-xl border border-border bg-card/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-[200px] flex-1 space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Nama Aturan Katalog CRM
                    </label>
                    <Input
                      value={activeCrmRule.name}
                      onChange={(e) => patchActiveCrmRule({ name: e.target.value })}
                      placeholder="Mis. Promo Winback Tanpa Label"
                    />
                  </div>
                  <div className="flex items-center gap-3 pt-4">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-muted-foreground">Aktif</span>
                      <Switch
                        compactOnMobile
                        checked={activeCrmRule.enabled}
                        onCheckedChange={(v) => void handleToggleRuleEnabled(activeCrmRule.id, v)}
                      />
                    </div>
                    {crmRules.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                        onClick={() => void handleDeleteRule(activeCrmRule.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Hapus Aturan
                      </Button>
                    )}
                  </div>
                </div>

                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Mulai Layer CRM Minimal
                    </label>
                    <CustomSelect
                      value={String(activeCrmRule.minLayer)}
                      onChange={(val) => {
                        const minL = Math.max(1, Math.floor(Number(val) || 1));
                        patchActiveCrmRule({
                          minLayer: minL,
                          maxLayer:
                            activeCrmRule.maxLayer && activeCrmRule.maxLayer < minL
                              ? null
                              : activeCrmRule.maxLayer,
                        });
                      }}
                      options={Array.from(
                        { length: Math.max(layerCount, activeCrmRule.minLayer, 3) },
                        (_, i) => i + 1
                      ).map((n) => ({
                        value: String(n),
                        label: n === 1 ? "Layer #1 (Semua)" : `Minimal Layer #${n}`,
                      }))}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Batas Layer Maksimal
                    </label>
                    <CustomSelect
                      value={activeCrmRule.maxLayer ? String(activeCrmRule.maxLayer) : ""}
                      onChange={(val) =>
                        patchActiveCrmRule({
                          maxLayer: val ? Math.max(activeCrmRule.minLayer, Number(val)) : null,
                        })
                      }
                      options={[
                        { value: "", label: "Tanpa batas (seterusnya)" },
                        ...Array.from(
                          { length: Math.max(layerCount, activeCrmRule.minLayer, 3) },
                          (_, i) => i + 1
                        )
                          .filter((n) => n >= activeCrmRule.minLayer)
                          .map((n) => ({ value: String(n), label: `Sampai Layer #${n}` })),
                      ]}
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Filter Label Pelanggan
                    </label>
                    <CustomSelect
                      value={activeCrmRule.labelMode}
                      onChange={(val) =>
                        patchActiveCrmRule({
                          labelMode: val as CatalogLabelMode,
                          labelIds:
                            val === "all" || val === "no_label" ? [] : activeCrmRule.labelIds,
                        })
                      }
                      options={LABEL_MODE_OPTIONS}
                    />
                  </div>
                </div>

                {(activeCrmRule.labelMode === "has_any_label" ||
                  activeCrmRule.labelMode === "exclude_labels") && (
                  <div className="space-y-1.5 rounded-lg border border-border/70 bg-background/60 p-2.5">
                    <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                      <Tag className="h-3 w-3" />
                      {activeCrmRule.labelMode === "exclude_labels"
                        ? "Pilih Label yang Dikecualikan:"
                        : "Pilih Label Pelanggan yang Cocok:"}
                    </span>
                    {waLabels.length === 0 ? (
                      <p className="text-[11px] text-muted-foreground">
                        Belum ada label WA tersinkron pada akun ini.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {waLabels.map((lb) => {
                          const picked = activeCrmRule.labelIds.includes(String(lb.id));
                          return (
                            <button
                              key={lb.id}
                              type="button"
                              onClick={() => toggleLabelSelection(String(lb.id))}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                                picked
                                  ? "border-primary bg-primary/15 text-primary"
                                  : "border-border bg-secondary/40 text-muted-foreground hover:bg-secondary"
                              }`}
                            >
                              <span
                                className="h-2 w-2 rounded-full"
                                style={{ backgroundColor: getLabelColorHex(lb.color) }}
                              />
                              {lb.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-12">
                  <div className="space-y-1.5 sm:col-span-4">
                    <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                      <CalendarClock className="h-3.5 w-3.5" />
                      Jadwal Berlaku Katalog
                    </label>
                    <SegmentedControl
                      value={activeCrmRule.scheduleMode}
                      onChange={(v) =>
                        patchActiveCrmRule({
                          scheduleMode: v === "window" ? "window" : "always",
                        })
                      }
                      options={[
                        { value: "always", label: "Setiap Saat" },
                        { value: "window", label: "Jadwal Spesifik" },
                      ]}
                    />
                  </div>
                  {activeCrmRule.scheduleMode === "window" && (
                    <>
                      <div className="space-y-1 sm:col-span-4">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Mulai Berlaku (Opsional • 24J)
                        </label>
                        <DateTime24Picker
                          value={toLocalDateTimeInput(activeCrmRule.startAt)}
                          onChange={(val) =>
                            patchActiveCrmRule({
                              startAt: fromLocalDateTimeInputToIso(val),
                            })
                          }
                          clearable
                          placeholder="Opsional: pilih tgl & jam mulai..."
                          defaultHour={0}
                          defaultMinute={0}
                          ariaLabel="Mulai Berlaku Aturan CRM"
                        />
                      </div>
                      <div className="space-y-1 sm:col-span-4">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Berakhir Pada (Opsional • 24J)
                        </label>
                        <DateTime24Picker
                          value={toLocalDateTimeInput(activeCrmRule.endAt)}
                          onChange={(val) =>
                            patchActiveCrmRule({
                              endAt: fromLocalDateTimeInputToIso(val),
                            })
                          }
                          clearable
                          placeholder="Opsional: pilih tgl & jam berakhir..."
                          defaultHour={23}
                          defaultMinute={59}
                          ariaLabel="Berakhir Pada Aturan CRM"
                        />
                      </div>
                    </>
                  )}
                </div>

                <div className="space-y-1">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-primary" />
                    Instruksi AI Tambahan Khusus Aturan CRM Ini (Opsional)
                  </label>
                  <Textarea
                    rows={2}
                    value={activeCrmRule.aiGuideline ?? ""}
                    onChange={(e) => patchActiveCrmRule({ aiGuideline: e.target.value })}
                    placeholder="Contoh: Untuk segmen Layer #3+ tanpa label ini, tekankan paket hemat member lama dan garansi ganti baru..."
                    className="text-xs"
                  />
                </div>
              </div>
            </div>
          )}

          {isMultiPromo && promoProfiles && activePromoProfile && (
            <div className="space-y-3 border-t border-border/60 pt-3">
              <div className="flex flex-wrap gap-2">
                {promoProfiles.map((prof, idx) => {
                  const selected = prof.id === activePromoProfile.id;
                  const productCount = parseProductsMarkdown(prof.catalogMarkdown || "").products.length;
                  return (
                    <div
                      key={prof.id}
                      onClick={() => setSelectedRuleId(prof.id)}
                      className={`flex cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${
                        selected
                          ? "border-primary bg-primary/10 text-foreground"
                          : "border-border bg-card/80 text-muted-foreground hover:bg-accent/50"
                      }`}
                    >
                      <span className="font-mono text-[10px] opacity-70">#{idx + 1}</span>
                      <span className="font-semibold">{prof.name || `Promo #${idx + 1}`}</span>
                      <Badge
                        variant={prof.enabled ? "default" : "secondary"}
                        className="h-4 px-1.5 text-[9px]"
                      >
                        {prof.enabled ? "ON" : "OFF"}
                      </Badge>
                      <span className="text-[10px] opacity-80">
                        {productCount} produk
                        {prof.broadcastCaption?.trim() || prof.broadcastMediaUrl ? " • Caption" : ""}
                        {prof.aiGuideline?.trim() ? " • AI" : ""}
                      </span>
                      <div
                        className="ml-1 flex items-center gap-0.5"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={idx === 0}
                          title="Geser kiri"
                          onClick={() => void handleMoveRule(idx, -1)}
                          className="rounded p-0.5 hover:bg-background disabled:opacity-30"
                        >
                          <ArrowUp className="h-3 w-3" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === promoProfiles.length - 1}
                          title="Geser kanan"
                          onClick={() => void handleMoveRule(idx, 1)}
                          className="rounded p-0.5 hover:bg-background disabled:opacity-30"
                        >
                          <ArrowDown className="h-3 w-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-3 rounded-xl border border-border bg-card/70 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-[200px] flex-1 space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Nama Profil Promo Broadcast
                    </label>
                    <Input
                      value={activePromoProfile.name}
                      onChange={(e) => patchActivePromoProfile({ name: e.target.value })}
                      placeholder="Mis. Flash Sale Weekend 24 Jam"
                    />
                  </div>
                  <div className="flex items-center gap-3 pt-4">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-medium text-muted-foreground">Aktif</span>
                      <Switch
                        compactOnMobile
                        checked={activePromoProfile.enabled}
                        onCheckedChange={(v) =>
                          void handleToggleRuleEnabled(activePromoProfile.id, v)
                        }
                      />
                    </div>
                    {promoProfiles.length > 1 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                        onClick={() => void handleDeleteRule(activePromoProfile.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Hapus Profil
                      </Button>
                    )}
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                    <Sparkles className="h-3.5 w-3.5 text-emerald-500" />
                    Instruksi AI Tambahan Khusus Promo Ini (Opsional)
                  </label>
                  <Textarea
                    rows={2}
                    value={activePromoProfile.aiGuideline ?? ""}
                    onChange={(e) => patchActivePromoProfile({ aiGuideline: e.target.value })}
                    placeholder="Contoh: Tekankan promo hanya berlaku 24 jam setelah chat diterima, maksimal 2 paket per pelanggan, dan wajib sebut stok terbatas..."
                    className="text-xs"
                  />
                </div>

                {/* Broadcast Caption & Image attached to this Promo Profile */}
                <div className="space-y-2 rounded-lg border border-border/70 bg-background/60 p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="text-[11px] font-semibold text-foreground">
                      Pesan / Caption &amp; Gambar Broadcast Profil Ini
                    </label>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] text-muted-foreground tabular-nums">
                        {(activePromoProfile.broadcastCaption ?? "").length} karakter
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          patchActivePromoProfile({
                            broadcastCaption: `${activePromoProfile.broadcastCaption ?? ""}${
                              activePromoProfile.broadcastCaption ? " " : ""
                            }{nama}`,
                          })
                        }
                        className="rounded border border-border bg-secondary/50 px-1.5 py-0.5 text-[10px] font-medium hover:bg-accent"
                      >
                        + {"{nama}"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          patchActivePromoProfile({
                            broadcastCaption: `${activePromoProfile.broadcastCaption ?? ""}${
                              activePromoProfile.broadcastCaption ? " " : ""
                            }{cs}`,
                          })
                        }
                        className="rounded border border-border bg-secondary/50 px-1.5 py-0.5 text-[10px] font-medium hover:bg-accent"
                      >
                        + {"{cs}"}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          patchActivePromoProfile({
                            broadcastCaption: `${activePromoProfile.broadcastCaption ?? ""}${
                              activePromoProfile.broadcastCaption ? " " : ""
                            }{promo_sampai}`,
                          })
                        }
                        className="rounded border border-border bg-secondary/50 px-1.5 py-0.5 text-[10px] font-medium hover:bg-accent"
                      >
                        + {"{promo_sampai}"}
                      </button>
                    </div>
                  </div>
                  <Textarea
                    data-testid="promo-broadcast-caption"
                    rows={3}
                    value={activePromoProfile.broadcastCaption ?? ""}
                    onChange={(e) =>
                      patchActivePromoProfile({ broadcastCaption: e.target.value })
                    }
                    placeholder="Contoh: Halo Kak {nama} 😊 Khusus hari ini ada promo spesial s/d {promo_sampai}, yuk dicek paket hematnya!"
                    className="text-xs leading-relaxed"
                  />
                  <input
                    data-testid="promo-broadcast-media-input"
                    ref={promoMediaInputRef}
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setUploadingPromoMedia(true);
                      try {
                        const uploaded = await api.uploadBroadcastImage(file);
                        const nextProfiles = patchActivePromoProfile({
                          broadcastMediaUrl: uploaded.mediaUrl,
                          broadcastMediaMime: uploaded.mediaMime,
                          broadcastMediaName: uploaded.mediaName,
                        });
                        if (nextProfiles) {
                          try {
                            await api.updateSettings(buildSettingsPayload(undefined, nextProfiles));
                            toast({
                              type: "success",
                              title: "Gambar broadcast promo tersimpan ke profil",
                            });
                          } catch {
                            toast({
                              type: "success",
                              title: "Gambar broadcast promo diunggah",
                              description: "Klik tombol Simpan di paling bawah untuk menyimpan profil.",
                            });
                          }
                        }
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "Gagal mengunggah gambar promo",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      } finally {
                        setUploadingPromoMedia(false);
                      }
                    }}
                  />
                  {activePromoProfile.broadcastMediaUrl ? (
                    <div className="flex items-center justify-between gap-2.5 rounded-lg border border-border bg-card/80 p-2">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <button
                          type="button"
                          title="Klik untuk cek & perbesar gambar promo"
                          aria-label="Perbesar gambar broadcast promo"
                          onClick={() =>
                            activePromoProfile.broadcastMediaUrl &&
                            setPreviewImage({
                              url: activePromoProfile.broadcastMediaUrl,
                              title:
                                activePromoProfile.broadcastMediaName ||
                                `${activePromoProfile.name} — Gambar Broadcast`,
                            })
                          }
                          className="shrink-0 cursor-zoom-in rounded-md transition-transform hover:scale-105"
                        >
                          <img
                            src={activePromoProfile.broadcastMediaUrl}
                            alt={activePromoProfile.broadcastMediaName || "Gambar Promo"}
                            className="h-11 w-11 rounded-md border border-border object-cover"
                          />
                        </button>
                        <div className="min-w-0">
                          <p className="truncate text-xs font-medium">
                            {activePromoProfile.broadcastMediaName || "Gambar Broadcast Promo"}
                          </p>
                          <p className="text-[10px] text-muted-foreground">
                            Dipakai otomatis di Buat Broadcast saat profil promo ini dipilih.
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="h-7 px-2 text-[11px]"
                          disabled={uploadingPromoMedia}
                          onClick={() => promoMediaInputRef.current?.click()}
                        >
                          {uploadingPromoMedia ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <ImagePlus className="h-3 w-3" />
                          )}
                          Ganti
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive"
                          title="Hapus gambar broadcast promo"
                          onClick={async () => {
                            const nextProfiles = patchActivePromoProfile({
                              broadcastMediaUrl: null,
                              broadcastMediaMime: null,
                              broadcastMediaName: null,
                            });
                            if (nextProfiles) {
                              try {
                                await api.updateSettings(buildSettingsPayload(undefined, nextProfiles));
                              } catch {
                                // user can still click Simpan at the bottom
                              }
                            }
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-dashed border-border px-2.5 py-1.5">
                      <span className="text-[11px] text-muted-foreground">
                        Gambar / Poster Broadcast Promo (Opsional) — dikirim bersama caption di atas
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 text-[11px]"
                        disabled={uploadingPromoMedia}
                        onClick={() => promoMediaInputRef.current?.click()}
                      >
                        {uploadingPromoMedia ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                          <ImagePlus className="h-3 w-3" />
                        )}
                        Pilih Gambar Promo
                      </Button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={copying}
            onClick={() => void handleCopyFromMain()}
          >
            {copying ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            Salin dari Katalog Utama
          </Button>
          {!rawMode && (
            <Button type="button" variant="outline" size="sm" onClick={addProduct}>
              <Plus className="h-3.5 w-3.5" />
              Tambah Produk {scopeTitle}
            </Button>
          )}
          <input
            ref={restoreInputRef}
            type="file"
            accept=".json,.md,application/json,text/markdown,text/plain"
            className="hidden"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              try {
                const parsed = await parseProductBackupFile(file);
                setPendingRestore(parsed);
              } catch (err) {
                toast({
                  type: "error",
                  title: `File backup katalog ${scopeTitle} tidak valid`,
                  description: err instanceof Error ? err.message : undefined,
                });
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              const count = downloadProductBackupJson({
                accountId: getActiveAccountId(),
                source: backupSource,
                productsMarkdown: activeMarkdown,
              });
              toast({
                type: "success",
                title: `Backup katalog ${scopeTitle} diunduh`,
                description: `${count} produk diekspor ke file JSON.`,
              });
            }}
          >
            <Download className="h-3.5 w-3.5" />
            Backup
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => restoreInputRef.current?.click()}
          >
            <Upload className="h-3.5 w-3.5" />
            Restore
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <SegmentedControl
            value={rawMode ? "raw" : "visual"}
            onChange={(v) => setRawMode(v === "raw")}
            options={[
              { value: "visual", label: "Visual" },
              { value: "raw", label: "Markdown" },
            ]}
          />
        </div>
      </div>

      {rawMode ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Editor Markdown Katalog Khusus {scopeTitle}</CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              rows={16}
              value={activeMarkdown}
              onChange={(e) => setActiveMarkdown(e.target.value)}
              placeholder={`# Katalog Produk Khusus ${scopeTitle}...`}
              className="font-mono text-[13px] leading-snug sm:text-xs"
            />
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {productsData.products.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center justify-center gap-2 py-10 text-center">
                <BookOpen className="h-8 w-8 text-muted-foreground/40" />
                <p className="text-sm font-medium text-muted-foreground">
                  Katalog Khusus {scopeTitle} masih kosong
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                  Klik <strong>Salin dari Katalog Utama</strong> untuk menyalin daftar produk yang sudah ada lalu ubah harganya, atau klik <strong>Tambah Produk {scopeTitle}</strong> untuk membuat dari awal.
                </p>
              </CardContent>
            </Card>
          ) : (
            productsData.products.map((prod, idx) => (
              <Card key={prod.id}>
                <CardContent className="space-y-3 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-primary">
                      Produk {scopeTitle} #{idx + 1}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                      onClick={() => removeProduct(prod.id)}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      Hapus
                    </Button>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-4">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Nama Produk
                      </label>
                      <Input
                        value={prod.name}
                        onChange={(e) => updateProduct(prod.id, { name: e.target.value })}
                        placeholder="Nama produk..."
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Harga Normal {scopeTitle}
                      </label>
                      <Input
                        value={prod.normalPrice}
                        onChange={(e) => updateProduct(prod.id, { normalPrice: e.target.value })}
                        placeholder="Contoh: Rp 145.000"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Harga Promo {scopeTitle} (Opsional)
                      </label>
                      <Input
                        value={prod.promoPrice}
                        onChange={(e) => updateProduct(prod.id, { promoPrice: e.target.value })}
                        placeholder="Contoh: Rp 125.000"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Status Stok
                      </label>
                      <CustomSelect
                        value={prod.stockStatus}
                        onChange={(val) =>
                          updateProduct(prod.id, {
                            stockStatus: val as ProductItem["stockStatus"],
                          })
                        }
                        className="w-full"
                        options={[
                          { value: "Tersedia", label: "Tersedia (Ready)" },
                          { value: "Habis", label: "Habis / Kosong" },
                        ]}
                      />
                    </div>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Deskripsi / Info Produk {scopeTitle}
                    </label>
                    <Textarea
                      rows={2}
                      value={prod.description}
                      onChange={(e) => updateProduct(prod.id, { description: e.target.value })}
                      placeholder="Berat bersih, bonus repeat order, keunggulan..."
                      className="min-h-[72px] text-[13px] leading-snug sm:text-xs"
                    />
                  </div>

                  {/* Variants */}
                  <div className="space-y-2 rounded-xl border border-border/70 bg-secondary/15 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-semibold text-muted-foreground">
                        Varian / Paket ({prod.variants.length})
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2 text-[11px]"
                        onClick={() =>
                          updateProduct(prod.id, {
                            variants: [
                              ...prod.variants,
                              {
                                id: `var-${Date.now()}`,
                                name: "",
                                normalPrice: "",
                                promoPrice: "",
                                stockStatus: "Tersedia",
                              },
                            ],
                          })
                        }
                      >
                        <Plus className="h-3 w-3" /> Tambah Varian
                      </Button>
                    </div>
                    {prod.variants.map((v, vIdx) => (
                      <div key={v.id || vIdx} className="grid grid-cols-2 items-center gap-2 rounded-lg border border-border/50 bg-background/60 p-2 sm:grid-cols-12 sm:border-0 sm:bg-transparent sm:p-0">
                        <Input
                          className="col-span-2 h-8 text-xs sm:col-span-4"
                          value={v.name}
                          onChange={(e) => {
                            const nextVars = prod.variants.map((item, i) =>
                              i === vIdx ? { ...item, name: e.target.value } : item
                            );
                            updateProduct(prod.id, { variants: nextVars });
                          }}
                          placeholder="Nama varian / ukuran"
                        />
                        <Input
                          className="h-8 text-xs sm:col-span-3"
                          value={v.normalPrice}
                          onChange={(e) => {
                            const nextVars = prod.variants.map((item, i) =>
                              i === vIdx ? { ...item, normalPrice: e.target.value } : item
                            );
                            updateProduct(prod.id, { variants: nextVars });
                          }}
                          placeholder="Harga normal"
                        />
                        <Input
                          className="h-8 text-xs sm:col-span-2"
                          value={v.promoPrice}
                          onChange={(e) => {
                            const nextVars = prod.variants.map((item, i) =>
                              i === vIdx ? { ...item, promoPrice: e.target.value } : item
                            );
                            updateProduct(prod.id, { variants: nextVars });
                          }}
                          placeholder="Harga promo"
                        />
                        <div className="col-span-1 sm:col-span-2">
                          <CustomSelect
                            value={v.stockStatus}
                            onChange={(val) => {
                              const nextVars = prod.variants.map((item, i) =>
                                i === vIdx
                                  ? { ...item, stockStatus: val as ProductItem["stockStatus"] }
                                  : item
                              );
                              updateProduct(prod.id, { variants: nextVars });
                            }}
                            className="w-full"
                            options={[
                              { value: "Tersedia", label: "Tersedia" },
                              { value: "Habis", label: "Habis" },
                            ]}
                          />
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="col-span-1 h-8 justify-self-end px-2 text-destructive sm:col-span-1 sm:justify-self-auto"
                          onClick={() => {
                            updateProduct(prod.id, {
                              variants: prod.variants.filter((_, i) => i !== vIdx),
                            });
                          }}
                        >
                          <X className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>

                  {/* Product & Catalog Images */}
                  <div className="flex flex-wrap items-center gap-4">
                    <div className="flex items-center gap-2">
                      {prod.imageUrl ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            title="Klik untuk cek & perbesar gambar katalog"
                            aria-label={`Perbesar gambar ${prod.name || "katalog"}`}
                            onClick={() =>
                              prod.imageUrl &&
                              setPreviewImage({
                                url: prod.imageUrl,
                                title: `${prod.name || "Produk"} — Gambar Katalog`,
                              })
                            }
                            className="shrink-0 cursor-zoom-in rounded-lg transition-transform hover:scale-105"
                          >
                            <img
                              src={prod.imageUrl}
                              alt={`${prod.name} (Katalog)`}
                              className="h-12 w-12 rounded-lg border object-cover"
                            />
                          </button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="h-7 px-2 text-xs text-destructive"
                            onClick={() => updateProduct(prod.id, { imageUrl: undefined })}
                          >
                            <X className="h-3.5 w-3.5" /> Hapus Katalog
                          </Button>
                        </div>
                      ) : (
                        <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-input bg-background px-3 text-xs font-medium text-muted-foreground hover:bg-secondary/40 hover:text-foreground">
                          {uploadingProductId === `${prod.id}:imageUrl` ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ImagePlus className="h-3.5 w-3.5" />
                          )}
                          Unggah Gambar Katalog
                          <input
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = "";
                              if (!file) return;
                              setUploadingProductId(`${prod.id}:imageUrl`);
                              try {
                                const res = await api.uploadKnowledgeImage(file);
                                updateProduct(prod.id, { imageUrl: res.imageUrl });
                                toast({ type: "success", title: "Gambar katalog diunggah" });
                              } catch (err) {
                                toast({
                                  type: "error",
                                  title: "Gagal unggah gambar katalog",
                                  description: err instanceof Error ? err.message : undefined,
                                });
                              } finally {
                                setUploadingProductId(null);
                              }
                            }}
                          />
                        </label>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {(prod.realImageUrls && prod.realImageUrls.length > 0
                        ? prod.realImageUrls
                        : prod.realImageUrl
                          ? [prod.realImageUrl]
                          : []
                      ).map((url, idx) => (
                        <div key={`${prod.id}-crm-real-${idx}`} className="relative h-12 w-12">
                          <button
                            type="button"
                            title="Klik untuk cek & perbesar foto produk"
                            aria-label={`Perbesar foto ${prod.name || "produk"} ${idx + 1}`}
                            onClick={() =>
                              setPreviewImage({
                                url,
                                title: `${prod.name || "Produk"} — Foto Asli #${idx + 1}`,
                              })
                            }
                            className="block h-full w-full cursor-zoom-in rounded-lg transition-transform hover:scale-105"
                          >
                            <img
                              src={url}
                              alt={`${prod.name} (Foto ${idx + 1})`}
                              className="h-12 w-12 rounded-lg border object-cover"
                            />
                          </button>
                          <button
                            type="button"
                            title="Hapus foto ini"
                            onClick={() => {
                              const cur =
                                prod.realImageUrls ??
                                (prod.realImageUrl ? [prod.realImageUrl] : []);
                              const next = cur.filter((u) => u !== url);
                              updateProduct(prod.id, {
                                realImageUrls: next,
                                realImageUrl: next[0],
                              });
                            }}
                            className="absolute -right-1 -top-1 rounded-full bg-black/75 p-0.5 text-white hover:bg-black"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                      <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-input bg-background px-3 text-xs font-medium text-muted-foreground hover:bg-secondary/40 hover:text-foreground">
                        {uploadingProductId === `${prod.id}:realImageUrl` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <ImagePlus className="h-3.5 w-3.5" />
                        )}
                        Tambah Foto Produk Asli
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          className="hidden"
                          onChange={async (e) => {
                            const files = Array.from(e.target.files ?? []);
                            e.target.value = "";
                            if (files.length === 0) return;
                            setUploadingProductId(`${prod.id}:realImageUrl`);
                            try {
                              const uploaded: string[] = [];
                              for (const file of files) {
                                const res = await api.uploadKnowledgeImage(file);
                                if (res.imageUrl) uploaded.push(res.imageUrl);
                              }
                              const cur =
                                prod.realImageUrls ??
                                (prod.realImageUrl ? [prod.realImageUrl] : []);
                              const next = [...cur];
                              for (const u of uploaded) {
                                if (!next.includes(u)) next.push(u);
                              }
                              updateProduct(prod.id, {
                                realImageUrls: next,
                                realImageUrl: next[0],
                              });
                              toast({
                                type: "success",
                                title: `${uploaded.length} foto produk asli diunggah`,
                              });
                            } catch (err) {
                              toast({
                                type: "error",
                                title: "Gagal unggah foto produk",
                                description: err instanceof Error ? err.message : undefined,
                              });
                            } finally {
                              setUploadingProductId(null);
                            }
                          }}
                        />
                      </label>
                    </div>
                  </div>
                </CardContent>
              </Card>
            ))
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-muted/20 px-4 py-3">
        <p className="text-xs text-muted-foreground">
          {isMultiPromo
            ? "Menyimpan seluruh Profil Promo, Caption/Gambar Broadcast, Instruksi AI, & daftar produk."
            : isMultiCrm
              ? "Menyimpan seluruh Aturan Katalog CRM, Instruksi AI, & daftar produk."
              : "Menyimpan status & daftar produk katalog khusus."}
        </p>
        <Button type="button" disabled={saving} onClick={() => void handleSave()}>
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          {isMultiPromo
            ? "Simpan Profil & Katalog Promo"
            : isMultiCrm
              ? "Simpan Aturan & Katalog CRM"
              : `Simpan Katalog ${scopeTitle}`}
        </Button>
      </div>

      <ImageZoomModal
        src={previewImage?.url ?? null}
        title={previewImage?.title}
        onClose={() => setPreviewImage(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingRestore)}
        title={`Restore Katalog Khusus ${scopeTitle}?`}
        description={`Pulihkan ${pendingRestore?.productCount ?? 0} produk dari "${pendingRestore?.fileName ?? ""}"? Katalog Khusus ${scopeTitle} saat ini akan diganti dan langsung disimpan.`}
        confirmLabel="Ya, Restore Katalog"
        variant="default"
        loading={restoring}
        onCancel={() => setPendingRestore(null)}
        onConfirm={async () => {
          if (!pendingRestore) return;
          setRestoring(true);
          try {
            let nextCrm = crmRules;
            let nextPromo = promoProfiles;
            if (isMultiCrm && crmRules && onChangeCrmRules && activeCrmRule) {
              nextCrm = crmRules.map((r) =>
                r.id === activeCrmRule.id
                  ? { ...r, catalogMarkdown: pendingRestore.markdown }
                  : r
              );
              onChangeCrmRules(nextCrm);
            } else if (
              isMultiPromo &&
              promoProfiles &&
              onChangePromoProfiles &&
              activePromoProfile
            ) {
              nextPromo = promoProfiles.map((p) =>
                p.id === activePromoProfile.id
                  ? { ...p, catalogMarkdown: pendingRestore.markdown }
                  : p
              );
              onChangePromoProfiles(nextPromo);
            } else {
              onChangeCatalogMarkdown(pendingRestore.markdown);
            }
            await api.updateSettings(
              buildSettingsPayload(nextCrm, nextPromo, pendingRestore.markdown)
            );
            setPendingRestore(null);
            toast({
              type: "success",
              title: `Katalog Khusus ${scopeTitle} di-restore`,
              description: `${pendingRestore.productCount} produk berhasil dipulihkan & disimpan.`,
            });
          } catch (err) {
            toast({
              type: "error",
              title: `Gagal me-restore katalog ${scopeTitle}`,
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setRestoring(false);
          }
        }}
      />
    </div>
  );
}
