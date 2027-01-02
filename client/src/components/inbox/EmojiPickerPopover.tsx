import { useEffect, useMemo, useRef, useState } from "react";
import { Search, Smile } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

interface EmojiCategory {
  id: string;
  label: string;
  icon: string;
  emojis: Array<{ char: string; keywords: string }>;
}

const EMOJI_CATEGORIES: EmojiCategory[] = [
  {
    id: "frequent",
    label: "Populer",
    icon: "😊",
    emojis: [
      { char: "😊", keywords: "senyum ramah smile" },
      { char: "🙏", keywords: "terima kasih maaf mohon please thanks" },
      { char: "🙏🏻", keywords: "terima kasih maaf mohon" },
      { char: "👍", keywords: "oke mantap bagus setuju thumbs" },
      { char: "❤️", keywords: "hati cinta love" },
      { char: "😂", keywords: "ketawa lucu laugh" },
      { char: "😍", keywords: "suka keren love" },
      { char: "🥳", keywords: "selamat promo party" },
      { char: "🔥", keywords: "laris hot promo fire" },
      { char: "✨", keywords: "spesial baru sparkle" },
      { char: "🎉", keywords: "selamat diskon congrats" },
      { char: "✅", keywords: "berhasil oke ceklist done" },
      { char: "📦", keywords: "paket kirim order box" },
      { char: "🚚", keywords: "kirim kurir pengiriman delivery" },
      { char: "💰", keywords: "harga bayar uang promo" },
      { char: "⚡", keywords: "cepat kilat flash" },
    ],
  },
  {
    id: "faces",
    label: "Ekspresi",
    icon: "😀",
    emojis: [
      { char: "😀", keywords: "senang ketawa happy" },
      { char: "😃", keywords: "ceria senang" },
      { char: "😄", keywords: "senyum lebar" },
      { char: "😁", keywords: "nyengir" },
      { char: "😅", keywords: "waduh canggung" },
      { char: "🤣", keywords: "ngakak lucu" },
      { char: "😉", keywords: "kedip wink" },
      { char: "🥰", keywords: "sayang ramah" },
      { char: "🤩", keywords: "kagum keren" },
      { char: "😋", keywords: "enak lezat yummy" },
      { char: "🤗", keywords: "peluk hangat" },
      { char: "🤔", keywords: "mikir tanya" },
      { char: "😌", keywords: "lega tenang" },
      { char: "😔", keywords: "maaf sedih" },
      { char: "😢", keywords: "nangis sedih" },
      { char: "😭", keywords: "sedih banget" },
      { char: "😮", keywords: "kaget wow" },
      { char: "😇", keywords: "baik tulus" },
    ],
  },
  {
    id: "gestures",
    label: "Tangan",
    icon: "👋",
    emojis: [
      { char: "👋", keywords: "halo hai dadah wave" },
      { char: "👌", keywords: "oke sip" },
      { char: "✌️", keywords: "peace" },
      { char: "🤞", keywords: "semoga" },
      { char: "👏", keywords: "tepuk tangan mantap" },
      { char: "🙌", keywords: "hore mantap" },
      { char: "🤝", keywords: "deal sepakat kerjasama" },
      { char: "💪", keywords: "semangat kuat" },
      { char: "👉", keywords: "klik lihat kanan" },
      { char: "👇", keywords: "bawah form isi" },
      { char: "☝️", keywords: "atas" },
      { char: "🫶", keywords: "hati sayang" },
      { char: "💚", keywords: "hijau wa love" },
      { char: "🧡", keywords: "oranye love" },
    ],
  },
  {
    id: "shop",
    label: "Produk & Order",
    icon: "🛒",
    emojis: [
      { char: "🛒", keywords: "keranjang belanja order" },
      { char: "🛍️", keywords: "belanja tas shopping" },
      { char: "🎁", keywords: "hadiah bonus gratis gift" },
      { char: "🏷️", keywords: "diskon harga tag promo" },
      { char: "💳", keywords: "transfer bayar payment" },
      { char: "💵", keywords: "cash cod uang" },
      { char: "🧾", keywords: "struk nota invoice" },
      { char: "📍", keywords: "alamat lokasi shareloc" },
      { char: "📞", keywords: "telpon kontak wa" },
      { char: "⏰", keywords: "jam waktu tunggu" },
      { char: "📅", keywords: "tanggal jadwal" },
      { char: "📷", keywords: "foto gambar" },
      { char: "🍈", keywords: "durian buah" },
      { char: "🍽️", keywords: "makan siap saji" },
    ],
  },
  {
    id: "symbols",
    label: "Simbol",
    icon: "✔️",
    emojis: [
      { char: "✔️", keywords: "centang cek" },
      { char: "☑️", keywords: "centang kotak" },
      { char: "❌", keywords: "batal salah silang" },
      { char: "❗", keywords: "penting seru" },
      { char: "❓", keywords: "tanya" },
      { char: "⭐", keywords: "bintang favorit" },
      { char: "🌟", keywords: "bintang spesial" },
      { char: "💯", keywords: "100 persen mantap" },
      { char: "🔔", keywords: "notif pengingat" },
      { char: "📌", keywords: "pin penting catatan" },
      { char: "➡️", keywords: "panah lanjut" },
      { char: "🔹", keywords: "poin bullet" },
    ],
  },
];

