import { useRef, useState } from "react";
import {
  BookOpen,
  Copy,
  Download,
  ImagePlus,
  Loader2,
  Plus,
  Save,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { api, getActiveAccountId } from "@/services/api";
import {
  parseProductsMarkdown,
  serializeProductsMarkdown,
  type ProductItem,
  type ProductsData,
} from "@/utils/knowledgeParser";
import { downloadProductBackupJson, parseProductBackupFile } from "@/utils/productBackup";

interface CrmCatalogPanelProps {
  enabled: boolean;
  onChangeEnabled: (next: boolean) => void;
  minLayer: number;
  onChangeMinLayer: (next: number) => void;
  layerCount: number;
  catalogMarkdown: string;
  onChangeCatalogMarkdown: (next: string) => void;
}

export function CrmCatalogPanel({
  enabled,
  onChangeEnabled,
  minLayer,
  onChangeMinLayer,
  layerCount,
  catalogMarkdown,
  onChangeCatalogMarkdown,
}: CrmCatalogPanelProps) {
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
  const [uploadingProductId, setUploadingProductId] = useState<string | null>(null);

  const productsData: ProductsData = parseProductsMarkdown(catalogMarkdown || "");

  const updateVisual = (next: ProductsData) => {
    onChangeCatalogMarkdown(serializeProductsMarkdown(next));
  };

  const handleToggleEnabled = async (next: boolean) => {
    const prev = enabled;
    onChangeEnabled(next);
    try {
      await api.updateSettings({
        auto_crm_custom_catalog_enabled: String(next),
        auto_crm_custom_catalog_min_layer: String(minLayer),
      });
      toast({
        type: "success",
        title: next
          ? "Katalog Khusus CRM diaktifkan"
          : "Katalog Khusus CRM dinonaktifkan",
        description: next
          ? minLayer > 1
            ? `Katalog khusus CRM aktif mulai Layer #${minLayer} (Layer #1–#${minLayer - 1} tetap pakai Katalog Utama).`
            : "AI CRM kini hanya memakai produk & harga dari katalog khusus CRM."
          : "AI CRM kembali memakai Produk & Harga utama aplikasi.",
      });
    } catch (err) {
      onChangeEnabled(prev);
      toast({
        type: "error",
        title: "Gagal mengubah status katalog CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleChangeMinLayer = async (nextVal: string) => {
    const next = Math.max(1, Math.floor(Number(nextVal) || 1));
    const prev = minLayer;
    onChangeMinLayer(next);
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
      onChangeMinLayer(prev);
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
      onChangeCatalogMarkdown(mainProducts);
      toast({
        type: "success",
        title: "Disalin dari Katalog Utama",
        description: "Silakan sesuaikan harga/varian khusus CRM lalu klik Simpan Katalog CRM.",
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
      await api.updateSettings({
        auto_crm_custom_catalog_enabled: String(enabled),
        auto_crm_custom_catalog_min_layer: String(minLayer),
        auto_crm_custom_catalog: catalogMarkdown,
      });
      toast({
        type: "success",
        title: "Katalog Khusus CRM disimpan",
        description: enabled
          ? "Perubahan katalog & harga khusus CRM langsung aktif."
          : "Katalog tersimpan sebagai draft (belum diaktifkan).",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan katalog CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const addProduct = () => {
    const newItem: ProductItem = {
      id: `crm-prod-${Date.now()}`,
      name: "Produk Khusus CRM",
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
      <Card className={enabled ? "border-primary/40 bg-primary/5" : ""}>
        <CardContent className="space-y-3 pt-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <BookOpen className="h-4 w-4 text-primary" />
                <h3 className="text-sm font-semibold">Katalog Produk &amp; Harga Khusus CRM</h3>
                <Badge variant={enabled ? "default" : "secondary"}>
                  {enabled
                    ? minLayer > 1
                      ? `AKTIF MULAI LAYER #${minLayer}`
                      : "AKTIF (Override Aplikasi)"
                    : "OPSIONAL / NONAKTIF"}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                {enabled && minLayer > 1 ? (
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
            <div className="flex shrink-0 items-center gap-2.5">
              <span className="text-xs font-medium text-muted-foreground">
                Aktifkan Katalog Khusus CRM
              </span>
              <Switch checked={enabled} onCheckedChange={(v) => void handleToggleEnabled(v)} />
            </div>
          </div>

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
              Tambah Produk CRM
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
                  title: "File backup katalog CRM tidak valid",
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
                source: "crm_catalog",
                productsMarkdown: catalogMarkdown || "",
              });
              toast({
                type: "success",
                title: "Backup katalog CRM diunduh",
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
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
            Simpan Katalog CRM
          </Button>
        </div>
      </div>

      {rawMode ? (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm">Editor Markdown Katalog Khusus CRM</CardTitle>
          </CardHeader>
          <CardContent>
            <Textarea
              rows={16}
              value={catalogMarkdown}
              onChange={(e) => onChangeCatalogMarkdown(e.target.value)}
              placeholder="# Katalog Produk Khusus CRM..."
              className="font-mono text-xs"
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
                  Katalog Khusus CRM masih kosong
                </p>
                <p className="max-w-md text-xs text-muted-foreground">
                  Klik <strong>Salin dari Katalog Utama</strong> untuk menyalin daftar produk yang sudah ada lalu ubah harganya, atau klik <strong>Tambah Produk CRM</strong> untuk membuat dari awal.
                </p>
              </CardContent>
            </Card>
          ) : (
            productsData.products.map((prod, idx) => (
              <Card key={prod.id}>
                <CardContent className="space-y-3 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-primary">
                      Produk CRM #{idx + 1}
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
                        Harga Normal CRM
                      </label>
                      <Input
                        value={prod.normalPrice}
                        onChange={(e) => updateProduct(prod.id, { normalPrice: e.target.value })}
                        placeholder="Contoh: Rp 145.000"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        Harga Promo CRM (Opsional)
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
                      Deskripsi / Info Produk CRM
                    </label>
                    <Textarea
                      rows={2}
                      value={prod.description}
                      onChange={(e) => updateProduct(prod.id, { description: e.target.value })}
                      placeholder="Berat bersih, bonus repeat order, keunggulan..."
                      className="text-xs"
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
                      <div key={v.id || vIdx} className="grid items-center gap-2 sm:grid-cols-12">
                        <Input
                          className="h-8 text-xs sm:col-span-4"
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
                        <div className="sm:col-span-2">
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
                          className="h-8 px-2 text-destructive sm:col-span-1"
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
                          <img
                            src={prod.imageUrl}
                            alt={`${prod.name} (Katalog)`}
                            className="h-12 w-12 rounded-lg border object-cover"
                          />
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
                          <img
                            src={url}
                            alt={`${prod.name} (Foto ${idx + 1})`}
                            className="h-12 w-12 rounded-lg border object-cover"
                          />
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

      <ConfirmDialog
        open={Boolean(pendingRestore)}
        title="Restore Katalog Khusus CRM?"
        description={`Pulihkan ${pendingRestore?.productCount ?? 0} produk dari "${pendingRestore?.fileName ?? ""}"? Katalog Khusus CRM saat ini akan diganti dan langsung disimpan.`}
        confirmLabel="Ya, Restore Katalog"
        variant="default"
        loading={restoring}
        onCancel={() => setPendingRestore(null)}
        onConfirm={async () => {
          if (!pendingRestore) return;
          setRestoring(true);
          try {
            onChangeCatalogMarkdown(pendingRestore.markdown);
            await api.updateSettings({
              auto_crm_custom_catalog_enabled: String(enabled),
              auto_crm_custom_catalog: pendingRestore.markdown,
            });
            setPendingRestore(null);
            toast({
              type: "success",
              title: "Katalog Khusus CRM di-restore",
              description: `${pendingRestore.productCount} produk berhasil dipulihkan & disimpan.`,
            });
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal me-restore katalog CRM",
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
