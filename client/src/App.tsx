import { Component, type ErrorInfo, type ReactNode, Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { HistorySyncBanner, type HistorySyncBannerData } from "@/components/HistorySyncBanner";
import { LoginScreen } from "@/components/LoginScreen";
import { MobileBottomNav } from "@/components/MobileBottomNav";
import { Sidebar } from "@/components/Sidebar";
import {
  JUST_UPDATED_SESSION_KEY,
  loadUpdateSession,
  saveUpdateSession,
  SystemUpdateScreen,
  type SystemUpdateLaunchPayload,
} from "@/components/SystemUpdateScreen";
import { TopBar } from "@/components/TopBar";
import { ToastProvider, useToast } from "@/components/ui/toast";
import {
  configureMobileBackNav,
  isMobileBackHashSuppressed,
  recordTabNavigation,
  syncHistoryHashForTab,
  useBackHandler,
} from "@/lib/mobileBackNav";
import {
  appendOlderLeads,
  getNextLoadMorePage,
  mergeFetchedLeads,
  sortLeadsStable,
} from "@/components/inbox/inboxPagination";
import { getServerBaseUrl, isNativeApp } from "@/lib/serverConfig";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId, setActiveAccountId } from "@/services/api";

function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      const mod = await factory();
      if (typeof window !== "undefined") {
        window.sessionStorage.removeItem("minai_chunk_reload");
      }
      return mod;
    } catch (err) {
      if (typeof window !== "undefined") {
        const alreadyReloaded = window.sessionStorage.getItem("minai_chunk_reload");
        if (!alreadyReloaded) {
          window.sessionStorage.setItem("minai_chunk_reload", "1");
          window.location.reload();
        }
      }
      throw err;
    }
  });
}

class AppErrorBoundary extends Component<
  { children: ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || "Terjadi kesalahan tampilan" };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[MinAI ErrorBoundary]", error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-6 text-center text-foreground">
          <div className="max-w-md space-y-2 rounded-2xl border border-border bg-card p-6 shadow-xl">
            <h2 className="text-base font-semibold">Tampilan Perlu Dimuat Ulang</h2>
            <p className="text-xs text-muted-foreground">
              Terjadi gangguan sementara pada komponen halaman ({this.state.message}).
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-2 inline-flex h-9 items-center justify-center rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90"
            >
              Muat Ulang Halaman
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const OverviewPage = lazyWithRetry(() =>
  import("@/pages/OverviewPage").then((m) => ({ default: m.OverviewPage }))
);
const InboxPage = lazyWithRetry(() =>
  import("@/pages/InboxPage").then((m) => ({ default: m.InboxPage }))
);
const LeadsOrdersPage = lazyWithRetry(() =>
  import("@/pages/LeadsOrdersPage").then((m) => ({ default: m.LeadsOrdersPage }))
);
const FollowUpPage = lazyWithRetry(() =>
  import("@/pages/FollowUpPage").then((m) => ({ default: m.FollowUpPage }))
);
const CrmPage = lazyWithRetry(() =>
  import("@/pages/CrmPage").then((m) => ({ default: m.CrmPage }))
);
const BroadcastPage = lazyWithRetry(() =>
  import("@/pages/BroadcastPage").then((m) => ({ default: m.BroadcastPage }))
);
const KnowledgePage = lazyWithRetry(() =>
  import("@/pages/KnowledgePage").then((m) => ({ default: m.KnowledgePage }))
);
const SettingsPage = lazyWithRetry(() =>
  import("@/pages/SettingsPage").then((m) => ({ default: m.SettingsPage }))
);
const LogsPage = lazyWithRetry(() =>
  import("@/pages/LogsPage").then((m) => ({ default: m.LogsPage }))
);
import type {
  Account,
  CrmContact,
  DashboardStats,
  Lead,
  Message,
  NavTab,
  Order,
  WaLabel,
  WaStatusSnapshot,
} from "@/types";

const VALID_TABS: NavTab[] = [
  "overview",
  "inbox",
  "leads",
  "followup",
  "crm",
  "knowledge",
  "settings",
  "logs",
];

const TAB_REFRESH_LABELS: Record<NavTab, string> = {
  overview: "Ringkasan",
  inbox: "Kotak Masuk",
  leads: "Data Pelanggan",
  followup: "Follow-Up",
  crm: "CRM Pelanggan",
  broadcast: "Broadcasting",
  knowledge: "Produk & Aturan",
  settings: "Pengaturan",
  logs: "Log Aktivitas",
};

function getInitialTab(): NavTab {
  if (typeof window === "undefined") return "overview";
  const hashTab = window.location.hash.replace("#", "") as NavTab;
  if (VALID_TABS.includes(hashTab)) return hashTab;
  const savedTab = localStorage.getItem("minai_active_tab") as NavTab | null;
  if (savedTab && VALID_TABS.includes(savedTab)) return savedTab;
  return "overview";
}

function getInboxSnapshotKey(accountId: number): string {
  return `minai_inbox_snapshot_v1_${accountId}`;
}

function readInboxSnapshot(accountId: number): { leads: Lead[]; waLabels: WaLabel[] } | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(getInboxSnapshotKey(accountId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { leads?: unknown; waLabels?: unknown };
    if (!Array.isArray(parsed?.leads)) return null;
    return {
      leads: parsed.leads as Lead[],
      waLabels: Array.isArray(parsed.waLabels) ? (parsed.waLabels as WaLabel[]) : [],
    };
  } catch {
    return null;
  }
}

function writeInboxSnapshot(accountId: number, leads: Lead[], waLabels?: WaLabel[]): void {
  if (typeof window === "undefined") return;
  try {
    const prev = readInboxSnapshot(accountId);
    const payload = {
      leads: leads.slice(0, 60),
      waLabels: waLabels ?? prev?.waLabels ?? [],
    };
    localStorage.setItem(getInboxSnapshotKey(accountId), JSON.stringify(payload));
  } catch {
    // Ignore storage quota / private-mode errors
  }
}

