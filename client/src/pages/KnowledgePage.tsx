import { useEffect, useState } from "react";
import {
  Bot,
  Code2,
  LayoutList,
  Loader2,
  Plus,
  Save,
  Send,
  Sparkles,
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
import { api } from "@/services/api";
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

type KnowledgeTab = "products.md" | "system-rules.md" | "faq.md" | "ads-mapping.json";

const TAB_LABELS: Array<{ id: KnowledgeTab; label: string }> = [
  { id: "products.md", label: "Produk & Harga" },
  { id: "system-rules.md", label: "Aturan CS" },
  { id: "faq.md", label: "Tanya Jawab (FAQ)" },
  { id: "ads-mapping.json", label: "Pemetaan Iklan FB" },
];

export function KnowledgePage() {
  const { toast } = useToast();
  const [rawFiles, setRawFiles] = useState<Record<string, string>>({});
  const [activeTab, setActiveTab] = useState<KnowledgeTab>("products.md");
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
    storeName: "Super Durian",
    csName: "Anin",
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
  const [autoHandoverOnOrder, setAutoHandoverOnOrder] = useState(true);
  const [autoEscalateUnknown, setAutoEscalateUnknown] = useState(true);

  const [saving, setSaving] = useState(false);

  // Simulator state
  const [simAdTitle, setSimAdTitle] = useState("");
  const [simInput, setSimInput] = useState("");
  const [simLoading, setSimLoading] = useState(false);
  const [simError, setSimError] = useState<string | null>(null);
  const [simMessages, setSimMessages] = useState<
    Array<{ role: "user" | "bot"; text: string; meta?: string }>
  >([]);

  const syncVisualFromRaw = (tab: KnowledgeTab, content: string) => {
    if (tab === "products.md") setProductsData(parseProductsMarkdown(content));
    if (tab === "system-rules.md") setRulesData(parseRulesMarkdown(content));
    if (tab === "faq.md") setFaqItems(parseFaqMarkdown(content));
    if (tab === "ads-mapping.json") setAdsItems(parseAdsMappingJson(content));
  };

  const getCurrentSerializedContent = (): string => {
    if (rawMode) return rawDraft;
    if (activeTab === "products.md") return serializeProductsMarkdown(productsData);
    if (activeTab === "system-rules.md") return serializeRulesMarkdown(rulesData);
    if (activeTab === "faq.md") return serializeFaqMarkdown(faqItems);
    return serializeAdsMappingJson(adsItems);
  };

  useEffect(() => {
    void api.getKnowledge().then((res) => {
      setRawFiles(res.rawFiles);
      const initialContent = res.rawFiles["products.md"] ?? "";
      setRawDraft(initialContent);
      syncVisualFromRaw("products.md", initialContent);
    });
    void api
      .getSettings()
      .then((res) => {
        setAutoUseCustomerPhone(res.settings.auto_use_customer_phone !== "false");
        setAutoHandoverOnOrder(res.settings.auto_handover_on_order !== "false");
        setAutoEscalateUnknown(res.settings.auto_escalate_unknown !== "false");
      })
      .catch(() => {});
  }, []);

  const handleSelectTab = (tab: KnowledgeTab) => {
    setActiveTab(tab);
    const content = rawFiles[tab] ?? "";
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
    setSaving(true);
    const contentToSave = getCurrentSerializedContent();
    try {
      const res = await api.updateKnowledge(activeTab, contentToSave);
      setRawFiles(res.rawFiles);
      setRawDraft(contentToSave);
      toast({
        type: "success",
        title: "Knowledge tersimpan & aktif",
        description: `File ${activeTab} berhasil diperbarui (hot-reload).`,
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

  const handleRunSim = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = simInput.trim();
    if (!text || simLoading) return;

    setSimMessages((prev) => [...prev, { role: "user", text }]);
    setSimInput("");
    setSimLoading(true);
    setSimError(null);
    try {
      const res = await api.testLlmChat({
        message: text,
        adTitle: simAdTitle.trim() || undefined,
      });
      setSimMessages((prev) => [
        ...prev,
        {
          role: "bot",
          text: res.reply || "(Bot tidak mengembalikan teks)",
          meta: `${res.model} • ${res.tokensUsed} tokens`,
        },
      ]);
    } catch (err) {
      setSimError(err instanceof Error ? err.message : "Simulasi gagal");
    } finally {
      setSimLoading(false);
    }
  };

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={activeTab}
          onChange={handleSelectTab}
          options={TAB_LABELS.map((t) => ({ value: t.id, label: t.label }))}
        />
      </div>

      <div className="grid gap-6 lg:grid-cols-12 lg:items-start">
        {/* Left: Visual / Raw Editor */}
        <Card className="lg:col-span-8">
          <CardHeader className="flex flex-wrap flex-row items-center justify-between gap-3 border-b border-border pb-4">
            <div className="flex items-center gap-2">
              <CardTitle>
                {TAB_LABELS.find((t) => t.id === activeTab)?.label}
              </CardTitle>
              <Badge variant="outline" className="font-mono text-[11px]">
                {activeTab}
              </Badge>
            </div>

            <div className="flex items-center gap-2">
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
              <Button size="sm" onClick={handleSave} disabled={saving}>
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
                className="min-h-[460px] font-mono text-xs leading-relaxed"
              />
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
                            placeholder="Contoh: Durian Kupas Medan 900g"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-xs font-medium">Status Stok</label>
                          <select
                            value={p.stockStatus}
                            onChange={(e) =>
                              setProductsData((prev) => ({
                                ...prev,
                                products: prev.products.map((item) =>
                                  item.id === p.id
                                    ? {
                                        ...item,
                                        stockStatus: e.target.value as "Tersedia" | "Habis",
                                      }
                                    : item
                                ),
                              }))
                            }
                            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                          >
                            <option value="Tersedia">Tersedia</option>
                            <option value="Habis">Habis</option>
                          </select>
                        </div>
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
                        placeholder="Contoh: Jabodetabek (Instant / Same Day), luar kota via ekspedisi dingin..."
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
                        placeholder="Contoh: Setiap hari pukul 09.00 – 17.00 WIB"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ) : activeTab === "system-rules.md" ? (
              <div className="space-y-4">
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="space-y-1">
                    <label className="text-xs font-medium">Nama Toko / Brand</label>
                    <Input
                      value={rulesData.storeName}
                      onChange={(e) => setRulesData((r) => ({ ...r, storeName: e.target.value }))}
                      placeholder="Contoh: Super Durian"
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
                    <select
                      value={rulesData.tone}
                      onChange={(e) =>
                        setRulesData((r) => ({
                          ...r,
                          tone: e.target.value as RulesData["tone"],
                        }))
                      }
                      className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm"
                    >
                      <option value="ramah-santai">Ramah &amp; Santai</option>
                      <option value="semi-formal">Semi-Formal</option>
                      <option value="formal">Formal / Profesional</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between rounded-md border border-border p-3">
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
                  <div className="flex items-center justify-between rounded-md border border-border p-3">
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
                  <div className="flex items-center justify-between rounded-md border border-border p-3">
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
                  <div className="flex items-center justify-between rounded-md border border-border p-3">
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
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-medium">Instruksi Tambahan Lead Iklan FB</label>
                  <Textarea
                    value={rulesData.extraGuidelines}
                    onChange={(e) =>
                      setRulesData((r) => ({ ...r, extraGuidelines: e.target.value }))
                    }
                    className="min-h-[80px]"
                  />
                </div>

                <div className="flex items-center justify-between rounded-md border border-border p-3">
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

                <div className="space-y-1">
                  <label className="text-xs font-medium">Format Data Order (Sebelum Closing)</label>
                  <Textarea
                    value={rulesData.orderFormat}
                    onChange={(e) => setRulesData((r) => ({ ...r, orderFormat: e.target.value }))}
                    className="min-h-[120px] font-mono text-xs"
                  />
                </div>
              </div>
            ) : activeTab === "faq.md" ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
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
                      className="min-h-[70px]"
                      placeholder="Jawaban resmi CS..."
                    />
                  </div>
                ))}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between">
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
                          placeholder="FB Ads - Promo Durian Kupas"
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
        <Card className="lg:col-span-4">
          <CardHeader className="border-b border-border pb-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" />
                <CardTitle>Simulator Uji Coba</CardTitle>
              </div>
              {simMessages.length > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSimMessages([])}
                  className="h-7 text-xs"
                >
                  Bersihkan
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Uji jawaban AI berdasarkan pengetahuan produk yang sudah disimpan (simpan perubahan dulu sebelum tes).
            </p>
          </CardHeader>

          <CardContent className="flex flex-col gap-3 pt-4">
            <Input
              value={simAdTitle}
              onChange={(e) => setSimAdTitle(e.target.value)}
              placeholder="Opsional: Nama iklan FB (misal: Promo Box)"
              className="text-xs"
            />

            <div className="h-[340px] space-y-2.5 overflow-y-auto rounded-md border border-border bg-secondary/20 p-3">
              {simMessages.length === 0 ? (
                <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                  <Bot className="h-8 w-8 opacity-40" />
                  <p>Ketik pertanyaan simulasi di bawah untuk mengetes respon bot.</p>
                </div>
              ) : (
                simMessages.map((m, i) => (
                  <div
                    key={i}
                    className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-lg px-3 py-2 text-xs ${
                        m.role === "user"
                          ? "bg-zinc-800 text-white"
                          : "border border-border bg-card text-foreground"
                      }`}
                    >
                      <p className="whitespace-pre-wrap">{m.text}</p>
                      {m.meta && (
                        <p className="mt-1 text-[10px] text-muted-foreground">{m.meta}</p>
                      )}
                    </div>
                  </div>
                ))
              )}
              {simLoading && (
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> AI sedang mengetik...
                </div>
              )}
            </div>

            {simError && <p className="text-xs text-destructive">{simError}</p>}

            <div className="flex flex-wrap gap-1.5">
              {["Harga promo berapa?", "Ongkir ke Bekasi?", "Mau pesan 2 box"].map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setSimInput(chip)}
                  className="rounded-full border border-border bg-secondary/50 px-2.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  {chip}
                </button>
              ))}
            </div>

            <form onSubmit={handleRunSim} className="flex gap-2">
              <Input
                value={simInput}
                onChange={(e) => setSimInput(e.target.value)}
                placeholder="Contoh: Harga 3 box berapa?"
                disabled={simLoading}
              />
              <Button type="submit" size="icon" disabled={simLoading || !simInput.trim()}>
                <Send className="h-4 w-4" />
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
