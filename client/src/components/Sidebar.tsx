import {
  BookOpen,
  LayoutDashboard,
  MessageSquare,
  Moon,
  Settings,
  ShoppingBag,
  Sun,
  Users,
} from "lucide-react";
import { MinAiLogo } from "@/components/MinAiLogo";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { WA_STATUS_LABELS } from "@/utils/labels";
import type { NavTab, WaConnectionStatus } from "@/types";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  waStatus: WaConnectionStatus;
  needHumanCount: number;
  darkMode: boolean;
  onToggleDarkMode: (enabled: boolean) => void;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "Ringkasan", icon: LayoutDashboard },
  { id: "inbox", label: "Kotak Masuk", icon: MessageSquare },
  { id: "leads", label: "List Kontak", icon: ShoppingBag },
  { id: "crm", label: "CRM", icon: Users },
  { id: "knowledge", label: "Produk & Aturan", icon: BookOpen },
  { id: "settings", label: "Pengaturan", icon: Settings },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  waStatus,
  needHumanCount,
  darkMode,
  onToggleDarkMode,
}: SidebarProps) {
  return (
    <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-card">
      <div className="flex items-center gap-3 border-b border-border px-5 py-4">
        <MinAiLogo className="h-9 w-9 shrink-0 shadow-xs" />
        <div className="min-w-0">
          <h1 className="truncate text-sm font-semibold">MinAI</h1>
          <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
            <span
              className={cn(
                "h-2 w-2 rounded-full",
                waStatus === "connected"
                  ? "bg-emerald-500"
                  : waStatus === "qr" || waStatus === "connecting"
                    ? "bg-amber-500"
                    : "bg-rose-500"
              )}
            />
            <span>{WA_STATUS_LABELS[waStatus]}</span>
          </div>
        </div>
      </div>

      <nav className="flex-1 space-y-1 p-3">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectTab(item.id)}
              className={cn(
                "flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors",
                active
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4" />
                {item.label}
              </span>
              {item.id === "inbox" && needHumanCount > 0 && (
                <Badge variant="destructive" className="h-5 px-1.5 text-[10px]">
                  {needHumanCount}
                </Badge>
              )}
            </button>
          );
        })}
      </nav>

      <div className="space-y-3 border-t border-border p-4">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-2 text-xs font-medium text-foreground">
            {darkMode ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            Mode Gelap
          </span>
          <Switch
            checked={darkMode}
            onCheckedChange={onToggleDarkMode}
            label="Aktifkan mode gelap"
          />
        </div>
        <div className="text-xs text-muted-foreground">Mesin WA &amp; AI Otomatis</div>
      </div>
    </aside>
  );
}
