import { useMemo, useState } from "react";
import {
  AlertCircle,
  Bot,
  ChevronRight,
  Inbox,
  Lightbulb,
  MailOpen,
  MessageSquare,
  Shuffle,
  Sparkles,
  Users,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface InboxTip {
  badge: string;
  title: string;
  body: string;
}

const INBOX_TIPS: InboxTip[] = [
  {
    badge: "Kecepatan Balas",
    title: "Ketik / untuk Balasan Cepat",
    body: "Tekan tombol / di kolom pesan untuk membuka daftar Balasan Cepat lengkap dengan variabel otomatis {nama} dan {cs}.",
  },
  {
    badge: "Navigasi Pintar",
    title: "Pin Tab Favorit di Bar Filter",
    body: "Klik kanan tab CRM, Follow-Up, atau Grup (atau tekan-tahan di HP) untuk menempelkannya langsung di bar utama Kotak Masuk.",
  },
  {
    badge: "Koordinasi AI",
    title: "Anti Tabrakan Admin & Bot AI",
    body: "Setiap kali Anda membalas langsung dari HP maupun Dashboard, AI otomatis dijeda sementara agar jawaban tidak ganda.",
  },
  {
    badge: "Prioritas Closing",
    title: "Pantau Tab Butuh Admin Secara Berkala",
    body: "Chat di Butuh Admin atau CRM Butuh Admin berisi permintaan rekening/QRIS, area khusus, atau keluhan yang siap ditangani tim CS.",
  },
  {
    badge: "Promo Broadcast",
    title: "Cek Badge Batas Waktu Promo",
    body: "Badge hijau Promo di header chat menandakan harga promo masih berlaku untuk pelanggan tersebut dan otomatis kembali normal saat habis.",
  },
  {
    badge: "Kirim Media",
    title: "Drag & Drop Foto/Dokumen Langsung",
    body: "Tarik file gambar, video, atau PDF langsung ke jendela chat yang terbuka untuk mengirimkannya beserta caption tanpa klik berulang.",
  },
  {
    badge: "Format Rapi",
    title: "Shift + Enter untuk Baris Baru",
    body: "Gunakan Shift + Enter saat ingin menyusun daftar harga atau format alamat bertingkat, lalu tekan Enter untuk langsung mengirim.",
  },
  {
    badge: "Antrean Live",
    title: "Cek Monitor Antrean Global di TopBar",
    body: "Ingin tahu kapan gelombang Follow-Up & CRM berikutnya jalan? Buka ikon pulsa hijau di TopBar untuk memantau antrean real-time.",
  },
];

function getTimeGreetingId(): { greeting: string; subline: string } {
  const hour = new Date().getHours();
  if (hour >= 4 && hour < 11) {
    return {
      greeting: "Selamat Pagi, Tim CS!",
      subline: "Siap menyambut prospek baru dan closing lebih banyak hari ini.",
    };
  }
  if (hour >= 11 && hour < 15) {
    return {
      greeting: "Selamat Siang, Tim CS!",
      subline: "Jaga respons tetap hangat dan cek chat yang butuh perhatian admin.",
    };
  }
  if (hour >= 15 && hour < 18) {
    return {
      greeting: "Selamat Sore, Tim CS!",
      subline: "Waktu tepat menindaklanjuti prospek hangat sebelum jam tutup.",
    };
  }
  return {
    greeting: "Selamat Malam, Tim CS!",
    subline: "AI tetap siaga melayani pelanggan; pilih chat di kiri kapan saja.",
  };
}

interface InboxWelcomeStateProps {
  totalChats: number;
  needHumanCount: number;
  unreadCount: number;
  botEnabled: boolean;
  crmAiEnabled: boolean;
  onSelectQuickFilter: (target: "need_human" | "unread" | "all") => void;
}

export function InboxWelcomeState({
  totalChats,
  needHumanCount,
  unreadCount,
  botEnabled,
  crmAiEnabled,
  onSelectQuickFilter,
}: InboxWelcomeStateProps) {
  const [tipIdx, setTipIdx] = useState<number>(() =>
    Math.floor(Math.random() * INBOX_TIPS.length)
  );
  const { greeting, subline } = useMemo(() => getTimeGreetingId(), []);
  const tip = INBOX_TIPS[tipIdx] ?? INBOX_TIPS[0];

  const pickRandomTip = () => {
    setTipIdx((prev) => {
      if (INBOX_TIPS.length <= 1) return 0;
      let next = prev;
      while (next === prev) {
        next = Math.floor(Math.random() * INBOX_TIPS.length);
      }
      return next;
    });
  };

  return (
    <div className="relative flex flex-1 flex-col items-center justify-center overflow-y-auto p-6 text-center">
      {/* Subtle Ambient Accent Glow */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="animate-orb-float absolute left-1/4 top-1/4 h-56 w-56 rounded-full bg-primary/10 blur-3xl" />
        <div className="animate-orb-float-reverse absolute bottom-1/4 right-1/4 h-56 w-56 rounded-full bg-sky-500/10 blur-3xl" />
      </div>

      <div className="animate-chat-pane-enter relative w-full max-w-md space-y-5">
        {/* Welcome Hero */}
        <div className="flex flex-col items-center space-y-2.5">
          <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-primary/25 bg-primary/10 text-primary shadow-sm">
            <span className="absolute inset-0 animate-ping rounded-2xl bg-primary/15 [animation-duration:3s]" />
            <MessageSquare className="relative h-6 w-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-bold tracking-tight text-foreground sm:text-lg">
              {greeting}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">{subline}</p>
            <p className="text-[11px] font-medium text-primary/90">
              Pilih salah satu percakapan di sebelah kiri untuk mulai membuka chat.
            </p>
          </div>
        </div>

        {/* Interactive Quick Inbox Pulse Cards */}
        <div className="grid grid-cols-3 gap-2 text-left">
          <button
            type="button"
            onClick={() => onSelectQuickFilter("need_human")}
            className={cn(
              "group rounded-xl border p-2.5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-sm",
              needHumanCount > 0
                ? "border-rose-500/35 bg-rose-500/5 hover:border-rose-500/60"
                : "border-border bg-card/80 hover:border-primary/40"
            )}
          >
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Butuh Admin</span>
              <AlertCircle
                className={cn(
                  "h-3.5 w-3.5",
                  needHumanCount > 0 ? "text-rose-500" : "text-muted-foreground/60"
                )}
              />
            </div>
            <p
              className={cn(
                "mt-1 text-base font-bold tabular-nums",
                needHumanCount > 0 ? "text-rose-500" : "text-foreground"
              )}
            >
              {needHumanCount}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onSelectQuickFilter("unread")}
            className={cn(
              "group rounded-xl border p-2.5 transition-all duration-200 hover:-translate-y-0.5 hover:shadow-sm",
              unreadCount > 0
                ? "border-amber-500/35 bg-amber-500/5 hover:border-amber-500/60"
                : "border-border bg-card/80 hover:border-primary/40"
            )}
          >
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Belum Dibaca</span>
              <MailOpen
                className={cn(
                  "h-3.5 w-3.5",
                  unreadCount > 0 ? "text-amber-500" : "text-muted-foreground/60"
                )}
              />
            </div>
            <p
              className={cn(
                "mt-1 text-base font-bold tabular-nums",
                unreadCount > 0 ? "text-amber-500" : "text-foreground"
              )}
            >
              {unreadCount}
            </p>
          </button>

          <button
            type="button"
            onClick={() => onSelectQuickFilter("all")}
            className="group rounded-xl border border-border bg-card/80 p-2.5 transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-sm"
          >
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>Daftar Chat</span>
              <Users className="h-3.5 w-3.5 text-primary/70" />
            </div>
            <p className="mt-1 text-base font-bold tabular-nums text-foreground">
              {totalChats.toLocaleString("id-ID")}
            </p>
          </button>
        </div>

        {/* Interactive Random Tip Card */}
        <div className="rounded-2xl border border-border/80 bg-card/90 p-4 text-left shadow-sm backdrop-blur-sm">
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-semibold text-primary">
              <Lightbulb className="h-3 w-3" />
              Tips CS • {tip.badge}
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={pickRandomTip}
                title="Acak tip lain"
                className="inline-flex items-center gap-1 rounded-md border border-border bg-background/70 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <Shuffle className="h-3 w-3" />
                Acak Tips
              </button>
              <button
                type="button"
                onClick={() => setTipIdx((i) => (i + 1) % INBOX_TIPS.length)}
                title="Tip berikutnya"
                aria-label="Tip inbox berikutnya"
                className="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border bg-background/70 text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div key={tipIdx} className="animate-subtle-fade space-y-1">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
              <Sparkles className="h-3.5 w-3.5 shrink-0 text-primary" />
              {tip.title}
            </p>
            <p className="text-[11.5px] leading-relaxed text-muted-foreground">{tip.body}</p>
          </div>
        </div>

        {/* Status & Shortcuts Footer */}
        <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Bot className={cn("h-3 w-3", botEnabled ? "text-emerald-500" : "text-muted-foreground")} />
            AI Akuisisi: <strong className="text-foreground">{botEnabled ? "ON" : "OFF"}</strong>
          </span>
          <span>&bull;</span>
          <span className="inline-flex items-center gap-1">
            <Inbox className={cn("h-3 w-3", crmAiEnabled ? "text-violet-500" : "text-muted-foreground")} />
            AI CRM: <strong className="text-foreground">{crmAiEnabled ? "ON" : "OFF"}</strong>
          </span>
        </div>
      </div>
    </div>
  );
}
