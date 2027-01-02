import { useRef, useState, type Dispatch, type SetStateAction } from "react";
import { GripVertical, Plus, Sparkles, Tag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { LeadStatus, WaLabel } from "@/types";
import { LEAD_STATUS_LABELS } from "@/utils/labels";

export type AutoLabelTrigger =
  | "on_new_chat"
  | "on_keyword"
  | "on_status"
  | "on_order"
  | "on_followup_layer"
  | "on_crm_layer"
  | "on_label_assigned";

export interface AutoLabelRule {
  id: string;
  enabled: boolean;
  trigger: AutoLabelTrigger;
  triggerValue: string;
  labelName: string;
  removeLabelName: string;
}

interface SettingsAutoLabelTabProps {
  autoLabelRules: AutoLabelRule[];
  setAutoLabelRules: Dispatch<SetStateAction<AutoLabelRule[]>>;
  waLabels: WaLabel[];
  applyingPreset: boolean;
  onApplyRecommendedPreset: () => Promise<void>;
}

export function SettingsAutoLabelTab({
  autoLabelRules,
  setAutoLabelRules,
  waLabels,
  applyingPreset,
  onApplyRecommendedPreset,
}: SettingsAutoLabelTabProps) {
  const [draggedRuleId, setDraggedRuleId] = useState<string | null>(null);
  const [dragOverRuleId, setDragOverRuleId] = useState<string | null>(null);
  const allowRuleDragRef = useRef<string | null>(null);

  return (
          <div className="max-w-4xl">
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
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
                    onClick={() => void onApplyRecommendedPreset()}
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
  );
}