export function EmojiPickerPopover({
  onSelectEmoji,
  disabled = false,
}: {
  onSelectEmoji: (emoji: string) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [activeCat, setActiveCat] = useState("frequent");
  const [search, setSearch] = useState("");
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const displayedEmojis = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (q) {
      const seen = new Set<string>();
      const matches: string[] = [];
      for (const cat of EMOJI_CATEGORIES) {
        for (const item of cat.emojis) {
          if (seen.has(item.char)) continue;
          if (item.keywords.includes(q) || item.char.includes(q)) {
            seen.add(item.char);
            matches.push(item.char);
          }
        }
      }
      return matches;
    }
    return (
      EMOJI_CATEGORIES.find((c) => c.id === activeCat)?.emojis.map((e) => e.char) ?? []
    );
  }, [activeCat, search]);

  return (
    <div ref={containerRef} className="relative">
      <Button
        type="button"
        variant="outline"
        size="icon"
        title="Sisipkan emoji WhatsApp"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="h-9 w-9 rounded-full sm:rounded-md"
      >
        <Smile className="h-4 w-4" />
      </Button>

      {open && (
        <div className="animate-popover-up fixed inset-x-3 bottom-16 z-40 rounded-xl border border-border bg-card p-2.5 shadow-xl sm:absolute sm:inset-x-auto sm:bottom-12 sm:left-0 sm:w-72">
          <div className="relative mb-2">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari emoji (senyum, promo, paket...)"
              className="h-7.5 pl-8 text-xs"
            />
          </div>

          {!search.trim() && (
            <div className="mb-2 flex items-center gap-1 border-b border-border pb-1.5">
              {EMOJI_CATEGORIES.map((cat) => (
                <button
                  key={cat.id}
                  type="button"
                  title={cat.label}
                  onClick={() => setActiveCat(cat.id)}
                  className={`flex-1 rounded-md py-1 text-sm transition-colors ${
                    activeCat === cat.id
                      ? "bg-primary/15 ring-1 ring-primary/40"
                      : "hover:bg-accent"
                  }`}
                >
                  {cat.icon}
                </button>
              ))}
            </div>
          )}

          <div className="grid max-h-48 grid-cols-8 gap-1 overflow-y-auto">
            {displayedEmojis.length === 0 ? (
              <p className="col-span-8 py-4 text-center text-xs text-muted-foreground">
                Emoji tidak ditemukan
              </p>
            ) : (
              displayedEmojis.map((char) => (
                <button
                  key={char}
                  type="button"
                  onClick={() => {
                    onSelectEmoji(char);
                  }}
                  className="flex h-8 w-8 items-center justify-center rounded-md text-lg transition-transform hover:scale-110 hover:bg-accent"
                >
                  {char}
                </button>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
