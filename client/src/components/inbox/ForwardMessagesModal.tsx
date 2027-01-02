import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Forward, Loader2, Search, Users, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useBackHandler } from "@/lib/mobileBackNav";
import { cn } from "@/lib/utils";
import type { Lead } from "@/types";

export function ForwardMessagesModal({
  open,
  messageCount,
  leads,
  currentLeadId,
  loading,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  messageCount: number;
  leads: Lead[];
  currentLeadId?: number | null;
  loading: boolean;
  onCancel: () => void;
  onConfirm: (targetLeadIds: number[]) => Promise<void> | void;
}) {
  useBackHandler(open, () => {
    if (!loading) onCancel();
  });
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());

  const filteredLeads = useMemo(() => {
    const q = query.trim().toLowerCase();
    return leads
      .filter((l) => l.id !== currentLeadId)
      .filter((l) => {
        if (!q) return true;
        const name = (l.custom_name || l.push_name || "").toLowerCase();
        return name.includes(q) || l.phone.toLowerCase().includes(q);
      })
      .slice(0, 80);
  }, [leads, currentLeadId, query]);

  if (!open || typeof document === "undefined") return null;

  const toggleId = (id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleSubmit = async () => {
    if (selectedIds.size === 0 || loading) return;
    await onConfirm(Array.from(selectedIds));
    setSelectedIds(new Set());
    setQuery("");
  };

  return createPortal(
    <div className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
      <div className="animate-sheet-up sm:animate-popover-up flex max-h-[85dvh] w-full max-w-md flex-col rounded-t-2xl border border-border bg-card pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-xl sm:pb-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Forward className="h-4 w-4 text-primary" />
            <div>
              <h3 className="text-sm font-semibold">Teruskan {messageCount} Pesan</h3>
              <p className="text-[11px] text-muted-foreground">
                Pilih kontak atau grup WhatsApp tujuan
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={loading}
            onClick={() => {
              setSelectedIds(new Set());
              setQuery("");
              onCancel();
            }}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="border-b border-border p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Cari nama kontak, nomor, atau grup..."
              className="h-8 pl-8 text-[13px] sm:text-xs"
              autoFocus
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-border/60">
          {filteredLeads.length === 0 ? (
            <p className="py-8 text-center text-xs text-muted-foreground">
              Tidak ada kontak/grup yang cocok.
            </p>
          ) : (
            filteredLeads.map((lead) => {
              const checked = selectedIds.has(lead.id);
              const isGroup = lead.jid.endsWith("@g.us");
              const title = lead.custom_name || lead.push_name || lead.phone;
              return (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => toggleId(lead.id)}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-accent/50",
                    checked && "bg-primary/10"
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {isGroup && <Users className="h-3.5 w-3.5 shrink-0 text-teal-500" />}
                      <p className="truncate text-xs font-medium">{title}</p>
                    </div>
                    <p className="truncate text-[11px] text-muted-foreground">{lead.phone}</p>
                  </div>
                  <div
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded border",
                      checked
                        ? "border-primary bg-primary text-primary-foreground"
                        : "border-muted-foreground/40"
                    )}
                  >
                    {checked && <Check className="h-3 w-3" />}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
          <span className="text-xs text-muted-foreground">
            {selectedIds.size} tujuan dipilih
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loading}
              onClick={() => {
                setSelectedIds(new Set());
                setQuery("");
                onCancel();
              }}
            >
              Batal
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={selectedIds.size === 0 || loading}
              onClick={() => void handleSubmit()}
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Forward className="h-3.5 w-3.5" />}
              Kirim Terusan
            </Button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
