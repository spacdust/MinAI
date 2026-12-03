import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { InboxPage } from "@/pages/InboxPage";
import { KnowledgePage } from "@/pages/KnowledgePage";
import { LeadsOrdersPage } from "@/pages/LeadsOrdersPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { api } from "@/services/api";
import type { DashboardStats, Lead, Message, NavTab, Order, WaLabel, WaStatusSnapshot } from "@/types";

const VALID_TABS: NavTab[] = ["overview", "inbox", "leads", "knowledge", "settings"];

function getInitialTab(): NavTab {
  if (typeof window === "undefined") return "overview";
  const hashTab = window.location.hash.replace("#", "") as NavTab;
  if (VALID_TABS.includes(hashTab)) return hashTab;
  const savedTab = localStorage.getItem("minai_active_tab") as NavTab | null;
  if (savedTab && VALID_TABS.includes(savedTab)) return savedTab;
  return "overview";
}

function DashboardShell() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [waState, setWaState] = useState<WaStatusSnapshot>({
    status: "disconnected",
    qr: null,
    phone: null,
    name: null,
  });
  const [leads, setLeads] = useState<Lead[]>([]);
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [botEnabled, setBotEnabled] = useState(true);
  const [llmReady, setLlmReady] = useState(false);
  const [incomingMessage, setIncomingMessage] = useState<{
    leadId: number;
    message: Message;
  } | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("theme") === "dark";
  });

  useEffect(() => {
    localStorage.setItem("minai_active_tab", activeTab);
    if (window.location.hash !== `#${activeTab}`) {
      window.history.replaceState(null, "", `#${activeTab}`);
    }
  }, [activeTab]);

  useEffect(() => {
    const onHashChange = () => {
      const hashTab = window.location.hash.replace("#", "") as NavTab;
      if (VALID_TABS.includes(hashTab)) {
        setActiveTab(hashTab);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  useEffect(() => {
    const refreshStats = () => {
      void api.getStats().then(setStats).catch(() => {});
    };

    void api.getWaStatus().then(setWaState).catch(() => {});
    void api.getLeads({ limit: 150 }).then((r) => setLeads(r.leads)).catch(() => {});
    void api.getLabels().then((r) => setWaLabels(r.labels)).catch(() => {});
    void api.getOrders({ limit: 100 }).then((r) => setOrders(r.orders)).catch(() => {});
    refreshStats();
    void api
      .getSettings()
      .then((r) => {
        setBotEnabled(r.settings.bot_enabled !== "false");
        setLlmReady(Boolean(r.settings.llm_api_key?.trim() || r.meta?.hasEnvDefaultKey));
      })
      .catch(() => {});

    const socket = io();

    socket.on(
      "wa:status",
      (payload: { status: WaStatusSnapshot["status"]; phone?: string | null; name?: string | null }) => {
        setWaState((prev) => ({
          status: payload.status,
          qr: payload.status === "qr" ? prev.qr : null,
          phone: payload.phone ?? null,
          name: payload.name ?? null,
        }));
      }
    );

    socket.on("wa:qr", (payload: { qr: string }) => {
      setWaState((prev) => ({ ...prev, status: "qr", qr: payload.qr }));
    });

    socket.on("lead:updated", ({ lead }: { lead: Lead }) => {
      setLeads((prev) => {
        const existing = prev.find((l) => l.id === lead.id);
        const merged: Lead = {
          ...lead,
          last_sender: lead.last_sender ?? existing?.last_sender ?? null,
          last_message_preview:
            lead.last_message_preview ?? existing?.last_message_preview ?? null,
          labels: lead.labels ?? existing?.labels ?? [],
        };
        return [merged, ...prev.filter((l) => l.id !== lead.id)];
      });
      refreshStats();
    });

    socket.on("labels:updated", ({ labels }: { labels: WaLabel[] }) => {
      setWaLabels(labels);
    });

    socket.on("lead:deleted", ({ leadId }: { leadId: number }) => {
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      refreshStats();
    });

    socket.on("chat:message", (payload: { leadId: number; message: Message }) => {
      setIncomingMessage(payload);
      setLeads((prev) =>
        prev.map((l) =>
          l.id === payload.leadId
            ? {
                ...l,
                last_sender: payload.message.sender_type,
                last_message_preview: payload.message.content,
              }
            : l
        )
      );
    });

    socket.on("order:created", ({ order }: { order: Order }) => {
      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      refreshStats();
      toast({
        type: "success",
        title: "Order Baru Tercatat!",
        description: `${order.customer_name} — ${order.items_summary}`,
      });
    });

    socket.on("bot:escalation", (payload: { phone: string; reason: string }) => {
      toast({
        type: "info",
        title: "Butuh Penanganan Admin",
        description: `${payload.phone}: ${payload.reason}`,
      });
    });

    socket.on("wa:call", (payload: { phone: string; isVideo: boolean }) => {
      toast({
        type: "info",
        title: payload.isVideo ? "Panggilan Video Masuk" : "Panggilan Suara Masuk",
        description: `${payload.phone} mencoba menelepon (tercatat di chat).`,
      });
    });

    return () => {
      socket.disconnect();
    };
  }, [toast]);

  const handleToggleBot = async (enabled: boolean) => {
    setBotEnabled(enabled);
    await api.updateSettings({ bot_enabled: String(enabled) });
    toast({
      type: "info",
      title: enabled ? "Balas Otomatis AI Diaktifkan" : "Balas Otomatis AI Dimatikan",
    });
  };

  const handleLeadUpdated = (updated: Lead) => {
    setLeads((prev) =>
      prev.map((l) =>
        l.id === updated.id
          ? {
              ...updated,
              last_sender: updated.last_sender ?? l.last_sender ?? null,
              last_message_preview:
                updated.last_message_preview ?? l.last_message_preview ?? null,
            }
          : l
      )
    );
  };

  const handleLeadDeleted = (leadId: number) => {
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    void api.getStats().then(setStats).catch(() => {});
  };

  const handleOrderUpdated = (updated: Order) => {
    setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
  };

  const needHumanCount = stats?.needHumanCount ?? leads.filter((l) => l.status === "NEED_HUMAN").length;

  return (
    <div className="flex h-screen overflow-hidden bg-secondary/30 text-foreground">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        waStatus={waState.status}
        needHumanCount={needHumanCount}
        darkMode={darkMode}
        onToggleDarkMode={setDarkMode}
      />

      <div className="flex flex-1 flex-col overflow-hidden">
        <TopBar
          activeTab={activeTab}
          waState={waState}
          botEnabled={botEnabled}
          onToggleBot={handleToggleBot}
          onOpenSettings={() => setActiveTab("settings")}
        />

        <main className="flex-1 overflow-y-auto p-6">
          {activeTab === "overview" && (
            <OverviewPage
              waState={waState}
              leads={leads}
              orders={orders}
              stats={stats}
              llmReady={llmReady}
              onOpenSettings={() => setActiveTab("settings")}
              onOpenKnowledge={() => setActiveTab("knowledge")}
              onOpenInbox={() => setActiveTab("inbox")}
            />
          )}

          {activeTab === "inbox" && (
            <InboxPage
              leads={leads}
              waLabels={waLabels}
              onLeadUpdated={handleLeadUpdated}
              onLeadDeleted={handleLeadDeleted}
              incomingMessage={incomingMessage}
            />
          )}

          {activeTab === "leads" && (
            <LeadsOrdersPage onOrderUpdated={handleOrderUpdated} />
          )}

          {activeTab === "knowledge" && <KnowledgePage />}

          {activeTab === "settings" && (
            <SettingsPage
              waState={waState}
              onConnectWa={() => void api.connectWa()}
              onLogoutWa={() => void api.logoutWa()}
            />
          )}
        </main>
      </div>
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <DashboardShell />
    </ToastProvider>
  );
}

export default App;
