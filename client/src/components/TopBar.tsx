import { useLayoutEffect, useRef, useState } from "react";
import { Activity, Menu } from "lucide-react";
import { QueueMonitorDrawer } from "@/components/QueueMonitorDrawer";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { WA_STATUS_LABELS } from "@/utils/labels";
import type { Account, NavTab, WaStatusSnapshot } from "@/types";

interface TopBarProps {
  activeTab: NavTab;
  accounts: Account[];
  activeAccountId: number;
  onSwitchAccount: (id: number) => void;
  waState: WaStatusSnapshot;
  botEnabled: boolean;
  onToggleBot: (enabled: boolean) => void;
  crmAiEnabled: boolean;
  onToggleCrmAi: (enabled: boolean) => void;
  onOpenSettings: () => void;
  onOpenMobileMenu?: () => void;
  hideOnMobile?: boolean;
}

const TAB_TITLES: Record<NavTab, { title: string; subtitle: string }> = {
  overview: {
    title: "Ringkasan",
    subtitle: "Pantau performa chat masuk, prospek iklan Facebook, & kesiapan bot",
  },
  inbox: {
    title: "Kotak Masuk",
    subtitle: "Pantau percakapan langsung dan ambil alih chat kapan saja",
  },
  leads: {
    title: "Data Pelanggan",
    subtitle: "Direktori nomor WhatsApp, biodata, label WA, status simpan kontak, & ekspor data",
  },
  followup: {
    title: "Follow-Up",
    subtitle: "Pantau antrean, metrik konversi, dan jadwal follow-up chat yang belum closing",
  },
  crm: {
    title: "CRM Pelanggan",
    subtitle: "Dashboard metrik repeat order, daftar pelanggan, dan jadwal CRM (1–30 hari)",
  },
  broadcast: {
    title: "Broadcasting",
    subtitle: "Kirim pesan massal terjadwal ke pelanggan dengan jeda aman",
  },
  knowledge: {
    title: "Produk & Aturan",
    subtitle: "Atur katalog produk, aturan CS, FAQ, dan uji coba di simulator",
  },
  settings: {
    title: "Pengaturan",
    subtitle: "Koneksi WhatsApp, konfigurasi API Key AI, dan perilaku bot",
  },
  logs: {
    title: "Log Aktivitas",
    subtitle: "Riwayat aktivitas Admin, Bot AI, & Sistem per nomor WhatsApp",
  },
};

