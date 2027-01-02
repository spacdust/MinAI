import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ImagePlus, Loader2, Pencil, Plus, Settings2, Trash2, X, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { api } from "@/services/api";

export interface QuickReplyTemplate {
  id: string;
  shortcut: string;
  title: string;
  content: string;
  imageUrl?: string;
}

export const DEFAULT_QUICK_REPLIES: QuickReplyTemplate[] = [
  {
    id: "qr-format",
    shortcut: "format",
    title: "Format Order",
    content:
      "Boleh dibantu isi format ordernya ya kak:\n- Nama Penerima:\n- No HP:\n- Alamat Lengkap:\n- Pesanan & Jumlah:\n- Pembayaran (Transfer / COD):",
  },
  {
    id: "qr-ongkir",
    shortcut: "ongkir",
    title: "Cek Ongkir",
    content: "Boleh info kecamatan/kelurahan tujuan pengirimannya kak, biar kami cekkan ongkirnya ya 😊",
  },
  {
    id: "qr-proses",
    shortcut: "proses",
    title: "Pesanan Diproses",
    content: "Siap kak, pesanan sudah kami catat dan sedang diproses ya. Terima kasih 🙏",
  },
];

export function parseQuickReplies(raw: string | undefined): QuickReplyTemplate[] {
  if (!raw) return DEFAULT_QUICK_REPLIES;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_QUICK_REPLIES;
    const valid = parsed.filter(
      (item): item is QuickReplyTemplate =>
        Boolean(item) &&
        typeof item.shortcut === "string" &&
        typeof item.content === "string" &&
        item.shortcut.trim().length > 0 &&
        (item.content.trim().length > 0 ||
          (typeof item.imageUrl === "string" && item.imageUrl.trim().length > 0))
    );
    return valid;
  } catch {
    return DEFAULT_QUICK_REPLIES;
  }
}

export function normalizeShortcut(val: string): string {
  return val
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "");
}

interface QuickRepliesPopoverProps {
  templates: QuickReplyTemplate[];
  slashQuery: string | null;
  selectedIndex: number;
  onSelectTemplate: (tpl: QuickReplyTemplate) => void;
  onOpenManager: () => void;
  onClosePopover: () => void;
}

