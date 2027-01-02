import { useState } from "react";
import { createPortal } from "react-dom";
import { Pencil, Plus, RefreshCw, Trash2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useBackHandler } from "@/lib/mobileBackNav";
import { api } from "@/services/api";
import { getLabelColorHex, WA_LABEL_COLORS } from "@/utils/labels";
import type { WaLabel } from "@/types";

interface LabelsModalProps {
  open: boolean;
  onClose: () => void;
  labels: WaLabel[];
}

export function LabelsModal({ open, onClose, labels }: LabelsModalProps) {
  useBackHandler(open, onClose);
  const { toast } = useToast();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<WaLabel | null>(null);
  const [deleting, setDeleting] = useState(false);

  if (!open) return null;

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setColor(0);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean || submitting) return;
    setSubmitting(true);
    try {
      if (editingId) {
        await api.updateLabel(editingId, clean, color);
        toast({ type: "success", title: `Label "${clean}" diperbarui` });
      } else {
        await api.createLabel(clean, color);
        toast({ type: "success", title: `Label "${clean}" dibuat & disinkronkan ke WA` });
      }
      resetForm();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan label",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSyncFromWa = async () => {
    setSyncing(true);
    try {
      const res = await api.syncLabels();
      toast({
        type: "success",
        title: `Sinkronisasi selesai (${res.labels.length} label)`,
        description: "Label dari WhatsApp HP & WA Web berhasil ditarik.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal sinkron dari WA",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleDeleteConfirmed = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteLabel(deleteTarget.id);
      if (editingId === deleteTarget.id) resetForm();
      toast({ type: "info", title: `Label "${deleteTarget.name}" dihapus` });
      setDeleteTarget(null);
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus label",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setDeleting(false);
    }
  };

  return createPortal(
    <div className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4">
      <div className="animate-sheet-up sm:animate-popover-up max-h-[88dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5">
        <div className="flex items-center justify-between border-b border-border pb-3">
          <div>
            <h3 className="text-sm font-semibold">Kelola Label WhatsApp</h3>
            <p className="text-xs text-muted-foreground">
              Perubahan label otomatis tersinkron ke WhatsApp HP &amp; WA Web.
            </p>
          </div>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void handleSyncFromWa()}
              disabled={syncing}
              className="h-7 gap-1.5 text-xs"
            >
              <RefreshCw className={`h-3 w-3 ${syncing ? "animate-spin" : ""}`} />
              {syncing ? "Menyinkronkan..." : "Sinkron dari WA"}
            </Button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Form Create / Edit */}
        <form onSubmit={handleSubmit} className="mt-4 space-y-3 rounded-lg border border-border bg-secondary/20 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold">
              {editingId ? "Ubah Label" : "Tambah Label Baru"}
            </span>
            {editingId && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-muted-foreground underline hover:text-foreground"
              >
                Batal ubah
              </button>
            )}
          </div>

          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Contoh: Orderan baru, Prospek, Lunas..."
          />

          <div className="space-y-1.5">
            <span className="text-[11px] text-muted-foreground">Pilih Warna:</span>
            <div className="flex flex-wrap gap-1.5">
              {WA_LABEL_COLORS.slice(0, 12).map((hex, idx) => (
                <button
                  key={hex}
                  type="button"
                  onClick={() => setColor(idx)}
                  style={{ backgroundColor: hex }}
                  className={`h-5 w-5 rounded-full transition-transform ${
                    color === idx ? "scale-110 ring-2 ring-foreground ring-offset-2 ring-offset-card" : ""
                  }`}
                />
              ))}
            </div>
          </div>

          <Button type="submit" size="sm" className="w-full" disabled={submitting || !name.trim()}>
            <Plus className="h-3.5 w-3.5" />
            {editingId ? "Simpan Perubahan" : "Buat Label Baru"}
          </Button>
        </form>

        {/* List Existing */}
        <div className="mt-4 max-h-60 space-y-1.5 overflow-y-auto">
          {labels.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Belum ada label tersinkron. Buat label baru di atas atau buat dari HP.
            </p>
          ) : (
            labels.map((label) => (
              <div
                key={label.id}
                className="flex items-center justify-between rounded-md border border-border px-3 py-2"
              >
                <div className="flex items-center gap-2.5">
                  <span
                    className="h-3 w-3 shrink-0 rounded-full"
                    style={{ backgroundColor: getLabelColorHex(label.color) }}
                  />
                  <span className="text-sm font-medium">{label.name}</span>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Ubah label"
                    onClick={() => {
                      setEditingId(label.id);
                      setName(label.name);
                      setColor(label.color);
                    }}
                    className="rounded p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Hapus label"
                    onClick={() => setDeleteTarget(label)}
                    className="rounded p-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title={`Hapus Label "${deleteTarget?.name ?? ""}"?`}
        description="Label ini akan dihapus dari WhatsApp (HP & WA Web) dan dilepas dari seluruh chat terkait."
        confirmLabel="Ya, Hapus Label"
        variant="danger"
        loading={deleting}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleDeleteConfirmed()}
      />
    </div>,
    document.body
  );
}
