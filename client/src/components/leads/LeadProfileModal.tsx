import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Check, ExternalLink, Forward, Loader2, Package, Pencil, Plus, Save, Trash2, UserPlus, X } from "lucide-react";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ForwardCourierGroupModal } from "@/components/leads/ForwardCourierGroupModal";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { useBackHandler } from "@/lib/mobileBackNav";
import { api } from "@/services/api";
import type { Lead, Order, OrderStatus } from "@/types";
import { LEAD_STATUS_LABELS, ORDER_STATUS_LABELS } from "@/utils/labels";

interface LeadProfileModalProps {
  selectedLead: Lead | null;
  setSelectedLead: (lead: Lead | null) => void;
  confirmSingleSaveLead: Lead | null;
  setConfirmSingleSaveLead: (lead: Lead | null) => void;
  detailOrders: Order[];
  detailMsgCount: number;
  loadingDetail: boolean;
  savingProfile: boolean;
  savingLeadId: number | null;
  formName: string;
  setFormName: (v: string) => void;
  formPhone: string;
  setFormPhone: (v: string) => void;
  formCity: string;
  setFormCity: (v: string) => void;
  formEmail: string;
  setFormEmail: (v: string) => void;
  formAddress: string;
  setFormAddress: (v: string) => void;
  formNotes: string;
  setFormNotes: (v: string) => void;
  formShareloc: string;
  setFormShareloc: (v: string) => void;
  handleSaveProfile: (e: FormEvent) => Promise<void>;
  handleSaveContact: (leadId: number) => Promise<void>;
  confirmBulkSaveOpen: boolean;
  setConfirmBulkSaveOpen: (v: boolean) => void;
  bulkSaving: boolean;
  selectedIds: number[];
  handleBulkSaveContacts: () => Promise<void>;
  onManualOrderCreated?: (order: Order, updatedLead: Lead) => void;
  onOrderUpdated?: (order: Order) => void;
  onOrderDeleted?: (orderId: number) => void;
}

