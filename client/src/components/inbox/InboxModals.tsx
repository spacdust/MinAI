import { createPortal } from "react-dom";
import { Trash2, UserPlus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBackHandler } from "@/lib/mobileBackNav";
import type { Lead } from "@/types";

interface InboxModalsProps {
  selectedLead: Lead | null;
  confirmSaveContact: boolean;
  setConfirmSaveContact: (v: boolean) => void;
  savingContact: boolean;
  onSaveContact: () => Promise<void>;
  confirmDelete: boolean;
  setConfirmDelete: (v: boolean) => void;
  onDeleteChat: () => Promise<void>;
  previewImageUrl: string | null;
  setPreviewImageUrl: (url: string | null) => void;
}

export function InboxModals({
  selectedLead,
  confirmSaveContact,
  setConfirmSaveContact,
  savingContact,
  onSaveContact,
  confirmDelete,
  setConfirmDelete,
  onDeleteChat,
  previewImageUrl,
  setPreviewImageUrl,
}: InboxModalsProps) {
  useBackHandler(Boolean(selectedLead && confirmSaveContact), () => {
    if (!savingContact) setConfirmSaveContact(false);
  });
  useBackHandler(Boolean(selectedLead && confirmDelete), () => setConfirmDelete(false));
  useBackHandler(Boolean(previewImageUrl), () => setPreviewImageUrl(null));

  return (
    <>
      {selectedLead &&
        confirmSaveContact &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !savingContact && setConfirmSaveContact(false)}
          >
            <div
              className="animate-sheet-up sm:animate-popover-up w-full max-w-sm rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">
                    {selectedLead.contact_saved_at
                      ? "Perbarui Kontak di WhatsApp?"
                      : "Simpan Kontak ke WhatsApp?"}
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Kontak{" "}
                    <span className="font-semibold text-foreground">
                      {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                    </span>{" "}
                    (<span className="font-mono">{selectedLead.phone}</span>) akan disimpan ke buku kontak WhatsApp perangkat utama.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingContact}
                  onClick={() => setConfirmSaveContact(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingContact}
                  onClick={() => void onSaveContact()}
                >
                  {savingContact ? "Menyimpan..." : "Ya, Simpan ke WA"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {selectedLead &&
        confirmDelete &&
        createPortal(
          <div className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4">
            <div className="animate-sheet-up sm:animate-popover-up w-full max-w-sm rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-card-foreground shadow-xl sm:rounded-xl sm:pb-5">
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-destructive/10 p-2 text-destructive">
                  <Trash2 className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">Hapus Chat Permanen?</h4>
                  <p className="text-xs text-muted-foreground">
                    Seluruh riwayat percakapan dan data pelanggan{" "}
                    <span className="font-semibold text-foreground">
                      {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                    </span>{" "}
                    akan dihapus permanen dan tidak bisa dikembalikan.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setConfirmDelete(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => void onDeleteChat()}
                >
                  Ya, Hapus Permanen
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {previewImageUrl &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
            onClick={() => setPreviewImageUrl(null)}
          >
            <button
              type="button"
              onClick={() => setPreviewImageUrl(null)}
              className="absolute right-4 top-4 rounded-full bg-black/60 p-2 text-white hover:bg-black"
            >
              <X className="h-5 w-5" />
            </button>
            <img
              src={previewImageUrl}
              alt="Pratinjau gambar"
              className="max-h-[90vh] max-w-[90vw] rounded-lg object-contain shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            />
          </div>,
          document.body
        )}
    </>
  );
}
