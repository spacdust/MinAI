import {
  Clock,
  Contact,
  LayoutDashboard,
  Menu,
  MessageSquare,
  Repeat,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type { NavTab } from "@/types";

interface MobileBottomNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  onOpenMenu: () => void;
  needHumanCount: number;
  crmNeedHumanCount: number;
  unreadCount: number;
}

const SECONDARY_TABS = new Set<NavTab>(["broadcast", "knowledge", "settings", "logs"]);

export function MobileBottomNav({
  activeTab,
  onSelectTab,
  onOpenMenu,
  needHumanCount,
  crmNeedHumanCount,
  unreadCount,
}: MobileBottomNavProps) {
  const inboxNeedHumanTotal = needHumanCount + crmNeedHumanCount;
  const inboxBadge = inboxNeedHumanTotal > 0 ? inboxNeedHumanTotal : unreadCount;
  const inboxBadgeColor: "emerald" | "rose" | "orange" =
    needHumanCount > 0 ? "rose" : crmNeedHumanCount > 0 ? "orange" : "emerald";

  const items: Array<{
    id: NavTab | "menu";
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    badgeColor?: "emerald" | "rose" | "orange";
  }> = [
    { id: "overview", label: "Ringkasan", icon: LayoutDashboard },
    {
      id: "inbox",
      label: "Masuk",
      icon: MessageSquare,
      badge: inboxBadge,
      badgeColor: inboxBadgeColor,
    },
    { id: "leads", label: "Pelanggan", icon: Contact },
    { id: "followup", label: "Follow-Up", icon: Clock },
    { id: "crm", label: "CRM", icon: Repeat },
    { id: "menu", label: "Menu", icon: Menu },
  ];

  return (
    <nav
      aria-label="Navigasi bawah mobile"
      className="fixed inset-x-0 bottom-0 z-30 flex shrink-0 items-stretch justify-around border-t border-border bg-card/95 px-1 pt-1 shadow-[0_-4px_20px_rgba(0,0,0,0.06)] backdrop-blur-md pb-safe xl:hidden dark:shadow-[0_-4px_20px_rgba(0,0,0,0.35)]"
    >
      {items.map((item) => {
        const Icon = item.icon;
        const isActive =
          item.id === "menu" ? SECONDARY_TABS.has(activeTab) : activeTab === item.id;
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              if (item.id === "menu") onOpenMenu();
              else onSelectTab(item.id);
            }}
            className={cn(
              "relative flex min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[10px] font-medium transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] focus-visible:outline-none active:scale-95",
              isActive ? "text-primary" : "text-muted-foreground hover:text-foreground"
            )}
          >
            <div
              className={cn(
                "relative flex h-7 w-10 items-center justify-center rounded-full transition-all duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]",
                isActive ? "scale-100 bg-primary/15" : "scale-95 bg-transparent"
              )}
            >
              <Icon className={cn("h-[18px] w-[18px]", isActive && "stroke-[2.25]")} />
              {(item.badge ?? 0) > 0 && (
                <span
                  className={cn(
                    "absolute -right-1 -top-0.5 inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-none text-white tabular-nums ring-1 ring-card",
                    item.badgeColor === "rose"
                      ? "bg-rose-500"
                      : item.badgeColor === "orange"
                        ? "bg-orange-500"
                        : "bg-emerald-600"
                  )}
                >
                  {(item.badge ?? 0) > 99 ? "99+" : item.badge}
                </span>
              )}
            </div>
            <span className="max-w-full truncate leading-tight">{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