function clearInboxSnapshot(accountId: number): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(getInboxSnapshotKey(accountId));
  } catch {
    // Ignore
  }
}

function DashboardShell() {
  const { toast } = useToast();
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [activeAccountId, setActiveAccountIdState] = useState<number>(getActiveAccountId);
  const initialSnapshot = useMemo(() => readInboxSnapshot(getActiveAccountId()), []);
  const [waState, setWaState] = useState<WaStatusSnapshot>({
    status: "disconnected",
    qr: null,
    pairingCode: null,
    phone: null,
    name: null,
  });
  const [leads, setLeads] = useState<Lead[]>(() => initialSnapshot?.leads ?? []);
  const [totalLeadsCount, setTotalLeadsCount] = useState<number | null>(null);
  const [loadingMoreLeads, setLoadingMoreLeads] = useState(false);
  const loadingMoreLeadsRef = useRef(false);
  const [crmContacts, setCrmContacts] = useState<CrmContact[]>([]);
  const [waLabels, setWaLabels] = useState<WaLabel[]>(() => initialSnapshot?.waLabels ?? []);
  const [orders, setOrders] = useState<Order[]>([]);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [botEnabled, setBotEnabled] = useState(true);
  const [crmAiEnabled, setCrmAiEnabled] = useState(true);
  const [inboxConfirmPauseToggle, setInboxConfirmPauseToggle] = useState(true);
  const [llmReady, setLlmReady] = useState(false);
  const [llmBalanceText, setLlmBalanceText] = useState<string | null>(null);
  const [llmBalanceLow, setLlmBalanceLow] = useState(false);
  const [historySync, setHistorySync] = useState<HistorySyncBannerData | null>(null);
  const [incomingMessage, setIncomingMessage] = useState<{
    leadId: number;
    message: Message;
  } | null>(null);
  const [focusedInboxLeadId, setFocusedInboxLeadId] = useState<number | null>(null);
  const [inboxQuickFilter, setInboxQuickFilter] = useState<"all" | "need_human" | null>(null);
  const [activeSystemUpdate, setActiveSystemUpdate] = useState<SystemUpdateLaunchPayload | null>(null);

  const [darkMode, setDarkMode] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return localStorage.getItem("theme") === "dark";
  });

  const accountCacheRef = useRef<
    Map<
      number,
      {
        waState: WaStatusSnapshot;
        leads: Lead[];
        totalLeadsCount: number | null;
        crmContacts: CrmContact[];
        waLabels: WaLabel[];
        orders: Order[];
        stats: DashboardStats | null;
        botEnabled: boolean;
        crmAiEnabled: boolean;
        inboxConfirmPauseToggle: boolean;
      }
    >
  >(new Map());

  const [visitedTabs, setVisitedTabs] = useState<Set<NavTab>>(() => new Set([activeTab]));
  const activeTabRef = useRef<NavTab>(activeTab);
  activeTabRef.current = activeTab;
  const manualSyncRef = useRef<(() => void) | null>(null);

  const navigateToTab = useCallback((nextTab: NavTab) => {
    if (nextTab !== activeTabRef.current) {
      recordTabNavigation(nextTab, activeTabRef.current);
      setActiveTab(nextTab);
    }
  }, []);

  const handleOpenInInbox = useCallback(
    (leadId: number) => {
      setFocusedInboxLeadId(leadId);
      navigateToTab("inbox");
    },
    [navigateToTab]
  );

  useEffect(() => {
    setVisitedTabs((prev) => {
      if (prev.has(activeTab)) return prev;
      const next = new Set(prev);
      next.add(activeTab);
      return next;
    });
    localStorage.setItem("minai_active_tab", activeTab);
    if (!activeSystemUpdate) {
      syncHistoryHashForTab(activeTab);
    }
  }, [activeTab, activeSystemUpdate]);

  useEffect(() => {
    const onHashChange = () => {
      if (isMobileBackHashSuppressed()) return;
      const hashTab = window.location.hash.replace("#", "") as NavTab;
      if (VALID_TABS.includes(hashTab) && hashTab !== activeTabRef.current) {
        recordTabNavigation(hashTab, activeTabRef.current);
        setActiveTab(hashTab);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onStartSystemUpdate = (ev: Event) => {
      const customEv = ev as CustomEvent<SystemUpdateLaunchPayload | undefined>;
      const payload = customEv.detail ?? {};
      setActiveSystemUpdate(payload);
      // Immediately move away from #settings so user never stays on Update tab during/after update
      localStorage.setItem("minai_active_tab", "overview");
      setActiveTab("overview");
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", "#updating");
      }
    };
    const onAbortSystemUpdate = () => {
      setActiveSystemUpdate(null);
      localStorage.setItem("minai_active_tab", "settings");
      setActiveTab("settings");
      if (typeof window !== "undefined") {
        window.history.replaceState(null, "", "#settings");
      }
    };
    window.addEventListener("minai:start-system-update", onStartSystemUpdate);
    window.addEventListener("minai:abort-system-update", onAbortSystemUpdate);
    return () => {
      window.removeEventListener("minai:start-system-update", onStartSystemUpdate);
      window.removeEventListener("minai:abort-system-update", onAbortSystemUpdate);
    };
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  const activeLoadSeqRef = useRef(0);
  const [authState, setAuthState] = useState<{
    checked: boolean;
    authRequired: boolean;
    authenticated: boolean;
    username: string | null;
  }>({
    checked: false,
    authRequired: false,
    authenticated: true,
    username: null,
  });

  useEffect(() => {
    if (!authState.checked || (authState.authRequired && !authState.authenticated)) {
      return;
    }
    let alive = true;
    try {
      const justUpdated = sessionStorage.getItem(JUST_UPDATED_SESSION_KEY);
      if (justUpdated !== null) {
        sessionStorage.removeItem(JUST_UPDATED_SESSION_KEY);
        saveUpdateSession(null);
        localStorage.setItem("minai_active_tab", "overview");
        setActiveTab("overview");
        window.history.replaceState(null, "", "#overview");
        toast({
          type: "success",
          title: "Aplikasi MinAI berhasil diperbarui!",
          description: justUpdated
            ? `Versi aktif sekarang: ${justUpdated}`
            : "Seluruh modul terbaru siap digunakan.",
        });
        return;
      }
    } catch {
      // ignore sessionStorage error
    }

    const savedUpd = loadUpdateSession();
    void fetch("/api/system/update-progress", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((prog) => {
        if (!alive || !prog) return;
        if (prog.active) {
          setActiveSystemUpdate({
            fromCommit: prog.fromCommit || savedUpd?.fromCommit,
            targetCommit: prog.targetCommit || savedUpd?.targetCommit,
            pendingCommits: savedUpd?.pendingCommits,
            startedAt: prog.startedAt || savedUpd?.startedAt || Date.now(),
            initialProgress: prog,
          });
          localStorage.setItem("minai_active_tab", "overview");
          setActiveTab("overview");
          window.history.replaceState(null, "", "#updating");
        } else if (savedUpd) {
          saveUpdateSession(null);
        }
      })
      .catch(() => {
        if (!alive || !savedUpd) return;
        // Server likely in restart gap right as browser refreshed
        setActiveSystemUpdate({
          fromCommit: savedUpd.fromCommit,
          targetCommit: savedUpd.targetCommit,
          pendingCommits: savedUpd.pendingCommits,
          startedAt: savedUpd.startedAt,
        });
      });

    return () => {
      alive = false;
    };
  }, [authState.checked, authState.authRequired, authState.authenticated, toast]);

  useEffect(() => {
    let active = true;
    if (isNativeApp() && !getServerBaseUrl()) {
      setAuthState({ checked: true, authRequired: true, authenticated: false, username: null });
      return;
    }
    void api
      .getAuthStatus()
      .then((res) => {
        if (!active) return;
        setAuthState({
          checked: true,
          authRequired: res.authRequired,
          authenticated: res.authenticated,
          username: res.username,
        });
      })
      .catch(() => {
        if (!active) return;
        if (isNativeApp()) {
          setAuthState({ checked: true, authRequired: true, authenticated: false, username: null });
        } else {
          setAuthState({ checked: true, authRequired: false, authenticated: true, username: null });
        }
      });

    const onAuthRequired = () => {
      setAuthState((prev) => ({ ...prev, checked: true, authRequired: true, authenticated: false }));
    };
    window.addEventListener("minai:auth-required", onAuthRequired);
    return () => {
      active = false;
      window.removeEventListener("minai:auth-required", onAuthRequired);
    };
  }, []);

  const handleLogout = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    try {
      getSocket().disconnect();
    } catch {
      // ignore
    }
    setAuthState({
      checked: true,
      authRequired: true,
      authenticated: false,
      username: null,
    });
  };

  useEffect(() => {
    if (!authState.checked || (authState.authRequired && !authState.authenticated)) {
      return;
    }
    let disposed = false;

    let statsTimer: ReturnType<typeof setTimeout> | null = null;
    const refreshStats = () => {
      if (statsTimer) clearTimeout(statsTimer);
      statsTimer = setTimeout(() => {
        const seq = activeLoadSeqRef.current;
        void api
          .getStats()
          .then((s) => {
            if (!disposed && seq === activeLoadSeqRef.current) setStats(s);
          })
          .catch(() => {});
      }, 1800);
    };

    let lastSyncAt = 0;
    let lastLlmBalanceAt = 0;
    let deferredSyncTimer: ReturnType<typeof setTimeout> | null = null;
    let balanceTimer: ReturnType<typeof setTimeout> | null = null;

    const syncSecondaryData = (seq: number) => {
      if (disposed || seq !== activeLoadSeqRef.current) return;
      void api
        .getCrmContacts({ filter: "all" })
        .then((r) => {
          if (!disposed && seq === activeLoadSeqRef.current) setCrmContacts(r.contacts);
        })
        .catch(() => {});
      void api
        .getOrders({ limit: 100 })
        .then((r) => {
          if (!disposed && seq === activeLoadSeqRef.current) setOrders(r.orders);
        })
        .catch(() => {});
      refreshStats();
    };

    const syncAll = () => {
      const seq = ++activeLoadSeqRef.current;
      const isStale = () => disposed || seq !== activeLoadSeqRef.current;
      lastSyncAt = Date.now();

      void api
        .getAccounts()
        .then((r) => {
          if (isStale()) return;
          setAccounts(r.accounts);
          if (r.accounts.length > 0 && !r.accounts.some((a) => a.id === activeAccountId)) {
            const fallbackId = r.accounts[0].id;
            setActiveAccountId(fallbackId);
            setActiveAccountIdState(fallbackId);
          }
        })
        .catch(() => {});

      if (balanceTimer) clearTimeout(balanceTimer);
      if (Date.now() - lastLlmBalanceAt > 300_000) {
        lastLlmBalanceAt = Date.now();
        balanceTimer = setTimeout(() => {
          if (isStale()) return;
          void api
            .checkLlmBalance()
            .then((b) => {
              if (isStale() || !b.supported || !b.totalBalance) {
                setLlmBalanceText(null);
                setLlmBalanceLow(false);
                return;
              }
              const num = Number(b.totalBalance);
              const cur = b.currency || "USD";
              setLlmBalanceText(
                Number.isFinite(num) ? `${cur} ${num.toFixed(2)}` : `${cur} ${b.totalBalance}`
              );
              setLlmBalanceLow(Number.isFinite(num) && num < 1);
            })
            .catch(() => {});
        }, 1800);
      }

      void api
        .getWaStatus()
        .then((s) => {
          if (!isStale()) setWaState(s);
        })
        .catch(() => {});
      void api
        .getHistorySyncState()
        .then((hs) => {
          if (isStale()) return;
          if (hs.active && hs.progress < 100) {
            setHistorySync(hs);
          } else {
            setHistorySync(null);
          }
        })
        .catch(() => {});
      void api
        .getLeads({ limit: 400, compact: true })
        .then((r) => {
          if (isStale()) return;
          setTotalLeadsCount(typeof r.total === "number" ? r.total : null);
          setLeads((prev) => {
            const next = mergeFetchedLeads(prev, r.leads);
            writeInboxSnapshot(activeAccountId, next);
            return next;
          });
        })
        .catch(() => {});
      void api
        .getLabels()
        .then((r) => {
          if (isStale()) return;
          setWaLabels(r.labels);
        })
        .catch(() => {});
      void api
        .getSettings()
        .then((r) => {
          if (isStale()) return;
          setBotEnabled(r.settings.bot_enabled !== "false");
          setCrmAiEnabled(r.settings.crm_ai_enabled !== "false");
          setInboxConfirmPauseToggle(r.settings.inbox_confirm_pause_toggle !== "false");
          setLlmReady(Boolean(r.settings.llm_api_key?.trim() || r.meta?.hasEnvDefaultKey));
        })
        .catch(() => {});

      if (deferredSyncTimer) clearTimeout(deferredSyncTimer);
      deferredSyncTimer = setTimeout(() => syncSecondaryData(seq), 1200);
    };

    manualSyncRef.current = syncAll;
    syncAll();

    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      // Socket.IO pushes live updates while connected; avoid re-downloading 400+ leads on every tab switch.
      if (getSocket().connected && Date.now() - lastSyncAt < 30_000) return;
      syncAll();
    };
    document.addEventListener("visibilitychange", onVisibility);

    const socket = getSocket();

    const onConnect = () => {
      if (Date.now() - lastSyncAt < 10_000) return;
      syncAll();
    };

    const onAccountsUpdated = (payload: { accounts: Account[] }) => {
      setAccounts(payload.accounts);
    };

    const onWaStatus = (payload: {
      accountId?: number;
      status: WaStatusSnapshot["status"];
      engine?: WaStatusSnapshot["engine"];
      phone?: string | null;
      name?: string | null;
      pairingCode?: string | null;
    }) => {
      const targetId = payload.accountId ?? activeAccountId;
      setAccounts((prev) =>
        prev.map((acc) =>
          acc.id === targetId
            ? {
                ...acc,
                waState: {
                  accountId: targetId,
                  status: payload.status,
                  engine: payload.engine !== undefined ? payload.engine : acc.waState?.engine,
                  qr: payload.status === "qr" ? (acc.waState?.qr ?? null) : null,
                  pairingCode: payload.pairingCode ?? null,
                  phone: payload.phone ?? null,
                  name: payload.name ?? null,
                },
              }
            : acc
        )
      );
      if (targetId !== activeAccountId) return;
      setWaState((prev) => ({
        accountId: targetId,
        status: payload.status,
        engine: payload.engine !== undefined ? payload.engine : prev.engine,
        qr: payload.status === "qr" ? prev.qr : null,
        pairingCode: payload.pairingCode !== undefined ? payload.pairingCode : prev.pairingCode,
        phone: payload.phone ?? null,
        name: payload.name ?? null,
      }));
    };

    const onWaQr = (payload: { accountId?: number; qr: string }) => {
      if ((payload.accountId ?? activeAccountId) !== activeAccountId) return;
      setWaState((prev) => ({ ...prev, status: "qr", qr: payload.qr }));
    };

    const onLeadUpdated = (payload: { accountId?: number; lead?: Lead } | undefined) => {
      const lead = payload?.lead;
      if (!lead?.id) return;
      const accountId = payload?.accountId;
      if ((accountId ?? lead.account_id ?? activeAccountId) !== activeAccountId) return;
      setLeads((prev) => {
        const existing = prev.find((l) => l.id === lead.id);
        const merged: Lead = {
          ...lead,
          last_sender: lead.last_sender ?? existing?.last_sender ?? null,
          last_message_preview:
            lead.last_message_preview ?? existing?.last_message_preview ?? null,
          labels: lead.labels ?? existing?.labels ?? [],
        };
        return sortLeadsStable([merged, ...prev.filter((l) => l.id !== lead.id)]);
      });
      refreshStats();
    };

    const onLabelsUpdated = ({ accountId, labels }: { accountId?: number; labels: WaLabel[] }) => {
      api.invalidateLabelsCache(accountId);
      if ((accountId ?? activeAccountId) !== activeAccountId) return;
      setWaLabels(labels);
      const labelMap = new Map(labels.map((lb) => [lb.id, lb]));
      setLeads((prev) =>
        prev.map((l) =>
          l.labels && l.labels.length > 0
            ? {
                ...l,
                labels: l.labels
                  .map((lb) => labelMap.get(lb.id))
                  .filter((lb): lb is WaLabel => Boolean(lb)),
              }
            : l
        )
      );
    };

    const onLeadDeleted = ({ accountId, leadId }: { accountId?: number; leadId: number }) => {
      if ((accountId ?? activeAccountId) !== activeAccountId) return;
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      refreshStats();
    };

    let missingLeadTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleMissingLeadRefresh = () => {
      if (missingLeadTimer) return;
      missingLeadTimer = setTimeout(() => {
        missingLeadTimer = null;
        if (disposed) return;
        const seq = activeLoadSeqRef.current;
        void api
          .getLeads({ limit: 400, compact: true })
          .then((r) => {
            if (!disposed && seq === activeLoadSeqRef.current) {
              setTotalLeadsCount(typeof r.total === "number" ? r.total : null);
              setLeads((prev) => mergeFetchedLeads(prev, r.leads));
            }
          })
          .catch(() => {});
      }, 1500);
    };

    let crmRefreshTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleCrmRefresh = () => {
      if (crmRefreshTimer) clearTimeout(crmRefreshTimer);
      crmRefreshTimer = setTimeout(() => {
        crmRefreshTimer = null;
        if (disposed) return;
        const seq = activeLoadSeqRef.current;
        void api
          .getCrmContacts({ filter: "all" })
          .then((r) => {
            if (!disposed && seq === activeLoadSeqRef.current) setCrmContacts(r.contacts);
          })
          .catch(() => {});
      }, 1500);
    };

    const onChatMessage = (payload: { accountId?: number; leadId: number; message: Message }) => {
      if ((payload.accountId ?? activeAccountId) !== activeAccountId) return;
      setIncomingMessage(payload);
      let missingLead = false;
      setLeads((prev) => {
        const target = prev.find((l) => l.id === payload.leadId);
        if (!target) {
          missingLead = true;
          return prev;
        }
        const updatedLead: Lead = {
          ...target,
          last_sender: payload.message.sender_type,
          last_message_preview: payload.message.content,
          last_message_at: payload.message.created_at || target.last_message_at,
        };
        return sortLeadsStable([updatedLead, ...prev.filter((l) => l.id !== payload.leadId)]);
      });
      if (missingLead) {
        scheduleMissingLeadRefresh();
      }
      refreshStats();
    };

    const onOrderCreated = ({ accountId, order }: { accountId?: number; order: Order }) => {
      if ((accountId ?? order.account_id ?? activeAccountId) !== activeAccountId) return;
      setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
      scheduleCrmRefresh();
      refreshStats();
      toast({
        type: "success",
        title: "Order Baru Tercatat!",
        description: `${order.customer_name} — ${order.items_summary}`,
      });
    };

    const onOrderUpdated = ({ accountId, order }: { accountId?: number; order: Order }) => {
      if ((accountId ?? order.account_id ?? activeAccountId) !== activeAccountId) return;
      setOrders((prev) => prev.map((o) => (o.id === order.id ? order : o)));
      refreshStats();
    };

    const onOrderDeleted = ({ accountId, orderId }: { accountId?: number; orderId: number }) => {
      if ((accountId ?? activeAccountId) !== activeAccountId) return;
      setOrders((prev) => prev.filter((o) => o.id !== orderId));
      refreshStats();
    };

    const onSettingsUpdated = ({
      accountId,
      settings,
    }: {
      accountId?: number;
      settings: Record<string, string>;
    }) => {
      api.invalidateSettingsCache(accountId);
      if ((accountId ?? activeAccountId) !== activeAccountId) return;
      setBotEnabled(settings.bot_enabled !== "false");
      setCrmAiEnabled(settings.crm_ai_enabled !== "false");
      setInboxConfirmPauseToggle(settings.inbox_confirm_pause_toggle !== "false");
      if (settings.llm_api_key?.trim()) {
        setLlmReady(true);
      }
    };

    let historySyncTimer: ReturnType<typeof setTimeout> | null = null;
    let hideBannerTimer: ReturnType<typeof setTimeout> | null = null;
    let lastNotifiedTotal = -1;
    const onHistorySynced = (payload: {
      accountId?: number;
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
      if ((payload.accountId ?? activeAccountId) !== activeAccountId) return;
      const hasNewData =
        (payload.messagesInserted ?? 0) > 0 || (payload.contactsSynced ?? 0) > 0;
      if (hasNewData) {
        if (deferredSyncTimer) clearTimeout(deferredSyncTimer);
        if (historySyncTimer) clearTimeout(historySyncTimer);
        historySyncTimer = setTimeout(() => {
          void api
            .getLeads({ limit: 400, compact: true })
            .then((r) => {
              setTotalLeadsCount(typeof r.total === "number" ? r.total : null);
              setLeads((prev) => mergeFetchedLeads(prev, r.leads));
            })
            .catch(() => {});
          refreshStats();
        }, 450);
      }

      if (payload.source === "history") {
        const pct = payload.progress ?? (payload.isLatest ? 100 : 20);
        const finished = Boolean(payload.isLatest) || !payload.active || pct >= 100;
        const totalContacts = payload.totalContacts ?? payload.contactsSynced ?? 0;
        const totalMessages = payload.totalMessages ?? payload.messagesInserted ?? 0;
        const syncTypeStr = String(payload.syncType ?? "HISTORY").toUpperCase();
        const isOnDemandSingle = syncTypeStr === "6" || syncTypeStr === "ON_DEMAND";
        const isTinyFinishedChunk =
          finished &&
          (isOnDemandSingle ||
            ((payload.chunks ?? 1) <= 1 && totalMessages < 5 && totalContacts <= 10));

        if (isTinyFinishedChunk) {
          return;
        }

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

    const onBotEscalation = (payload: { accountId?: number; phone: string; reason: string }) => {
      if ((payload.accountId ?? activeAccountId) !== activeAccountId) return;
      toast({
        type: "info",
        title: "Butuh Penanganan Admin",
        description: `${payload.phone}: ${payload.reason}`,
      });
    };

    const onWaCall = (payload: { accountId?: number; phone: string; isVideo: boolean }) => {
      if ((payload.accountId ?? activeAccountId) !== activeAccountId) return;
      toast({
        type: "info",
        title: payload.isVideo ? "Panggilan Video Masuk" : "Panggilan Suara Masuk",
        description: `${payload.phone} mencoba menelepon (tercatat di chat).`,
      });
    };

    const onDataCleared = (payload?: { accountId?: number; scope?: string }) => {
      const targetAccId = payload?.accountId ?? activeAccountId;
      clearInboxSnapshot(targetAccId);
      if (targetAccId !== activeAccountId) return;
      if (!payload?.scope || payload.scope === "all" || payload.scope === "contacts_chats") {
        setLeads([]);
        setTotalLeadsCount(null);
        setOrders([]);
      }
      refreshStats();
      syncAll();
    };

    const onCrmUpdated = (payload?: { accountId?: number }) => {
      if ((payload?.accountId ?? activeAccountId) !== activeAccountId) return;
      scheduleCrmRefresh();
    };

    socket.on("connect", onConnect);
    socket.on("accounts:updated", onAccountsUpdated);
    socket.on("wa:status", onWaStatus);
    socket.on("wa:qr", onWaQr);
    socket.on("lead:updated", onLeadUpdated);
    socket.on("crm:updated", onCrmUpdated);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("lead:deleted", onLeadDeleted);
    socket.on("chat:message", onChatMessage);
    socket.on("order:created", onOrderCreated);
    socket.on("order:updated", onOrderUpdated);
    socket.on("order:deleted", onOrderDeleted);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("history:synced", onHistorySynced);
    socket.on("data:cleared", onDataCleared);
    socket.on("bot:escalation", onBotEscalation);
    socket.on("wa:call", onWaCall);

    return () => {
      disposed = true;
      manualSyncRef.current = null;
      document.removeEventListener("visibilitychange", onVisibility);
      if (deferredSyncTimer) clearTimeout(deferredSyncTimer);
      if (historySyncTimer) clearTimeout(historySyncTimer);
      if (hideBannerTimer) clearTimeout(hideBannerTimer);
      if (balanceTimer) clearTimeout(balanceTimer);
      if (missingLeadTimer) clearTimeout(missingLeadTimer);
      if (crmRefreshTimer) clearTimeout(crmRefreshTimer);
      socket.off("connect", onConnect);
      socket.off("accounts:updated", onAccountsUpdated);
      socket.off("wa:status", onWaStatus);
      socket.off("wa:qr", onWaQr);
      socket.off("lead:updated", onLeadUpdated);
      socket.off("crm:updated", onCrmUpdated);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("lead:deleted", onLeadDeleted);
      socket.off("chat:message", onChatMessage);
      socket.off("order:created", onOrderCreated);
      socket.off("order:updated", onOrderUpdated);
      socket.off("order:deleted", onOrderDeleted);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("history:synced", onHistorySynced);
      socket.off("data:cleared", onDataCleared);
      socket.off("bot:escalation", onBotEscalation);
      socket.off("wa:call", onWaCall);
    };
  }, [activeAccountId, toast, authState.checked, authState.authRequired, authState.authenticated]);

  useEffect(() => {
    accountCacheRef.current.set(activeAccountId, {
      waState,
      leads,
      totalLeadsCount,
      crmContacts,
      waLabels,
      orders,
      stats,
      botEnabled,
      crmAiEnabled,
      inboxConfirmPauseToggle,
    });
  }, [
    activeAccountId,
    waState,
    leads,
    crmContacts,
    waLabels,
    orders,
    stats,
    botEnabled,
    crmAiEnabled,
    inboxConfirmPauseToggle,
    totalLeadsCount,
  ]);

  const handleSwitchAccount = (nextId: number) => {
    if (nextId === activeAccountId) return;
    setFocusedInboxLeadId(null);
    setIncomingMessage(null);
    setHistorySync(null);
    loadingMoreLeadsRef.current = false;
    setLoadingMoreLeads(false);
    const cached = accountCacheRef.current.get(nextId);
    if (cached) {
      setWaState(cached.waState);
      setLeads(cached.leads);
      setTotalLeadsCount(cached.totalLeadsCount);
      setCrmContacts(cached.crmContacts);
      setWaLabels(cached.waLabels);
      setOrders(cached.orders);
      setStats(cached.stats);
      setBotEnabled(cached.botEnabled);
      setCrmAiEnabled(cached.crmAiEnabled);
      setInboxConfirmPauseToggle(cached.inboxConfirmPauseToggle);
    } else {
      const targetAcc = accounts.find((a) => a.id === nextId);
      setWaState(
        targetAcc?.waState ?? {
          accountId: nextId,
          status: "disconnected",
          qr: null,
          pairingCode: null,
          phone: null,
          name: null,
        }
      );
      const snap = readInboxSnapshot(nextId);
      setLeads(snap?.leads ?? []);
      setTotalLeadsCount(null);
      setCrmContacts([]);
      setWaLabels(snap?.waLabels ?? []);
      setOrders([]);
      setStats(null);
    }
    setActiveAccountId(nextId);
    setActiveAccountIdState(nextId);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const num = Number(e.key);
      if (!Number.isInteger(num) || num < 1 || num > 9) return;
      const target = accounts[num - 1];
      if (!target) return;
      e.preventDefault();
      handleSwitchAccount(target.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const handleCreateAccount = async (
    name: string,
    options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
  ) => {
    try {
      const res = await api.createAccount(name, options);
      setAccounts((prev) => [...prev, res.account]);
      handleSwitchAccount(res.account.id);
      navigateToTab("settings");
      toast({
        type: "success",
        title: `Akun "${res.account.name}" dibuat`,
        description:
          options?.mode === "copy"
            ? "Pengaturan disalin dari akun pilihan. Silakan scan QR atau masukkan Kode Pairing."
            : "Dimulai dengan pengaturan default/fresh. Silakan scan QR atau masukkan Kode Pairing.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal membuat akun",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleRenameAccount = async (id: number, name: string) => {
    try {
      const res = await api.renameAccount(id, name);
      setAccounts((prev) => prev.map((a) => (a.id === id ? res.account : a)));
      toast({ type: "success", title: "Nama akun diperbarui" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah nama akun",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDeleteAccount = async (id: number) => {
    try {
      await api.deleteAccount(id);
      const remaining = accounts.filter((a) => a.id !== id);
      setAccounts(remaining);
      if (id === activeAccountId && remaining.length > 0) {
        handleSwitchAccount(remaining[0].id);
      }
      toast({ type: "info", title: "Akun WhatsApp dihapus" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus akun",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleBot = async (enabled: boolean) => {
    setBotEnabled(enabled);
    await api.updateSettings({ bot_enabled: String(enabled) });
    toast({
      type: "info",
      title: enabled ? "AI Akuisisi Diaktifkan" : "AI Akuisisi Dimatikan",
    });
  };

  const handleToggleCrmAi = async (enabled: boolean) => {
    setCrmAiEnabled(enabled);
    await api.updateSettings({ crm_ai_enabled: String(enabled) });
    toast({
      type: "info",
      title: enabled ? "AI CRM Diaktifkan" : "AI CRM Dimatikan",
    });
  };

  const handleLeadUpdated = (updated: Lead) => {
    setLeads((prev) => {
      if (!prev.some((l) => l.id === updated.id)) {
        return [updated, ...prev];
      }
      return prev.map((l) =>
        l.id === updated.id
          ? {
              ...updated,
              last_sender: updated.last_sender ?? l.last_sender ?? null,
              last_message_preview:
                updated.last_message_preview ?? l.last_message_preview ?? null,
              labels: updated.labels ?? l.labels ?? [],
            }
          : l
      );
    });
  };

  const handleLeadDeleted = (leadId: number) => {
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    setTotalLeadsCount((prev) => (typeof prev === "number" && prev > 0 ? prev - 1 : prev));
    void api.getStats().then(setStats).catch(() => {});
  };

  const handleLoadMoreLeads = () => {
    if (loadingMoreLeadsRef.current) return;
    const reqAccountId = activeAccountId;
    const seq = activeLoadSeqRef.current;
    const nextPage = getNextLoadMorePage(leads.length, 200);
    loadingMoreLeadsRef.current = true;
    setLoadingMoreLeads(true);
    void api
      .getLeads({ page: nextPage, limit: 200, compact: true })
      .then((r) => {
        if (seq !== activeLoadSeqRef.current || reqAccountId !== getActiveAccountId()) return;
        setTotalLeadsCount(typeof r.total === "number" ? r.total : null);
        setLeads((prev) => appendOlderLeads(prev, r.leads));
      })
      .catch(() => {
        toast({
          type: "error",
          title: "Gagal memuat chat lebih lama",
          description: "Coba ulangi beberapa saat lagi.",
        });
      })
      .finally(() => {
        if (seq === activeLoadSeqRef.current) {
          loadingMoreLeadsRef.current = false;
          setLoadingMoreLeads(false);
        }
      });
  };

  const handleOrderUpdated = useCallback((updated: Order) => {
    setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)));
  }, []);

  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [mobileInInboxChat, setMobileInInboxChat] = useState(false);
  useEffect(() => {
    if (activeTab !== "inbox") setMobileInInboxChat(false);
  }, [activeTab]);

  useBackHandler(mobileSidebarOpen, () => setMobileSidebarOpen(false));

  const isDashboardAuthenticated = authState.checked && !(authState.authRequired && !authState.authenticated);
  useEffect(() => {
    return configureMobileBackNav({
      initialTab: activeTabRef.current,
      enabled: isDashboardAuthenticated,
      getCurrentTab: () => activeTabRef.current,
      onPopToTab: (prevTab) => setActiveTab(prevTab),
      onRootRefresh: (tab) => {
        manualSyncRef.current?.();
        toast({
          type: "info",
          title: `Memperbarui ${TAB_REFRESH_LABELS[tab] ?? "halaman"}...`,
        });
      },
    });
  }, [isDashboardAuthenticated, toast]);
  const needHumanCount =
    stats?.needHumanCount ?? leads.filter((l) => l.status === "NEED_HUMAN").length;
  const crmNeedHumanCount =
    stats?.crmNeedHumanCount ?? leads.filter((l) => l.status === "CRM_NEED_HUMAN").length;
  const unreadCount =
    stats?.unreadCount ??
    leads.filter(
      (l) =>
        Boolean(l.is_unread) &&
        l.status !== "HISTORY_CHAT" &&
        l.status !== "WHITELIST" &&
        !l.jid.endsWith("@g.us")
    ).length;

  if (!authState.checked) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-secondary/30 text-foreground">
        <Loader2 className="h-6 w-6 animate-spin text-primary" />
      </div>
    );
  }

  if (authState.authRequired && !authState.authenticated) {
    return (
      <LoginScreen
        onSuccess={(username) => {
          setAuthState({
            checked: true,
            authRequired: true,
            authenticated: true,
            username,
          });
          try {
            const sock = getSocket();
            if (!sock.connected) sock.connect();
          } catch {
            // ignore
          }
        }}
      />
    );
  }

  return (
    <div className="flex h-dvh overflow-hidden bg-secondary/30 text-foreground">
      <HistorySyncBanner data={historySync} onDismiss={() => setHistorySync(null)} />
      <Sidebar
        activeTab={activeTab}
        onSelectTab={navigateToTab}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        accounts={accounts}
        activeAccountId={activeAccountId}
        onSwitchAccount={handleSwitchAccount}
        onCreateAccount={handleCreateAccount}
        onRenameAccount={handleRenameAccount}
        onDeleteAccount={handleDeleteAccount}
        waStatus={waState.status}
        waPhone={waState.phone}
        llmReady={llmReady}
        llmBalanceText={llmBalanceText}
        llmBalanceLow={llmBalanceLow}
        needHumanCount={needHumanCount}
        crmNeedHumanCount={crmNeedHumanCount}
        unreadCount={unreadCount}
        darkMode={darkMode}
        onToggleDarkMode={setDarkMode}
        authUsername={authState.username}
        onLogout={authState.authRequired ? () => void handleLogout() : undefined}
      />

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TopBar
          activeTab={activeTab}
          accounts={accounts}
          activeAccountId={activeAccountId}
          onSwitchAccount={handleSwitchAccount}
          waState={waState}
          botEnabled={botEnabled}
          onToggleBot={handleToggleBot}
          crmAiEnabled={crmAiEnabled}
          onToggleCrmAi={handleToggleCrmAi}
          onOpenSettings={() => navigateToTab("settings")}
          onOpenMobileMenu={() => setMobileSidebarOpen(true)}
        />

        <main
          className={
            activeTab === "inbox"
              ? "flex min-w-0 flex-1 flex-col overflow-hidden p-0 pb-16 sm:p-4 sm:pb-16 lg:p-5 lg:pb-16 xl:pb-5"
              : "min-w-0 flex-1 overflow-y-auto overflow-x-hidden p-4 pb-24 sm:p-5 sm:pb-24 lg:p-6 lg:pb-24 xl:pb-6"
          }
        >
          <Suspense
            fallback={
              <div className="flex min-h-[240px] items-center justify-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin text-primary" />
                Memuat halaman...
              </div>
            }
          >
          <div
            key={activeAccountId}
            className={
              activeTab === "inbox"
                ? "flex min-h-0 flex-1 flex-col animate-account-switch"
                : "animate-account-switch"
            }
          >
          {visitedTabs.has("overview") && (
            <div className={activeTab === "overview" ? "animate-page-enter" : "hidden"}>
              <OverviewPage
                leads={leads}
                orders={orders}
                stats={stats}
                onOpenInbox={(quickFilter) => {
                  if (quickFilter) setInboxQuickFilter(quickFilter);
                  navigateToTab("inbox");
                }}
                onOpenLead={(leadId) => {
                  setFocusedInboxLeadId(leadId);
                  navigateToTab("inbox");
                }}
                onOpenSettings={() => navigateToTab("settings")}
                onOpenFollowUp={() => navigateToTab("followup")}
                onOpenCrm={() => navigateToTab("crm")}
              />
            </div>
          )}

          {visitedTabs.has("inbox") && (
            <div
              className={
                activeTab === "inbox"
                  ? "flex min-h-0 flex-1 flex-col animate-subtle-fade"
                  : "hidden"
              }
            >
              <InboxPage
                key={activeAccountId}
                leads={leads}
                totalLeadsCount={totalLeadsCount}
                loadingMoreLeads={loadingMoreLeads}
                onLoadMoreLeads={handleLoadMoreLeads}
                stats={stats}
                crmContacts={crmContacts}
                waLabels={waLabels}
                botEnabled={botEnabled}
                crmAiEnabled={crmAiEnabled}
                confirmPauseToggle={inboxConfirmPauseToggle}
                onLeadUpdated={handleLeadUpdated}
                onLeadDeleted={handleLeadDeleted}
                incomingMessage={incomingMessage}
                focusedLeadId={focusedInboxLeadId}
                onClearFocusedLead={() => setFocusedInboxLeadId(null)}
                quickFilter={inboxQuickFilter}
                onClearQuickFilter={() => setInboxQuickFilter(null)}
                onMobileChatViewChange={setMobileInInboxChat}
              />
            </div>
          )}

          {visitedTabs.has("leads") && (
            <div className={activeTab === "leads" ? "animate-page-enter" : "hidden"}>
              <LeadsOrdersPage
                key={activeAccountId}
                isActive={activeTab === "leads"}
                onOrderUpdated={handleOrderUpdated}
                onOpenInInbox={handleOpenInInbox}
              />
            </div>
          )}

          {visitedTabs.has("followup") && (
            <div className={activeTab === "followup" ? "animate-page-enter" : "hidden"}>
              <FollowUpPage
                key={activeAccountId}
                isActive={activeTab === "followup"}
                onOpenInInbox={handleOpenInInbox}
              />
            </div>
          )}

          {visitedTabs.has("crm") && (
            <div className={activeTab === "crm" ? "animate-page-enter" : "hidden"}>
              <CrmPage
                key={activeAccountId}
                isActive={activeTab === "crm"}
                onOpenInInbox={handleOpenInInbox}
              />
            </div>
          )}

          {visitedTabs.has("broadcast") && (
            <div className={activeTab === "broadcast" ? "animate-page-enter" : "hidden"}>
              <BroadcastPage leads={leads} waLabels={waLabels} />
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
                key={activeAccountId}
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

          {visitedTabs.has("logs") && (
            <div className={activeTab === "logs" ? "animate-page-enter" : "hidden"}>
              <LogsPage key={activeAccountId} />
            </div>
          )}
          </div>
          </Suspense>
        </main>
        {!(activeTab === "inbox" && mobileInInboxChat) && (
          <MobileBottomNav
            activeTab={activeTab}
            onSelectTab={navigateToTab}
            onOpenMenu={() => setMobileSidebarOpen(true)}
            needHumanCount={needHumanCount}
            crmNeedHumanCount={crmNeedHumanCount}
            unreadCount={unreadCount}
          />
        )}
      </div>

      {activeSystemUpdate && (
        <SystemUpdateScreen
          launchPayload={activeSystemUpdate}
          onFinishAndRedirectOverview={(verifiedCommit) => {
            try {
              sessionStorage.setItem(JUST_UPDATED_SESSION_KEY, verifiedCommit || "");
            } catch {
              // ignore
            }
            saveUpdateSession(null);
            localStorage.setItem("minai_active_tab", "overview");
            if (typeof window !== "undefined") {
              window.history.replaceState(null, "", "#overview");
              window.location.reload();
            }
          }}
          onDismissTimeout={() => {
            saveUpdateSession(null);
            setActiveSystemUpdate(null);
            localStorage.setItem("minai_active_tab", "overview");
            setActiveTab("overview");
            if (typeof window !== "undefined") {
              window.history.replaceState(null, "", "#overview");
            }
          }}
        />
      )}
    </div>
  );
}

export function App() {
  return (
    <AppErrorBoundary>
      <ToastProvider>
        <DashboardShell />
      </ToastProvider>
    </AppErrorBoundary>
  );
}

export default App;
