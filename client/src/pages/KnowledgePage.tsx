import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Code2,
  Download,
  ImagePlus,
  LayoutList,
  Loader2,
  Plus,
  Save,
  Send,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { KnowledgeSimulatorPanel } from "@/components/knowledge/KnowledgeSimulatorPanel";
import { CustomSelect } from "@/components/ui/custom-select";
import { ImageZoomModal } from "@/components/ui/image-zoom-modal";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import {
  parseAdsMappingJson,
  parseFaqMarkdown,
  parseProductsMarkdown,
  parseRulesMarkdown,
  serializeAdsMappingJson,
  serializeFaqMarkdown,
  serializeProductsMarkdown,
  serializeRulesMarkdown,
  type AdCampaignItem,
  type FaqItem,
  type ProductsData,
  type RulesData,
} from "@/utils/knowledgeParser";
import { downloadProductBackupJson, parseProductBackupFile } from "@/utils/productBackup";

type KnowledgeFileTab = "products.md" | "system-rules.md" | "faq.md" | "ads-mapping.json" | "style-bank.md";
type KnowledgeTab = KnowledgeFileTab | "instructions";

const TAB_LABELS: Array<{ id: KnowledgeTab; label: string }> = [
  { id: "products.md", label: "Produk & Harga" },
  { id: "system-rules.md", label: "Aturan CS" },
  { id: "instructions", label: "Instruksi AI" },
  { id: "style-bank.md", label: "Bank Kalimat" },
  { id: "faq.md", label: "Tanya Jawab (FAQ)" },
  { id: "ads-mapping.json", label: "Pemetaan Iklan FB" },
];

function getFileNameForTab(tab: KnowledgeTab): KnowledgeFileTab {
  return tab === "instructions" ? "system-rules.md" : tab;
}

function splitGuidelinesToList(raw: string): string[] {
  const normalized = raw.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const blocks = normalized
    .split(/\n\s*\n+/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length > 1) return blocks;
  return normalized
    .split("\n")
    .map((b) => b.trim())
    .filter(Boolean);
}

function joinGuidelinesFromList(items: string[]): string {
  return items.map((s) => s.trim()).filter(Boolean).join("\n\n");
}

function detectGuidelineCategory(text: string): { label: string; className: string } {
  const lower = text.toLowerCase();
  if (/format(?:\s+data)?\s+order|nama pemesan|jumlah cup|no\.?\s*wa|closing/.test(lower)) {
    return {
      label: "Form Order",
      className: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    };
  }
  if (/gambar\s*produk|katalog|send_product_image|bubble/.test(lower)) {
    return {
      label: "Katalog",
      className: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
    };
  }
  if (/sapaan|bahasa|ramah|singkat|to the point|lembut|nama sendiri|\bsaya\b/.test(lower)) {
    return {
      label: "Gaya Bahasa",
      className: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    };
  }
  if (/share\s*lok|lokasi|maps|ongkir|pengiriman|kurir|jabodetabek|same[- ]?day|jangkauan/.test(lower)) {
    return {
      label: "Lokasi & Kirim",
      className: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    };
  }
  if (/jangan|dilarang|tidak boleh|hindari/.test(lower)) {
    return {
      label: "Larangan",
      className: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
    };
  }
  return {
    label: "Umum",
    className: "bg-muted text-muted-foreground",
  };
}

const QUICK_GUIDELINE_TEMPLATES: Array<{ label: string; text: string }> = [
  {
    label: "+ Balas Singkat & To The Point",
    text: "Buat balasan singkat dan to the point — tidak perlu menambahkan informasi yang tidak ditanyakan customer.",
  },
  {
    label: '+ Gunakan Nama CS (Bukan "Saya")',
    text: 'Jangan gunakan kata "saya", gunakan nama CS sendiri (contoh: "sudah Anin kirim ya Kak") agar lebih ramah.',
  },
  {
    label: "+ Wajib Minta Sharelok",
    text: "Share Lokasi wajib diminta ke customer jika belum dikirim, kecuali customer bilang tidak bisa atau tidak tahu caranya.",
  },
  {
    label: "+ Jaga Format Data Order",
    text: "Kirim Format Data Order sesuai template apa adanya, jangan diubah menjadi paragraf biasa.",
  },
];