export function LeadProfileModal({
  selectedLead,
  setSelectedLead,
  confirmSingleSaveLead,
  setConfirmSingleSaveLead,
  detailOrders,
  detailMsgCount,
  loadingDetail,
  savingProfile,
  savingLeadId,
  formName,
  setFormName,
  formPhone,
  setFormPhone,
  formCity,
  setFormCity,
  formEmail,
  setFormEmail,
  formAddress,
  setFormAddress,
  formNotes,
  setFormNotes,
  formShareloc,
  setFormShareloc,
  handleSaveProfile,
  handleSaveContact,
  confirmBulkSaveOpen,
  setConfirmBulkSaveOpen,
  bulkSaving,
  selectedIds,
  handleBulkSaveContacts,
  onManualOrderCreated,
  onOrderUpdated,
  onOrderDeleted,
}: LeadProfileModalProps) {
  const { toast } = useToast();
  const [showOrderForm, setShowOrderForm] = useState(false);
  const [orderItems, setOrderItems] = useState("");
  const [orderAddress, setOrderAddress] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [creatingOrder, setCreatingOrder] = useState(false);

  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [editOrderName, setEditOrderName] = useState("");
  const [editOrderPhone, setEditOrderPhone] = useState("");
  const [editOrderItems, setEditOrderItems] = useState("");
  const [editOrderAddress, setEditOrderAddress] = useState("");
  const [editOrderNotes, setEditOrderNotes] = useState("");
  const [editOrderStatus, setEditOrderStatus] = useState<OrderStatus>("PENDING");
  const [confirmSaveOrder, setConfirmSaveOrder] = useState<Order | null>(null);
  const [savingOrderEdit, setSavingOrderEdit] = useState(false);
  const [confirmDeleteOrder, setConfirmDeleteOrder] = useState<Order | null>(null);
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [forwardModalOpen, setForwardModalOpen] = useState(false);
  const [forwardingCourier, setForwardingCourier] = useState(false);

  const openEditOrder = (ord: Order) => {
    setShowOrderForm(false);
    setEditingOrderId(ord.id);
    setEditOrderName(ord.customer_name || "");
    setEditOrderPhone(ord.phone || "");
    setEditOrderItems(ord.items_summary || "");
    setEditOrderAddress(ord.address || "");
    setEditOrderNotes(ord.notes || "");
    setEditOrderStatus(ord.status);
  };

  const resetEditOrder = () => {
    setEditingOrderId(null);
    setConfirmSaveOrder(null);
  };

  useBackHandler(Boolean(selectedLead), () => setSelectedLead(null));

  useEffect(() => {
    setShowOrderForm(false);
    setEditingOrderId(null);
    setConfirmSaveOrder(null);
    setConfirmDeleteOrder(null);
  }, [selectedLead?.id]);
  return (
    <>
      {/* Modal Detail Profil Lengkap Customer */}
      {selectedLead &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => setSelectedLead(null)}
          >
            <div
              className="animate-sheet-up flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-y-auto rounded-t-2xl border border-border bg-background p-4 text-foreground shadow-2xl pb-safe sm:max-h-[90vh] sm:rounded-xl sm:p-5"
              onClick={(e) => e.stopPropagation()}
            >
            <div className="mx-auto mb-2.5 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/30 sm:hidden" />
            <div className="flex items-start justify-between gap-2 border-b border-border pb-3.5 sm:gap-3 sm:pb-4">
              <div className="flex min-w-0 flex-1 items-start gap-2.5 sm:items-center sm:gap-3">
                <LeadAvatar
                  name={selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  avatarUrl={selectedLead.avatar_url}
                  size="md"
                />
                <div className="min-w-0 flex-1">
                  <h3 className="truncate text-base font-semibold">
                    {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  </h3>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="font-mono">{selectedLead.phone}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {LEAD_STATUS_LABELS[selectedLead.status]}
                    </Badge>
                    <Badge
                      variant={selectedLead.is_paused ? "destructive" : "secondary"}
                      className="text-[10px]"
                    >
                      {selectedLead.is_paused ? "Dijeda" : "AI Aktif"}
                    </Badge>
                    <Button
                      type="button"
                      size="sm"
                      variant={selectedLead.contact_saved_at ? "secondary" : "outline"}
                      disabled={savingLeadId === selectedLead.id}
                      onClick={() => setConfirmSingleSaveLead(selectedLead)}
                      className="h-6 px-2 text-[10px] sm:hidden"
                    >
                      {selectedLead.contact_saved_at ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-500" />
                          Tersimpan
                        </>
                      ) : (
                        <>
                          <UserPlus className="h-3 w-3" />
                          Simpan WA
                        </>
                      )}
                    </Button>
                  </div>
                </div>
              </div>

              <div className="flex shrink-0 items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={selectedLead.contact_saved_at ? "secondary" : "outline"}
                  disabled={savingLeadId === selectedLead.id}
                  onClick={() => setConfirmSingleSaveLead(selectedLead)}
                  className="hidden h-8 text-xs sm:inline-flex"
                >
                  {selectedLead.contact_saved_at ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      Tersimpan
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-3.5 w-3.5" />
                      Simpan WA
                    </>
                  )}
                </Button>
                <button
                  type="button"
                  aria-label="Tutup modal"
                  onClick={() => setSelectedLead(null)}
                  className="rounded-full p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveProfile} className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Nama Lengkap Pelanggan</label>
                  <Input
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Contoh: Budi Santoso"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">No. WhatsApp</label>
                  <Input
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="628123456789"
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Kota / Area</label>
                  <Input
                    value={formCity}
                    onChange={(e) => setFormCity(e.target.value)}
                    placeholder="Contoh: Jakarta Pusat"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Email (Opsional)</label>
                  <Input
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="customer@email.com"
                    className="h-8 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Alamat Lengkap Pengiriman</label>
                <textarea
                  rows={2}
                  value={formAddress}
                  onChange={(e) => setFormAddress(e.target.value)}
                  placeholder="Jl. Contoh No. 123, Kecamatan, Kota, Kode Pos..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Link Sharelok / Google Maps</label>
                <div className="flex gap-2">
                  <Input
                    value={formShareloc}
                    onChange={(e) => setFormShareloc(e.target.value)}
                    placeholder="https://maps.google.com/?q=..."
                    className="h-8 flex-1 text-xs"
                  />
                  {formShareloc.trim() && (
                    <a
                      href={formShareloc.trim()}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-input bg-secondary/50 px-2.5 text-xs font-medium hover:bg-secondary"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Buka Maps
                    </a>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Catatan Admin / Preferensi Customer</label>
                <textarea
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Misal: Pelanggan langganan COD, suka varian manis, patokan rumah..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="min-w-0 text-[11px] text-muted-foreground">
                  Sumber: <span className="font-medium text-foreground">{selectedLead.ad_title || selectedLead.ad_source || "Organik / Langsung"}</span>
                  {" "}&bull;{" "}
                  Total Chat: <span className="font-medium text-foreground">{detailMsgCount}</span> pesan
                </div>
                <Button type="submit" size="sm" disabled={savingProfile} className="w-full sm:w-auto">
                  {savingProfile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {savingProfile ? "Menyimpan..." : "Simpan Profil"}
                </Button>
              </div>
            </form>

            {/* Riwayat Pesanan Customer */}
            <div className="mt-5 border-t border-border pt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-semibold">
                  <Package className="h-3.5 w-3.5 text-primary" />
                  Riwayat Pesanan ({detailOrders.length})
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => setForwardModalOpen(true)}
                  >
                    <Forward className="h-3.5 w-3.5" />
                    Kirim ke Grup Kurir
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-xs"
                    onClick={() => {
                      setOrderAddress(formAddress || selectedLead.address || "");
                      setShowOrderForm((v) => !v);
                    }}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Catat Order
                  </Button>
                </div>
              </div>
              {showOrderForm && (
                <form
                  className="mb-3 space-y-2 rounded-lg border border-border bg-secondary/20 p-3"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!orderItems.trim() || !orderAddress.trim() || creatingOrder) return;
                    setCreatingOrder(true);
                    try {
                      const res = await api.createLeadOrder(selectedLead.id, {
                        customerName: formName.trim() || undefined,
                        phone: formPhone.trim() || undefined,
                        itemsSummary: orderItems.trim(),
                        address: orderAddress.trim(),
                        notes: orderNotes.trim() || undefined,
                      });
                      onManualOrderCreated?.(res.order, res.lead);
                      setOrderItems("");
                      setOrderNotes("");
                      setShowOrderForm(false);
                      toast({ type: "success", title: "Order manual dicatat" });
                    } catch (err) {
                      toast({
                        type: "error",
                        title: "Gagal mencatat order",
                        description: err instanceof Error ? err.message : undefined,
                      });
                    } finally {
                      setCreatingOrder(false);
                    }
                  }}
                >
                  <Input
                    value={orderItems}
                    onChange={(e) => setOrderItems(e.target.value)}
                    placeholder="Pesanan & Jumlah (mis. 2 Cup Montong - Rp 197.000)"
                    className="h-8 text-xs"
                    required
                  />
                  <Textarea
                    rows={2}
                    value={orderAddress}
                    onChange={(e) => setOrderAddress(e.target.value)}
                    placeholder="Alamat lengkap pengiriman..."
                    className="text-xs"
                    required
                  />
                  <Input
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="Catatan / Pembayaran (mis. COD)"
                    className="h-8 text-xs"
                  />
                  <div className="flex justify-end gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs"
                      onClick={() => setShowOrderForm(false)}
                    >
                      Batal
                    </Button>
                    <Button type="submit" size="sm" className="h-7 text-xs" disabled={creatingOrder}>
                      {creatingOrder ? "Menyimpan..." : "Simpan Order"}
                    </Button>
                  </div>
                </form>
              )}
              {loadingDetail ? (
                <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memuat riwayat pesanan...
                </div>
              ) : detailOrders.length === 0 ? (
                <p className="rounded-md border border-dashed border-border py-4 text-center text-xs text-muted-foreground">
                  Belum ada pesanan tercatat untuk customer ini.
                </p>
              ) : (
                <div className="space-y-2">
                  {detailOrders.map((ord) => {
                    const isEditing = editingOrderId === ord.id;
                    return (
                      <div
                        key={ord.id}
                        className="rounded-lg border border-border bg-secondary/20 p-2.5 text-xs"
                      >
                        {isEditing ? (
                          <form
                            className="space-y-2"
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (!editOrderName.trim() || !editOrderItems.trim() || !editOrderAddress.trim()) {
                                toast({
                                  type: "error",
                                  title: "Nama, pesanan, dan alamat wajib diisi",
                                });
                                return;
                              }
                              setConfirmSaveOrder(ord);
                            }}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-semibold text-foreground">
                                Edit Order #{ord.id}
                              </span>
                              <select
                                aria-label="Status order"
                                value={editOrderStatus}
                                onChange={(e) => setEditOrderStatus(e.target.value as OrderStatus)}
                                className="h-7 rounded-md border border-input bg-background px-2 text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                              >
                                <option value="PENDING">{ORDER_STATUS_LABELS.PENDING}</option>
                                <option value="CONFIRMED">{ORDER_STATUS_LABELS.CONFIRMED}</option>
                                <option value="CANCELLED">{ORDER_STATUS_LABELS.CANCELLED}</option>
                              </select>
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                              <Input
                                value={editOrderName}
                                onChange={(e) => setEditOrderName(e.target.value)}
                                placeholder="Nama pemesan"
                                className="h-8 text-xs"
                                required
                              />
                              <Input
                                value={editOrderPhone}
                                onChange={(e) => setEditOrderPhone(e.target.value)}
                                placeholder="No. WhatsApp"
                                className="h-8 font-mono text-xs"
                                required
                              />
                            </div>
                            <Input
                              value={editOrderItems}
                              onChange={(e) => setEditOrderItems(e.target.value)}
                              placeholder="Pesanan & Jumlah"
                              className="h-8 text-xs"
                              required
                            />
                            <Textarea
                              rows={2}
                              value={editOrderAddress}
                              onChange={(e) => setEditOrderAddress(e.target.value)}
                              placeholder="Alamat lengkap pengiriman..."
                              className="text-xs"
                              required
                            />
                            <Input
                              value={editOrderNotes}
                              onChange={(e) => setEditOrderNotes(e.target.value)}
                              placeholder="Catatan / Pembayaran (mis. COD)"
                              className="h-8 text-xs"
                            />
                            <div className="flex justify-end gap-1.5">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-7 text-xs"
                                disabled={savingOrderEdit}
                                onClick={resetEditOrder}
                              >
                                Batal
                              </Button>
                              <Button
                                type="submit"
                                size="sm"
                                className="h-7 text-xs"
                                disabled={savingOrderEdit}
                              >
                                <Save className="h-3.5 w-3.5" />
                                Simpan Perubahan
                              </Button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-medium text-foreground">{ord.items_summary}</span>
                                  <span className="text-[10px] text-muted-foreground">#{ord.id}</span>
                                </div>
                                {(ord.customer_name || ord.phone) && (
                                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                                    {ord.customer_name}
                                    {ord.phone ? ` (${ord.phone})` : ""}
                                  </p>
                                )}
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <Badge
                                  variant={ord.status === "CONFIRMED" ? "default" : "outline"}
                                  className={
                                    ord.status === "CONFIRMED"
                                      ? "bg-emerald-600 text-[10px] text-white"
                                      : ord.status === "CANCELLED"
                                        ? "border-rose-300 bg-rose-50 text-[10px] text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                                        : "border-amber-300 bg-amber-50 text-[10px] text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                                  }
                                >
                                  {ORDER_STATUS_LABELS[ord.status] ?? ord.status}
                                </Badge>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  title={`Edit Order #${ord.id}`}
                                  aria-label={`Edit Order #${ord.id}`}
                                  className="h-6 w-6 text-muted-foreground hover:text-foreground"
                                  onClick={() => openEditOrder(ord)}
                                >
                                  <Pencil className="h-3 w-3" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon"
                                  variant="ghost"
                                  title={`Hapus Order #${ord.id}`}
                                  aria-label={`Hapus Order #${ord.id}`}
                                  className="h-6 w-6 text-muted-foreground hover:text-rose-600 dark:hover:text-rose-400"
                                  onClick={() => setConfirmDeleteOrder(ord)}
                                >
                                  <Trash2 className="h-3 w-3" />
                                </Button>
                              </div>
                            </div>
                            <p className="mt-1 text-[11px] text-muted-foreground">{ord.address}</p>
                            {ord.notes?.trim() && (
                              <p className="mt-0.5 text-[11px] text-muted-foreground">
                                Catatan: {ord.notes}
                              </p>
                            )}
                            <p className="mt-0.5 text-[10px] text-muted-foreground">
                              {new Date(
                                ord.created_at.includes("T") ? ord.created_at : `${ord.created_at}Z`
                              ).toLocaleString("id-ID")}
                            </p>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* Modal Konfirmasi Simpan Massal ke WA */}
      {confirmBulkSaveOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
            onClick={() => !bulkSaving && setConfirmBulkSaveOpen(false)}
          >
            <div
              className="animate-popover-up w-full max-w-sm rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">Simpan {selectedIds.length} Kontak ke WhatsApp?</h4>
                  <p className="text-xs text-muted-foreground">
                    Sebanyak <span className="font-semibold text-foreground">{selectedIds.length} kontak</span>{" "}
                    yang dipilih akan disimpan ke buku kontak WhatsApp perangkat utama sesuai format penamaan di Pengaturan.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkSaving}
                  onClick={() => setConfirmBulkSaveOpen(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkSaving}
                  onClick={async () => {
                    await handleBulkSaveContacts();
                    setConfirmBulkSaveOpen(false);
                  }}
                >
                  {bulkSaving ? "Menyimpan..." : "Ya, Simpan ke WA"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Modal Konfirmasi Simpan 1 Kontak dari Detail Profil */}
      {confirmSingleSaveLead &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
            onClick={() => savingLeadId === null && setConfirmSingleSaveLead(null)}
          >
            <div
              className="animate-popover-up w-full max-w-sm rounded-2xl border border-border bg-card p-5 text-card-foreground shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">
                    {confirmSingleSaveLead.contact_saved_at
                      ? "Perbarui Kontak di WhatsApp?"
                      : "Simpan Kontak ke WhatsApp?"}
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Kontak{" "}
                    <span className="font-semibold text-foreground">
                      {confirmSingleSaveLead.custom_name ||
                        confirmSingleSaveLead.push_name ||
                        confirmSingleSaveLead.phone}
                    </span>{" "}
                    (<span className="font-mono">{confirmSingleSaveLead.phone}</span>) akan disimpan ke buku kontak WhatsApp perangkat utama.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingLeadId === confirmSingleSaveLead.id}
                  onClick={() => setConfirmSingleSaveLead(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingLeadId === confirmSingleSaveLead.id}
                  onClick={async () => {
                    await handleSaveContact(confirmSingleSaveLead.id);
                    setConfirmSingleSaveLead(null);
                  }}
                >
                  {savingLeadId === confirmSingleSaveLead.id ? "Menyimpan..." : "Ya, Simpan ke WA"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
      <ConfirmDialog
        open={confirmSaveOrder !== null}
        variant="default"
        title="Simpan Perubahan Order?"
        description={
          confirmSaveOrder
            ? `Perubahan pada Order #${confirmSaveOrder.id} (${editOrderItems.trim() || confirmSaveOrder.items_summary}) untuk ${editOrderName.trim() || confirmSaveOrder.customer_name} akan disimpan ke database.`
            : ""
        }
        confirmLabel="Ya, Simpan Order"
        loading={savingOrderEdit}
        onCancel={() => {
          if (!savingOrderEdit) setConfirmSaveOrder(null);
        }}
        onConfirm={async () => {
          if (!confirmSaveOrder || savingOrderEdit) return;
          setSavingOrderEdit(true);
          try {
            const res = await api.updateOrder(confirmSaveOrder.id, {
              customerName: editOrderName.trim(),
              phone: editOrderPhone.trim(),
              itemsSummary: editOrderItems.trim(),
              address: editOrderAddress.trim(),
              notes: editOrderNotes.trim(),
              status: editOrderStatus,
            });
            onOrderUpdated?.(res.order);
            resetEditOrder();
            toast({ type: "success", title: `Order #${res.order.id} diperbarui` });
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal memperbarui order",
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setSavingOrderEdit(false);
          }
        }}
      />

      <ConfirmDialog
        open={confirmDeleteOrder !== null}
        variant="danger"
        title="Hapus Data Order?"
        description={
          confirmDeleteOrder
            ? `Order #${confirmDeleteOrder.id} (${confirmDeleteOrder.items_summary}) atas nama ${confirmDeleteOrder.customer_name} akan dihapus permanen dan tidak dapat dikembalikan.`
            : ""
        }
        confirmLabel="Ya, Hapus Order"
        loading={deletingOrder}
        onCancel={() => {
          if (!deletingOrder) setConfirmDeleteOrder(null);
        }}
        onConfirm={async () => {
          if (!confirmDeleteOrder || deletingOrder) return;
          setDeletingOrder(true);
          try {
            const targetId = confirmDeleteOrder.id;
            await api.deleteOrder(targetId);
            if (editingOrderId === targetId) resetEditOrder();
            setConfirmDeleteOrder(null);
            onOrderDeleted?.(targetId);
            toast({ type: "info", title: `Order #${targetId} dihapus` });
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal menghapus order",
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setDeletingOrder(false);
          }
        }}
      />

      <ForwardCourierGroupModal
        open={forwardModalOpen && Boolean(selectedLead)}
        preview={
          detailOrders[0]
            ? `Order #${detailOrders[0].id}: ${detailOrders[0].items_summary} — ${detailOrders[0].customer_name || selectedLead?.custom_name || selectedLead?.push_name || selectedLead?.phone || ""}`
            : `Ringkasan order terbaru pelanggan (${selectedLead?.custom_name || selectedLead?.push_name || selectedLead?.phone || ""}) akan dikirim sesuai template Grup Kurir.`
        }
        loading={forwardingCourier}
        onCancel={() => {
          if (!forwardingCourier) setForwardModalOpen(false);
        }}
        onConfirm={async (selectedGroupJids) => {
          if (!selectedLead || forwardingCourier) return;
          setForwardingCourier(true);
          try {
            const res = await api.forwardLeadToCourierGroup(
              selectedLead.id,
              undefined,
              selectedGroupJids
            );
            const sentCount = res.results?.length ?? 1;
            const failedCount = res.failed?.length ?? 0;
            toast({
              type: failedCount > 0 ? "info" : "success",
              title:
                failedCount > 0
                  ? `Order diteruskan ke ${sentCount} grup (${failedCount} gagal)`
                  : sentCount > 1
                  ? `Order diteruskan ke ${sentCount} Grup Kurir`
                  : "Order diteruskan ke Grup Kurir",
            });
            setForwardModalOpen(false);
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal meneruskan ke Grup Kurir",
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setForwardingCourier(false);
          }
        }}
      />
    </>
  );
}
