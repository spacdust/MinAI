import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { WA_STATUS_LABELS } from "@/utils/labels";
import type { NavTab, WaStatusSnapshot } from "@/types";

interface TopBarProps {
  activeTab: NavTab;
  waState: WaStatusSnapshot;
  botEnabled: boolean;
  onToggleBot: (enabled: boolean) => void;
  onOpenSettings: () => void;
}

const TAB_TITLES: Record<NavTab, { title: string; subtitle: string }> = {
  overview: {
    title: "Ringkasan",
    subtitle: "Pantau performa prospek iklan Facebook & kesiapan bot",
  },
  inbox: {
    title: "Kotak Masuk",
    subtitle: "Pantau percakapan langsung dan ambil alih chat kapan saja",
  },
  leads: {
    title: "List Kontak",
    subtitle: "Daftar kontak pelanggan WhatsApp, label daftar, dan ekspor kontak",
  },
  crm: {
    title: "CRM Pelanggan",
    subtitle: "Kelola repeat order terjadwal (1–30 hari) & daftar kontak pelanggan",
  },
  knowledge: {
    title: "Produk & Aturan",
    subtitle: "Atur katalog produk, aturan CS, FAQ, dan uji coba di simulator",
  },
  settings: {
    title: "Pengaturan",
    subtitle: "Koneksi WhatsApp, konfigurasi API Key AI, dan perilaku bot",
  },
};

export function TopBar({
  activeTab,
  waState,
  botEnabled,
  onToggleBot,
  onOpenSettings,
}: TopBarProps) {
  const info = TAB_TITLES[activeTab];

  return (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-border bg-card px-6 py-3.5">
      <div>
        <h2 className="text-base font-semibold leading-tight">{info.title}</h2>
        <p className="text-xs text-muted-foreground">{info.subtitle}</p>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex items-center gap-2 rounded-full border border-border bg-secondary/50 px-3 py-1 text-xs font-medium transition-colors hover:bg-accent"
        >
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              waState.status === "connected"
                ? "bg-emerald-500"
                : waState.status === "qr" || waState.status === "connecting"
                  ? "bg-amber-500"
                  : "bg-rose-500"
            )}
          />
          <span>
            WA:{" "}
            {waState.status === "connected"
              ? waState.phone ?? "Terhubung"
              : WA_STATUS_LABELS[waState.status]}
          </span>
        </button>

        <div className="flex items-center gap-2 rounded-full border border-border bg-secondary/50 px-3 py-1">
          <span className="text-xs font-medium">Balas Otomatis</span>
          <Badge variant={botEnabled ? "default" : "secondary"} className="px-1.5 py-0 text-[10px]">
            {botEnabled ? "AKTIF" : "NONAKTIF"}
          </Badge>
          <Switch checked={botEnabled} onCheckedChange={onToggleBot} label="Aktifkan balas otomatis" />
        </div>
      </div>
    </header>
  );
}