export function TopBar({
  activeTab,
  accounts,
  activeAccountId,
  onSwitchAccount,
  waState,
  botEnabled,
  onToggleBot,
  crmAiEnabled,
  onToggleCrmAi,
  onOpenSettings,
  onOpenMobileMenu,
  hideOnMobile = false,
}: TopBarProps) {
  const info = TAB_TITLES[activeTab];
  const [queueMonitorOpen, setQueueMonitorOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const activeAccountName = accounts.find((a) => a.id === activeAccountId)?.name;
  const buttonRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const [pillStyle, setPillStyle] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    const container = switcherRef.current;
    const activeBtn = buttonRefs.current.get(activeAccountId);
    if (!container || !activeBtn) {
      setPillStyle((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    const updatePill = () => {
      setPillStyle({
        left: activeBtn.offsetLeft,
        width: activeBtn.offsetWidth,
        ready: true,
      });
    };
    updatePill();
    window.addEventListener("resize", updatePill);
    return () => window.removeEventListener("resize", updatePill);
  }, [activeAccountId, accounts]);

  return (
    <header
      className={cn(
        "shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border bg-card px-3.5 py-2 pt-safe sm:flex-wrap sm:gap-3 sm:px-6 sm:py-3.5",
        hideOnMobile ? "hidden lg:flex" : "flex"
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {onOpenMobileMenu && (
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Buka menu navigasi"
            className="hidden rounded-lg border border-border bg-secondary/40 p-2 text-foreground hover:bg-accent sm:inline-flex xl:hidden"
          >
            <Menu className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold leading-tight sm:text-base">{info.title}</h2>
          <p className="hidden truncate text-xs text-muted-foreground sm:block">{info.subtitle}</p>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 sm:w-auto sm:flex-wrap sm:gap-2.5">
        {accounts.length > 1 && (
          <div
            ref={switcherRef}
            className="relative hidden items-center gap-1 rounded-lg border border-border bg-muted p-1 sm:inline-flex"
          >
            {pillStyle.ready && (
              <span
                aria-hidden="true"
                className="pointer-events-none absolute top-1 bottom-1 left-0 rounded-md bg-card shadow-xs ring-1 ring-border/70 transition-[transform,width] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)]"
                style={{
                  width: `${pillStyle.width}px`,
                  transform: `translate3d(${pillStyle.left}px, 0, 0)`,
                }}
              />
            )}
            {accounts.map((acc, idx) => {
              const isActive = acc.id === activeAccountId;
              const status = isActive ? waState.status : (acc.waState?.status ?? "disconnected");
              return (
                <button
                  key={acc.id}
                  ref={(el) => {
                    if (el) buttonRefs.current.set(acc.id, el);
                    else buttonRefs.current.delete(acc.id);
                  }}
                  type="button"
                  onClick={() => onSwitchAccount(acc.id)}
                  title={idx < 9 ? `${acc.name} (Alt+${idx + 1})` : acc.name}
                  className={cn(
                    "relative z-10 inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-colors duration-200 active:scale-[0.97]",
                    isActive
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground hover:text-foreground"
                  )}
                >
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full transition-colors duration-200",
                      status === "connected"
                        ? "bg-emerald-500"
                        : status === "qr" || status === "connecting"
                          ? "bg-amber-500"
                          : "bg-rose-500"
                    )}
                  />
                  <span className="max-w-28 truncate">{acc.name}</span>
                </button>
              );
            })}
          </div>
        )}
        <button
          type="button"
          onClick={() => setQueueMonitorOpen(true)}
          title="Pantau antrean pengiriman global (Reply AI, Follow-Up, CRM, & Broadcast)"
          aria-label="Monitor Antrean Global"
          className="flex h-6 shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 px-2 text-[10px] font-medium transition-colors hover:bg-accent sm:h-auto sm:gap-1.5 sm:px-2.5 sm:py-1 sm:text-xs"
        >
          <Activity className="h-3 w-3 text-primary sm:h-3.5 sm:w-3.5" />
          <span className="hidden sm:inline">Antrean</span>
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          title={
            waState.status === "connected"
              ? `WA: ${waState.phone ?? "Terhubung"}`
              : `WA: ${WA_STATUS_LABELS[waState.status]}`
          }
          className="flex h-6 shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 px-2 text-[10px] font-medium transition-colors hover:bg-accent sm:h-auto sm:gap-2 sm:px-3 sm:py-1 sm:text-xs"
        >
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full sm:h-2 sm:w-2",
              waState.status === "connected"
                ? "bg-emerald-500"
                : waState.status === "qr" || waState.status === "connecting"
                  ? "bg-amber-500"
                  : "bg-rose-500"
            )}
          />
          <span className="sm:hidden">WA</span>
          <span className="hidden sm:inline">
            WA:{" "}
            {waState.status === "connected"
              ? waState.phone ?? "Terhubung"
              : WA_STATUS_LABELS[waState.status]}
          </span>
        </button>

        <div
          title="Balas otomatis AI untuk prospek baru / chat non-CRM"
          className="flex h-6 shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 pl-2 pr-0.5 sm:h-auto sm:gap-2 sm:px-2.5 sm:py-1"
        >
          <span className="whitespace-nowrap text-[10px] font-medium sm:hidden">AI</span>
          <span className="hidden whitespace-nowrap text-xs font-medium sm:inline">AI Akuisisi</span>
          <Badge variant={botEnabled ? "default" : "secondary"} className="hidden px-1.5 py-0 text-[10px] sm:inline-flex">
            {botEnabled ? "AKTIF" : "OFF"}
          </Badge>
          <Switch checked={botEnabled} onCheckedChange={onToggleBot} label="Aktifkan AI Akuisisi" compactOnMobile />
        </div>

        <div
          title="Balas otomatis AI khusus pelanggan yang terdaftar di CRM"
          className="flex h-6 shrink-0 items-center gap-1 rounded-full border border-border bg-secondary/50 pl-2 pr-0.5 sm:h-auto sm:gap-2 sm:px-2.5 sm:py-1"
        >
          <span className="whitespace-nowrap text-[10px] font-medium sm:hidden">CRM</span>
          <span className="hidden whitespace-nowrap text-xs font-medium sm:inline">AI CRM</span>
          <Badge variant={crmAiEnabled ? "default" : "secondary"} className="hidden px-1.5 py-0 text-[10px] sm:inline-flex">
            {crmAiEnabled ? "AKTIF" : "OFF"}
          </Badge>
          <Switch checked={crmAiEnabled} onCheckedChange={onToggleCrmAi} label="Aktifkan AI CRM" compactOnMobile />
        </div>
      </div>

      {queueMonitorOpen && (
        <QueueMonitorDrawer
          open={queueMonitorOpen}
          onClose={() => setQueueMonitorOpen(false)}
          accountName={activeAccountName}
        />
      )}
    </header>
  );
}
