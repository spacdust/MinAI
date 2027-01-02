import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Forward, Loader2, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useBackHandler } from "@/lib/mobileBackNav";
import {
  parseCourierGroupsFromSettings,
  type CourierGroupTarget,
} from "@/lib/courierGroups";
import { api } from "@/services/api";

interface ForwardCourierGroupModalProps {
  open: boolean;
  preview: string;
  loading?: boolean;
  onCancel: () => void;
  onConfirm: (selectedGroupJids: string[]) => void | Promise<void>;
}

export function ForwardCourierGroupModal({
  open,
  preview,
  loading = false,
  onCancel,
  onConfirm,
}: ForwardCourierGroupModalProps) {
  useBackHandler(open, () => {
    if (!loading) onCancel();
  });
  const [groups, setGroups] = useState<CourierGroupTarget[]>([]);
  const [selectedJids, setSelectedJids] = useState<string[]>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);

  useEffect(() => {
    if (!open) return;
    let active = true;
    const cached = api.getCachedSettings();
    if (cached) {
      const parsed = parseCourierGroupsFromSettings(cached.settings);
      setGroups(parsed);
      setSelectedJids(parsed.length === 1 ? [parsed[0].jid] : []);
      setLoadingGroups(false);
    } else {
      setLoadingGroups(true);
    }
    void api
      .getSettings(!cached)
      .then((res) => {
        if (!active) return;
        const parsed = parseCourierGroupsFromSettings(res.settings);
        setGroups(parsed);
        if (!cached) {
          setSelectedJids(parsed.length === 1 ? [parsed[0].jid] : []);
        }
      })
      .catch(() => {
        if (!active || cached) return;
        setGroups([]);
        setSelectedJids([]);
      })
      .finally(() => {
        if (active) setLoadingGroups(false);
      });
    return () => {
      active = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !loading) onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, loading, onCancel]);

  if (!open || typeof document === "undefined") return null;

  const toggleJid = (jid: string) => {
    setSelectedJids((prev) =>
      prev.includes(jid) ? prev.filter((item) => item !== jid) : [...prev, jid]
    );
  };

  const allSelected = groups.length > 0 && selectedJids.length === groups.length;

  return createPortal(
    <div
      className="animate-backdrop-fade fixed inset-0 z-[100] flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
      onClick={() => {
        if (!loading) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        className="animate-sheet-up sm:animate-popover-up relative w-full max-w-md rounded-t-2xl border border-border bg-card p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-2xl sm:pb-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary">
            <Forward className="h-4 w-4" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <h3 className="text-sm font-semibold text-foreground">Teruskan ke Grup Kurir</h3>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Pilih satu atau beberapa grup WhatsApp tujuan untuk mengirim pesan ini.
            </p>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={onCancel}
            aria-label="Tutup dialog"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground whitespace-pre-wrap">
          {preview.slice(0, 220)}
          {preview.length > 220 ? "..." : ""}
        </div>

        <div className="mt-4 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Users className="h-3.5 w-3.5 text-primary" />
              Grup Tujuan ({selectedJids.length}/{groups.length})
            </span>
            {groups.length > 1 && (
              <button
                type="button"
                disabled={loading}
                onClick={() =>
                  setSelectedJids(allSelected ? [] : groups.map((g) => g.jid))
                }
                className="text-[11px] font-medium text-primary hover:underline"
              >
                {allSelected ? "Batal Pilih Semua" : "Pilih Semua"}
              </button>
            )}
          </div>

          {loadingGroups ? (
            <div className="flex items-center justify-center gap-2 rounded-lg border border-border py-5 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Memuat daftar grup...
            </div>
          ) : groups.length === 0 ? (
            <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-3 text-xs text-amber-700 dark:text-amber-300">
              Belum ada grup WhatsApp yang dipilih. Silakan atur daftar grup di menu{" "}
              <span className="font-semibold">Pengaturan &rarr; Grup WA Kurir</span>.
            </div>
          ) : (
            <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-border bg-background/50 p-1.5">
              {groups.map((g) => {
                const checked = selectedJids.includes(g.jid);
                return (
                  <button
                    key={g.jid}
                    type="button"
                    disabled={loading}
                    onClick={() => toggleJid(g.jid)}
                    className={`flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                      checked
                        ? "bg-primary/10 text-foreground"
                        : "text-muted-foreground hover:bg-accent hover:text-foreground"
                    }`}
                  >
                    <span
                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-input bg-background"
                      }`}
                    >
                      {checked && <Check className="h-3 w-3" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                      {g.name}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading}
            onClick={onCancel}
          >
            Batal
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={loading || loadingGroups || selectedJids.length === 0}
            onClick={() => void onConfirm(selectedJids)}
          >
            {loading
              ? "Mengirim..."
              : selectedJids.length > 1
              ? `Teruskan (${selectedJids.length} Grup)`
              : "Ya, Teruskan"}
          </Button>
        </div>
      </div>
    </div>,
    document.body
  );
}
