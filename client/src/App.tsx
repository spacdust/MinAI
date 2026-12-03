import { useEffect, useState } from "react";
import { HistorySyncBanner, type HistorySyncBannerData } from "@/components/HistorySyncBanner";
import { Sidebar } from "@/components/Sidebar";
import { TopBar } from "@/components/TopBar";
import { ToastProvider, useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { InboxPage } from "@/pages/InboxPage";
import { KnowledgePage } from "@/pages/KnowledgePage";
import { LeadsOrdersPage } from "@/pages/LeadsOrdersPage";
import { CrmPage } from "@/pages/CrmPage";
import { OverviewPage } from "@/pages/OverviewPage";
import { SettingsPage } from "@/pages/SettingsPage";
import { api } from "@/services/api";
import type { DashboardStats, Lead, Message, NavTab, Order, WaLabel, WaStatusSnapshot } from "@/types";

const VALID_TABS: NavTab[] = ["overview", "inbox", "leads", "crm", "knowledge", "settings"];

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
  const [historySync, setHistorySync] = useState<HistorySyncBannerData | null>(null);
  const [incomingMessage, setIncomingMessage] = useState<{
    leadId: number;
    message: Message;
  } | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("theme") === "dark";
  });

  const [visitedTabs, setVisitedTabs] = useState<Set<NavTab>>(() => new Set([activeTab]));

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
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

    const syncAll = () => {
      void api.getWaStatus().then(setWaState).catch(() => {});
      void api
        .getHistorySyncState()
        .then((hs) => {
          if (hs.active && hs.progress < 100) {
            setHistorySync(hs);
          } else {
            setHistorySync(null);
          }
        })
        .catch(() => {});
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
    };

    syncAll();

    const socket = getSocket();

    const onConnect = () => {
      syncAll();
    };

    const onWaStatus = (payload: {
      status: WaStatusSnapshot["status"];
      phone?: string | null;
      name?: string | null;
    }) => {
      setWaState((prev) => ({
        status: payload.status,
        qr: payload.status === "qr" ? prev.qr : null,
        phone: payload.phone ?? null,
        name: payload.name ?? null,
      }));
    };

    const onWaQr = (payload: { qr: string }) => {
      setWaState((prev) => ({ ...prev, status: "qr", qr: payload.qr }));
    };

    const onLeadUpdated = ({ lead }: { lead: Lead }) => {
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
    };

    const onLabelsUpdated = ({ labels }: { labels: WaLabel[] }) => {
      setWaLabels(labels);
    };

    const onLeadDeleted = ({ leadId }: { leadId: number }) => {
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      refreshStats();
    };

    const onChatMessage = (payload: { leadId: number; message: Message }) => {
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
      refreshStats();
    };

    const onOrderCreated = ({ order }: { order: Order }) => {
      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      refreshStats();
      toast({
        type: "success",
        title: "Order Baru Tercatat!",
        description: `${order.customer_name} — ${order.items_summary}`,
      });
    };

    const onOrderUpdated = ({ order }: { order: Order }) => {
      setOrders((prev) => prev.map((o) => (o.id === order.id ? order : o)));
      refreshStats();
    };

    const onSettingsUpdated = ({ settings }: { settings: Record<string, string> }) => {
      setBotEnabled(settings.bot_enabled !== "false");
      if (settings.llm_api_key?.trim()) {
        setLlmReady(true);
      }
    };

    let historySyncTimer: ReturnType<typeof setTimeout> | null = null;
    let hideBannerTimer: ReturnType<typeof setTimeout> | null = null;
    let lastNotifiedTotal = -1;
    const onHistorySynced = (payload: {
      active?: boolean;
      progress?: number;
      isLatest?: boolean;
      totalBytes?: number;
      totalContacts?: number;
      totalMessages?: number;
      chunks?: number;
      syncType?: string;
      contactsSynced?: number;
      messagesInserted?: number;
      source?: string;
    }) => {
      if (historySyncTimer) clearTimeout(historySyncTimer);
      historySyncTimer = setTimeout(() => {
        void api.getLeads({ limit: 150 }).then((r) => setLeads(r.leads)).catch(() => {});
        refreshStats();
      }, 450);

      if (payload.source === "history") {
        const pct = payload.progress ?? (payload.isLatest ? 100 : 20);
        const finished = Boolean(payload.isLatest) || !payload.active || pct >= 100;
        const totalContacts = payload.totalContacts ?? payload.contactsSynced ?? 0;
        const totalMessages = payload.totalMessages ?? payload.messagesInserted ?? 0;

        setHistorySync({
          active: !finished,
          progress: finished ? 100 : pct,
          isLatest: finished,
          totalBytes: payload.totalBytes ?? 0,
          totalContacts,
          totalMessages,
          chunks: payload.chunks ?? 1,
          syncType: payload.syncType ?? "HISTORY",
        });

        if (hideBannerTimer) clearTimeout(hideBannerTimer);
        if (finished) {
          const signature = totalContacts + totalMessages;
          if (signature > 0 && signature !== lastNotifiedTotal) {
            lastNotifiedTotal = signature;
            toast({
              type: "success",
              title: "Semua Data Sudah Sinkron",
              description: `${totalContacts.toLocaleString("id-ID")} kontak & ${totalMessages.toLocaleString("id-ID")} riwayat pesan berhasil disinkronkan.`,
            });
          }
          hideBannerTimer = setTimeout(() => {
            setHistorySync(null);
          }, 1500);
        }
      }
    };

    const onBotEscalation = (payload: { phone: string; reason: string }) => {
      toast({
        type: "info",
        title: "Butuh Penanganan Admin",
        description: `${payload.phone}: ${payload.reason}`,
      });
    };

    const onWaCall = (payload: { phone: string; isVideo: boolean }) => {
      toast({
        type: "info",
        title: payload.isVideo ? "Panggilan Video Masuk" : "Panggilan Suara Masuk",
        description: `${payload.phone} mencoba menelepon (tercatat di chat).`,
      });
    };

    const onDataCleared = () => {
      setLeads([]);
      refreshStats();
    };

    socket.on("connect", onConnect);
    socket.on("wa:status", onWaStatus);
    socket.on("wa:qr", onWaQr);
    socket.on("lead:updated", onLeadUpdated);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("lead:deleted", onLeadDeleted);
    socket.on("chat:message", onChatMessage);
    socket.on("order:created", onOrderCreated);
    socket.on("order:updated", onOrderUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("history:synced", onHistorySynced);
    socket.on("data:cleared", onDataCleared);
    socket.on("bot:escalation", onBotEscalation);
    socket.on("wa:call", onWaCall);

    return () => {
      if (historySyncTimer) clearTimeout(historySyncTimer);
      if (hideBannerTimer) clearTimeout(hideBannerTimer);
      socket.off("connect", onConnect);
      socket.off("wa:status", onWaStatus);
      socket.off("wa:qr", onWaQr);
      socket.off("lead:updated", onLeadUpdated);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("lead:deleted", onLeadDeleted);
      socket.off("chat:message", onChatMessage);
      socket.off("order:created", onOrderCreated);
      socket.off("order:updated", onOrderUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("history:synced", onHistorySynced);
      socket.off("data:cleared", onDataCleared);
      socket.off("bot:escalation", onBotEscalation);
      socket.off("wa:call", onWaCall);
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
      <HistorySyncBanner data={historySync} onDismiss={() => setHistorySync(null)} />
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
          {visitedTabs.has("overview") && (
            <div className={activeTab === "overview" ? "animate-page-enter" : "hidden"}>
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
            </div>
          )}

          {visitedTabs.has("inbox") && (
            <div className={activeTab === "inbox" ? "animate-page-enter" : "hidden"}>
              <InboxPage
                leads={leads}
                waLabels={waLabels}
                onLeadUpdated={handleLeadUpdated}
                onLeadDeleted={handleLeadDeleted}
                incomingMessage={incomingMessage}
              />
            </div>
          )}

          {visitedTabs.has("leads") && (
            <div className={activeTab === "leads" ? "animate-page-enter" : "hidden"}>
              <LeadsOrdersPage onOrderUpdated={handleOrderUpdated} />
            </div>
          )}

          {visitedTabs.has("crm") && (
            <div className={activeTab === "crm" ? "animate-page-enter" : "hidden"}>
              <CrmPage />
            </div>
          )}

          {visitedTabs.has("knowledge") && (
            <div className={activeTab === "knowledge" ? "animate-page-enter" : "hidden"}>
              <KnowledgePage />
            </div>
          )}

          {visitedTabs.has("settings") && (
            <div className={activeTab === "settings" ? "animate-page-enter" : "hidden"}>
              <SettingsPage
                waState={waState}
                onConnectWa={async () => {
                  try {
                    await api.connectWa();
                    const latest = await api.getWaStatus();
                    setWaState(latest);
                  } catch (err) {
                    toast({
                      type: "error",
                      title: "Gagal memulai koneksi WhatsApp",
                      description: err instanceof Error ? err.message : undefined,
                    });
                  }
                }}
                onLogoutWa={async (clearData = false) => {
                  try {
                    const res = await api.logoutWa(clearData);
                    const latest = await api.getWaStatus();
                    setWaState(latest);
                    toast({
                      type: "info",
                      title: clearData
                        ? "Sesi direset & data kontak/chat dihapus"
                        : "Sesi WhatsApp direset",
                      description: clearData && res.cleared
                        ? `${res.cleared.leadsDeleted} kontak & ${res.cleared.messagesDeleted} pesan dibersihkan. Silakan scan QR ulang.`
                        : "Silakan klik Buat QR & Hubungkan untuk scan ulang.",
                    });
                  } catch (err) {
                    toast({
                      type: "error",
                      title: "Gagal mereset sesi WhatsApp",
                      description: err instanceof Error ? err.message : undefined,
                    });
                  }
                }}
              />
            </div>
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