export function KnowledgePage() {
  const { toast } = useToast();
  const [rawFiles, setRawFiles] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<KnowledgeTab>("products.md");
  const activeTabRef = useRef<KnowledgeTab>("products.md");
  const [knowledgeLoaded, setKnowledgeLoaded] = useState(false);
  activeTabRef.current = activeTab;
  const [rawMode, setRawMode] = useState(false);
  const [rawDraft, setRawDraft] = useState("");

  // Visual states
  const [productsData, setProductsData] = useState<ProductsData>({
    products: [],
    shippingArea: "",
    paymentMethods: "",
    operatingHours: "",
  });
  const [rulesData, setRulesData] = useState<RulesData>({
    storeName: "Toko Anda",
    csName: "Asisten CS",
    tone: "ramah-santai",
    greeting: "Kak",
    strictNoHallucination: true,
    strictEscalateComplaint: true,
    extraGuidelines: "",
    orderFormat: "",
  });
  const [faqItems, setFaqItems] = useState<FaqItem[]>([]);
  const [adsItems, setAdsItems] = useState<AdCampaignItem[]>([]);
  const [autoUseCustomerPhone, setAutoUseCustomerPhone] = useState(true);
  const [aiGreetWithWaName, setAiGreetWithWaName] = useState(false);
  const [aiNameCallMode, setAiNameCallMode] = useState<"full" | "first">("full");
  const [autoHandoverOnOrder, setAutoHandoverOnOrder] = useState(true);
  const [autoEscalateUnknown, setAutoEscalateUnknown] = useState(true);
  const [autoEscalateNonText, setAutoEscalateNonText] = useState(true);
  const [autoEscalateLocation, setAutoEscalateLocation] = useState(false);
  const [autoEscalateSilent, setAutoEscalateSilent] = useState(true);
  const [aiSplitLongReply, setAiSplitLongReply] = useState(true);
  const [catalogCaptionTemplate, setCatalogCaptionTemplate] = useState("");
  const [firstChatTemplateEnabled, setFirstChatTemplateEnabled] = useState(false);
  const [firstChatFollowUpText, setFirstChatFollowUpText] = useState(
    "Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya."
  );
  const catalogCaptionRef = useRef(catalogCaptionTemplate);
  catalogCaptionRef.current = catalogCaptionTemplate;
  const savedCatalogCaptionRef = useRef("");
  const firstChatFollowUpRef = useRef(firstChatFollowUpText);
  firstChatFollowUpRef.current = firstChatFollowUpText;
  const savedFirstChatFollowUpRef = useRef(
    "Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya."
  );
  const [instructionsFreeTextMode, setInstructionsFreeTextMode] = useState(false);
  const [guidelineCards, setGuidelineCards] = useState<string[]>([]);
  const [pendingDeleteRuleIdx, setPendingDeleteRuleIdx] = useState<number | null>(null);

  const [saving, setSaving] = useState(false);
  const [restoringProducts, setRestoringProducts] = useState(false);
  const [pendingProductRestore, setPendingProductRestore] = useState<{
    markdown: string;
    productCount: number;
    fileName: string;
  } | null>(null);
  const productRestoreInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingProductId, setUploadingProductId] = useState<string | null>(null);
  const [previewImage, setPreviewImage] = useState<{ url: string; title: string } | null>(null);
  const refreshTriggerRef = useRef<(() => void) | null>(null);

  useBackHandler(pendingDeleteRuleIdx !== null, () => setPendingDeleteRuleIdx(null));
  useAppRefresh("knowledge", () => refreshTriggerRef.current?.());


  const syncVisualFromRaw = (tab: KnowledgeTab, content: string) => {
    const file = getFileNameForTab(tab);
    if (file === "products.md") setProductsData(parseProductsMarkdown(content));
    if (file === "system-rules.md") {
      const parsed = parseRulesMarkdown(content);
      setRulesData(parsed);
      setGuidelineCards(splitGuidelinesToList(parsed.extraGuidelines));
    }
    if (file === "faq.md") setFaqItems(parseFaqMarkdown(content));
    if (file === "ads-mapping.json") setAdsItems(parseAdsMappingJson(content));
  };

  const getCurrentSerializedContent = (): string => {
    if (rawMode) return rawDraft;
    const file = getFileNameForTab(activeTab);
    if (file === "products.md") return serializeProductsMarkdown(productsData);
    if (file === "system-rules.md") return serializeRulesMarkdown(rulesData);
    if (file === "faq.md") return serializeFaqMarkdown(faqItems);
    if (file === "style-bank.md") return rawDraft;
    return serializeAdsMappingJson(adsItems);
  };

  useEffect(() => {
    let initialSettingsSynced = false;
    const applySettings = (settings: Record<string, string>, forceOverwrite = false) => {
      setAutoUseCustomerPhone(settings.auto_use_customer_phone !== "false");
      setAiGreetWithWaName(settings.ai_greet_with_wa_name === "true");
      setAiNameCallMode(settings.ai_name_call_mode === "first" ? "first" : "full");
      setAutoHandoverOnOrder(settings.auto_handover_on_order !== "false");
      setAutoEscalateUnknown(settings.auto_escalate_unknown !== "false");
      setAutoEscalateNonText(settings.auto_escalate_non_text !== "false");
      setAutoEscalateLocation(settings.auto_escalate_location === "true");
      setAutoEscalateSilent(settings.auto_escalate_silent !== "false");
      setAiSplitLongReply(settings.ai_split_long_reply !== "false");
      setFirstChatTemplateEnabled(settings.first_chat_template_enabled === "true");

      const nextCatalogCaption = settings.catalog_caption_template ?? "";
      if (forceOverwrite || catalogCaptionRef.current === savedCatalogCaptionRef.current) {
        setCatalogCaptionTemplate(nextCatalogCaption);
        savedCatalogCaptionRef.current = nextCatalogCaption;
      }

      const nextFollowUp =
        settings.first_chat_followup_text ??
        "Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya.";
      if (forceOverwrite || firstChatFollowUpRef.current === savedFirstChatFollowUpRef.current) {
        setFirstChatFollowUpText(nextFollowUp);
        savedFirstChatFollowUpRef.current = nextFollowUp;
      }
    };

    const loadAll = () => {
      void api
        .getKnowledge()
        .then((res) => {
          setRawFiles(res.rawFiles);
          const currentTab = activeTabRef.current;
          const currentFile = getFileNameForTab(currentTab);
          const currentContent = res.rawFiles[currentFile] ?? "";
          setRawDraft(currentContent);
          syncVisualFromRaw(currentTab, currentContent);
          setKnowledgeLoaded(true);
        })
        .catch((err) => {
          setKnowledgeLoaded(true);
          toast({
            type: "error",
            title: "Gagal memuat data knowledge/katalog",
            description: err instanceof Error ? err.message : undefined,
          });
        });
      void api
        .getSettings()
        .then((res) => {
          applySettings(res.settings, !initialSettingsSynced);
          initialSettingsSynced = true;
        })
        .catch(() => {});
    };

    refreshTriggerRef.current = loadAll;
    loadAll();

    const socket = getSocket();
    const onKnowledgeUpdated = (payload: {
      accountId?: number;
      filename?: KnowledgeFileTab;
      rawFiles: Record<string, string>;
    }) => {
      if (payload.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      setRawFiles(payload.rawFiles);
      const currentTab = activeTabRef.current;
      const currentFile = getFileNameForTab(currentTab);
      if (!payload.filename || payload.filename === currentFile) {
        const updatedContent = payload.rawFiles[currentFile] ?? "";
        setRawDraft(updatedContent);
        syncVisualFromRaw(currentTab, updatedContent);
      }
    };
    const onSettingsUpdated = ({
      accountId,
      settings,
    }: {
      accountId?: number;
      settings: Record<string, string>;
    }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      applySettings(settings);
    };

    socket.on("knowledge:updated", onKnowledgeUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("connect", loadAll);

    return () => {
      socket.off("knowledge:updated", onKnowledgeUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("connect", loadAll);
    };
  }, []);

  const handleUploadProductImage = async (
    productId: string,
    files: File | File[],
    field: "imageUrl" | "realImageUrl" = "imageUrl"
  ) => {
    const fileList = Array.isArray(files) ? files : [files];
    if (fileList.length === 0) return;
    const uploadKey = `${productId}:${field}`;
    setUploadingProductId(uploadKey);
    try {
      const uploadedUrls: string[] = [];
      for (const file of fileList) {
        const res = await api.uploadKnowledgeImage(file);
        if (res.imageUrl) uploadedUrls.push(res.imageUrl);
      }
      setProductsData((prev) => ({
        ...prev,
        products: prev.products.map((item) => {
          if (item.id !== productId) return item;
          if (field === "realImageUrl") {
            const existing = item.realImageUrls ?? (item.realImageUrl ? [item.realImageUrl] : []);
            const merged = [...existing];
            for (const url of uploadedUrls) {
              if (!merged.includes(url)) merged.push(url);
            }
            return { ...item, realImageUrls: merged, realImageUrl: merged[0] ?? "" };
          }
          return { ...item, imageUrl: uploadedUrls[0] ?? item.imageUrl };
        }),
      }));
      toast({
        type: "success",
        title:
          field === "realImageUrl"
            ? `${uploadedUrls.length} foto produk asli diunggah`
            : "Gambar katalog diunggah",
        description: "Jangan lupa klik Simpan & Aktifkan untuk menyimpan perubahan.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal unggah gambar",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUploadingProductId(null);
    }
  };

  const handleSelectTab = (tab: KnowledgeTab) => {
    setActiveTab(tab);
    const file = getFileNameForTab(tab);
    const content = rawFiles[file] ?? "";
    setRawDraft(content);
    syncVisualFromRaw(tab, content);
  };

  const handleToggleRawMode = () => {
    if (!rawMode) {
      setRawDraft(getCurrentSerializedContent());
      setRawMode(true);
    } else {
      syncVisualFromRaw(activeTab, rawDraft);
      setRawMode(false);
    }
  };

  const handleSave = async () => {
    if (!knowledgeLoaded || saving) return;
    setSaving(true);
    const contentToSave = getCurrentSerializedContent();
    const file = getFileNameForTab(activeTab);
    try {
      const res = await api.updateKnowledge(file, contentToSave);
      if (file === "products.md") {
        savedCatalogCaptionRef.current = catalogCaptionTemplate;
        savedFirstChatFollowUpRef.current = firstChatFollowUpText;
        await api.updateSettings({
          catalog_caption_template: catalogCaptionTemplate,
          first_chat_template_enabled: String(firstChatTemplateEnabled),
          first_chat_followup_text: firstChatFollowUpText,
        });
      }
      setRawFiles(res.rawFiles);
      setRawDraft(contentToSave);
      toast({
        type: "success",
        title: "Knowledge tersimpan & aktif",
        description: `File ${file} berhasil diperbarui (hot-reload).`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan knowledge",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };


  return (
    <div className="w-full space-y-4 sm:space-y-5">
      <div className="hidden sm:flex sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <SegmentedControl
          value={activeTab}
          onChange={handleSelectTab}
          options={TAB_LABELS.map((t) => ({ value: t.id, label: t.label }))}
        />
      </div>

      {/* Mobile Native 2x3 Symmetrical Tab Grid */}
      <div className="grid grid-cols-3 gap-1 rounded-xl border border-border bg-muted/60 p-1 sm:hidden">
        {(
          [
            { id: "products.md", label: "Produk" },
            { id: "system-rules.md", label: "Aturan CS" },
            { id: "instructions", label: "Instruksi AI" },
            { id: "style-bank.md", label: "Bank Teks" },
            { id: "faq.md", label: "FAQ" },
            { id: "ads-mapping.json", label: "Iklan FB" },
          ] as const
        ).map((t) => {
          const active = activeTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleSelectTab(t.id)}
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

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left: Visual / Raw Editor */}
        <Card className="lg:col-span-8">
          <CardHeader className="flex flex-col gap-3 border-b border-border p-4 pb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm sm:text-base">
                {TAB_LABELS.find((t) => t.id === activeTab)?.label}
              </CardTitle>
              <Badge variant="outline" className="font-mono text-[11px]">
                {getFileNameForTab(activeTab)}
              </Badge>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeTab === "products.md" && (
                <>
                  <input
                    ref={productRestoreInputRef}
                    type="file"
                    accept=".json,.md,application/json,text/markdown,text/plain"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      try {
                        const parsed = await parseProductBackupFile(file);
                        setPendingProductRestore(parsed);
                      } catch (err) {
                        toast({
                          type: "error",
                          title: "File backup produk tidak valid",
                          description: err instanceof Error ? err.message : undefined,
                        });
                      }
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const content =
                        activeTab === "products.md"
                          ? getCurrentSerializedContent()
                          : rawFiles["products.md"] ?? "";
                      const count = downloadProductBackupJson({
                        accountId: getActiveAccountId(),
                        source: "main_catalog",
                        productsMarkdown: content,
                      });
                      toast({
                        type: "success",
                        title: "Backup produk diunduh",
                        description: `${count} produk berhasil diekspor ke file JSON.`,
                      });
                    }}
                  >
                    <Download className="h-4 w-4" /> Backup Produk
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => productRestoreInputRef.current?.click()}
                  >
                    <Upload className="h-4 w-4" /> Restore Produk
                  </Button>
                </>
              )}
              <Button type="button" size="sm" variant="outline" onClick={handleToggleRawMode}>
                {rawMode ? (
                  <>
                    <LayoutList className="h-4 w-4" /> Mode Visual
                  </>
                ) : (
                  <>
                    <Code2 className="h-4 w-4" /> Mode Teks Mentah
                  </>
                )}
              </Button>
              <Button size="sm" onClick={handleSave} disabled={saving || !knowledgeLoaded}>
                <Save className="h-4 w-4" />
                {saving ? "Menyimpan..." : "Simpan & Aktifkan"}
              </Button>
            </div>
          </CardHeader>

          <CardContent className="pt-5">
            {rawMode ? (
              <Textarea
                value={rawDraft}
                onChange={(e) => setRawDraft(e.target.value)}
                className="min-h-[320px] font-mono text-[13px] leading-relaxed sm:min-h-[460px] sm:text-xs"
              />
            ) : activeTab === "style-bank.md" ? (
              <div className="space-y-3">
                <div className="rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-muted-foreground">
                  Bank Kalimat &amp; Simulasi Percakapan diambil otomatis per topik yang paling relevan dengan chat pelanggan (hemat token, tidak mengirim seluruh file setiap chat). Gunakan subjudul <code className="text-emerald-400">### 1. Judul</code> s/d <code className="text-emerald-400">### 22. Judul</code>.
                </div>
                <Textarea
                  value={rawDraft}
                  onChange={(e) => setRawDraft(e.target.value)}
                  className="min-h-[320px] font-mono text-[13px] leading-relaxed sm:min-h-[460px] sm:text-xs"
                  placeholder="Tempel Bank Kalimat Persuasif & Simulasi Percakapan di sini..."
                />
              </div>
            ) : activeTab === "products.md" ? (
              <div className="space-y-6">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold">Daftar Produk</h4>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setProductsData((prev) => ({
                        ...prev,
                        products: [
                          ...prev.products,
                          {
                            id: Math.random().toString(36).slice(2, 9),
                            name: "",
                            normalPrice: "",
                            promoPrice: "",
                            stockStatus: "Tersedia",
                            description: "",
                            variants: [],
                          },
                        ],
                      }))
                    }
                  >
                    <Plus className="h-4 w-4" /> Tambah Produk
                  </Button>
                </div>

                <div className="space-y-4">
                  {productsData.products.map((p, idx) => (
                    <div
                      key={p.id}
                      className="space-y-3 rounded-lg border border-border bg-secondary/20 p-4"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-muted-foreground">
                          Produk #{idx + 1}
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 text-destructive hover:text-destructive"
                          onClick={() =>
                            setProductsData((prev) => ({
                              ...prev,
                              products: prev.products.filter((item) => item.id !== p.id),
                            }))
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Hapus
                        </Button>
                      </div>

                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="text-xs font-medium">Nama Produk</label>
                          <Input
                            value={p.name}
                            onChange={(e) =>
                              setProductsData((prev) => ({
                                ...prev,
                                products: prev.products.map((item) =>
                                  item.id === p.id ? { ...item, name: e.target.value } : item
                                ),
                              }))
                            }
                            placeholder="Contoh: Paket Unggulan 500g"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium">Status Stok</label>
                          <CustomSelect
                            value={p.stockStatus}
                            onChange={(val) =>
                              setProductsData((prev) => ({
                                ...prev,
                                products: prev.products.map((item) =>
                                  item.id === p.id
                                    ? {
                                        ...item,
                                        stockStatus: val as "Tersedia" | "Habis",
                                      }
                                    : item
                                ),
                              }))
                            }
                            className="h-9 w-full px-3 text-sm"
                            options={[
                              { value: "Tersedia", label: "Tersedia" },
                              { value: "Habis", label: "Habis" },
                            ]}
                          />
                        </div>
                        {(p.variants ?? []).length === 0 ? (
                          <>
                            <div className="space-y-1">
                              <label className="text-xs font-medium">Harga Normal</label>
                              <Input
                                value={p.normalPrice}
                                onChange={(e) =>
                                  setProductsData((prev) => ({
                                    ...prev,
                                    products: prev.products.map((item) =>
                                      item.id === p.id ? { ...item, normalPrice: e.target.value } : item
                                    ),
                                  }))
                                }
                                placeholder="Rp 95.000 / box"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-xs font-medium">Harga Promo Iklan FB (opsional)</label>
                              <Input
                                value={p.promoPrice}
                                onChange={(e) =>
                                  setProductsData((prev) => ({
                                    ...prev,
                                    products: prev.products.map((item) =>
                                      item.id === p.id ? { ...item, promoPrice: e.target.value } : item
                                    ),
                                  }))
                                }
                                placeholder="Rp 85.000 / box"
                              />
                            </div>
                          </>
                        ) : null}
                      </div>

                      <div className="space-y-1">
                        <label className="text-xs font-medium">Deskripsi &amp; Paket Hemat</label>
                        <Textarea
                          value={p.description}
                          onChange={(e) =>
                            setProductsData((prev) => ({
                              ...prev,
                              products: prev.products.map((item) =>
                                item.id === p.id ? { ...item, description: e.target.value } : item
                              ),
                            }))
                          }
                          className="min-h-[64px]"
                          placeholder="Daging tebal, legit manis, beli 3 lebih hemat..."
                        />
                      </div>

                      <div className="space-y-2 rounded-md border border-border bg-secondary/15 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <label className="text-xs font-semibold">Varian Produk (opsional)</label>
                            <p className="text-[11px] text-muted-foreground">
                              Tambahkan varian ukuran, rasa, atau paket dengan harga &amp; stok masing-masing.
                            </p>
                          </div>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 px-2.5 text-xs"
                            onClick={() =>
                              setProductsData((prev) => ({
                                ...prev,
                                products: prev.products.map((item) =>
                                  item.id === p.id
                                    ? {
                                        ...item,
                                        variants: [
                                          ...(item.variants ?? []),
                                          {
                                            id: Math.random().toString(36).slice(2, 9),
                                            name: "",
                                            normalPrice: "",
                                            promoPrice: "",
                                            stockStatus: "Tersedia",
                                          },
                                        ],
                                      }
                                    : item
                                ),
                              }))
                            }
                          >
                            <Plus className="h-3.5 w-3.5" /> Tambah Varian
                          </Button>
                        </div>

                        {(p.variants ?? []).length > 0 ? (
                          <div className="space-y-2 pt-1">
                            {(p.variants ?? []).map((v) => (
                              <div
                                key={v.id}
                                className="grid grid-cols-2 gap-2 rounded-md border border-border bg-background p-2.5 md:grid-cols-12"
                              >
                                <Input
                                  value={v.name}
                                  onChange={(e) =>
                                    setProductsData((prev) => ({
                                      ...prev,
                                      products: prev.products.map((item) =>
                                        item.id === p.id
                                          ? {
                                              ...item,
                                              variants: (item.variants ?? []).map((vr) =>
                                                vr.id === v.id ? { ...vr, name: e.target.value } : vr
                                              ),
                                            }
                                          : item
                                      ),
                                    }))
                                  }
                                  placeholder="Nama varian (mis. 500gr / Pedas)"
                                  className="col-span-2 h-8 text-xs md:col-span-4"
                                />
                                <Input
                                  value={v.normalPrice}
                                  onChange={(e) =>
                                    setProductsData((prev) => ({
                                      ...prev,
                                      products: prev.products.map((item) =>
                                        item.id === p.id
                                          ? {
                                              ...item,
                                              variants: (item.variants ?? []).map((vr) =>
                                                vr.id === v.id ? { ...vr, normalPrice: e.target.value } : vr
                                              ),
                                            }
                                          : item
                                      ),
                                    }))
                                  }
                                  placeholder="Harga normal (Rp ...)"
                                  className="h-8 text-xs md:col-span-3"
                                />
                                <Input
                                  value={v.promoPrice}
                                  onChange={(e) =>
                                    setProductsData((prev) => ({
                                      ...prev,
                                      products: prev.products.map((item) =>
                                        item.id === p.id
                                          ? {
                                              ...item,
                                              variants: (item.variants ?? []).map((vr) =>
                                                vr.id === v.id ? { ...vr, promoPrice: e.target.value } : vr
                                              ),
                                            }
                                          : item
                                      ),
                                    }))
                                  }
                                  placeholder="Promo (opsional)"
                                  className="h-8 text-xs md:col-span-3"
                                />
                                <div className="col-span-2 flex items-center justify-between gap-1.5 md:col-span-2">
                                  <CustomSelect
                                    value={v.stockStatus}
                                    onChange={(val) =>
                                      setProductsData((prev) => ({
                                        ...prev,
                                        products: prev.products.map((item) =>
                                          item.id === p.id
                                            ? {
                                                ...item,
                                                variants: (item.variants ?? []).map((vr) =>
                                                  vr.id === v.id
                                                    ? { ...vr, stockStatus: val as "Tersedia" | "Habis" }
                                                    : vr
                                                ),
                                              }
                                            : item
                                        ),
                                      }))
                                    }
                                    className="flex-1"
                                    options={[
                                      { value: "Tersedia", label: "Tersedia" },
                                      { value: "Habis", label: "Habis" },
                                    ]}
                                  />
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    title="Hapus varian"
                                    aria-label="Hapus varian"
                                    className="h-8 w-8 shrink-0 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                    onClick={() =>
                                      setProductsData((prev) => ({
                                        ...prev,
                                        products: prev.products.map((item) =>
                                        item.id === p.id
                                          ? {
                                              ...item,
                                              variants: (item.variants ?? []).filter((vr) => vr.id !== v.id),
                                            }
                                          : item
                                      ),
                                    }))
                                  }
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : null}
                      </div>

                      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <div className="space-y-1.5">
                          <label className="text-xs font-medium">Gambar Katalog (opsional)</label>
                          <div className="flex flex-wrap items-center gap-3">
                            {p.imageUrl ? (
                              <div className="relative h-16 w-16 overflow-hidden rounded-md border border-border bg-background">
                                <button
                                  type="button"
                                  title="Klik untuk cek & perbesar gambar"
                                  aria-label={`Perbesar gambar ${p.name || "katalog"}`}
                                  onClick={() =>
                                    p.imageUrl &&
                                    setPreviewImage({
                                      url: p.imageUrl,
                                      title: `${p.name || "Produk"} — Gambar Katalog`,
                                    })
                                  }
                                  className="block h-full w-full cursor-zoom-in"
                                >
                                  <img
                                    src={p.imageUrl}
                                    alt={p.name || "Gambar katalog"}
                                    className="h-full w-full object-cover"
                                  />
                                </button>
                                <button
                                  type="button"
                                  title="Hapus gambar katalog"
                                  onClick={() =>
                                    setProductsData((prev) => ({
                                      ...prev,
                                      products: prev.products.map((item) =>
                                        item.id === p.id ? { ...item, imageUrl: "" } : item
                                      ),
                                    }))
                                  }
                                  className="absolute right-0.5 top-0.5 rounded-full bg-black/65 p-0.5 text-white hover:bg-black"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            ) : null}

                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent">
                              {uploadingProductId === `${p.id}:imageUrl` ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ImagePlus className="h-3.5 w-3.5 text-muted-foreground" />
                              )}
                              <span>
                                {uploadingProductId === `${p.id}:imageUrl`
                                  ? "Mengunggah..."
                                  : p.imageUrl
                                    ? "Ganti Katalog"
                                    : "Upload Katalog"}
                              </span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                disabled={uploadingProductId === `${p.id}:imageUrl`}
                                onChange={(e) => {
                                  const f = e.target.files?.[0];
                                  e.target.value = "";
                                  if (f) void handleUploadProductImage(p.id, f, "imageUrl");
                                }}
                              />
                            </label>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Banner/poster pricelist — dikirim saat tanya harga atau katalog.
                          </p>
                        </div>

                        <div className="space-y-1.5">
                          <label className="text-xs font-medium">
                            Gambar Produk Asli (bisa lebih dari 1)
                          </label>
                          <div className="flex flex-wrap items-center gap-2.5">
                            {(p.realImageUrls && p.realImageUrls.length > 0
                              ? p.realImageUrls
                              : p.realImageUrl
                                ? [p.realImageUrl]
                                : []
                            ).map((url, idx) => (
                              <div
                                key={`${p.id}-real-${idx}`}
                                className="relative h-16 w-16 overflow-hidden rounded-md border border-border bg-background"
                              >
                                <button
                                  type="button"
                                  title="Klik untuk cek & perbesar foto"
                                  aria-label={`Perbesar foto ${p.name || "produk"} ${idx + 1}`}
                                  onClick={() =>
                                    setPreviewImage({
                                      url,
                                      title: `${p.name || "Produk"} — Foto Asli #${idx + 1}`,
                                    })
                                  }
                                  className="block h-full w-full cursor-zoom-in"
                                >
                                  <img
                                    src={url}
                                    alt={`${p.name || "Produk"} foto ${idx + 1}`}
                                    className="h-full w-full object-cover"
                                  />
                                </button>
                                <button
                                  type="button"
                                  title="Hapus foto ini"
                                  onClick={() =>
                                    setProductsData((prev) => ({
                                      ...prev,
                                      products: prev.products.map((item) => {
                                        if (item.id !== p.id) return item;
                                        const cur =
                                          item.realImageUrls ??
                                          (item.realImageUrl ? [item.realImageUrl] : []);
                                        const next = cur.filter((u) => u !== url);
                                        return {
                                          ...item,
                                          realImageUrls: next,
                                          realImageUrl: next[0] ?? "",
                                        };
                                      }),
                                    }))
                                  }
                                  className="absolute right-0.5 top-0.5 rounded-full bg-black/65 p-0.5 text-white hover:bg-black"
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </div>
                            ))}

                            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 py-1.5 text-xs font-medium hover:bg-accent">
                              {uploadingProductId === `${p.id}:realImageUrl` ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <ImagePlus className="h-3.5 w-3.5 text-muted-foreground" />
                              )}
                              <span>
                                {uploadingProductId === `${p.id}:realImageUrl`
                                  ? "Mengunggah..."
                                  : "Tambah Foto Produk"}
                              </span>
                              <input
                                type="file"
                                accept="image/*"
                                multiple
                                className="hidden"
                                disabled={uploadingProductId === `${p.id}:realImageUrl`}
                                onChange={(e) => {
                                  const files = Array.from(e.target.files ?? []);
                                  e.target.value = "";
                                  if (files.length > 0) {
                                    void handleUploadProductImage(p.id, files, "realImageUrl");
                                  }
                                }}
                              />
                            </label>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            Bisa upload beberapa foto asli produk — dikirim saat pelanggan minta foto/penampakan produk.
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="space-y-3 border-t border-border pt-4">
                  <h4 className="text-sm font-semibold">Pengiriman &amp; Pembayaran</h4>
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Area Pengiriman</label>
                      <Textarea
                        value={productsData.shippingArea}
                        onChange={(e) =>
                          setProductsData((p) => ({ ...p, shippingArea: e.target.value }))
                        }
                        className="min-h-[64px]"
                        placeholder="Contoh: Jabodetabek / Seluruh Indonesia (Instant, Same Day, Reguler)..."
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Metode Pembayaran</label>
                      <Textarea
                        value={productsData.paymentMethods}
                        onChange={(e) =>
                          setProductsData((p) => ({ ...p, paymentMethods: e.target.value }))
                        }
                        className="min-h-[64px]"
                        placeholder="Contoh: Transfer Bank (BCA / Mandiri), QRIS, atau COD (khusus area tertentu)..."
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Jam Operasional</label>
                      <Input
                        value={productsData.operatingHours}
                        onChange={(e) =>
                          setProductsData((p) => ({ ...p, operatingHours: e.target.value }))
                        }
                        placeholder="Contoh: Setiap hari pukul 09.00 – 17.00"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">
                        Template Teks Katalog (Opsional)
                      </label>
                      <Textarea
                        value={catalogCaptionTemplate}
                        onChange={(e) => setCatalogCaptionTemplate(e.target.value)}
                        className="min-h-[96px] font-mono text-[13px] leading-snug sm:text-xs"
                        placeholder={`Kosongkan jika ingin AI menyusun otomatis.\nContoh:\n✅ Paket 1 Cup Harga perCup Rp127.000\n✅ Paket 2 Cup Harga perCup 98.500 *syarat beli 2 cup\n✅ Paket 3 Cup Harga PerCup 95.666 *syarat beli 3 cup`}
                      />
                      <p className="text-[11px] text-muted-foreground">
                        Jika diisi, setiap pengiriman gambar katalog dan daftar harga akan memakai format ini persis apa adanya.
                      </p>
                    </div>
                    <div className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs font-semibold">
                              Balas Chat Pertama Tanpa AI (Template)
                            </span>
                            {firstChatTemplateEnabled && (
                              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-400">
                                0 Token Chat #1
                              </span>
                            )}
                          </div>
                          <p className="text-[11px] leading-relaxed text-muted-foreground">
                            Chat ke-1 customer baru otomatis dibalas gambar/katalog produk (Bubble 1) + teks lanjutan di bawah (Bubble 2) tanpa memanggil AI. Chat ke-2 dst otomatis dilanjut AI.
                          </p>
                        </div>
                        <Switch
                          compactOnMobile
                          label="Balas Chat Pertama Tanpa AI"
                          checked={firstChatTemplateEnabled}
                          onCheckedChange={(val) => {
                            setFirstChatTemplateEnabled(val);
                            savedCatalogCaptionRef.current = catalogCaptionTemplate;
                            savedFirstChatFollowUpRef.current = firstChatFollowUpText;
                            void api
                              .updateSettings({
                                first_chat_template_enabled: String(val),
                                first_chat_followup_text: firstChatFollowUpText,
                                catalog_caption_template: catalogCaptionTemplate,
                              })
                              .then(() => {
                                toast({
                                  type: "info",
                                  title: val
                                    ? "Template Non-AI Chat Pertama aktif (0 token)"
                                    : "Chat pertama kembali dibalas AI",
                                });
                              });
                          }}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">
                          Pesan Lanjutan Chat Pertama (Bubble 2)
                        </label>
                        <Textarea
                          value={firstChatFollowUpText}
                          onChange={(e) => setFirstChatFollowUpText(e.target.value)}
                          className="min-h-[64px] text-[13px] leading-snug sm:text-xs"
                          placeholder="Kakak di kecamatan mana? Biar {cs} cek jadwal kirimnya."
                        />
                        <p className="text-[11px] text-muted-foreground">
                          Gunakan <code>{"{cs}"}</code> untuk nama CS otomatis atau{" "}
                          <code>{"{nama}"}</code> untuk nama customer. Kosongkan bila hanya ingin kirim Bubble 1 saja.
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : activeTab === "system-rules.md" ? (
              <div className="space-y-5">
                <div className="space-y-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Identitas &amp; Gaya CS
                  </p>
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Nama Toko / Brand</label>
                      <Input
                        value={rulesData.storeName}
                        onChange={(e) => setRulesData((r) => ({ ...r, storeName: e.target.value }))}
                        placeholder="Contoh: Nama Toko Anda"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Nama CS Bot</label>
                      <Input
                        value={rulesData.csName}
                        onChange={(e) => setRulesData((r) => ({ ...r, csName: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Sapaan Customer</label>
                      <Input
                        value={rulesData.greeting}
                        onChange={(e) => setRulesData((r) => ({ ...r, greeting: e.target.value }))}
                        placeholder="Kak / Bunda / Gan"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Gaya Bahasa</label>
                      <CustomSelect
                        value={rulesData.tone}
                        onChange={(val) =>
                          setRulesData((r) => ({
                            ...r,
                            tone: val as RulesData["tone"],
                          }))
                        }
                        className="h-9 w-full px-3 text-sm"
                        options={[
                          { value: "ramah-santai", label: "Ramah & Santai" },
                          { value: "semi-formal", label: "Semi-Formal" },
                          { value: "formal", label: "Formal / Profesional" },
                        ]}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-border pt-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Aturan Eskalasi &amp; Pengambilan Data
                  </p>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Dilarang Mengarang Harga / Ongkir</p>
                        <p className="text-xs text-muted-foreground">
                          Bot hanya boleh menjawab sesuai data Product Knowledge &amp; FAQ.
                        </p>
                      </div>
                      <Switch
                        checked={rulesData.strictNoHallucination}
                        onCheckedChange={(v) =>
                          setRulesData((r) => ({ ...r, strictNoHallucination: v }))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Auto-Eskalasi Komplain ke Admin</p>
                        <p className="text-xs text-muted-foreground">
                          Otomatis pause AI dan panggil admin jika customer komplain atau minta nego khusus.
                        </p>
                      </div>
                      <Switch
                        checked={rulesData.strictEscalateComplaint}
                        onCheckedChange={(v) =>
                          setRulesData((r) => ({ ...r, strictEscalateComplaint: v }))
                        }
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Alihkan ke Admin Saat Order Lengkap</p>
                        <p className="text-xs text-muted-foreground">
                          Otomatis jeda AI dan teruskan ke admin setelah data pesanan lengkap tercatat.
                        </p>
                      </div>
                      <Switch
                        checked={autoHandoverOnOrder}
                        onCheckedChange={(val) => {
                          setAutoHandoverOnOrder(val);
                          void api.updateSettings({ auto_handover_on_order: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Order lengkap otomatis dialihkan ke admin"
                                : "Bot tetap aktif setelah order lengkap",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Eskalasi Pertanyaan di Luar Knowledge &amp; FAQ</p>
                        <p className="text-xs text-muted-foreground">
                          Jika pelanggan bertanya hal di luar katalog &amp; FAQ, otomatis jeda AI dan alihkan ke admin.
                        </p>
                      </div>
                      <Switch
                        checked={autoEscalateUnknown}
                        onCheckedChange={(val) => {
                          setAutoEscalateUnknown(val);
                          void api.updateSettings({ auto_escalate_unknown: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Eskalasi pertanyaan di luar knowledge diaktifkan"
                                : "Eskalasi pertanyaan di luar knowledge dimatikan",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Eskalasi Pesan Non-Teks ke Admin</p>
                        <p className="text-xs text-muted-foreground">
                          Jika pelanggan mengirim foto, video, audio/VN, stiker, dokumen, atau kontak, otomatis jeda AI dan alihkan ke admin.
                        </p>
                      </div>
                      <Switch
                        checked={autoEscalateNonText}
                        onCheckedChange={(val) => {
                          setAutoEscalateNonText(val);
                          void api.updateSettings({ auto_escalate_non_text: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Eskalasi pesan non-teks diaktifkan"
                                : "Eskalasi pesan non-teks dimatikan",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Alihkan Eskalasi Tanpa Balasan AI (Silent Handover)</p>
                        <p className="text-xs text-muted-foreground">
                          Jika aktif, saat customer komplain, marah, atau butuh admin (`escalate_to_human`), bot langsung menjeda AI &amp; mengalihkan ke admin tanpa mengirim balasan &quot;diteruskan ke admin&quot;.
                        </p>
                      </div>
                      <Switch
                        checked={autoEscalateSilent}
                        onCheckedChange={(val) => {
                          setAutoEscalateSilent(val);
                          void api.updateSettings({ auto_escalate_silent: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Silent handover eskalasi diaktifkan"
                                : "Balasan sopan sebelum eskalasi diaktifkan",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Eskalasi Otomatis Saat Pelanggan Kirim Sharelok</p>
                        <p className="text-xs text-muted-foreground">
                          Jika aktif, AI otomatis dijeda &amp; dialihkan ke admin saat pelanggan mengirim Share Lokasi. Jika nonaktif, Sharelok tetap dicatat ke profil &amp; AI tetap lanjut membalas.
                        </p>
                      </div>
                      <Switch
                        checked={autoEscalateLocation}
                        onCheckedChange={(val) => {
                          setAutoEscalateLocation(val);
                          void api.updateSettings({ auto_escalate_location: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Eskalasi otomatis Sharelok diaktifkan"
                                : "Eskalasi otomatis Sharelok dimatikan",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Ambil No. WA dari Nomor Customer</p>
                        <p className="text-xs text-muted-foreground">
                          Jika aktif, bot otomatis memakai nomor WA pengirim dan tidak perlu menanyakan ulang No. WA.
                        </p>
                      </div>
                      <Switch
                        checked={autoUseCustomerPhone}
                        onCheckedChange={(val) => {
                          setAutoUseCustomerPhone(val);
                          void api.updateSettings({ auto_use_customer_phone: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "No. WA otomatis diambil dari nomor customer"
                                : "Bot akan menanyakan No. WA di format order",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Sapa Pelanggan dengan Nama Profil WA</p>
                        <p className="text-xs text-muted-foreground">
                          Jika nonaktif (disarankan), sebelum pelanggan menyebutkan namanya sendiri di chat, bot &amp; Follow-Up/CRM hanya menyapa &quot;Kak&quot; tanpa nama profil WA.
                        </p>
                      </div>
                      <Switch
                        checked={aiGreetWithWaName}
                        onCheckedChange={(val) => {
                          setAiGreetWithWaName(val);
                          void api.updateSettings({ ai_greet_with_wa_name: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Bot boleh menyapa dengan nama profil WA"
                                : "Bot menyapa 'Kak' saja sebelum pelanggan beri nama",
                            });
                          });
                        }}
                      />
                    </div>
                    <div className="flex flex-col justify-between gap-2 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Format Panggilan Nama Pelanggan</p>
                        <p className="text-xs text-muted-foreground">
                          Pilih apakah AI &amp; Follow-Up/CRM menyapa dengan <strong>Nama Depan Saja</strong> (otomatis menjaga sapaan seperti <em>Bu, Pak, Oma, Mba, Mas</em> tanpa dobel &quot;Kak&quot;) atau <strong>Nama Lengkap</strong>.
                        </p>
                      </div>
                      <CustomSelect
                        value={aiNameCallMode}
                        onChange={(val) => {
                          const next = val === "first" ? "first" : "full";
                          setAiNameCallMode(next);
                          void api.updateSettings({ ai_name_call_mode: next }).then(() => {
                            toast({
                              type: "info",
                              title:
                                next === "first"
                                  ? "Bot menyapa pakai Nama Depan (dinamis Bu/Pak/Oma)"
                                  : "Bot menyapa pakai Nama Lengkap",
                            });
                          });
                        }}
                        className="h-9 w-full px-3 text-sm"
                        options={[
                          { value: "full", label: "Nama Lengkap (Full Name)" },
                          { value: "first", label: "Nama Depan Saja (Kenali Bu/Pak/Oma)" },
                        ]}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
                      <div>
                        <p className="text-sm font-medium">Bagi Balasan Panjang Jadi 2 Bubble Rapi</p>
                        <p className="text-xs text-muted-foreground">
                          Jika balasan AI lebih dari 240 karakter, otomatis dipecah di batas paragraf/kalimat yang pas (Form Order tetap utuh dalam 1 bubble).
                        </p>
                      </div>
                      <Switch
                        checked={aiSplitLongReply}
                        onCheckedChange={(val) => {
                          setAiSplitLongReply(val);
                          void api.updateSettings({ ai_split_long_reply: String(val) }).then(() => {
                            toast({
                              type: "info",
                              title: val
                                ? "Pemecahan balasan panjang jadi 2 bubble diaktifkan"
                                : "Balasan AI dikirim dalam 1 bubble penuh",
                            });
                          });
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 border-t border-border pt-4">
                  <label className="text-xs font-medium">Format Data Order (Sebelum Closing)</label>
                  <Textarea
                    value={rulesData.orderFormat}
                    onChange={(e) => setRulesData((r) => ({ ...r, orderFormat: e.target.value }))}
                    className="min-h-[120px] font-mono text-xs"
                  />
                </div>
              </div>
            ) : activeTab === "instructions" ? (() => {
              const items = guidelineCards;
              const updateItems = (next: string[]) => {
                setGuidelineCards(next);
                setRulesData((r) => ({ ...r, extraGuidelines: joinGuidelinesFromList(next) }));
              };
              return (
                <div className="space-y-4">
                  <div className="flex flex-col gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="font-semibold text-foreground">
                        Instruksi AI Khusus ({items.length} poin aturan)
                      </p>
                      <p className="mt-0.5 leading-relaxed">
                        Atur tiap aturan per kartu agar mudah dibaca, diurutkan prioritasnya, atau ditambah dari template cepat. Tersimpan ke <code>system-rules.md</code> (hot-reload).
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          if (instructionsFreeTextMode) {
                            setGuidelineCards(splitGuidelinesToList(rulesData.extraGuidelines));
                          }
                          setInstructionsFreeTextMode((v) => !v);
                        }}
                        className="h-8 text-xs"
                      >
                        {instructionsFreeTextMode ? "Mode Kartu Aturan" : "Mode Teks Bebas"}
                      </Button>
                      {!instructionsFreeTextMode && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => updateItems([...items, ""])}
                          className="h-8 text-xs"
                        >
                          <Plus className="h-3.5 w-3.5" /> Tambah Aturan
                        </Button>
                      )}
                    </div>
                  </div>

                  {instructionsFreeTextMode ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-xs font-medium">Isi Instruksi Tambahan (Teks Gabungan)</label>
                        <span className="text-[11px] text-muted-foreground">
                          {rulesData.extraGuidelines.length} karakter
                        </span>
                      </div>
                      <Textarea
                        value={rulesData.extraGuidelines}
                        onChange={(e) =>
                          setRulesData((r) => ({ ...r, extraGuidelines: e.target.value }))
                        }
                        placeholder="Contoh: Selalu tawarkan paket 2 cup lebih hemat. Pengiriman Jabodetabek same-day cut-off jam 15.00 WIB..."
                        className="min-h-[260px] text-[13px] leading-relaxed sm:min-h-[280px] sm:text-sm"
                      />
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[11px] font-medium text-muted-foreground">
                          Template Cepat:
                        </span>
                        {QUICK_GUIDELINE_TEMPLATES.map((tpl) => (
                          <button
                            key={tpl.label}
                            type="button"
                            onClick={() => {
                              if (items.some((it) => it.toLowerCase() === tpl.text.toLowerCase())) {
                                return;
                              }
                              updateItems([...items, tpl.text]);
                            }}
                            className="rounded-full border border-border bg-secondary/40 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                          >
                            {tpl.label}
                          </button>
                        ))}
                      </div>

                      {items.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                          Belum ada instruksi tambahan. Klik <strong>Tambah Aturan</strong> atau pilih salah satu <strong>Template Cepat</strong> di atas.
                        </div>
                      ) : (
                        <div className="space-y-2.5">
                          {items.map((ruleText, idx) => {
                            const cat = detectGuidelineCategory(ruleText);
                            return (
                              <div
                                key={idx}
                                className="space-y-2 rounded-lg border border-border bg-secondary/20 p-3"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <span className="rounded bg-background px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground">
                                      #{idx + 1}
                                    </span>
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${cat.className}`}
                                    >
                                      {cat.label}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      title="Naikkan prioritas"
                                      disabled={idx === 0}
                                      onClick={() => {
                                        const next = [...items];
                                        [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                        updateItems(next);
                                      }}
                                      className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                                    >
                                      <ArrowUp className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      title="Turunkan prioritas"
                                      disabled={idx === items.length - 1}
                                      onClick={() => {
                                        const next = [...items];
                                        [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                                        updateItems(next);
                                      }}
                                      className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-30"
                                    >
                                      <ArrowDown className="h-3.5 w-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      title="Hapus aturan ini"
                                      onClick={() => setPendingDeleteRuleIdx(idx)}
                                      className="rounded p-1 text-destructive hover:bg-destructive/10"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </button>
                                  </div>
                                </div>
                                <Textarea
                                  rows={2}
                                  value={ruleText}
                                  onChange={(e) => {
                                    const next = [...items];
                                    next[idx] = e.target.value;
                                    updateItems(next);
                                  }}
                                  placeholder="Tulis aturan spesifik untuk AI..."
                                  className="min-h-[56px] text-xs leading-relaxed"
                                />
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </>
                  )}
                </div>
              );
            })()
            : activeTab === "faq.md" ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-sm font-semibold">Daftar Pertanyaan Umum (Q&amp;A)</h4>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      setFaqItems((prev) => [
                        ...prev,
                        { id: Math.random().toString(36).slice(2, 9), question: "", answer: "" },
                      ])
                    }
                  >
                    <Plus className="h-4 w-4" /> Tambah FAQ
                  </Button>
                </div>

                {faqItems.map((item, idx) => (
                  <div
                    key={item.id}
                    className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-muted-foreground">
                        FAQ #{idx + 1}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 text-destructive hover:text-destructive"
                        onClick={() =>
                          setFaqItems((prev) => prev.filter((f) => f.id !== item.id))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Hapus
                      </Button>
                    </div>
                    <Input
                      value={item.question}
                      onChange={(e) =>
                        setFaqItems((prev) =>
                          prev.map((f) => (f.id === item.id ? { ...f, question: e.target.value } : f))
                        )
                      }
                      placeholder="Pertanyaan customer..."
                    />
                    <Textarea
                      value={item.answer}
                      onChange={(e) =>
                        setFaqItems((prev) =>
                          prev.map((f) => (f.id === item.id ? { ...f, answer: e.target.value } : f))
                        )
                      }
                      className="min-h-[76px] text-[13px] leading-snug sm:text-xs"
                      placeholder="Jawaban resmi CS..."
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <h4 className="text-sm font-semibold">Mapping Campaign Iklan Facebook</h4>
                    <p className="text-xs text-muted-foreground">
                      Cocokkan kata kunci di chat pembuka iklan FB agar bot langsung paham promo yang dimaksud.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="w-full shrink-0 sm:w-auto"
                    onClick={() =>
                      setAdsItems((prev) => [
                        ...prev,
                        {
                          id: Math.random().toString(36).slice(2, 9),
                          keyword: "",
                          adName: "",
                          context: "",
                        },
                      ])
                    }
                  >
                    <Plus className="h-4 w-4" /> Tambah Campaign
                  </Button>
                </div>

                {adsItems.length === 0 && (
                  <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    Belum ada pemetaan iklan Facebook. Klik <strong>Tambah Campaign</strong> untuk mengaitkan kata kunci iklan pembuka dengan promo tertentu.
                  </div>
                )}

                {adsItems.map((ad, idx) => (
                  <div
                    key={ad.id}
                    className="space-y-3 rounded-lg border border-border bg-secondary/20 p-3.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-muted-foreground">
                        Campaign #{idx + 1}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 text-destructive hover:text-destructive"
                        onClick={() =>
                          setAdsItems((prev) => prev.filter((a) => a.id !== ad.id))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" /> Hapus
                      </Button>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Keyword Pemicu Chat</label>
                        <Input
                          value={ad.keyword}
                          onChange={(e) =>
                            setAdsItems((prev) =>
                              prev.map((a) =>
                                a.id === ad.id ? { ...a, keyword: e.target.value } : a
                              )
                            )
                          }
                          placeholder="Contoh: promo box"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-xs font-medium">Nama Iklan / Campaign</label>
                        <Input
                          value={ad.adName}
                          onChange={(e) =>
                            setAdsItems((prev) =>
                              prev.map((a) =>
                                a.id === ad.id ? { ...a, adName: e.target.value } : a
                              )
                            )
                          }
                          placeholder="FB Ads - Promo Produk A"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium">Konteks Promo untuk AI</label>
                      <Textarea
                        value={ad.context}
                        onChange={(e) =>
                          setAdsItems((prev) =>
                            prev.map((a) =>
                              a.id === ad.id ? { ...a, context: e.target.value } : a
                            )
                          )
                        }
                        className="min-h-[64px]"
                        placeholder="Jelaskan promo yang ditawarkan di iklan ini..."
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        {/* Right: Test Simulator Mini */}
        <KnowledgeSimulatorPanel />
      </div>

      <ImageZoomModal
        src={previewImage?.url ?? null}
        title={previewImage?.title}
        onClose={() => setPreviewImage(null)}
      />

      <ConfirmDialog
        open={Boolean(pendingProductRestore)}
        title="Restore Katalog Produk?"
        description={`Pulihkan ${pendingProductRestore?.productCount ?? 0} produk dari "${pendingProductRestore?.fileName ?? ""}"? Katalog Produk & Harga aktif saat ini akan diganti dan langsung diaktifkan ke bot.`}
        confirmLabel="Ya, Restore Produk"
        variant="default"
        loading={restoringProducts}
        onCancel={() => setPendingProductRestore(null)}
        onConfirm={async () => {
          if (!pendingProductRestore) return;
          setRestoringProducts(true);
          try {
            const res = await api.updateKnowledge("products.md", pendingProductRestore.markdown);
            setRawFiles(res.rawFiles);
            setRawDraft(pendingProductRestore.markdown);
            syncVisualFromRaw("products.md", pendingProductRestore.markdown);
            setPendingProductRestore(null);
            toast({
              type: "success",
              title: "Katalog produk berhasil di-restore",
              description: `${pendingProductRestore.productCount} produk langsung aktif.`,
            });
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal me-restore katalog produk",
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setRestoringProducts(false);
          }
        }}
      />

      {pendingDeleteRuleIdx !== null &&
        createPortal(
          <div
            onClick={() => setPendingDeleteRuleIdx(null)}
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up sm:animate-popover-up w-full max-w-md space-y-4 rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5"
            >
              <div className="space-y-1">
                <h3 className="text-sm font-semibold">Hapus Aturan #{pendingDeleteRuleIdx + 1}?</h3>
                <p className="text-xs text-muted-foreground">
                  Aturan ini akan dihapus dari daftar Instruksi AI.
                </p>
              </div>
              {guidelineCards[pendingDeleteRuleIdx] && (
                <div className="max-h-32 overflow-y-auto rounded-md border border-border bg-secondary/30 p-2.5 text-xs text-foreground">
                  {guidelineCards[pendingDeleteRuleIdx]}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setPendingDeleteRuleIdx(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => {
                    const next = guidelineCards.filter((_, i) => i !== pendingDeleteRuleIdx);
                    setGuidelineCards(next);
                    setRulesData((r) => ({
                      ...r,
                      extraGuidelines: joinGuidelinesFromList(next),
                    }));
                    setPendingDeleteRuleIdx(null);
                  }}
                >
                  <Trash2 className="h-3.5 w-3.5" /> Hapus Aturan
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