export function QuickRepliesPopover({
  templates,
  slashQuery,
  selectedIndex,
  onSelectTemplate,
  onOpenManager,
  onClosePopover,
}: QuickRepliesPopoverProps) {
  if (slashQuery === null) return null;

  const q = slashQuery.toLowerCase();
  const filtered = templates.filter(
    (t) =>
      t.shortcut.toLowerCase().includes(q) ||
      t.title.toLowerCase().includes(q) ||
      t.content.toLowerCase().includes(q)
  );

  return (
    <div className="absolute bottom-full left-3 right-3 z-50 mb-2 max-w-xl rounded-xl border border-border bg-card p-2 text-card-foreground shadow-xl">
      <div className="mb-1.5 flex items-center justify-between border-b border-border/60 px-2 pb-1.5">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
          <Zap className="h-3.5 w-3.5 text-amber-500" />
          Balasan Cepat {q ? `(/${q})` : "(ketik kata kunci atau pilih)"}
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onOpenManager}
            className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-accent"
          >
            <Settings2 className="h-3 w-3" />
            Kelola
          </button>
          <button
            type="button"
            onClick={onClosePopover}
            className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground hover:bg-accent"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      {filtered.length === 0 ? (
        <p className="px-2 py-3 text-center text-xs text-muted-foreground">
          Tidak ada template yang cocok. Klik <b>Kelola</b> untuk menambah template baru.
        </p>
      ) : (
        <div className="max-h-56 space-y-0.5 overflow-y-auto">
          {filtered.map((tpl, idx) => {
            const active = idx === selectedIndex;
            return (
              <button
                key={tpl.id}
                type="button"
                onClick={() => onSelectTemplate(tpl)}
                className={cn(
                  "flex w-full flex-col items-start rounded-lg px-2.5 py-2 text-left transition-colors",
                  active ? "bg-primary/15 text-foreground" : "hover:bg-accent/70"
                )}
              >
                <div className="flex w-full items-center gap-2">
                  <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
                    /{tpl.shortcut}
                  </span>
                  <span className="truncate text-xs font-medium text-foreground">{tpl.title}</span>
                  {tpl.imageUrl && (
                    <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                      📷 Gambar
                    </span>
                  )}
                </div>
                {tpl.content && (
                  <p className="mt-0.5 line-clamp-1 w-full text-[11px] text-muted-foreground">
                    {tpl.content}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

interface QuickRepliesManagerModalProps {
  open: boolean;
  templates: QuickReplyTemplate[];
  saving: boolean;
  onClose: () => void;
  onSaveTemplates: (next: QuickReplyTemplate[]) => Promise<void>;
}

export function QuickRepliesManagerModal({
  open,
  templates,
  saving,
  onClose,
  onSaveTemplates,
}: QuickRepliesManagerModalProps) {
  const [draftList, setDraftList] = useState<QuickReplyTemplate[]>(templates);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [shortcut, setShortcut] = useState("");
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [uploadingImg, setUploadingImg] = useState(false);

  useEffect(() => {
    if (open) {
      setDraftList(templates);
      setEditingId(null);
      setShortcut("");
      setTitle("");
      setContent("");
      setImageUrl("");
    }
  }, [open, templates]);

  if (!open) return null;

  const handleUploadImage = async (file: File | undefined) => {
    if (!file) return;
    setUploadingImg(true);
    try {
      const res = await api.uploadKnowledgeImage(file);
      setImageUrl(res.imageUrl);
    } catch {
      // ignore
    } finally {
      setUploadingImg(false);
    }
  };

  const handleSaveItem = async () => {
    const cleanShortcut = normalizeShortcut(shortcut);
    const cleanContent = content.trim();
    const cleanImageUrl = imageUrl.trim();
    if (!cleanShortcut || (!cleanContent && !cleanImageUrl)) return;

    const cleanTitle = title.trim() || `/${cleanShortcut}`;
    let next: QuickReplyTemplate[];
    if (editingId) {
      next = draftList.map((item) =>
        item.id === editingId
          ? {
              ...item,
              shortcut: cleanShortcut,
              title: cleanTitle,
              content: cleanContent,
              ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : { imageUrl: undefined }),
            }
          : item
      );
    } else {
      next = [
        ...draftList.filter((item) => item.shortcut !== cleanShortcut),
        {
          id: `qr-${Date.now()}`,
          shortcut: cleanShortcut,
          title: cleanTitle,
          content: cleanContent,
          ...(cleanImageUrl ? { imageUrl: cleanImageUrl } : {}),
        },
      ];
    }
    setDraftList(next);
    setEditingId(null);
    setShortcut("");
    setTitle("");
    setContent("");
    setImageUrl("");
    await onSaveTemplates(next);
  };

  const handleDelete = async (id: string) => {
    const next = draftList.filter((item) => item.id !== id);
    setDraftList(next);
    await onSaveTemplates(next);
  };

  return createPortal(
    <div className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4">
      <div className="animate-sheet-up sm:animate-popover-up flex max-h-[88dvh] w-full max-w-lg flex-col rounded-t-2xl border border-border bg-card pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-2xl sm:rounded-xl sm:pb-0">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex items-center gap-2">
            <Zap className="h-4 w-4 text-amber-500" />
            <h3 className="text-sm font-semibold">Kelola Balasan Cepat (/)</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          <div className="space-y-2 rounded-lg border border-border bg-secondary/20 p-3">
            <p className="text-xs font-medium">
              {editingId ? "Edit Template" : "Tambah Template Baru"}
            </p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input
                value={shortcut}
                onChange={(e) => setShortcut(e.target.value)}
                placeholder="Shortcut (mis. rek, ongkir)"
                className="text-xs"
              />
              <Input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Judul singkat (mis. Info Rekening)"
                className="text-xs"
              />
            </div>
            <textarea
              rows={3}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="Isi pesan / caption gambar (bisa pakai {cs} atau {nama})..."
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-[13px] leading-snug outline-none focus:border-primary sm:text-xs"
            />
            <p className="text-[11px] text-muted-foreground">
              Variabel otomatis: <code>{"{cs}"}</code> = nama CS aktif, <code>{"{nama}"}</code> = nama pelanggan.
            </p>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-medium hover:bg-accent">
                  {uploadingImg ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ImagePlus className="h-3.5 w-3.5 text-primary" />
                  )}
                  {imageUrl ? "Ganti Gambar" : "Lampirkan Gambar (Opsional)"}
                  <input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    disabled={uploadingImg}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.currentTarget.value = "";
                      void handleUploadImage(f);
                    }}
                  />
                </label>
                {imageUrl && (
                  <div className="flex items-center gap-1.5 rounded-md border border-border bg-background p-1">
                    <img
                      src={imageUrl}
                      alt="Preview"
                      className="h-7 w-7 rounded object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => setImageUrl("")}
                      className="rounded p-0.5 text-muted-foreground hover:text-destructive"
                      title="Hapus gambar"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                )}
              </div>
              <div className="flex justify-end gap-2">
                {editingId && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setEditingId(null);
                      setShortcut("");
                      setTitle("");
                      setContent("");
                      setImageUrl("");
                    }}
                  >
                    Batal Edit
                  </Button>
                )}
                <Button
                  type="button"
                  size="sm"
                  disabled={
                    saving ||
                    uploadingImg ||
                    !normalizeShortcut(shortcut) ||
                    (!content.trim() && !imageUrl.trim())
                  }
                  onClick={() => void handleSaveItem()}
                >
                  <Plus className="h-3.5 w-3.5" />
                  {editingId ? "Simpan Perubahan" : "Tambah Template"}
                </Button>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            {draftList.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Belum ada template balasan cepat.
              </p>
            ) : (
              draftList.map((tpl) => (
                <div
                  key={tpl.id}
                  className="flex items-start justify-between gap-2 rounded-lg border border-border bg-background/60 p-2.5 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-primary">
                        /{tpl.shortcut}
                      </span>
                      <span className="font-medium text-foreground">{tpl.title}</span>
                    </div>
                    {tpl.imageUrl && (
                      <div className="mt-1.5">
                        <img
                          src={tpl.imageUrl}
                          alt={tpl.title}
                          className="h-14 w-14 rounded-md border border-border object-cover"
                        />
                      </div>
                    )}
                    {tpl.content && (
                      <p className="mt-1 whitespace-pre-wrap text-[11px] text-muted-foreground">
                        {tpl.content}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <button
                      type="button"
                      title="Edit"
                      onClick={() => {
                        setEditingId(tpl.id);
                        setShortcut(tpl.shortcut);
                        setTitle(tpl.title);
                        setContent(tpl.content);
                        setImageUrl(tpl.imageUrl ?? "");
                      }}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Hapus"
                      disabled={saving}
                      onClick={() => void handleDelete(tpl.id)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}
