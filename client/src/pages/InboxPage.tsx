import {
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { resolveServerUrl } from "@/lib/serverConfig";
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  Bell,
  BellOff,
  Bot,
  Check,
  CheckCheck,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Forward,
  Globe,
  ImagePlus,
  Inbox,
  Loader2,
  MailOpen,
  Megaphone,
  MessageSquare,
  Mic,
  MoreVertical,
  Package,
  Paperclip,
  Pause,
  Pencil,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  Pin,
  PinOff,
  Play,
  Plus,
  RefreshCw,
  Repeat,
  Reply,
  Search,
  Send,
  ShieldCheck,
  SlidersHorizontal,
  SmilePlus,
  Sparkles,
  StickyNote,
  Tag,
  Trash2,
  User,
  UserCheck,
  UserPlus,
  Users,
  Video,
  VideoOff,
  X,
  Zap,
} from "lucide-react";
import { AutomationChannelBadge } from "@/components/AutomationChannelBadge";
import { EmojiPickerPopover } from "@/components/inbox/EmojiPickerPopover";
import { ForwardMessagesModal } from "@/components/inbox/ForwardMessagesModal";
import { InboxModals } from "@/components/inbox/InboxModals";
import { InboxWelcomeState } from "@/components/inbox/InboxWelcomeState";
import { appendOlderLeads, getNextLoadMorePage, mergeSortedMessages } from "@/components/inbox/inboxPagination";
import {
  QuickRepliesManagerModal,
  QuickRepliesPopover,
  parseQuickReplies,
  type QuickReplyTemplate,
} from "@/components/inbox/QuickRepliesPopover";
import { LabelsModal } from "@/components/LabelsModal";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ForwardCourierGroupModal } from "@/components/leads/ForwardCourierGroupModal";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { isMobileBackNavEligible, useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { getSocket } from "@/lib/socket";
import { cn } from "@/lib/utils";
import { api, getActiveAccountId } from "@/services/api";
import { copyTextToClipboard } from "@/utils/clipboard";
import {
  formatChatDateDivider,
  formatChatListDateDivider,
  formatLayerSentAt,
  getChatDateKey,
  getGroupSenderColorClass,
  getLabelColorHex,
  LEAD_STATUS_BADGE_STYLES,
  LEAD_STATUS_DOT_COLORS,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_TEXT_STYLES,
  parseGroupMessageSender,
  SENDER_LABELS,
} from "@/utils/labels";
import type { CrmContact, DashboardStats, Lead, LeadStatus, Message, WaLabel } from "@/types";

const CHAT_DRAFTS_STORAGE_KEY = "minai_chat_drafts_v1";
const MUTED_FILTER_TABS_KEY = "minai_muted_filter_tabs_v1";
const PINNED_FILTER_TABS_KEY = "minai_pinned_filter_tabs_v1";

const PINNABLE_SECONDARY_FILTERS = [
  { id: "ai", label: "AI Nyala", icon: Bot },
  { id: "paused", label: "AI Dijeda", icon: Pause },
  { id: "followup", label: "Follow-Up", icon: Clock },
  { id: "crm", label: "CRM", icon: Repeat },
  { id: "non_fb_ads", label: "Non FB Ads", icon: MessageSquare },
  { id: "broadcast", label: "Broadcast", icon: Megaphone },
  { id: "groups", label: "Grup", icon: Users },
  { id: "whitelist", label: "Whitelist", icon: ShieldCheck },
] as const;

type PinnableFilterId = (typeof PINNABLE_SECONDARY_FILTERS)[number]["id"];
const PINNABLE_FILTER_SET = new Set<string>(PINNABLE_SECONDARY_FILTERS.map((s) => s.id));

function loadPinnedFilterTabs(): PinnableFilterId[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(PINNED_FILTER_TABS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return Array.from(
      new Set(parsed.map(String).filter((id): id is PinnableFilterId => PINNABLE_FILTER_SET.has(id)))
    );
  } catch {
    return [];
  }
}

function persistPinnedFilterTabs(next: PinnableFilterId[]): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PINNED_FILTER_TABS_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
}

function loadMutedFilterTabs(): Set<string> {
  if (typeof window === "undefined") return new Set(["groups"]);
  try {
    const raw = window.localStorage.getItem(MUTED_FILTER_TABS_KEY);
    if (!raw) return new Set(["groups"]);
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? new Set(parsed.map(String)) : new Set(["groups"]);
  } catch {
    return new Set(["groups"]);
  }
}

function persistMutedFilterTabs(next: Set<string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(MUTED_FILTER_TABS_KEY, JSON.stringify(Array.from(next)));
  } catch {
    // ignore storage errors
  }
}

function loadChatDrafts(): Record<string, string> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(CHAT_DRAFTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function persistChatDrafts(next: Record<string, string>): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CHAT_DRAFTS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

interface InboxPageProps {
  leads: Lead[];
  totalLeadsCount?: number | null;
  loadingMoreLeads?: boolean;
  onLoadMoreLeads?: () => void;
  stats?: DashboardStats | null;
  crmContacts?: CrmContact[];
  waLabels: WaLabel[];
  botEnabled?: boolean;
  crmAiEnabled?: boolean;
  confirmPauseToggle?: boolean;
  onLeadUpdated: (lead: Lead) => void;
  onLeadDeleted: (leadId: number) => void;
  incomingMessage: { leadId: number; message: Message } | null;
  focusedLeadId?: number | null;
  onClearFocusedLead?: () => void;
  quickFilter?: "all" | "need_human" | null;
  onClearQuickFilter?: () => void;
  onMobileChatViewChange?: (inChat: boolean) => void;
}

type InboxFilter =
  | "all"
  | "unread"
  | "need_human"
  | "ai"
  | "paused"
  | "order_acquisition"
  | "order_crm"
  | "followup"
  | "crm"
  | "non_fb_ads"
  | "broadcast"
  | "groups"
  | "whitelist";

const FUNNEL_STATUSES: LeadStatus[] = [
  "HISTORY_CHAT",
  "NEW_LEAD",
  "ASKING",
  "INTERESTED",
  "CLOSING",
  "ORDERED",
  "SCHEDULED",
  "NEED_HUMAN",
  "CRM_NEED_HUMAN",
  "WHITELIST",
];

const WA_EDIT_WINDOW_MS = 15 * 60 * 1000;

function getWaEditRemainingMinutes(iso: string | null | undefined, nowMs: number): number {
  if (!iso) return 0;
  const ms = Date.parse(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (!Number.isFinite(ms)) return 0;
  const remaining = WA_EDIT_WINDOW_MS - (nowMs - ms);
  return remaining > 0 ? Math.ceil(remaining / 60_000) : 0;
}

function formatTime(iso: string): string {
  const date = new Date(iso.includes("T") ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false });
}

function formatChatListTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const msgDayStart = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((todayStart - msgDayStart) / 86_400_000);
  if (diffDays === 0) {
    return date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  if (diffDays === 1) return "Kemarin";
  if (date.getFullYear() === now.getFullYear()) {
    return date.toLocaleDateString("id-ID", { day: "2-digit", month: "2-digit" });
  }
  return date.toLocaleDateString("id-ID", { day: "2-digit", month: "2-digit", year: "2-digit" });
}

export function InboxPage({
  leads,
  totalLeadsCount = null,
  loadingMoreLeads = false,
  onLoadMoreLeads,
  stats,
  crmContacts = [],
  waLabels,
  botEnabled = true,
  crmAiEnabled = true,
  confirmPauseToggle = true,
  onLeadUpdated,
  onLeadDeleted,
  incomingMessage,
  focusedLeadId,
  onClearFocusedLead,
  quickFilter,
  onClearQuickFilter,
  onMobileChatViewChange,
}: InboxPageProps) {
  const { toast } = useToast();
  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(null);
  const [mobileShowChat, setMobileShowChat] = useState(false);
  const [mobileFilterSheetOpen, setMobileFilterSheetOpen] = useState(false);
  const [mobileActionsSheetOpen, setMobileActionsSheetOpen] = useState(false);
  const [mobileMsgActionTarget, setMobileMsgActionTarget] = useState<Message | null>(null);
  const [mobileToolsOpen, setMobileToolsOpen] = useState(false);
  const mobileToolsRef = useRef<HTMLDivElement | null>(null);
  const edgeSwipeRef = useRef<{ active: boolean; startX: number; startY: number } | null>(null);

  useEffect(() => {
    if (!mobileToolsOpen) return;
    const onOutside = (e: PointerEvent) => {
      if (mobileToolsRef.current && !mobileToolsRef.current.contains(e.target as Node)) {
        setMobileToolsOpen(false);
      }
    };
    document.addEventListener("pointerdown", onOutside, true);
    return () => document.removeEventListener("pointerdown", onOutside, true);
  }, [mobileToolsOpen]);
  const [edgeSwipeX, setEdgeSwipeX] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLeadId, setMessagesLeadId] = useState<number | null>(null);
  const [messageLoadError, setMessageLoadError] = useState<string | null>(null);
  const [reloadMessagesTick, setReloadMessagesTick] = useState(0);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!quickFilter) return;
    setFilter(quickFilter);
    onClearQuickFilter?.();
  }, [quickFilter, onClearQuickFilter]);

  useEffect(() => {
    setShowScrollBottom(false);
    setReplyToMessage(null);
    setEditingMessage(null);
    setMobileToolsOpen(false);
    setMobileActionsSheetOpen(false);
    setMobileMsgActionTarget(null);
    setEdgeSwipeX(0);
    setHighlightedMsgId(null);
    setInChatSearchOpen(false);
    setInChatSearchQuery("");
    setInChatMatchIdx(0);
    setDraftingAi(false);
    draftingLeadIdRef.current = null;
    setSelectMode(false);
    setSelectedMsgIds(new Set());
    setMsgMenuOpenId(null);
    if (activeTypingLeadRef.current) {
      notifyAdminTyping(false, activeTypingLeadRef.current);
    }
    setPendingVideoFile(null);
    setPendingVideoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setVideoCaption("");
  }, [selectedLeadId]);

  useLayoutEffect(() => {
    onMobileChatViewChange?.(Boolean(mobileShowChat && selectedLeadId));
  }, [mobileShowChat, selectedLeadId, onMobileChatViewChange]);
  const [statusFilter, setStatusFilter] = useState<LeadStatus | "ALL">("ALL");
  const [statusFilterDropdownOpen, setStatusFilterDropdownOpen] = useState(false);
  const [labelFilterId, setLabelFilterId] = useState<string>("ALL");
  const [labelFilterDropdownOpen, setLabelFilterDropdownOpen] = useState(false);
  const [moreFilterDropdownOpen, setMoreFilterDropdownOpen] = useState(false);
  const [editingNoteOpen, setEditingNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [savingNote, setSavingNote] = useState(false);

  const handleSaveLeadNote = async (nextText: string) => {
    if (!selectedLead || savingNote) return;
    setSavingNote(true);
    try {
      const res = await api.updateLeadProfile(selectedLead.id, {
        notes: nextText.trim() || null,
      });
      onLeadUpdated(res.lead);
      setEditingNoteOpen(false);
      toast({
        type: "success",
        title: nextText.trim() ? "Catatan chat disimpan" : "Catatan chat dihapus",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan catatan",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingNote(false);
    }
  };
  const [mutedFilterTabs, setMutedFilterTabs] = useState<Set<string>>(() => loadMutedFilterTabs());
  const [pinnedFilterTabs, setPinnedFilterTabs] = useState<PinnableFilterId[]>(() =>
    loadPinnedFilterTabs()
  );
  const pinnedFilterSet = useMemo(() => new Set<string>(pinnedFilterTabs), [pinnedFilterTabs]);
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: InboxFilter;
    label: string;
    canPin?: boolean;
    x: number;
    y: number;
  } | null>(null);

  const tabLongPressTimerRef = useRef<number | null>(null);
  const tabLongPressOriginRef = useRef<{ x: number; y: number } | null>(null);
  const suppressNextTabClickRef = useRef(false);
  const tabContextOpenedAtRef = useRef(0);

  const clearTabLongPress = () => {
    if (tabLongPressTimerRef.current !== null) {
      window.clearTimeout(tabLongPressTimerRef.current);
      tabLongPressTimerRef.current = null;
    }
    tabLongPressOriginRef.current = null;
  };

  useEffect(() => clearTabLongPress, []);

  const openTabContextMenu = (opts: {
    tabId: InboxFilter;
    label: string;
    canPin?: boolean;
    x: number;
    y: number;
  }) => {
    try {
      window.getSelection()?.removeAllRanges?.();
    } catch {
      // ignore selection clear errors
    }
    tabContextOpenedAtRef.current = Date.now();
    setTabContextMenu(opts);
  };

  const createTabGestureProps = (opts: {
    tabId: InboxFilter;
    label: string;
    canPin?: boolean;
    onTap: () => void;
  }) => ({
    onContextMenu: (e: ReactMouseEvent<HTMLElement>) => {
      e.preventDefault();
      e.stopPropagation();
      clearTabLongPress();
      openTabContextMenu({
        tabId: opts.tabId,
        label: opts.label,
        canPin: opts.canPin,
        x: e.clientX,
        y: e.clientY,
      });
    },
    onTouchStart: (e: ReactTouchEvent<HTMLElement>) => {
      clearTabLongPress();
      const touch = e.touches[0];
      if (!touch) return;
      const x = touch.clientX;
      const y = touch.clientY;
      tabLongPressOriginRef.current = { x, y };
      tabLongPressTimerRef.current = window.setTimeout(() => {
        tabLongPressTimerRef.current = null;
        tabLongPressOriginRef.current = null;
        suppressNextTabClickRef.current = true;
        window.setTimeout(() => {
          suppressNextTabClickRef.current = false;
        }, 600);
        openTabContextMenu({
          tabId: opts.tabId,
          label: opts.label,
          canPin: opts.canPin,
          x,
          y,
        });
      }, 420);
    },
    onTouchMove: (e: ReactTouchEvent<HTMLElement>) => {
      const origin = tabLongPressOriginRef.current;
      const touch = e.touches[0];
      if (!origin || !touch) return;
      if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > 10) {
        clearTabLongPress();
      }
    },
    onTouchEnd: clearTabLongPress,
    onTouchCancel: clearTabLongPress,
    onClick: () => {
      if (suppressNextTabClickRef.current) {
        suppressNextTabClickRef.current = false;
        return;
      }
      opts.onTap();
    },
  });

  useEffect(() => {
    if (!tabContextMenu) return;
    const close = () => {
      if (Date.now() - tabContextOpenedAtRef.current < 300) return;
      setTabContextMenu(null);
    };
    window.addEventListener("click", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [tabContextMenu]);

  const toggleMuteFilterTab = (tabId: InboxFilter) => {
    setMutedFilterTabs((prev) => {
      const next = new Set(prev);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      persistMutedFilterTabs(next);
      return next;
    });
    setTabContextMenu(null);
  };

  const togglePinFilterTab = (tabId: InboxFilter) => {
    if (!PINNABLE_FILTER_SET.has(tabId)) return;
    const id = tabId as PinnableFilterId;
    setPinnedFilterTabs((prev) => {
      const next = prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id];
      persistPinnedFilterTabs(next);
      return next;
    });
    setTabContextMenu(null);
  };
  const [serverFilteredLeads, setServerFilteredLeads] = useState<Lead[] | null>(null);
  const [serverFilteredTotal, setServerFilteredTotal] = useState<number | null>(null);
  const [loadingMoreServerLeads, setLoadingMoreServerLeads] = useState(false);
  const loadingMoreServerLeadsRef = useRef(false);
  const [visibleLeadCount, setVisibleLeadCount] = useState(60);
  const [inProgressOrderLabelsRaw, setInProgressOrderLabelsRaw] = useState("Order baru, Orderan baru");

  useEffect(() => {
    let cancelled = false;
    void api
      .getSettings()
      .then((res) => {
        if (!cancelled && res?.settings?.in_progress_order_labels !== undefined) {
          setInProgressOrderLabelsRaw(res.settings.in_progress_order_labels || "Order baru, Orderan baru");
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const inProgressOrderLabelSet = useMemo(() => {
    const items = inProgressOrderLabelsRaw
      .split(",")
      .map((s) => s.replace(/[\u200e\u200f]/g, "").trim().toLowerCase())
      .filter(Boolean);
    return new Set(items.length > 0 ? items : ["order baru", "orderan baru"]);
  }, [inProgressOrderLabelsRaw]);

  const isLeadOrderInProgress = (lead: Lead): boolean =>
    lead.status !== "WHITELIST" &&
    !lead.jid.endsWith("@g.us") &&
    (lead.labels ?? []).some((lb) =>
      inProgressOrderLabelSet.has(lb.name.replace(/[\u200e\u200f]/g, "").trim().toLowerCase())
    );
  const [chatDrafts, setChatDrafts] = useState<Record<string, string>>(() => loadChatDrafts());
  const replyText = selectedLeadId ? (chatDrafts[String(selectedLeadId)] ?? "") : "";
  const setReplyText = (updater: string | ((prev: string) => string), explicitLeadId?: number) => {
    const targetId = explicitLeadId ?? selectedLeadId;
    if (!targetId) return;
    setChatDrafts((prevDrafts) => {
      const key = String(targetId);
      const prevVal = prevDrafts[key] ?? "";
      const next = typeof updater === "function" ? updater(prevVal) : updater;
      const copy = { ...prevDrafts };
      if (next.trim()) copy[key] = next;
      else delete copy[key];
      persistChatDrafts(copy);
      return copy;
    });
  };
  const [pendingVideoFile, setPendingVideoFile] = useState<File | null>(null);
  const [pendingVideoPreview, setPendingVideoPreview] = useState<string | null>(null);
  const [videoCaption, setVideoCaption] = useState("");
  const [recordingVoice, setRecordingVoice] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const voiceChunksRef = useRef<Blob[]>([]);
  const voiceCancelledRef = useRef(false);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedMsgIds, setSelectedMsgIds] = useState<Set<number>>(new Set());
  const [forwardModalOpen, setForwardModalOpen] = useState(false);
  const [forwardingMessages, setForwardingMessages] = useState(false);
  const [msgMenuOpenId, setMsgMenuOpenId] = useState<number | null>(null);
  const lastTypingSentAtRef = useRef<number>(0);
  const typingIdleTimerRef = useRef<number | null>(null);
  const activeTypingLeadRef = useRef<number | null>(null);

  const notifyAdminTyping = (isTyping: boolean, explicitLeadId?: number) => {
    const targetId = explicitLeadId ?? selectedLeadId;
    if (!targetId) return;
    if (typingIdleTimerRef.current) {
      window.clearTimeout(typingIdleTimerRef.current);
      typingIdleTimerRef.current = null;
    }
    if (isTyping) {
      const now = Date.now();
      if (activeTypingLeadRef.current !== targetId || now - lastTypingSentAtRef.current > 4000) {
        lastTypingSentAtRef.current = now;
        activeTypingLeadRef.current = targetId;
        void api.sendLeadTyping(targetId, true).catch(() => {});
      }
      typingIdleTimerRef.current = window.setTimeout(() => {
        if (activeTypingLeadRef.current === targetId) {
          activeTypingLeadRef.current = null;
          void api.sendLeadTyping(targetId, false).catch(() => {});
        }
      }, 5000);
    } else if (activeTypingLeadRef.current === targetId) {
      activeTypingLeadRef.current = null;
      lastTypingSentAtRef.current = 0;
      void api.sendLeadTyping(targetId, false).catch(() => {});
    }
  };

  useEffect(() => {
    if (msgMenuOpenId === null) return;
    const handleOutside = () => setMsgMenuOpenId(null);
    window.addEventListener("click", handleOutside);
    return () => window.removeEventListener("click", handleOutside);
  }, [msgMenuOpenId]);
  const [replyToMessage, setReplyToMessage] = useState<Message | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const messageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [inChatSearchOpen, setInChatSearchOpen] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState("");
  const [inChatMatchIdx, setInChatMatchIdx] = useState(0);
  const inChatSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [typingStatus, setTypingStatus] = useState<{ leadId: number; text: string } | null>(null);
  const typingTimerRef = useRef<number | null>(null);
  const [reactingMsgId, setReactingMsgId] = useState<number | null>(null);
  const [pendingDocFile, setPendingDocFile] = useState<File | null>(null);
  const [docCaption, setDocCaption] = useState("");
  const docInputRef = useRef<HTMLInputElement | null>(null);
  const [globalMsgResults, setGlobalMsgResults] = useState<
    Awaited<ReturnType<typeof api.searchMessages>>["results"]
  >([]);
  const [searchingMessages, setSearchingMessages] = useState(false);
  const [pendingJumpMsgId, setPendingJumpMsgId] = useState<number | null>(null);
  const [quickReplies, setQuickReplies] = useState<QuickReplyTemplate[]>(() =>
    parseQuickReplies(undefined)
  );
  const [quickRepliesModalOpen, setQuickRepliesModalOpen] = useState(false);
  const [savingQuickReplies, setSavingQuickReplies] = useState(false);
  const csNameRef = useRef("Admin");
  const [slashDismissed, setSlashDismissed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [editingMessage, setEditingMessage] = useState<{ id: number; content: string } | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmDeleteMsg, setConfirmDeleteMsg] = useState<Message | null>(null);
  const [deletingMsg, setDeletingMsg] = useState(false);
  const [confirmForward, setConfirmForward] = useState<{ text?: string; preview: string } | null>(null);
  const [forwardingCourier, setForwardingCourier] = useState(false);
  const [confirmPauseAction, setConfirmPauseAction] = useState<{
    kind: "ai" | "fu" | "crm";
    willPause: boolean;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [draftingAi, setDraftingAi] = useState(false);
  const draftingLeadIdRef = useRef<number | null>(null);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [labelsDropdownOpen, setLabelsDropdownOpen] = useState(false);
  const [labelsModalOpen, setLabelsModalOpen] = useState(false);
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmSaveContact, setConfirmSaveContact] = useState(false);
  const [savingContact, setSavingContact] = useState(false);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [pendingImagePreview, setPendingImagePreview] = useState<string | null>(null);
  const [imageCaption, setImageCaption] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  useBackHandler(Boolean(mobileShowChat && selectedLeadId && isMobileBackNavEligible()), () => {
    setMobileShowChat(false);
  });
  useBackHandler(mobileFilterSheetOpen, () => setMobileFilterSheetOpen(false));
  useBackHandler(mobileActionsSheetOpen, () => setMobileActionsSheetOpen(false));
  useBackHandler(Boolean(mobileMsgActionTarget), () => setMobileMsgActionTarget(null));
  useBackHandler(mobileToolsOpen, () => setMobileToolsOpen(false));
  useBackHandler(inChatSearchOpen, () => setInChatSearchOpen(false));
  useBackHandler(selectMode, () => {
    setSelectMode(false);
    setSelectedMsgIds(new Set());
  });
  useBackHandler(quickRepliesModalOpen, () => setQuickRepliesModalOpen(false));
  useBackHandler(editingNoteOpen, () => setEditingNoteOpen(false));

  useAppRefresh("inbox", () => {
    if (selectedLeadId) {
      setReloadMessagesTick((n) => n + 1);
    }
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesInnerRef = useRef<HTMLDivElement | null>(null);
  const messagesCacheRef = useRef<Map<number, Message[]>>(new Map());
  const setCachedMessages = (leadId: number, msgs: Message[]) => {
    const cache = messagesCacheRef.current;
    if (cache.has(leadId)) cache.delete(leadId);
    cache.set(leadId, msgs);
    while (cache.size > 30) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey === undefined) break;
      cache.delete(oldestKey);
    }
  };
  const prefetchInFlightRef = useRef<
    Map<number, Promise<{ lead: Lead; messages: Message[]; hasMore?: boolean; total?: number }>>
  >(new Map());
  const messagesMetaRef = useRef<Map<number, { hasMore: boolean; total: number | null }>>(
    new Map()
  );
  const [messagesHasMore, setMessagesHasMore] = useState(false);
  const [messagesTotal, setMessagesTotal] = useState<number | null>(null);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const loadingOlderMessagesRef = useRef(false);
  const prependScrollAnchorRef = useRef<{
    leadId: number;
    prevHeight: number;
    prevTop: number;
  } | null>(null);
  const historyAutoRequestedRef = useRef<Set<number>>(new Set());
  const [syncingLeadHistory, setSyncingLeadHistory] = useState(false);

  const handleLoadOlderMessages = async () => {
    if (!selectedLeadId || loadingOlderMessagesRef.current || messages.length === 0) return;
    const targetLeadId = selectedLeadId;
    const oldestMsg = messages[0];
    if (!oldestMsg?.id || oldestMsg.id <= 0) return;
    loadingOlderMessagesRef.current = true;
    setLoadingOlderMessages(true);
    try {
      const res = await api.getLeadMessages(targetLeadId, {
        limit: 150,
        beforeId: oldestMsg.id,
      });
      if (targetLeadId !== selectedLeadId) return;
      const container = messagesContainerRef.current;
      if (container) {
        prependScrollAnchorRef.current = {
          leadId: targetLeadId,
          prevHeight: container.scrollHeight,
          prevTop: container.scrollTop,
        };
      }
      const nextHasMore = Boolean(res.hasMore);
      const nextTotal = typeof res.total === "number" ? res.total : messagesTotal;
      messagesMetaRef.current.set(targetLeadId, { hasMore: nextHasMore, total: nextTotal ?? null });
      setMessagesHasMore(nextHasMore);
      setMessagesTotal(nextTotal ?? null);
      setMessages((prev) => {
        const merged = mergeSortedMessages(prev, res.messages);
        setCachedMessages(targetLeadId, merged);
        return merged;
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memuat pesan lebih lama",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      loadingOlderMessagesRef.current = false;
      setLoadingOlderMessages(false);
    }
  };

  const handleSyncLeadHistory = async (leadId: number) => {
    setSyncingLeadHistory(true);
    try {
      await api.syncLeadHistory(leadId, 50);
      const res = await api.getLeadMessages(leadId);
      setCachedMessages(leadId, res.messages);
      if (leadId === selectedLeadId) {
        setMessages(res.messages);
        setMessagesLeadId(leadId);
      }
      toast({
        type: "success",
        title: "Sinkronisasi riwayat chat diminta dari WA",
        description: "Pesan lama akan muncul otomatis jika tersedia di HP Utama.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menarik riwayat chat",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSyncingLeadHistory(false);
    }
  };

  const prefetchLeadMessages = (leadId: number) => {
    if (!leadId) return;
    if (messagesCacheRef.current.has(leadId) || prefetchInFlightRef.current.has(leadId)) {
      return;
    }
    const req = api
      .getLeadMessages(leadId)
      .then((res) => {
        setCachedMessages(leadId, res.messages);
        messagesMetaRef.current.set(leadId, {
          hasMore: Boolean(res.hasMore),
          total: typeof res.total === "number" ? res.total : null,
        });
        return res;
      })
      .finally(() => {
        prefetchInFlightRef.current.delete(leadId);
      });
    prefetchInFlightRef.current.set(leadId, req);
  };

  const warmedUpCountRef = useRef(0);
  useEffect(() => {
    if (leads.length === 0 || warmedUpCountRef.current >= 2) return;
    const timer = setTimeout(() => {
      const candidates = leads.slice(0, 2).map((l) => l.id);
      warmedUpCountRef.current = candidates.length;
      for (const id of candidates) {
        prefetchLeadMessages(id);
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [leads]);
  const scrollPositionsRef = useRef<Map<number, { top: number; atBottom: boolean }>>(new Map());
  const restoredForLeadRef = useRef<number | null>(null);
  const isRestoringScrollRef = useRef(false);
  const restoreTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const orderInProgressLabelIds = useMemo(
    () =>
      waLabels
        .filter((lb) =>
          inProgressOrderLabelSet.has(
            lb.name.replace(/[\u200e\u200f]/g, "").trim().toLowerCase()
          )
        )
        .map((lb) => lb.id),
    [waLabels, inProgressOrderLabelSet]
  );
  const orderInProgressLabelIdsKey = orderInProgressLabelIds.join(",");

  const serverFilterQuery = useMemo(() => {
    const trimmedSearch = search.trim();
    const isOrderScopeFilter = filter === "order_acquisition" || filter === "order_crm";
    const effectiveLabelId =
      labelFilterId !== "ALL"
        ? labelFilterId
        : isOrderScopeFilter && orderInProgressLabelIdsKey
          ? orderInProgressLabelIdsKey
          : undefined;
    const needsServerQuery =
      labelFilterId !== "ALL" ||
      statusFilter !== "ALL" ||
      trimmedSearch.length > 0 ||
      filter === "paused" ||
      filter === "ai" ||
      filter === "followup" ||
      filter === "non_fb_ads" ||
      filter === "need_human" ||
      filter === "whitelist" ||
      filter === "crm" ||
      filter === "unread" ||
      filter === "groups" ||
      filter === "broadcast" ||
      (isOrderScopeFilter && Boolean(orderInProgressLabelIdsKey));
    if (!needsServerQuery) return null;
    return {
      trimmedSearch,
      params: {
        search: trimmedSearch || undefined,
        status:
          filter === "need_human"
            ? "NEED_HUMAN"
            : filter === "whitelist"
              ? "WHITELIST"
              : statusFilter !== "ALL"
                ? statusFilter
                : undefined,
        labelId: effectiveLabelId,
        pausedOnly: filter === "paused" ? true : undefined,
        aiOnly: filter === "ai" ? true : undefined,
        followUpOnly: filter === "followup" ? true : undefined,
        nonFbAdsOnly: filter === "non_fb_ads" ? true : undefined,
        crmOnly: filter === "crm" || filter === "order_crm" ? true : undefined,
        excludeCrmOnly: filter === "order_acquisition" ? true : undefined,
        unreadOnly: filter === "unread" ? true : undefined,
        groupsOnly: filter === "groups" ? true : undefined,
        broadcastOnly: filter === "broadcast" ? true : undefined,
        compact: true,
      },
    };
  }, [labelFilterId, statusFilter, search, filter, orderInProgressLabelIdsKey]);

  const serverQuerySeqRef = useRef(0);

  useEffect(() => {
    const seq = ++serverQuerySeqRef.current;
    loadingMoreServerLeadsRef.current = false;
    setLoadingMoreServerLeads(false);
    if (!serverFilterQuery) {
      setServerFilteredLeads(null);
      setServerFilteredTotal(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(
      () => {
        void api
          .getLeads({
            ...serverFilterQuery.params,
            limit: 400,
          })
          .then((res) => {
            if (!cancelled && seq === serverQuerySeqRef.current) {
              setServerFilteredLeads(res.leads);
              setServerFilteredTotal(typeof res.total === "number" ? res.total : null);
            }
          })
          .catch(() => {
            // Fall back to in-memory leads if request fails
          });
      },
      serverFilterQuery.trimmedSearch.length > 0 ? 180 : 0
    );

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [serverFilterQuery]);

  const handleLoadMoreServerLeads = async () => {
    if (!serverFilterQuery || !serverFilteredLeads || loadingMoreServerLeadsRef.current) return;
    const seq = serverQuerySeqRef.current;
    const nextPage = getNextLoadMorePage(serverFilteredLeads.length, 200);
    loadingMoreServerLeadsRef.current = true;
    setLoadingMoreServerLeads(true);
    try {
      const res = await api.getLeads({
        ...serverFilterQuery.params,
        page: nextPage,
        limit: 200,
      });
      if (seq !== serverQuerySeqRef.current) return;
      setServerFilteredTotal(typeof res.total === "number" ? res.total : null);
      setServerFilteredLeads((prev) => (prev ? appendOlderLeads(prev, res.leads) : res.leads));
    } catch {
      toast({
        type: "error",
        title: "Gagal memuat chat filter lebih lama",
        description: "Coba ulangi beberapa saat lagi.",
      });
    } finally {
      if (seq === serverQuerySeqRef.current) {
        loadingMoreServerLeadsRef.current = false;
        setLoadingMoreServerLeads(false);
      }
    }
  };

  const mergedLeads = useMemo(() => {
    if (!serverFilteredLeads) return leads;
    const liveById = new Map<number, Lead>();
    for (const l of leads) {
      liveById.set(l.id, l);
    }
    const merged: Lead[] = [];
    const seen = new Set<number>();
    for (const sl of serverFilteredLeads) {
      const live = liveById.get(sl.id);
      merged.push(
        live
          ? {
              ...sl,
              ...live,
              last_sender: live.last_sender ?? sl.last_sender ?? null,
              last_message_preview: live.last_message_preview ?? sl.last_message_preview ?? null,
              labels: live.labels ?? sl.labels ?? [],
            }
          : sl
      );
      seen.add(sl.id);
    }
    for (const l of leads) {
      if (!seen.has(l.id)) {
        merged.push(l);
      }
    }
    return merged;
  }, [leads, serverFilteredLeads]);

  const selectedLead = useMemo(
    () => mergedLeads.find((l) => l.id === selectedLeadId) ?? null,
    [mergedLeads, selectedLeadId]
  );

  useEffect(() => {
    if (!selectedLeadId || selectedLead) return;
    let cancelled = false;
    void api
      .getLeadProfile(selectedLeadId)
      .then((res) => {
        if (!cancelled && res?.lead) {
          onLeadUpdated(res.lead);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [selectedLeadId, selectedLead, onLeadUpdated]);

  const { crmByLeadId, crmByPhone } = useMemo(() => {
    const byId = new Map<number, CrmContact>();
    const byPhone = new Map<string, CrmContact>();
    const normalizePhone = (raw: string) => {
      const digits = raw.replace(/\D/g, "");
      if (!digits) return "";
      return digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
    };
    for (const c of crmContacts) {
      if (c.lead_id) byId.set(c.lead_id, c);
      const digits = normalizePhone(c.phone);
      if (digits) byPhone.set(digits, c);
    }
    return { crmByLeadId: byId, crmByPhone: byPhone };
  }, [crmContacts]);

  const getCrmContactForLead = (lead: Lead | null | undefined): CrmContact | null => {
    if (!lead) return null;
    const byId = crmByLeadId.get(lead.id);
    if (byId) return byId;
    const digits = lead.phone.replace(/\D/g, "");
    const normDigits = digits.startsWith("0") ? `62${digits.slice(1)}` : digits;
    return (normDigits && crmByPhone.get(normDigits)) || null;
  };

  const isLeadInCrm = (lead: Lead | null | undefined): boolean => {
    if (!lead) return false;
    if (lead.status === "WHITELIST" || lead.jid.endsWith("@g.us")) return false;
    if (lead.status === "CRM_NEED_HUMAN") return true;
    return Boolean(getCrmContactForLead(lead));
  };

  const selectedCrmContact = getCrmContactForLead(selectedLead);
  const isSelectedCrmPaused =
    Boolean(selectedLead?.crm_paused) ||
    Boolean(selectedCrmContact && !selectedCrmContact.crm_enabled);
  const selectedIsCrm = isLeadInCrm(selectedLead);
  const globalAiOffForSelected = Boolean(
    selectedLead &&
      selectedLead.status !== "WHITELIST" &&
      (selectedIsCrm ? !crmAiEnabled : !botEnabled)
  );

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return mergedLeads.filter((l) => {
      if (!l.last_message_preview && !l.last_sender) return false;
      if (filter === "groups") {
        if (!l.jid.endsWith("@g.us")) return false;
      } else if (l.jid.endsWith("@g.us")) {
        return false;
      }
      if (statusFilter !== "ALL") {
        if (l.status !== statusFilter) return false;
      } else if (filter === "whitelist") {
        if (l.status !== "WHITELIST") return false;
      } else if (filter !== "groups" && l.status === "WHITELIST") {
        return false;
      }
      if (filter === "unread" && !l.is_unread) return false;
      if (filter === "broadcast") {
        if (!l.broadcast_pending_reply) return false;
      } else if (l.broadcast_pending_reply && (filter === "all" || filter === "unread")) {
        return false;
      }
      if (filter === "need_human" && l.status !== "NEED_HUMAN") {
        return false;
      }
      if (filter === "ai" && l.is_paused) return false;
      if (filter === "paused" && !l.is_paused) return false;
      if (filter === "order_acquisition" && (!isLeadOrderInProgress(l) || isLeadInCrm(l))) return false;
      if (filter === "order_crm" && (!isLeadOrderInProgress(l) || !isLeadInCrm(l))) return false;
      if (
        filter === "followup" &&
        (l.followup_step ?? 0) === 0 &&
        (Boolean(l.is_paused) ||
          (l.order_count ?? 0) > 0 ||
          !["NEW_LEAD", "ASKING", "INTERESTED", "CLOSING"].includes(l.status))
      ) {
        return false;
      }
      if (filter === "crm" && !isLeadInCrm(l)) {
        return false;
      }
      if (
        filter === "non_fb_ads" &&
        ((l.ad_title ?? "").trim() !== "" || (l.ad_source ?? "").trim() !== "")
      ) {
        return false;
      }
      if (labelFilterId === "NONE") {
        if ((l.labels ?? []).length > 0) return false;
      } else if (labelFilterId !== "ALL" && !(l.labels ?? []).some((lb) => lb.id === labelFilterId)) {
        return false;
      }
      if (!q) return true;
      return (
        (l.custom_name ?? "").toLowerCase().includes(q) ||
        (l.push_name ?? "").toLowerCase().includes(q) ||
        l.phone.includes(q) ||
        (l.ad_title ?? "").toLowerCase().includes(q)
      );
    }).sort((a, b) => {
      const pinDiff = (b.is_pinned ? 1 : 0) - (a.is_pinned ? 1 : 0);
      if (pinDiff !== 0) return pinDiff;
      const timeDiff = (b.last_message_at || b.created_at || "").localeCompare(
        a.last_message_at || a.created_at || ""
      );
      if (timeDiff !== 0) return timeDiff;
      return b.id - a.id;
    });
  }, [mergedLeads, search, filter, statusFilter, labelFilterId, crmByLeadId, crmByPhone, inProgressOrderLabelSet]);

  useEffect(() => {
    setVisibleLeadCount(60);
  }, [search, filter, statusFilter, labelFilterId]);

  const visibleLeads = useMemo(
    () => filteredLeads.slice(0, visibleLeadCount),
    [filteredLeads, visibleLeadCount]
  );

  const tabAlertBadges = useMemo(() => {
    const counts: Partial<Record<InboxFilter, { unread: number; needHuman: number }>> = {};
    const bump = (key: InboxFilter, hasUnread: boolean, isNeedHuman: boolean) => {
      const cur = counts[key] ?? { unread: 0, needHuman: 0 };
      if (hasUnread) cur.unread += 1;
      if (isNeedHuman) cur.needHuman += 1;
      counts[key] = cur;
    };
    for (const l of leads) {
      if (!l.last_message_preview && !l.last_sender) continue;
      if (l.status === "HISTORY_CHAT") continue;
      const hasUnread = Boolean(l.is_unread);
      const isNeedHuman = l.status === "NEED_HUMAN";
      if (!hasUnread && !isNeedHuman) continue;
      if (l.jid.endsWith("@g.us")) {
        bump("groups", hasUnread, isNeedHuman);
        continue;
      }
      if (l.status === "WHITELIST") {
        bump("whitelist", hasUnread, isNeedHuman);
        continue;
      }
      if (l.broadcast_pending_reply) {
        bump("broadcast", hasUnread, isNeedHuman);
        continue;
      }
      bump("all", hasUnread, isNeedHuman);
      if (hasUnread) bump("unread", hasUnread, isNeedHuman);
      if (isNeedHuman) bump("need_human", hasUnread, isNeedHuman);
      if (!l.is_paused) bump("ai", hasUnread, isNeedHuman);
      if (l.is_paused) bump("paused", hasUnread, isNeedHuman);
      if (isLeadOrderInProgress(l)) {
        bump(isLeadInCrm(l) ? "order_crm" : "order_acquisition", hasUnread, isNeedHuman);
      }
      if (
        (l.followup_step ?? 0) > 0 ||
        (!l.is_paused &&
          (l.order_count ?? 0) === 0 &&
          ["NEW_LEAD", "ASKING", "INTERESTED", "CLOSING"].includes(l.status))
      ) {
        bump("followup", hasUnread, isNeedHuman);
      }
      if (isLeadInCrm(l)) bump("crm", hasUnread, isNeedHuman);
      if (!(l.ad_title ?? "").trim() && !(l.ad_source ?? "").trim()) {
        bump("non_fb_ads", hasUnread, isNeedHuman);
      }
    }
    return counts;
  }, [leads, crmByLeadId, crmByPhone, inProgressOrderLabelSet]);

  const crmNeedHumanAlertCount = useMemo(
    () =>
      stats?.crmNeedHumanCount ??
      leads.filter((l) => l.status === "CRM_NEED_HUMAN" && !l.jid.endsWith("@g.us")).length,
    [stats?.crmNeedHumanCount, leads]
  );

  useEffect(() => {
    if (focusedLeadId) {
      setSelectedLeadId(focusedLeadId);
      setMobileShowChat(true);
      setFilter("all");
      setStatusFilter("ALL");
      setLabelFilterId("ALL");
      setSearch("");
      onClearFocusedLead?.();
    }
  }, [focusedLeadId, onClearFocusedLead]);

  // Intentionally leave selectedLeadId = null on initial load / refresh so Desktop starts at Welcome screen
  // until the user selects a conversation (deep-links via focusedLeadId still open directly).

  useEffect(() => {
    let cancelled = false;
    restoredForLeadRef.current = null;
    setEditingName(false);
    setLabelsDropdownOpen(false);
    setMenuOpen(false);
    setConfirmDelete(false);
    setConfirmSaveContact(false);
    setPendingImageFile(null);
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setImageCaption("");
    setMessageLoadError(null);
    loadingOlderMessagesRef.current = false;
    setLoadingOlderMessages(false);
    prependScrollAnchorRef.current = null;
    if (!selectedLeadId) {
      setMessages([]);
      setMessagesLeadId(null);
      setMessagesHasMore(false);
      setMessagesTotal(null);
      return;
    }

    const cachedMeta = messagesMetaRef.current.get(selectedLeadId);
    setMessagesHasMore(Boolean(cachedMeta?.hasMore));
    setMessagesTotal(cachedMeta?.total ?? null);

    const cached = messagesCacheRef.current.get(selectedLeadId);
    if (cached) {
      setMessages(cached);
      setMessagesLeadId(selectedLeadId);
    } else {
      let hydrated: Message[] | null = null;
      try {
        const raw = localStorage.getItem(`minai_msg_cache_v1_${getActiveAccountId()}`);
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, Message[]>;
          if (Array.isArray(parsed?.[String(selectedLeadId)])) {
            hydrated = parsed[String(selectedLeadId)];
          }
        }
      } catch {
        // ignore storage errors
      }
      if (hydrated && hydrated.length > 0) {
        setCachedMessages(selectedLeadId, hydrated);
        setMessages(hydrated);
        setMessagesLeadId(selectedLeadId);
      } else {
        setMessages([]);
        setMessagesLeadId(null);
      }
    }

    const inFlight = prefetchInFlightRef.current.get(selectedLeadId);
    const req =
      inFlight ??
      api.getLeadMessages(selectedLeadId).finally(() => {
        prefetchInFlightRef.current.delete(selectedLeadId);
      });

    void req
      .then((res) => {
        if (cancelled) return;
        setMessageLoadError(null);
        const prevCached = messagesCacheRef.current.get(selectedLeadId) ?? [];
        const hasExpandedHistory = prevCached.length > res.messages.length;
        const nextMessages = hasExpandedHistory
          ? mergeSortedMessages(prevCached, res.messages)
          : res.messages;
        const prevMeta = messagesMetaRef.current.get(selectedLeadId);
        const nextTotal =
          typeof res.total === "number" ? res.total : (prevMeta?.total ?? nextMessages.length);
        const nextHasMore = hasExpandedHistory
          ? Boolean(prevMeta?.hasMore ?? nextMessages.length < nextTotal)
          : Boolean(res.hasMore);
        messagesMetaRef.current.set(selectedLeadId, { hasMore: nextHasMore, total: nextTotal });
        setMessagesHasMore(nextHasMore);
        setMessagesTotal(nextTotal);
        setCachedMessages(selectedLeadId, nextMessages);
        try {
          const key = `minai_msg_cache_v1_${getActiveAccountId()}`;
          const raw = localStorage.getItem(key);
          const map: Record<string, Message[]> = raw ? (JSON.parse(raw) as Record<string, Message[]>) : {};
          delete map[String(selectedLeadId)];
          map[String(selectedLeadId)] = res.messages.slice(-40);
          const keys = Object.keys(map);
          if (keys.length > 8) {
            for (const oldKey of keys.slice(0, keys.length - 8)) delete map[oldKey];
          }
          localStorage.setItem(key, JSON.stringify(map));
        } catch {
          // ignore quota errors
        }
        setMessages(nextMessages);
        setMessagesLeadId(selectedLeadId);
        if (res.lead && onLeadUpdated) {
          onLeadUpdated(res.lead);
        }
        // Auto-request older WA history once per session when a chat only has <= 5 messages
        if (
          res.messages.length > 0 &&
          res.messages.length <= 5 &&
          !historyAutoRequestedRef.current.has(selectedLeadId)
        ) {
          setSyncingLeadHistory(true);
          void api
            .syncLeadHistory(selectedLeadId, 50)
            .then(() => {
              historyAutoRequestedRef.current.add(selectedLeadId);
            })
            .catch(() => {
              // Keep un-marked so transient WA reconnects can retry on next open
            })
            .finally(() => {
              if (!cancelled) setSyncingLeadHistory(false);
            });
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const msg = err instanceof Error ? err.message : "Koneksi ke server lambat atau terputus";
        setMessageLoadError(msg);
        setMessagesLeadId(selectedLeadId);
        toast({
          type: "error",
          title: "Gagal memuat percakapan",
          description: msg,
        });
      });

    const socket = getSocket();
    const onReconnect = () => {
      void api
        .getLeadMessages(selectedLeadId)
        .then((res) => {
          if (cancelled) return;
          setMessages((prev) => {
            const merged = mergeSortedMessages(prev, res.messages);
            setCachedMessages(selectedLeadId, merged);
            return merged;
          });
          setMessagesLeadId(selectedLeadId);
          if (typeof res.total === "number") setMessagesTotal(res.total);
        })
        .catch(() => {});
    };
    const onDataCleared = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      messagesCacheRef.current.clear();
      scrollPositionsRef.current.clear();
      setMessages([]);
      setMessagesLeadId(null);
      setSelectedLeadId(null);
    };
    const onMessageUpdated = (payload?: { accountId?: number; leadId?: number; message?: Message }) => {
      if (!payload?.message || payload.leadId === undefined) return;
      if (payload.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      const updated = payload.message;
      const cached = messagesCacheRef.current.get(payload.leadId);
      if (cached) {
        messagesCacheRef.current.set(
          payload.leadId,
          cached.map((m) => (m.id === updated.id ? updated : m))
        );
      }
      if (payload.leadId === selectedLeadId) {
        setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
      }
    };
    const onSettingsUpdated = (payload?: { accountId?: number; settings?: Record<string, string> }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (payload?.settings?.quick_replies_json !== undefined) {
        setQuickReplies(parseQuickReplies(payload.settings.quick_replies_json));
      }
    };
    const onPresence = (payload?: {
      accountId?: number;
      leadId?: number;
      isTyping?: boolean;
      isRecording?: boolean;
    }) => {
      if (!payload || payload.leadId !== selectedLeadId) return;
      if (payload.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (typingTimerRef.current) window.clearTimeout(typingTimerRef.current);
      if (payload.isTyping || payload.isRecording) {
        setTypingStatus({
          leadId: payload.leadId,
          text: payload.isRecording ? "merekam suara..." : "sedang mengetik...",
        });
        typingTimerRef.current = window.setTimeout(() => setTypingStatus(null), 8000);
      } else {
        setTypingStatus(null);
      }
    };
    const onHistorySynced = (payload: { accountId?: number; messagesInserted?: number }) => {
      if (payload.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (!(payload.messagesInserted && payload.messagesInserted > 0)) return;
      messagesCacheRef.current.clear();
      if (!selectedLeadId) return;
      void api
        .getLeadMessages(selectedLeadId)
        .then((res) => {
          if (cancelled) return;
          setMessages((prev) => {
            const merged = mergeSortedMessages(prev, res.messages);
            setCachedMessages(selectedLeadId, merged);
            return merged;
          });
          setMessagesLeadId(selectedLeadId);
          if (typeof res.total === "number") setMessagesTotal(res.total);
        })
        .catch(() => {});
    };
    socket.on("connect", onReconnect);
    socket.on("data:cleared", onDataCleared);
    socket.on("chat:message_updated", onMessageUpdated);
    socket.on("history:synced", onHistorySynced);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("chat:presence", onPresence);
    return () => {
      cancelled = true;
      socket.off("connect", onReconnect);
      socket.off("data:cleared", onDataCleared);
      socket.off("chat:message_updated", onMessageUpdated);
      socket.off("history:synced", onHistorySynced);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("chat:presence", onPresence);
    };
  }, [selectedLeadId, reloadMessagesTick, toast]);

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => {
        setQuickReplies(parseQuickReplies(res.settings?.quick_replies_json));
      })
      .catch(() => {
        // fallback to defaults
      });
    void api
      .getKnowledge()
      .then((res) => {
        const rules = res.rawFiles?.["system-rules.md"] ?? "";
        const match =
          rules.match(/Kamu adalah \*\*([^*]+)\*\*/i)?.[1]?.trim() ||
          rules.match(/-\s*\*\*Nama\s*CS\*\*\s*:\s*([^\n]+)/i)?.[1]?.trim();
        if (match) {
          csNameRef.current = match;
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const el = replyInputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 128)}px`;
  }, [replyText]);

  const slashQuery = !slashDismissed && replyText.startsWith("/") ? replyText.slice(1).split(/\s/)[0] ?? "" : null;
  const filteredQuickReplies =
    slashQuery === null
      ? []
      : quickReplies.filter((t) => {
          const q = slashQuery.toLowerCase();
          return (
            t.shortcut.toLowerCase().includes(q) ||
            t.title.toLowerCase().includes(q) ||
            t.content.toLowerCase().includes(q)
          );
        });

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const inChatMatches = useMemo(() => {
    const q = inChatSearchQuery.trim().toLowerCase();
    if (!q) return [];
    return messages.filter((m) => !m.is_deleted && m.content.toLowerCase().includes(q));
  }, [messages, inChatSearchQuery]);

  const jumpToSearchMatch = (idx: number) => {
    if (inChatMatches.length === 0) return;
    const safeIdx = ((idx % inChatMatches.length) + inChatMatches.length) % inChatMatches.length;
    setInChatMatchIdx(safeIdx);
    const target = inChatMatches[safeIdx];
    if (!target) return;
    messageElsRef.current.get(target.id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMsgId(target.id);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedMsgId(null), 1800);
  };

  useEffect(() => {
    if (!selectedLead) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        setInChatSearchOpen(true);
        requestAnimationFrame(() => inChatSearchInputRef.current?.focus());
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedLead]);

  useEffect(() => {
    setInChatMatchIdx(0);
    if (inChatMatches.length > 0) {
      jumpToSearchMatch(inChatMatches.length - 1);
    }
  }, [inChatSearchQuery]);

  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) {
      setGlobalMsgResults([]);
      setSearchingMessages(false);
      return;
    }
    setSearchingMessages(true);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void api
        .searchMessages(q)
        .then((res) => {
          if (!cancelled) setGlobalMsgResults(res.results);
        })
        .catch(() => {
          if (!cancelled) setGlobalMsgResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingMessages(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [search]);

  useEffect(() => {
    if (!pendingJumpMsgId || messagesLeadId !== selectedLeadId) return;
    if (!messages.some((m) => m.id === pendingJumpMsgId)) return;
    const targetId = pendingJumpMsgId;
    setPendingJumpMsgId(null);
    requestAnimationFrame(() => {
      messageElsRef.current.get(targetId)?.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightedMsgId(targetId);
      if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = window.setTimeout(() => setHighlightedMsgId(null), 2000);
    });
  }, [messages, messagesLeadId, selectedLeadId, pendingJumpMsgId]);

  const extractFirstLink = (text: string): { href: string; host: string; display: string } | null => {
    const match = text.match(/(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/i);
    if (!match) return null;
    const raw = match[0].replace(/[.,!?;:)\]]+$/, "");
    const href = raw.startsWith("http") ? raw : `https://${raw}`;
    try {
      const u = new URL(href);
      return { href, host: u.hostname.replace(/^www\./, ""), display: raw };
    } catch {
      return null;
    }
  };

  const renderMessageContent = (text: string, isCustomerBubble: boolean) => {
    const tokenRegex = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|@[^\s,.;:!?@]+)/gi;
    const nodes: React.ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    let keyIdx = 0;
    while ((match = tokenRegex.exec(text)) !== null) {
      if (match.index > lastIndex) {
        nodes.push(<span key={keyIdx++}>{text.slice(lastIndex, match.index)}</span>);
      }
      const token = match[0];
      if (token.startsWith("@") && token.length > 1) {
        nodes.push(
          <span
            key={keyIdx++}
            className={
              isCustomerBubble
                ? "font-medium text-emerald-600 dark:text-emerald-400"
                : "font-medium text-emerald-200"
            }
          >
            {token}
          </span>
        );
      } else {
        const cleanUrl = token.replace(/[.,!?;:)\]]+$/, "");
        const trailing = token.slice(cleanUrl.length);
        const href = cleanUrl.startsWith("http") ? cleanUrl : `https://${cleanUrl}`;
        nodes.push(
          <a
            key={keyIdx++}
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={cn(
              "underline decoration-1 underline-offset-2 break-all",
              isCustomerBubble
                ? "text-sky-600 hover:text-sky-500 dark:text-sky-400 dark:hover:text-sky-300"
                : "text-sky-200 hover:text-white"
            )}
          >
            {cleanUrl}
          </a>
        );
        if (trailing) nodes.push(<span key={keyIdx++}>{trailing}</span>);
      }
      lastIndex = tokenRegex.lastIndex;
    }
    if (lastIndex < text.length) {
      nodes.push(<span key={keyIdx++}>{text.slice(lastIndex)}</span>);
    }

    const firstLink = extractFirstLink(text);
    if (!firstLink) return nodes;

    return (
      <>
        {nodes}
        <a
          href={firstLink.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => e.stopPropagation()}
          className={cn(
            "mt-2 flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
            isCustomerBubble
              ? "border-border bg-secondary/40 text-foreground hover:bg-secondary/70"
              : "border-white/20 bg-black/20 text-white hover:bg-black/30"
          )}
        >
          <Globe className="h-4 w-4 shrink-0 opacity-80" />
          <div className="min-w-0 flex-1">
            <p className="truncate font-semibold">{firstLink.host}</p>
            <p className="truncate text-[10px] opacity-75">{firstLink.display}</p>
          </div>
          <ExternalLink className="h-3.5 w-3.5 shrink-0 opacity-70" />
        </a>
      </>
    );
  };

  const renderHighlightedSnippet = (text: string, query: string) => {
    const q = query.trim();
    if (!q) return text;
    const lower = text.toLowerCase();
    const idx = lower.indexOf(q.toLowerCase());
    if (idx === -1) return text;
    const start = Math.max(0, idx - 24);
    const prefix = start > 0 ? "..." : "";
    const before = text.slice(start, idx);
    const match = text.slice(idx, idx + q.length);
    const after = text.slice(idx + q.length, idx + q.length + 70);
    return (
      <>
        {prefix}
        {before}
        <span className="font-semibold text-emerald-500">{match}</span>
        {after}
      </>
    );
  };

  const handleTogglePin = async () => {
    if (!selectedLead) return;
    const nextPinned = !Boolean(selectedLead.is_pinned);
    try {
      const res = await api.setLeadPinned(selectedLead.id, nextPinned);
      onLeadUpdated(res.lead);
      toast({
        type: "success",
        title: nextPinned ? "Chat disematkan" : "Sematan chat dilepas",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah sematan chat",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleUnread = async () => {
    if (!selectedLead) return;
    const nextUnread = !Boolean(selectedLead.is_unread);
    try {
      const res = await api.setLeadUnread(selectedLead.id, nextUnread);
      onLeadUpdated(res.lead);
      toast({
        type: "success",
        title: nextUnread ? "Ditandai belum dibaca" : "Ditandai sudah dibaca",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status baca",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSendDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead || !pendingDocFile || sending) return;
    setSending(true);
    try {
      const res = await api.sendAdminDocument(
        selectedLead.id,
        pendingDocFile,
        docCaption.trim(),
        replyToMessage?.id ?? null
      );
      setPendingDocFile(null);
      setDocCaption("");
      setReplyToMessage(null);
      onLeadUpdated(res.lead);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim dokumen",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  const handleReactMessage = async (msg: Message, emoji: string) => {
    if (!selectedLead) return;
    setReactingMsgId(null);
    let currentOwnEmoji = "";
    if (msg.reactions_json) {
      try {
        const list = JSON.parse(msg.reactions_json) as Array<{ actor: string; emoji: string }>;
        currentOwnEmoji = list.find((r) => r.actor === "Anda")?.emoji ?? "";
      } catch {
        currentOwnEmoji = "";
      }
    }
    const nextEmoji = currentOwnEmoji === emoji ? "" : emoji;
    try {
      const res = await api.reactToLeadMessage(selectedLead.id, msg.id, nextEmoji);
      setMessages((prev) =>
        prev.map((item) => (item.id === res.message.id ? res.message : item))
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim reaksi",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleForwardCourierGroup = async (text?: string, groupJids?: string[]) => {
    if (!selectedLead) return;
    try {
      const res = await api.forwardLeadToCourierGroup(selectedLead.id, text, groupJids);
      const sentCount = res.results?.length ?? 1;
      const failedCount = res.failed?.length ?? 0;
      toast({
        type: failedCount > 0 ? "info" : "success",
        title:
          failedCount > 0
            ? `Diteruskan ke ${sentCount} grup (${failedCount} gagal)`
            : sentCount > 1
            ? `Diteruskan ke ${sentCount} Grup Kurir`
            : "Diteruskan ke Grup Kurir",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal meneruskan ke Grup Kurir",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const scrollToQuotedMessage = (quotedWaId: string | null | undefined) => {
    if (!quotedWaId) return;
    const target = messages.find((item) => item.wa_message_id === quotedWaId);
    if (!target) {
      toast({ type: "info", title: "Pesan asli tidak ada di tampilan saat ini" });
      return;
    }
    const el = messageElsRef.current.get(target.id);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    setHighlightedMsgId(target.id);
    if (highlightTimerRef.current) window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedMsgId(null);
    }, 1800);
  };

  const resolveQuickReplyVars = (text: string): string => {
    const leadCallName =
      selectedLead?.custom_name?.trim() ||
      selectedLead?.push_name?.trim() ||
      "Kak";
    return text
      .replace(/\{\{\s*cs\s*\}\}|\{\s*cs\s*\}/gi, csNameRef.current || "Admin")
      .replace(/\{\{\s*nama\s*\}\}|\{\s*nama\s*\}/gi, leadCallName);
  };

  const applyQuickReply = async (tpl: QuickReplyTemplate) => {
    const resolvedContent = resolveQuickReplyVars(tpl.content);
    setSlashDismissed(true);
    if (tpl.imageUrl) {
      try {
        const res = await fetch(tpl.imageUrl);
        if (res.ok) {
          const blob = await res.blob();
          const ext = blob.type.includes("png") ? "png" : blob.type.includes("webp") ? "webp" : "jpg";
          const file = new File([blob], `${tpl.shortcut || "quick-reply"}.${ext}`, {
            type: blob.type || "image/jpeg",
          });
          setPendingImagePreview((prev) => {
            if (prev && prev.startsWith("blob:")) URL.revokeObjectURL(prev);
            return URL.createObjectURL(file);
          });
          setPendingImageFile(file);
          setImageCaption(resolvedContent);
          setReplyText("");
          return;
        }
      } catch {
        // fallback to text only
      }
    }
    setReplyText(resolvedContent);
    requestAnimationFrame(() => replyInputRef.current?.focus());
  };

  const handleSaveQuickReplies = async (next: QuickReplyTemplate[]) => {
    setSavingQuickReplies(true);
    try {
      await api.updateSettings({ quick_replies_json: JSON.stringify(next) });
      setQuickReplies(next);
      toast({ type: "success", title: "Template balasan cepat disimpan" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan template",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingQuickReplies(false);
    }
  };

  useEffect(() => {
    if (!incomingMessage) return;
    const cached = messagesCacheRef.current.get(incomingMessage.leadId);
    if (cached) {
      const idx = cached.findIndex((m) => m.id === incomingMessage.message.id);
      const nextCached =
        idx !== -1
          ? cached.map((m, i) => (i === idx ? incomingMessage.message : m))
          : [...cached, incomingMessage.message];
      messagesCacheRef.current.set(incomingMessage.leadId, nextCached);
    }
    if (incomingMessage.leadId !== selectedLeadId) return;
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === incomingMessage.message.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = incomingMessage.message;
        return next;
      }
      return [...prev, incomingMessage.message];
    });
  }, [incomingMessage, selectedLeadId]);

  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || !selectedLeadId || messagesLeadId !== selectedLeadId) return;

    if (restoredForLeadRef.current !== selectedLeadId) {
      const saved = scrollPositionsRef.current.get(selectedLeadId);
      const applySavedScroll = () => {
        const el = messagesContainerRef.current;
        if (!el) return;
        if (!saved || saved.atBottom) {
          el.scrollTop = el.scrollHeight;
        } else {
          el.scrollTop = saved.top;
        }
      };

      isRestoringScrollRef.current = true;
      if (restoreTimerRef.current) clearTimeout(restoreTimerRef.current);
      restoreTimerRef.current = setTimeout(() => {
        isRestoringScrollRef.current = false;
      }, 450);

      applySavedScroll();
      requestAnimationFrame(applySavedScroll);
      restoredForLeadRef.current = selectedLeadId;
      return;
    }

    if (prependScrollAnchorRef.current?.leadId === selectedLeadId) {
      const anchor = prependScrollAnchorRef.current;
      prependScrollAnchorRef.current = null;
      const delta = container.scrollHeight - anchor.prevHeight;
      container.scrollTop = anchor.prevTop + Math.max(0, delta);
      return;
    }

    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 140) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, messagesLeadId, selectedLeadId]);

  useEffect(() => {
    const inner = messagesInnerRef.current;
    const container = messagesContainerRef.current;
    if (!inner || !container || !selectedLeadId) return;

    const observer = new ResizeObserver(() => {
      if (!isRestoringScrollRef.current) return;
      const saved = scrollPositionsRef.current.get(selectedLeadId);
      if (!saved || saved.atBottom) {
        container.scrollTop = container.scrollHeight;
      } else {
        container.scrollTop = saved.top;
      }
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [selectedLeadId, messagesLeadId]);

  const handleTogglePause = async () => {
    if (!selectedLead) return;
    try {
      const res = await api.toggleLeadPause(selectedLead.id);
      onLeadUpdated(res.lead);
      toast({
        type: "info",
        title: res.lead.is_paused ? "AI Dijeda (Mode Admin)" : "AI Diaktifkan Kembali",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status AI",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleFollowUpPause = async () => {
    if (!selectedLead) return;
    try {
      const res = await api.toggleFollowUpPause(selectedLead.id);
      onLeadUpdated(res.lead);
      toast({
        type: "info",
        title: res.lead.followup_paused
          ? "Follow-Up dijeda (AI tetap aktif)"
          : "Follow-Up diaktifkan kembali",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status Follow-Up",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleCrmPause = async () => {
    if (!selectedLead) return;
    try {
      const res = await api.toggleCrmPause(selectedLead.id);
      if (res.lead) onLeadUpdated(res.lead);
      toast({
        type: "info",
        title: res.paused
          ? "CRM dijeda untuk kontak ini"
          : "CRM diaktifkan kembali",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const PAUSE_CONFIRM_COPY: Record<
    "ai" | "fu" | "crm",
    Record<"pause" | "resume", { title: string; description: string; confirmLabel: string }>
  > = {
    ai: {
      pause: {
        title: "Jeda Balasan Otomatis AI?",
        description:
          "Bot AI akan berhenti membalas pesan pelanggan ini secara otomatis sampai diaktifkan kembali.",
        confirmLabel: "Ya, Jeda AI",
      },
      resume: {
        title: "Aktifkan Kembali AI?",
        description: "Bot AI akan mulai membalas pesan pelanggan ini secara otomatis lagi.",
        confirmLabel: "Ya, Aktifkan AI",
      },
    },
    fu: {
      pause: {
        title: "Jeda Follow-Up Otomatis?",
        description:
          "Pesan Follow-Up terjadwal untuk pelanggan ini akan dijeda sementara (AI tetap aktif).",
        confirmLabel: "Ya, Jeda FU",
      },
      resume: {
        title: "Aktifkan Kembali Follow-Up?",
        description: "Jadwal Follow-Up otomatis untuk pelanggan ini akan dijalankan kembali.",
        confirmLabel: "Ya, Aktifkan FU",
      },
    },
    crm: {
      pause: {
        title: "Jeda Jadwal CRM?",
        description: "Pesan pengingat repeat order CRM untuk kontak ini akan dijeda sementara.",
        confirmLabel: "Ya, Jeda CRM",
      },
      resume: {
        title: "Aktifkan Kembali CRM?",
        description: "Jadwal repeat order CRM untuk kontak ini akan dilanjutkan kembali.",
        confirmLabel: "Ya, Aktifkan CRM",
      },
    },
  };

  const executePauseAction = async (kind: "ai" | "fu" | "crm") => {
    if (kind === "ai") {
      await handleTogglePause();
    } else if (kind === "fu") {
      await handleToggleFollowUpPause();
    } else {
      await handleToggleCrmPause();
    }
  };

  const triggerPauseAction = (kind: "ai" | "fu" | "crm") => {
    if (!selectedLead) return;
    if (!confirmPauseToggle) {
      void executePauseAction(kind);
      return;
    }
    const willPause =
      kind === "ai"
        ? !selectedLead.is_paused
        : kind === "fu"
          ? !selectedLead.followup_paused
          : !isSelectedCrmPaused;
    setConfirmPauseAction({ kind, willPause });
  };

  const handleStatusChange = async (status: LeadStatus) => {
    if (!selectedLead) return;
    try {
      const res = await api.updateLeadStatus(selectedLead.id, status);
      onLeadUpdated(res.lead);
      if (status === "WHITELIST") {
        setFilter("whitelist");
      } else if (filter === "whitelist") {
        setFilter(
          status === "NEED_HUMAN"
            ? "need_human"
            : status === "CRM_NEED_HUMAN"
              ? "crm"
              : "all"
        );
      } else if (filter === "need_human" && status !== "NEED_HUMAN") {
        setFilter(status === "CRM_NEED_HUMAN" ? "crm" : "all");
      }
      toast({ type: "success", title: `Status diubah ke ${LEAD_STATUS_LABELS[status]}` });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveName = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedLead) return;
    try {
      const res = await api.updateLeadName(selectedLead.id, nameDraft);
      onLeadUpdated(res.lead);
      setEditingName(false);
      toast({ type: "success", title: "Nama pelanggan diperbarui" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah nama",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveContact = async () => {
    if (!selectedLead) return;
    setSavingContact(true);
    try {
      const res = await api.saveLeadContact(selectedLead.id);
      onLeadUpdated(res.lead);
      setConfirmSaveContact(false);
      toast({
        type: "success",
        title: "Kontak disimpan ke WhatsApp",
        description: `Tersimpan sebagai "${res.formattedName}"`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan kontak WA",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingContact(false);
    }
  };

  const labelToggleSeqRef = useRef<Map<number, number>>(new Map());
  const [pendingLabelOps, setPendingLabelOps] = useState<
    Record<string, { action: "attach" | "detach"; labelName: string }>
  >({});
  const [labelSyncNotice, setLabelSyncNotice] = useState<{
    leadId: number;
    text: string;
    tone: "success" | "info";
  } | null>(null);
  const labelNoticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const handleToggleChatLabel = async (label: WaLabel) => {
    if (!selectedLead) return;
    const targetLead = selectedLead;
    const opKey = `${targetLead.id}|${label.id}`;
    if (pendingLabelOps[opKey]) return;

    const nextSeq = (labelToggleSeqRef.current.get(targetLead.id) ?? 0) + 1;
    labelToggleSeqRef.current.set(targetLead.id, nextSeq);

    const prevLabels = targetLead.labels ?? [];
    const currentlyAssigned = prevLabels.some((l) => l.id === label.id);
    const assign = !currentlyAssigned;
    const optimisticLabels = currentlyAssigned
      ? prevLabels.filter((l) => l.id !== label.id)
      : [...prevLabels, label];

    setPendingLabelOps((prev) => ({
      ...prev,
      [opKey]: { action: assign ? "attach" : "detach", labelName: label.name },
    }));
    onLeadUpdated({ ...targetLead, labels: optimisticLabels });
    try {
      const res = await api.toggleLeadLabel(targetLead.id, label.id, assign);
      if (labelToggleSeqRef.current.get(targetLead.id) === nextSeq) {
        const mergedLead = res.lead ? { ...res.lead, labels: res.labels } : { ...targetLead, labels: res.labels };
        onLeadUpdated(mergedLead);
      }
      const autoAdded = res.labels
        .filter((l) => l.id !== label.id && !prevLabels.some((p) => p.id === l.id))
        .map((l) => l.name);
      const autoRemoved = prevLabels
        .filter((p) => p.id !== label.id && !res.labels.some((l) => l.id === p.id))
        .map((p) => p.name);

      let noticeText = `"${label.name}" ${assign ? "terpasang" : "dilepas"} & tersinkron ke WA.`;
      let noticeTone: "success" | "info" = "success";
      if (autoAdded.length > 0 || autoRemoved.length > 0) {
        const parts = [`"${label.name}" ${assign ? "terpasang" : "dilepas"}`];
        if (autoRemoved.length > 0) parts.push(`otomatis melepas ${autoRemoved.join(", ")}`);
        if (autoAdded.length > 0) parts.push(`otomatis memasang ${autoAdded.join(", ")}`);
        noticeText = `Auto-labeling: ${parts.join(" • ")}`;
        noticeTone = "info";
        toast({
          type: "success",
          title: "Label & Auto-Labeling Diperbarui",
          description: parts.join(" • "),
        });
      }
      if (labelNoticeTimerRef.current) clearTimeout(labelNoticeTimerRef.current);
      setLabelSyncNotice({ leadId: targetLead.id, text: noticeText, tone: noticeTone });
      labelNoticeTimerRef.current = setTimeout(() => {
        setLabelSyncNotice((cur) => (cur?.leadId === targetLead.id ? null : cur));
      }, 4500);
    } catch (err) {
      if (labelToggleSeqRef.current.get(targetLead.id) === nextSeq) {
        onLeadUpdated({ ...targetLead, labels: prevLabels });
      }
      toast({
        type: "error",
        title: "Gagal memperbarui label chat",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setPendingLabelOps((prev) => {
        const next = { ...prev };
        delete next[opKey];
        return next;
      });
    }
  };

  const handleOpenGroupSenderChat = async (senderQuery: string, groupJid: string) => {
    try {
      const res = await api.openChatFromGroupSender(senderQuery, groupJid);
      onLeadUpdated(res.lead);
      if (filter === "groups") {
        setFilter("all");
      }
      setSelectedLeadId(res.lead.id);
      setMobileShowChat(true);
    } catch (err) {
      toast({
        type: "error",
        title: "Tidak bisa membuka chat pribadi",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDeleteChat = async () => {
    if (!selectedLead) return;
    const deletedId = selectedLead.id;
    try {
      await api.deleteLead(deletedId);
      setConfirmDelete(false);
      setSelectedLeadId(null);
      setMessages([]);
      onLeadDeleted(deletedId);
      toast({ type: "info", title: "Chat berhasil dihapus" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus chat",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSelectImageFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({
        type: "error",
        title: "Format tidak didukung",
        description: "Pilih file gambar (JPG, PNG, WEBP, GIF).",
      });
      return;
    }
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setPendingImageFile(file);
    setImageCaption(replyText);
  };

  const clearPendingImage = () => {
    setPendingImageFile(null);
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setImageCaption("");
  };

  const handleSendImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead || !pendingImageFile || sending) return;
    setSending(true);
    try {
      const res = await api.sendAdminImage(
        selectedLead.id,
        pendingImageFile,
        (replyText || imageCaption).trim(),
        replyToMessage?.id ?? null
      );
      clearPendingImage();
      setReplyText("");
      setReplyToMessage(null);
      onLeadUpdated(res.lead);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim gambar",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  useEffect(() => {
    if (!recordingVoice) {
      setRecordingSeconds(0);
      return;
    }
    const timer = window.setInterval(() => setRecordingSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [recordingVoice]);

  const handleSelectVideoFile = (file: File | null | undefined) => {
    if (!file) return;
    setPendingVideoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setPendingVideoFile(file);
    setVideoCaption(replyText);
  };

  const clearPendingVideo = () => {
    setPendingVideoFile(null);
    setPendingVideoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setVideoCaption("");
  };

  const handleSelectAnyDroppedFile = (file: File | null | undefined) => {
    if (!file) return;
    if (file.type.startsWith("image/")) {
      handleSelectImageFile(file);
    } else if (file.type.startsWith("video/")) {
      handleSelectVideoFile(file);
    } else {
      setPendingDocFile(file);
      setDocCaption(replyText);
    }
  };

  const handleSendVideo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead || !pendingVideoFile || sending) return;
    setSending(true);
    try {
      const res = await api.sendLeadVideo(
        selectedLead.id,
        pendingVideoFile,
        videoCaption.trim(),
        replyToMessage?.id ?? null
      );
      clearPendingVideo();
      setReplyText("");
      setReplyToMessage(null);
      onLeadUpdated(res.lead);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim video",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  const startVoiceRecording = async () => {
    if (!selectedLead || recordingVoice || sending) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      toast({
        type: "error",
        title: "Browser tidak mendukung rekam suara",
        description: "Gunakan Chrome/Edge terbaru atau pastikan akses mikrofon diizinkan.",
      });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredMime = MediaRecorder.isTypeSupported("audio/ogg; codecs=opus")
        ? "audio/ogg; codecs=opus"
        : MediaRecorder.isTypeSupported("audio/webm; codecs=opus")
          ? "audio/webm; codecs=opus"
          : "";
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      voiceChunksRef.current = [];
      voiceCancelledRef.current = false;
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) voiceChunksRef.current.push(ev.data);
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        setRecordingVoice(false);
        if (voiceCancelledRef.current) return;
        const mimeType = recorder.mimeType || preferredMime || "audio/ogg";
        const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(voiceChunksRef.current, { type: mimeType });
        if (blob.size === 0 || !selectedLead) return;
        const file = new File([blob], `voice-note-${Date.now()}.${ext}`, { type: mimeType });
        setSending(true);
        try {
          const res = await api.sendLeadAudio(
            selectedLead.id,
            file,
            replyToMessage?.id ?? null,
            true
          );
          setReplyToMessage(null);
          onLeadUpdated(res.lead);
          setMessages((prev) =>
            prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
          );
        } catch (err) {
          toast({
            type: "error",
            title: "Gagal mengirim voice note",
            description: err instanceof Error ? err.message : undefined,
          });
        } finally {
          setSending(false);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      setRecordingVoice(true);
    } catch (err) {
      toast({
        type: "error",
        title: "Izin mikrofon ditolak",
        description: err instanceof Error ? err.message : "Izinkan akses mikrofon di browser.",
      });
    }
  };

  const stopAndSendVoice = () => {
    voiceCancelledRef.current = false;
    mediaRecorderRef.current?.stop();
  };

  const cancelVoiceRecording = () => {
    voiceCancelledRef.current = true;
    mediaRecorderRef.current?.stop();
    setRecordingVoice(false);
  };

  const handleForwardSelectedMessages = async (targetLeadIds: number[]) => {
    if (!selectedLead || selectedMsgIds.size === 0 || targetLeadIds.length === 0) return;
    setForwardingMessages(true);
    try {
      const res = await api.forwardLeadMessages(
        selectedLead.id,
        Array.from(selectedMsgIds),
        targetLeadIds
      );
      toast({
        type: "success",
        title: "Pesan diteruskan",
        description: `${res.forwardedCount} pesan diteruskan ke ${res.targetCount} chat.`,
      });
      setForwardModalOpen(false);
      setSelectMode(false);
      setSelectedMsgIds(new Set());
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal meneruskan pesan",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setForwardingMessages(false);
    }
  };

  const handleGenerateAiDraft = async () => {
    if (!selectedLead || draftingAi || sending) return;
    const targetLeadId = selectedLead.id;
    const rawDraft = replyText.trim();
    const draftInstruction = rawDraft && rawDraft !== "/" ? rawDraft : undefined;
    setDraftingAi(true);
    draftingLeadIdRef.current = targetLeadId;
    try {
      const res = await api.draftAdminReply(targetLeadId, {
        draftInstruction,
        replyToMessageId: replyToMessage?.id ?? null,
      });
      if (draftingLeadIdRef.current !== targetLeadId) return;
      setSlashDismissed(true);
      setReplyText(res.draft);
      toast({
        type: "success",
        title: res.mode === "rewrite" ? "Balasan dirapikan AI" : "Saran balasan AI siap",
        description: "Silakan cek atau edit dulu sebelum menekan Kirim.",
      });
      requestAnimationFrame(() => {
        const el = replyInputRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(res.draft.length, res.draft.length);
      });
    } catch (err) {
      if (draftingLeadIdRef.current !== targetLeadId) return;
      toast({
        type: "error",
        title: "Gagal membuat saran AI",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      if (draftingLeadIdRef.current === targetLeadId) {
        setDraftingAi(false);
        draftingLeadIdRef.current = null;
      }
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pendingImageFile) {
      await handleSendImage(e);
      return;
    }
    const trimmedText = replyText.trim();
    if (!selectedLead || !trimmedText) return;
    const targetLeadId = selectedLead.id;
    const replyTo = replyToMessage;
    const tempId = -(Date.now() + Math.floor(Math.random() * 1000));
    const optimisticMsg: Message = {
      id: tempId,
      account_id: selectedLead.account_id,
      lead_id: targetLeadId,
      wa_message_id: null,
      sender_type: "admin",
      message_type: "text",
      content: trimmedText,
      tokens_used: 0,
      quoted_wa_message_id: replyTo?.wa_message_id ?? null,
      quoted_sender: replyTo
        ? replyTo.sender_type === "customer"
          ? selectedLead.custom_name || selectedLead.push_name || selectedLead.phone
          : "Anda"
        : null,
      quoted_content: replyTo ? replyTo.content : null,
      wa_ack: 0,
      created_at: new Date().toISOString(),
    };

    setReplyText("");
    setReplyToMessage(null);
    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      const res = await api.sendAdminReply(
        targetLeadId,
        trimmedText,
        replyTo?.id ?? null
      );
      onLeadUpdated(res.lead);
      setMessages((prev) => {
        if (prev.some((m) => m.id === res.message.id)) {
          return prev.filter((m) => m.id !== tempId);
        }
        if (prev.some((m) => m.id === tempId)) {
          return prev.map((m) => (m.id === tempId ? res.message : m));
        }
        return prev;
      });
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempId));
      setReplyText((curr) => (curr.trim() ? curr : trimmedText), targetLeadId);
      toast({
        type: "error",
        title: "Gagal mengirim pesan WhatsApp",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const oldestLoadedDateLabel = useMemo(() => {
    const sourceList = filteredLeads.length > 0 ? filteredLeads : mergedLeads;
    for (let i = sourceList.length - 1; i >= 0; i -= 1) {
      const item = sourceList[i];
      if (item.is_pinned) continue;
      const ts = item.last_message_at || item.created_at;
      const formatted = formatLayerSentAt(ts);
      if (formatted) return formatted;
    }
    const last = sourceList[sourceList.length - 1];
    return last ? formatLayerSentAt(last.last_message_at || last.created_at) : null;
  }, [filteredLeads, mergedLeads]);

  const renderedLeadItems = useMemo(() => {
    let prevDateKey = "";
    let shownPinnedHeader = false;
    return visibleLeads.map((lead) => {
      const active = lead.id === selectedLeadId;
      const displayName = lead.custom_name || lead.push_name || lead.phone;
      const isUnread = Boolean(lead.is_unread);
      const needHuman = lead.status === "NEED_HUMAN";
      const crmNeedHuman = lead.status === "CRM_NEED_HUMAN";
      const leadTs = lead.last_message_at || lead.created_at || "";

      let sectionDividerEl: ReactNode = null;
      if (lead.is_pinned) {
        if (!shownPinnedHeader) {
          shownPinnedHeader = true;
          sectionDividerEl = (
            <div className="sticky top-0 z-10 border-b border-border/60 bg-secondary/95 px-3.5 py-1 text-[10.5px] font-semibold tracking-wide text-primary backdrop-blur-xs">
              Disematkan
            </div>
          );
        }
      } else {
        const dateKey = getChatDateKey(leadTs);
        if (dateKey && dateKey !== prevDateKey) {
          prevDateKey = dateKey;
          const dateLabel = formatChatListDateDivider(leadTs);
          if (dateLabel) {
            sectionDividerEl = (
              <div className="sticky top-0 z-10 border-b border-border/60 bg-secondary/95 px-3.5 py-1 text-[10.5px] font-semibold tracking-wide text-muted-foreground backdrop-blur-xs">
                {dateLabel}
              </div>
            );
          }
        }
      }

      return (
        <Fragment key={lead.id}>
          {sectionDividerEl}
          <button
            type="button"
            onMouseEnter={() => prefetchLeadMessages(lead.id)}
            onClick={() => {
              setSelectedLeadId(lead.id);
              setMobileShowChat(true);
            }}
            className={cn(
              "flex w-full items-start gap-3 px-4 py-3 text-left transition-[background-color,transform] duration-150 ease-out hover:bg-accent/60 active:scale-[0.99] sm:px-3.5",
              needHuman &&
                "border-l-[3px] border-l-rose-500 bg-rose-50/45 hover:bg-rose-50/80 dark:bg-rose-950/20 dark:hover:bg-rose-950/35",
              crmNeedHuman &&
                "border-l-[3px] border-l-orange-500 bg-orange-50/45 hover:bg-orange-50/80 dark:bg-orange-950/20 dark:hover:bg-orange-950/35",
              active &&
                (needHuman
                  ? "bg-rose-100/60 dark:bg-rose-950/40"
                  : crmNeedHuman
                    ? "bg-orange-100/60 dark:bg-orange-950/40"
                    : "bg-primary/10")
            )}
          >
            <div className="relative shrink-0">
              <LeadAvatar name={displayName} avatarUrl={lead.avatar_url} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {Boolean(lead.is_pinned) && (
                    <span title="Chat disematkan" className="shrink-0 text-primary">
                      <Pin className="h-3 w-3" />
                    </span>
                  )}
                  <span
                    className={cn(
                      "truncate text-sm",
                      lead.is_unread ? "font-semibold text-foreground" : "font-medium"
                    )}
                  >
                    {displayName}
                  </span>
                  {lead.contact_saved_at ? (
                    <span
                      title="Kontak sudah tersimpan di WhatsApp"
                      className="inline-flex shrink-0 items-center text-emerald-600 dark:text-emerald-400"
                    >
                      <UserCheck className="h-3.5 w-3.5" />
                    </span>
                  ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {lead.last_message_at && (
                    <span
                      className={cn(
                        "text-[11px] tabular-nums leading-none",
                        isUnread ? "font-semibold text-emerald-500" : "text-muted-foreground"
                      )}
                    >
                      {formatChatListTime(lead.last_message_at)}
                    </span>
                  )}
                  {isUnread && (
                    <span
                      title="Belum dibaca"
                      className="h-2.5 w-2.5 shrink-0 rounded-full bg-emerald-500"
                    />
                  )}
                </div>
              </div>
              <p
                className={cn(
                  "mt-0.5 truncate text-xs",
                  isUnread ? "font-medium text-foreground" : "text-muted-foreground"
                )}
              >
                {chatDrafts[String(lead.id)] ? (
                  <>
                    <span className="font-semibold text-emerald-500">Draft: </span>
                    {chatDrafts[String(lead.id)]}
                  </>
                ) : (
                  lead.last_message_preview || "Belum ada pesan"
                )}
              </p>
              {lead.notes?.trim() && (
                <p className="mt-0.5 flex items-center gap-1 truncate text-[11px] text-amber-600 dark:text-amber-400">
                  <StickyNote className="h-3 w-3 shrink-0" />
                  <span className="truncate">{lead.notes.trim()}</span>
                </p>
              )}
              <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px]">
                <div className="flex min-w-0 items-center gap-1 overflow-hidden">
                  <span
                    className={cn(
                      "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium leading-none",
                      lead.jid.endsWith("@g.us")
                        ? "bg-teal-500/15 text-teal-700 dark:text-teal-300"
                        : lead.status === "WHITELIST"
                          ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                          : lead.is_paused
                            ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                            : "bg-muted text-muted-foreground"
                    )}
                  >
                    {lead.jid.endsWith("@g.us")
                      ? "Grup"
                      : lead.status === "WHITELIST"
                        ? "Whitelist"
                        : lead.is_paused
                          ? "AI dijeda"
                          : "AI"}
                  </span>
                  {Boolean(lead.followup_paused) &&
                    !lead.jid.endsWith("@g.us") &&
                    lead.status !== "WHITELIST" && (
                      <span
                        title="Follow-Up otomatis dijeda untuk kontak ini"
                        className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium leading-none text-amber-700 dark:text-amber-300"
                      >
                        FU dijeda
                      </span>
                    )}
                  {(lead.followup_step ?? 0) > 0 && (
                    <span
                      title={`Sudah follow-up layer #${lead.followup_step}`}
                      className="shrink-0 text-[10px] font-semibold leading-none text-sky-600 dark:text-sky-400"
                    >
                      FU #{lead.followup_step}
                    </span>
                  )}
                  {(() => {
                    const crm = getCrmContactForLead(lead);
                    if (!crm) return null;
                    return (
                      <>
                        {!crm.crm_enabled && (
                          <span
                            title="CRM otomatis dijeda untuk kontak ini"
                            className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-medium leading-none text-amber-700 dark:text-amber-300"
                          >
                            CRM dijeda
                          </span>
                        )}
                        <span
                          title={
                            crm.crm_step > 0
                              ? `Sudah terkirim CRM layer #${crm.crm_step}`
                              : "Terdaftar di CRM (Menunggu Layer #1)"
                          }
                          className="shrink-0 text-[10px] font-semibold leading-none text-violet-600 dark:text-violet-400"
                        >
                          CRM #{crm.crm_step}
                        </span>
                      </>
                    );
                  })()}
                  {Boolean(lead.broadcast_pending_reply) &&
                    !lead.jid.endsWith("@g.us") &&
                    lead.status !== "WHITELIST" && (
                      <span
                        title="Chat sedang berada di alur Broadcast"
                        className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold leading-none text-amber-700 dark:text-amber-300"
                      >
                        Broadcast
                      </span>
                    )}
                  {Boolean(lead.broadcast_promo_active) &&
                    !lead.jid.endsWith("@g.us") &&
                    lead.status !== "WHITELIST" && (() => {
                      const expMs = lead.broadcast_promo_expires_at
                        ? Date.parse(lead.broadcast_promo_expires_at)
                        : NaN;
                      const isExpired = Number.isFinite(expMs) && Date.now() > expMs;
                      const expLabel = Number.isFinite(expMs)
                        ? new Date(expMs).toLocaleString("id-ID", {
                            day: "2-digit",
                            month: "short",
                            hour: "2-digit",
                            minute: "2-digit",
                            hour12: false,
                          })
                        : null;
                      return (
                        <span
                          title={
                            isExpired
                              ? `Promo Broadcast berakhir pada ${expLabel}`
                              : expLabel
                                ? `Promo Broadcast aktif s/d ${expLabel}`
                                : "Promo Broadcast aktif"
                          }
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none",
                            isExpired
                              ? "bg-muted text-muted-foreground"
                              : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                          )}
                        >
                          {isExpired ? "Promo Exp" : "Promo"}
                        </span>
                      );
                    })()}
                  {lead.ad_title && (
                    <span
                      title={`Iklan FB: ${lead.ad_title}`}
                      className="truncate text-[10px] font-medium text-primary"
                    >
                      • FB Ads
                    </span>
                  )}
                </div>
                <span
                  className={cn(
                    "shrink-0 text-[10.5px] font-semibold leading-tight",
                    LEAD_STATUS_TEXT_STYLES[lead.status]
                  )}
                >
                  {LEAD_STATUS_LABELS[lead.status]}
                </span>
              </div>
              {(lead.labels ?? []).length > 0 && (
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {(lead.labels ?? []).map((lb) => (
                    <span
                      key={lb.id}
                      className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px]"
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ backgroundColor: getLabelColorHex(lb.color) }}
                      />
                      {lb.name}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </button>
        </Fragment>
      );
    });
  }, [visibleLeads, selectedLeadId, crmContacts]);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden rounded-none border-0 bg-card sm:rounded-lg sm:border sm:border-border sm:shadow-xs">
      {/* Left: Lead List */}
      <div
        className={cn(
          "flex w-full shrink-0 flex-col border-r border-border lg:flex lg:w-[360px] xl:w-[420px] 2xl:w-[460px]",
          mobileShowChat && selectedLead && edgeSwipeX === 0
            ? "invisible pointer-events-none lg:visible lg:pointer-events-auto"
            : ""
        )}
      >
        <div className="space-y-2.5 border-b border-border px-4 py-3 sm:p-2.5">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground sm:top-2" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari nama, nomor, chat..."
                  className="h-9 pl-8 text-xs sm:h-8"
                />
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon"
              title="Sinkronkan chat terbaru (24 jam) dari HP Utama"
              onClick={() => {
                void api
                  .syncRecentChats(24, 25)
                  .then((res) => {
                    toast({
                      type: "success",
                      title: `Sinkronisasi ${res.requestedCount} chat terbaru dimulai`,
                      description:
                        "Pesan yang terlewat dari HP Utama (24 jam terakhir) akan masuk otomatis.",
                    });
                  })
                  .catch((err) => {
                    toast({
                      type: "error",
                      title: "Gagal menyinkronkan chat",
                      description: err instanceof Error ? err.message : undefined,
                    });
                  });
              }}
              className="h-9 w-9 shrink-0 sm:h-8 sm:w-8"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </Button>
            {(() => {
              const hasExtraFilter =
                statusFilter !== "ALL" ||
                labelFilterId !== "ALL" ||
                (["ai", "paused", "followup", "crm", "non_fb_ads", "broadcast", "groups", "whitelist"].includes(
                  filter
                ) &&
                  !pinnedFilterSet.has(filter));
              const mobileExtraUnread =
                (!mutedFilterTabs.has("groups") && !pinnedFilterSet.has("groups")
                  ? tabAlertBadges.groups?.unread ?? 0
                  : 0) +
                (!mutedFilterTabs.has("whitelist") && !pinnedFilterSet.has("whitelist")
                  ? tabAlertBadges.whitelist?.unread ?? 0
                  : 0);
              const mobileExtraCrmNeedHuman =
                !mutedFilterTabs.has("crm") && !pinnedFilterSet.has("crm")
                  ? crmNeedHumanAlertCount
                  : 0;
              return (
                <Button
                  type="button"
                  variant={hasExtraFilter ? "secondary" : "outline"}
                  size="sm"
                  onClick={() => setMobileFilterSheetOpen(true)}
                  className={cn(
                    "relative h-9 shrink-0 gap-1.5 px-2.5 text-xs sm:hidden",
                    hasExtraFilter && "border-primary/50 bg-primary/10 text-primary"
                  )}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Filter</span>
                  {mobileExtraUnread > 0 && (
                    <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                      {mobileExtraUnread}
                    </span>
                  )}
                  {mobileExtraCrmNeedHuman > 0 && (
                    <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                      {mobileExtraCrmNeedHuman}
                    </span>
                  )}
                  {hasExtraFilter && mobileExtraUnread === 0 && mobileExtraCrmNeedHuman === 0 && (
                    <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                  )}
                </Button>
              );
            })()}
          </div>
          <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:grid sm:grid-cols-2 sm:gap-1.5 sm:overflow-visible sm:pb-0">
            {(
              [
                { id: "all", label: "Semua", icon: Inbox, fullWidth: true, canPin: false },
                { id: "unread", label: "Belum Dibaca", icon: MailOpen, fullWidth: false, canPin: false },
                { id: "need_human", label: "Ke Admin", icon: UserCheck, fullWidth: false, canPin: false },
                { id: "order_acquisition", label: "Order Akuisisi", icon: Package, fullWidth: false, canPin: false },
                { id: "order_crm", label: "Order CRM", icon: Repeat, fullWidth: false, canPin: false },
                ...pinnedFilterTabs
                  .map((pid) => PINNABLE_SECONDARY_FILTERS.find((s) => s.id === pid))
                  .filter((s): s is (typeof PINNABLE_SECONDARY_FILTERS)[number] => Boolean(s))
                  .map((s, idx, arr) => ({
                    id: s.id,
                    label: s.label,
                    icon: s.icon,
                    fullWidth: arr.length % 2 === 1 && idx === arr.length - 1,
                    canPin: true,
                  })),
              ] satisfies Array<{
                id: InboxFilter;
                label: string;
                icon: typeof Inbox;
                fullWidth: boolean;
                canPin: boolean;
              }>
            ).map((f) => {
              const TabIcon = f.icon;
              const badge = tabAlertBadges[f.id] ?? { unread: 0, needHuman: 0 };
              const isMuted = mutedFilterTabs.has(f.id);
              const unreadTabCount =
                !isMuted && f.id === "unread"
                  ? (stats?.unreadCount ?? badge.unread)
                  : !isMuted && (f.id === "groups" || f.id === "whitelist")
                    ? (tabAlertBadges[f.id]?.unread ?? 0)
                    : 0;
              const needHumanTabCount =
                !isMuted && f.id === "need_human"
                  ? (stats?.needHumanCount ?? badge.needHuman)
                  : !isMuted && f.id === "crm"
                    ? crmNeedHumanAlertCount
                    : 0;
              return (
                <button
                  key={f.id}
                  type="button"
                  title={
                    `${f.label}` +
                    (f.canPin ? " (Tab di-pin • klik kanan untuk lepas pin / atur notif)" : " (Klik kanan untuk atur notif)") +
                    (isMuted ? " • Notif dimatikan" : "") +
                    (unreadTabCount > 0 ? ` • ${unreadTabCount} belum dibaca` : "") +
                    (needHumanTabCount > 0 ? ` • ${needHumanTabCount} butuh admin` : "")
                  }
                  {...createTabGestureProps({
                    tabId: f.id,
                    label: f.label,
                    canPin: f.canPin,
                    onTap: () => {
                      setFilter(f.id);
                      setStatusFilter("ALL");
                      setMoreFilterDropdownOpen(false);
                    },
                  })}
                  className={cn(
                    "select-none [-webkit-touch-callout:none] touch-manipulation inline-flex min-h-[34px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 py-1.5 text-center text-xs font-medium transition-colors focus-visible:outline-none sm:min-h-[38px] sm:w-full sm:rounded-lg sm:px-2.5 sm:py-2",
                    f.fullWidth && "sm:col-span-2",
                    filter === f.id
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "border border-border/70 bg-secondary/70 text-muted-foreground hover:bg-secondary hover:text-foreground sm:border-transparent"
                  )}
                >
                  <TabIcon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                  <span className="truncate">{f.label}</span>
                  {f.canPin && <Pin className="h-2.5 w-2.5 shrink-0 opacity-55" />}
                  {isMuted && <BellOff className="h-3 w-3 shrink-0 opacity-60" />}
                  {unreadTabCount > 0 && (
                    <span
                      className={cn(
                        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-none tabular-nums",
                        filter === f.id
                          ? "bg-white text-emerald-700"
                          : "bg-emerald-600 text-white"
                      )}
                    >
                      {unreadTabCount}
                    </span>
                  )}
                  {needHumanTabCount > 0 && (
                    <span
                      className={cn(
                        "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full px-1 text-[9px] font-semibold leading-none text-white tabular-nums",
                        f.id === "crm" ? "bg-amber-500" : "bg-rose-500",
                        filter === f.id && "ring-1 ring-white/50"
                      )}
                    >
                      {needHumanTabCount}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
          {(() => {
            const secondaryFilters = PINNABLE_SECONDARY_FILTERS;
            const activeSecondary =
              !pinnedFilterSet.has(filter)
                ? secondaryFilters.find((s) => s.id === filter) ?? null
                : null;
            const secondaryUnreadTotal =
              (!mutedFilterTabs.has("groups") && !pinnedFilterSet.has("groups")
                ? tabAlertBadges.groups?.unread ?? 0
                : 0) +
              (!mutedFilterTabs.has("whitelist") && !pinnedFilterSet.has("whitelist")
                ? tabAlertBadges.whitelist?.unread ?? 0
                : 0);
            const secondaryCrmNeedHuman =
              !mutedFilterTabs.has("crm") && !pinnedFilterSet.has("crm")
                ? crmNeedHumanAlertCount
                : 0;
            return (
              <div className="hidden flex-wrap items-center gap-1.5 sm:flex">
                <div className="relative min-w-[118px] flex-1">
                  <button
                    type="button"
                    onClick={() => {
                      setMoreFilterDropdownOpen((v) => !v);
                      setStatusFilterDropdownOpen(false);
                      setLabelFilterDropdownOpen(false);
                    }}
                    className={cn(
                      "flex h-9 w-full items-center justify-between gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      activeSecondary
                        ? "border-primary/60 bg-primary/15 text-foreground"
                        : "border-input bg-background text-foreground hover:bg-accent/40"
                    )}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <SlidersHorizontal className="h-3 w-3 shrink-0 text-muted-foreground" />
                      <span className="truncate">
                        {activeSecondary ? activeSecondary.label : "Lainnya"}
                      </span>
                      {!activeSecondary && secondaryUnreadTotal > 0 && (
                        <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                          {secondaryUnreadTotal}
                        </span>
                      )}
                      {!activeSecondary && secondaryCrmNeedHuman > 0 && (
                        <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                          {secondaryCrmNeedHuman}
                        </span>
                      )}
                    </span>
                    <ChevronDown
                      className={cn(
                        "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                        moreFilterDropdownOpen && "rotate-180"
                      )}
                    />
                  </button>
                  {moreFilterDropdownOpen && (
                    <div className="absolute left-0 top-9 z-40 w-44 rounded-lg border border-border bg-white p-1 text-xs shadow-xl dark:bg-zinc-900">
                      {secondaryFilters.map((sf) => {
                        const SfIcon = sf.icon;
                        const sfMuted = mutedFilterTabs.has(sf.id);
                        const sfPinned = pinnedFilterSet.has(sf.id);
                        const sfUnread =
                          !sfMuted && (sf.id === "groups" || sf.id === "whitelist")
                            ? tabAlertBadges[sf.id]?.unread ?? 0
                            : 0;
                        const sfCrmNeedHuman =
                          !sfMuted && sf.id === "crm" ? crmNeedHumanAlertCount : 0;
                        return (
                          <button
                            key={sf.id}
                            type="button"
                            title={`Klik kanan untuk ${sfPinned ? "lepas pin" : "pin tab"} atau atur notif`}
                            {...createTabGestureProps({
                              tabId: sf.id,
                              label: sf.label,
                              canPin: true,
                              onTap: () => {
                                setFilter(sf.id);
                                setStatusFilter("ALL");
                                setMoreFilterDropdownOpen(false);
                              },
                            })}
                            className={cn(
                              "select-none [-webkit-touch-callout:none] touch-manipulation flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-accent",
                              filter === sf.id && "bg-primary/15 font-semibold text-primary"
                            )}
                          >
                            <span className="flex items-center gap-2">
                              <SfIcon className="h-3.5 w-3.5 shrink-0 opacity-75" />
                              <span>{sf.label}</span>
                              {sfPinned && <Pin className="h-3 w-3 text-primary" />}
                              {sfMuted && <BellOff className="h-3 w-3 opacity-55" />}
                            </span>
                            {sfUnread > 0 && (
                              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-semibold text-white tabular-nums">
                                {sfUnread}
                              </span>
                            )}
                            {sfCrmNeedHuman > 0 && (
                              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold text-white tabular-nums">
                                {sfCrmNeedHuman}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
            <div className="relative min-w-[95px] flex-1">
              <button
                type="button"
                onClick={() => {
                  setStatusFilterDropdownOpen((v) => !v);
                  setLabelFilterDropdownOpen(false);
                  setMoreFilterDropdownOpen(false);
                }}
                className="flex h-9 w-full items-center justify-between gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs font-medium transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    className={cn(
                      "h-2 w-2 shrink-0 rounded-full",
                      statusFilter !== "ALL"
                        ? LEAD_STATUS_DOT_COLORS[statusFilter]
                        : "bg-muted-foreground/40"
                    )}
                  />
                  <span className="truncate">
                    {statusFilter !== "ALL" ? LEAD_STATUS_LABELS[statusFilter] : "Status"}
                  </span>
                </span>
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                    statusFilterDropdownOpen && "rotate-180"
                  )}
                />
              </button>

              {statusFilterDropdownOpen && (
                <>
                  <div
                    className="fixed inset-0 z-20"
                    onClick={() => setStatusFilterDropdownOpen(false)}
                  />
                  <div className="absolute left-1/2 top-9 z-30 max-h-64 w-52 -translate-x-1/2 overflow-y-auto rounded-lg border border-border bg-card p-1 text-card-foreground shadow-xl sm:left-0 sm:translate-x-0">
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("ALL");
                        setStatusFilterDropdownOpen(false);
                      }}
                      className={cn(
                        "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                        statusFilter === "ALL" && "bg-primary/10 font-medium text-primary"
                      )}
                    >
                      <span className="flex items-center gap-2">
                        <span className="h-2 w-2 rounded-full bg-muted-foreground/40" />
                        Semua Status
                      </span>
                      {statusFilter === "ALL" && <Check className="h-3.5 w-3.5 text-primary" />}
                    </button>

                    {FUNNEL_STATUSES.map((st) => {
                      const selected = statusFilter === st;
                      const count = leads.filter(
                        (l) => Boolean(l.last_message_preview) && !l.jid.endsWith("@g.us") && l.status === st
                      ).length;
                      return (
                        <button
                          key={st}
                          type="button"
                          onClick={() => {
                            setStatusFilter(st);
                            if (st === "WHITELIST") {
                              setFilter("whitelist");
                            } else if (filter === "whitelist" || filter === "groups") {
                              setFilter("all");
                            }
                            setStatusFilterDropdownOpen(false);
                          }}
                          className={cn(
                            "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                            selected && "bg-primary/10 font-medium text-primary"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", LEAD_STATUS_DOT_COLORS[st])} />
                            <span className="truncate">{LEAD_STATUS_LABELS[st]}</span>
                          </span>
                          <span className="ml-2 flex shrink-0 items-center gap-1.5">
                            <span className="text-[10px] text-muted-foreground">{count}</span>
                            {selected && <Check className="h-3.5 w-3.5 text-primary" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

          {waLabels.length > 0 && (() => {
            const activeLabel = waLabels.find((lb) => lb.id === labelFilterId) ?? null;
            return (
              <div className="relative min-w-[100px] flex-1">
                <button
                  type="button"
                  onClick={() => {
                    setLabelFilterDropdownOpen((v) => !v);
                    setStatusFilterDropdownOpen(false);
                    setMoreFilterDropdownOpen(false);
                  }}
                  className="flex h-9 w-full items-center justify-between gap-1.5 rounded-lg border border-input bg-background px-2.5 text-xs font-medium transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {activeLabel ? (
                      <span
                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: getLabelColorHex(activeLabel.color) }}
                      />
                    ) : (
                      <Tag className="h-3 w-3 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate">
                      {activeLabel
                        ? activeLabel.name
                        : labelFilterId === "NONE"
                          ? "Tanpa Label"
                          : "Label WA"}
                    </span>
                  </span>
                  <ChevronDown
                    className={cn(
                      "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
                      labelFilterDropdownOpen && "rotate-180"
                    )}
                  />
                </button>

                {labelFilterDropdownOpen && (
                  <>
                    <div
                      className="fixed inset-0 z-20"
                      onClick={() => setLabelFilterDropdownOpen(false)}
                    />
                    <div className="absolute right-0 top-9 z-30 max-h-60 w-52 overflow-y-auto rounded-lg border border-border bg-card p-1 text-card-foreground shadow-xl">
                      <button
                        type="button"
                        onClick={() => {
                          setLabelFilterId("ALL");
                          setLabelFilterDropdownOpen(false);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                          labelFilterId === "ALL" && "bg-primary/10 font-medium text-primary"
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <Tag className="h-3 w-3 text-muted-foreground" />
                          Semua Label WA
                        </span>
                        {labelFilterId === "ALL" && <Check className="h-3.5 w-3.5 text-primary" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setLabelFilterId("NONE");
                          setLabelFilterDropdownOpen(false);
                        }}
                        className={cn(
                          "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                          labelFilterId === "NONE" && "bg-primary/10 font-medium text-primary"
                        )}
                      >
                        <span className="flex items-center gap-2">
                          <Tag className="h-3 w-3 text-muted-foreground/70" />
                          Tanpa Label
                        </span>
                        {labelFilterId === "NONE" && <Check className="h-3.5 w-3.5 text-primary" />}
                      </button>

                      {waLabels.map((lb) => {
                        const selected = labelFilterId === lb.id;
                        return (
                          <button
                            key={lb.id}
                            type="button"
                            onClick={() => {
                              setLabelFilterId(lb.id);
                              setLabelFilterDropdownOpen(false);
                            }}
                            className={cn(
                              "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                              selected && "bg-primary/10 font-medium text-primary"
                            )}
                          >
                            <span className="flex min-w-0 items-center gap-2">
                              <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: getLabelColorHex(lb.color) }}
                              />
                              <span className="truncate">{lb.name}</span>
                            </span>
                            {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
              </div>
            );
          })()}
          </div>
            );
          })()}
        </div>

        <div
          className="flex-1 divide-y divide-border overflow-y-auto"
          onScroll={(e) => {
            if (visibleLeadCount >= filteredLeads.length) return;
            const el = e.currentTarget;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 180) {
              setVisibleLeadCount((prev) => Math.min(filteredLeads.length, prev + 60));
            }
          }}
        >
          {filteredLeads.length === 0 && search.trim().length < 2 ? (
            <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
              <MessageSquare className="h-7 w-7 text-muted-foreground/40" />
              <p className="text-xs text-muted-foreground">Tidak ada chat sesuai filter.</p>
            </div>
          ) : (
            <>
              {search.trim().length >= 2 && filteredLeads.length > 0 && (
                <div className="bg-secondary/30 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary">
                  Chat ({filteredLeads.length})
                </div>
              )}
              {renderedLeadItems}
              {visibleLeadCount >= filteredLeads.length &&
                filteredLeads.length > 0 &&
                (() => {
                  const isFiltered = serverFilteredLeads !== null;
                  const loadedCount = isFiltered ? serverFilteredLeads.length : leads.length;
                  const totalCount = isFiltered ? serverFilteredTotal : totalLeadsCount;
                  const hasMore = totalCount !== null && loadedCount < totalCount;
                  const isLoadingMore = isFiltered ? loadingMoreServerLeads : loadingMoreLeads;
                  if (!hasMore && !oldestLoadedDateLabel) return null;
                  return (
                    <div className="flex flex-col items-center gap-1.5 px-3 py-3 text-center">
                      <p className="text-[11px] text-muted-foreground">
                        Menampilkan {loadedCount.toLocaleString("id-ID")}
                        {typeof totalCount === "number"
                          ? ` dari ${totalCount.toLocaleString("id-ID")}`
                          : ""}{" "}
                        chat
                        {oldestLoadedDateLabel ? ` • Terlama: ${oldestLoadedDateLabel}` : ""}
                      </p>
                      {hasMore && (
                        <button
                          type="button"
                          disabled={isLoadingMore}
                          onClick={() => {
                            setVisibleLeadCount((prev) => prev + 200);
                            if (isFiltered) {
                              void handleLoadMoreServerLeads();
                            } else {
                              onLoadMoreLeads?.();
                            }
                          }}
                          className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-60"
                        >
                          {isLoadingMore ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                              Memuat chat lebih lama...
                            </>
                          ) : (
                            <>
                              <ChevronDown className="h-3.5 w-3.5 text-primary" />
                              Muat chat lebih lama (+200)
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })()}
              {search.trim().length >= 2 && (
                <>
                  <div className="bg-secondary/30 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-primary">
                    Pesan {searchingMessages ? "..." : `(${globalMsgResults.length})`}
                  </div>
                  {!searchingMessages && globalMsgResults.length === 0 ? (
                    <p className="px-3 py-4 text-center text-xs text-muted-foreground">
                      Tidak ada riwayat pesan yang cocok.
                    </p>
                  ) : (
                    globalMsgResults.map((hit) => {
                      const hitName = hit.custom_name || hit.push_name || hit.phone;
                      return (
                        <button
                          key={`msg-hit-${hit.id}`}
                          type="button"
                          onClick={() => {
                            setSelectedLeadId(hit.lead_id);
                            setMobileShowChat(true);
                            setPendingJumpMsgId(hit.id);
                          }}
                          className="flex w-full flex-col gap-0.5 px-3 py-2.5 text-left transition-colors hover:bg-accent/60"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {hitName}
                            </span>
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {formatTime(hit.created_at)}
                            </span>
                          </div>
                          <p className="truncate text-xs text-muted-foreground">
                            {hit.sender_type !== "customer" ? "✓✓ " : ""}
                            {renderHighlightedSnippet(hit.content, search)}
                          </p>
                        </button>
                      );
                    })
                  )}
                </>
              )}
            </>
          )}
        </div>
      </div>

      {/* Right: Conversation */}
      <div
        className={cn(
          "min-w-0 flex-1 flex-col transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] lg:static lg:z-auto lg:flex lg:bg-secondary/20 lg:shadow-none",
          mobileShowChat && selectedLead
            ? "fixed inset-0 z-40 flex bg-card shadow-2xl animate-mobile-chat-enter"
            : "relative hidden bg-secondary/20 lg:flex"
        )}
        style={
          edgeSwipeX > 0
            ? { transform: `translate3d(${edgeSwipeX}px, 0, 0)`, transition: "none" }
            : undefined
        }
        onTouchStart={(e) => {
          if (!mobileShowChat || !selectedLead || e.touches.length !== 1) return;
          const t = e.touches[0];
          if (t.clientX <= 42) {
            edgeSwipeRef.current = { active: true, startX: t.clientX, startY: t.clientY };
          } else {
            edgeSwipeRef.current = null;
          }
        }}
        onTouchMove={(e) => {
          const st = edgeSwipeRef.current;
          if (!st || !st.active || e.touches.length !== 1) return;
          const t = e.touches[0];
          const dx = t.clientX - st.startX;
          const dy = Math.abs(t.clientY - st.startY);
          if (dy > 48 && dx < 32) {
            st.active = false;
            setEdgeSwipeX(0);
            return;
          }
          if (dx > 0) {
            setEdgeSwipeX(Math.min(180, dx));
          }
        }}
        onTouchEnd={() => {
          const st = edgeSwipeRef.current;
          edgeSwipeRef.current = null;
          if (st?.active && edgeSwipeX >= 72) {
            setEdgeSwipeX(0);
            setMobileShowChat(false);
          } else if (edgeSwipeX > 0) {
            setEdgeSwipeX(0);
          }
        }}
        onTouchCancel={() => {
          edgeSwipeRef.current = null;
          setEdgeSwipeX(0);
        }}
        onDragOver={(e) => {
          if (!selectedLead) return;
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDragging(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!selectedLead) return;
          const file = e.dataTransfer.files?.[0];
          handleSelectAnyDroppedFile(file);
        }}
      >
        {isDragging && selectedLead && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-primary bg-primary/10 backdrop-blur-[2px]">
            <ImagePlus className="h-10 w-10 text-primary" />
            <p className="text-sm font-semibold text-primary">
              Lepas foto, video, atau dokumen di sini untuk mengirim
            </p>
          </div>
        )}
        {!selectedLead ? (
          <InboxWelcomeState
            totalChats={totalLeadsCount ?? leads.length}
            needHumanCount={
              (stats?.needHumanCount ?? tabAlertBadges.need_human?.needHuman ?? 0) +
              crmNeedHumanAlertCount
            }
            unreadCount={stats?.unreadCount ?? tabAlertBadges.unread?.unread ?? 0}
            botEnabled={botEnabled}
            crmAiEnabled={crmAiEnabled}
            onSelectQuickFilter={(target) => {
              setFilter(target);
              setStatusFilter("ALL");
              setLabelFilterId("ALL");
              setSearch("");
            }}
          />
        ) : (
          <>
            <header className="flex flex-nowrap items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2 pt-safe sm:flex-wrap sm:gap-2.5 sm:px-4 sm:py-3">
              <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:flex-initial sm:gap-3">
                <button
                  type="button"
                  onClick={() => setMobileShowChat(false)}
                  aria-label="Kembali ke daftar chat"
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent active:scale-95 sm:h-auto sm:w-auto sm:rounded-lg sm:border sm:border-border sm:bg-secondary/40 sm:p-1.5 lg:hidden"
                >
                  <ArrowLeft className="h-[18px] w-[18px] sm:h-4 sm:w-4" />
                </button>
                <div
                  key={selectedLead.id}
                  className="animate-chat-header-glide flex min-w-0 flex-1 items-center gap-2 sm:gap-3"
                >
                <LeadAvatar
                  name={selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  avatarUrl={selectedLead.avatar_url}
                  className="h-8 w-8 sm:h-9 sm:w-9"
                />
                <div className="min-w-0 flex-1">
                  {editingName ? (
                    <form onSubmit={handleSaveName} className="flex items-center gap-1.5">
                      <Input
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        placeholder="Nama asli pelanggan..."
                        className="h-7 w-44 text-xs"
                        autoFocus
                      />
                      <Button type="submit" size="icon" className="h-7 w-7">
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => setEditingName(false)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <h3 className="truncate text-[13px] font-semibold leading-tight sm:text-sm">
                        {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                      </h3>
                      <button
                        type="button"
                        title="Edit nama pelanggan"
                        onClick={() => {
                          setNameDraft(selectedLead.custom_name || selectedLead.push_name || "");
                          setEditingName(true);
                        }}
                        className="hidden rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground sm:inline-flex"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      {(selectedLead.followup_step ?? 0) > 0 && (
                        <span
                          title={`Sudah terkirim Follow-Up Layer #${selectedLead.followup_step}`}
                          className="hidden rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-600 sm:inline-flex dark:text-sky-400"
                        >
                          Follow-Up #{selectedLead.followup_step}
                        </span>
                      )}
                      {selectedCrmContact && (
                        <span
                          title={
                            selectedCrmContact.crm_step > 0
                              ? `Sudah terkirim CRM Layer #${selectedCrmContact.crm_step}`
                              : "Terdaftar di CRM (Menunggu Layer #1)"
                          }
                          className="hidden rounded-md bg-violet-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-violet-600 sm:inline-flex dark:text-violet-400"
                        >
                          {selectedCrmContact.crm_step > 0
                            ? `CRM #${selectedCrmContact.crm_step}`
                            : "CRM Menunggu #1"}
                        </span>
                      )}
                      {isSelectedCrmPaused && selectedLead.status !== "WHITELIST" && (
                        <span
                          title="CRM otomatis dijeda untuk kontak ini"
                          className="hidden rounded-md bg-violet-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-violet-700 sm:inline-flex dark:text-violet-300"
                        >
                          CRM dijeda
                        </span>
                      )}
                      {Boolean(selectedLead.followup_paused) &&
                        selectedLead.status !== "WHITELIST" && (
                          <span
                            title="Follow-Up otomatis dijeda untuk kontak ini"
                            className="hidden rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 sm:inline-flex dark:text-amber-300"
                          >
                            FU dijeda
                          </span>
                        )}
                      {Boolean(selectedLead.broadcast_promo_active) &&
                        !selectedLead.jid.endsWith("@g.us") &&
                        selectedLead.status !== "WHITELIST" && (() => {
                          const expMs = selectedLead.broadcast_promo_expires_at
                            ? Date.parse(selectedLead.broadcast_promo_expires_at)
                            : NaN;
                          const isExpired = Number.isFinite(expMs) && Date.now() > expMs;
                          const expLabel = Number.isFinite(expMs)
                            ? new Date(expMs).toLocaleString("id-ID", {
                                day: "2-digit",
                                month: "short",
                                hour: "2-digit",
                                minute: "2-digit",
                                hour12: false,
                              })
                            : null;
                          return (
                            <span
                              title={[
                                isExpired
                                  ? `Promo Broadcast berakhir (${expLabel})`
                                  : expLabel
                                    ? `Promo Broadcast aktif s/d ${expLabel} WIB`
                                    : "Promo Broadcast aktif",
                                selectedLead.broadcast_promo_ai_guideline
                                  ? `Instruksi AI: ${selectedLead.broadcast_promo_ai_guideline}`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" • ")}
                              className={cn(
                                "hidden rounded-md px-1.5 py-0.5 text-[10px] font-semibold sm:inline-flex",
                                isExpired
                                  ? "bg-muted text-muted-foreground"
                                  : "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              )}
                            >
                              {isExpired
                                ? "Promo Berakhir"
                                : expLabel
                                  ? `Promo s/d ${expLabel}`
                                  : "Promo Broadcast"}
                            </span>
                          );
                        })()}
                  </div>
                  )}
                  {typingStatus?.leadId === selectedLead.id ? (
                    <p className="truncate text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      {typingStatus.text}
                    </p>
                  ) : (
                    <p className="truncate text-[11px] leading-tight text-muted-foreground sm:text-xs">
                      {selectedLead.phone}
                      <span className="hidden sm:inline">
                        {selectedLead.custom_name && selectedLead.push_name
                          ? ` • WA: ${selectedLead.push_name}`
                          : ""}
                        {selectedLead.ad_title ? ` • ${selectedLead.ad_title}` : ""}
                      </span>
                    </p>
                  )}
                </div>
                </div>
              </div>

              {/* Mobile Native Header Controls */}
              <div className="flex shrink-0 items-center gap-0.5 sm:hidden">
                <button
                  type="button"
                  onClick={() => setMobileActionsSheetOpen(true)}
                  aria-label="Ubah status pelanggan dan aksi chat"
                  className={cn(
                    "mr-0.5 inline-flex h-[26px] items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-transform active:scale-95",
                    selectedLead.is_paused
                      ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                      : LEAD_STATUS_BADGE_STYLES[selectedLead.status]
                  )}
                >
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      LEAD_STATUS_DOT_COLORS[selectedLead.status]
                    )}
                  />
                  <span className="max-w-[76px] truncate">{LEAD_STATUS_LABELS[selectedLead.status]}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLabelsDropdownOpen(true)}
                  aria-label="Kelola label WA"
                  className="relative inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-95"
                >
                  <Tag className="h-[17px] w-[17px] text-primary" />
                  {(selectedLead.labels ?? []).length > 0 && (
                    <span className="absolute right-0.5 top-0.5 inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[9px] font-bold leading-none text-primary-foreground ring-2 ring-card">
                      {(selectedLead.labels ?? []).length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setMobileActionsSheetOpen(true)}
                  aria-label="Kontrol AI, status, dan opsi chat"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground active:scale-95"
                >
                  <MoreVertical className="h-[18px] w-[18px]" />
                </button>
              </div>

              <div className="hidden w-full flex-wrap items-center gap-1 sm:flex sm:w-auto sm:gap-1.5">
                <Button
                  type="button"
                  variant={selectedLead.notes?.trim() ? "secondary" : "outline"}
                  size="sm"
                  title={selectedLead.notes?.trim() ? `Catatan: ${selectedLead.notes.trim()}` : "Tambah catatan chat"}
                  onClick={() => {
                    setNoteDraft(selectedLead.notes ?? "");
                    setEditingNoteOpen((v) => !v);
                  }}
                  className={cn(
                    "h-8 gap-1.5 px-2.5 text-xs",
                    selectedLead.notes?.trim() &&
                      "border-amber-500/40 bg-amber-500/15 text-amber-700 hover:bg-amber-500/25 dark:text-amber-300"
                  )}
                >
                  <StickyNote className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Catatan</span>
                </Button>
                {/* Dropdown Label WA (mirip WA Web) */}
                {(() => {
                  const leadPendingPrefix = `${selectedLead.id}|`;
                  const activePendingOps = Object.entries(pendingLabelOps)
                    .filter(([k]) => k.startsWith(leadPendingPrefix))
                    .map(([, v]) => v);
                  const isSyncingLabels = activePendingOps.length > 0;
                  const activeNotice =
                    labelSyncNotice && labelSyncNotice.leadId === selectedLead.id
                      ? labelSyncNotice
                      : null;
                  return (
                <div className="relative">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setLabelsDropdownOpen((v) => !v)}
                    className={cn(
                      "h-8 gap-1.5 px-2.5 text-xs",
                      isSyncingLabels && "border-primary/50 bg-primary/5"
                    )}
                    title={
                      isSyncingLabels
                        ? `Sedang ${activePendingOps[0].action === "attach" ? "memasang" : "melepas"} "${activePendingOps[0].labelName}" ke WA...`
                        : "Kelola label WA"
                    }
                  >
                    {isSyncingLabels ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                    ) : (
                      <Tag className="h-3.5 w-3.5 text-primary" />
                    )}
                    <span>{isSyncingLabels ? "Menyimpan..." : "Label"}</span>
                    {!isSyncingLabels && (selectedLead.labels ?? []).length > 0 && (
                      <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                        {(selectedLead.labels ?? []).length}
                      </Badge>
                    )}
                  </Button>

                  {labelsDropdownOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setLabelsDropdownOpen(false)}
                      />
                      <div className="absolute left-0 top-10 z-30 w-64 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-card p-1.5 text-card-foreground shadow-xl xl:left-auto xl:right-0">
                        {(isSyncingLabels || activeNotice) && (
                          <div
                            className={cn(
                              "mb-1.5 flex items-start gap-1.5 rounded-md border px-2 py-1.5 text-[11px] leading-snug",
                              isSyncingLabels
                                ? "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                                : activeNotice?.tone === "info"
                                  ? "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                                  : "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                            )}
                          >
                            {isSyncingLabels ? (
                              <Loader2 className="mt-0.5 h-3 w-3 shrink-0 animate-spin" />
                            ) : (
                              <Check className="mt-0.5 h-3 w-3 shrink-0" />
                            )}
                            <span>
                              {isSyncingLabels
                                ? `${activePendingOps[0].action === "attach" ? "Memasang" : "Melepas"} "${activePendingOps[0].labelName}" ke WhatsApp...`
                                : activeNotice?.text}
                            </span>
                          </div>
                        )}
                        <div className="max-h-56 space-y-0.5 overflow-y-auto">
                          {waLabels.length === 0 ? (
                            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                              Belum ada label.
                            </p>
                          ) : (
                            waLabels.map((lb) => {
                              const checked = (selectedLead.labels ?? []).some(
                                (item) => item.id === lb.id
                              );
                              const rowPending = pendingLabelOps[`${selectedLead.id}|${lb.id}`];
                              return (
                                <button
                                  key={lb.id}
                                  type="button"
                                  disabled={Boolean(rowPending)}
                                  onClick={() => void handleToggleChatLabel(lb)}
                                  className={cn(
                                    "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent",
                                    rowPending && "cursor-wait opacity-75"
                                  )}
                                >
                                  <span className="flex items-center gap-2 truncate">
                                    <span
                                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                                      style={{ backgroundColor: getLabelColorHex(lb.color) }}
                                    />
                                    <span className="truncate">{lb.name}</span>
                                  </span>
                                  {rowPending ? (
                                    <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
                                  ) : (
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      readOnly
                                      className="h-3.5 w-3.5 accent-primary"
                                    />
                                  )}
                                </button>
                              );
                            })
                          )}
                        </div>
                        <div className="mt-1.5 border-t border-border pt-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setLabelsDropdownOpen(false);
                              setLabelsModalOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-primary hover:bg-accent"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Label baru / Kelola label
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
                  );
                })()}

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setStatusDropdownOpen((v) => !v)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      LEAD_STATUS_BADGE_STYLES[selectedLead.status]
                    )}
                  >
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        LEAD_STATUS_DOT_COLORS[selectedLead.status]
                      )}
                    />
                    <span>{LEAD_STATUS_LABELS[selectedLead.status]}</span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                  </button>

                  {statusDropdownOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setStatusDropdownOpen(false)}
                      />
                      <div className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-border bg-card p-1.5 shadow-lg">
                        <div className="space-y-0.5">
                          {FUNNEL_STATUSES.map((s) => {
                            const active = selectedLead.status === s;
                            return (
                              <button
                                key={s}
                                type="button"
                                onClick={() => {
                                  setStatusDropdownOpen(false);
                                  if (!active) void handleStatusChange(s);
                                }}
                                className={cn(
                                  "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                                  active ? "bg-accent font-semibold" : "font-medium"
                                )}
                              >
                                <span className="flex items-center gap-2">
                                  <span
                                    className={cn(
                                      "h-2.5 w-2.5 shrink-0 rounded-full",
                                      LEAD_STATUS_DOT_COLORS[s]
                                    )}
                                  />
                                  <span>{LEAD_STATUS_LABELS[s]}</span>
                                </span>
                                {active && <Check className="h-3.5 w-3.5 text-primary" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
                {selectedLead.status !== "WHITELIST" && (
                  <div className="inline-flex h-8 items-center gap-0.5 rounded-md border border-border bg-secondary/20 p-0.5">
                    <Button
                      type="button"
                      variant={selectedLead.is_paused ? "default" : "ghost"}
                      size="sm"
                      title={
                        selectedLead.is_paused
                          ? "Lanjutkan balasan otomatis AI"
                          : "Jeda AI sementara (ambil alih admin)"
                      }
                      className={cn(
                        "h-7 gap-1 rounded-sm px-2 text-xs",
                        !selectedLead.is_paused && "text-foreground hover:bg-accent"
                      )}
                      onClick={() => triggerPauseAction("ai")}
                    >
                      {selectedLead.is_paused ? (
                        <>
                          <Play className="h-3 w-3" /> Lanjut AI
                        </>
                      ) : (
                        <>
                          <Pause className="h-3 w-3" /> Jeda AI
                        </>
                      )}
                    </Button>

                    {!selectedLead.jid.endsWith("@g.us") && (
                      <Button
                        type="button"
                        variant={selectedLead.followup_paused ? "default" : "ghost"}
                        size="sm"
                        title={
                          selectedLead.followup_paused
                            ? "Aktifkan kembali Follow-Up otomatis untuk nomor ini"
                            : "Jeda Follow-Up otomatis untuk nomor ini (AI tetap aktif)"
                        }
                        className={cn(
                          "h-7 gap-1 rounded-sm px-2 text-xs",
                          selectedLead.followup_paused
                            ? "bg-amber-600 text-white hover:bg-amber-700"
                            : "text-foreground hover:bg-accent"
                        )}
                        onClick={() => triggerPauseAction("fu")}
                      >
                        {selectedLead.followup_paused ? (
                          <>
                            <Play className="h-3 w-3" /> Lanjut FU
                          </>
                        ) : (
                          <>
                            <Pause className="h-3 w-3" /> Jeda FU
                          </>
                        )}
                      </Button>
                    )}

                    {!selectedLead.jid.endsWith("@g.us") && (
                      <Button
                        type="button"
                        variant={isSelectedCrmPaused ? "default" : "ghost"}
                        size="sm"
                        title={
                          isSelectedCrmPaused
                            ? "Aktifkan kembali jadwal CRM untuk kontak ini"
                            : "Jeda jadwal CRM untuk kontak ini (AI tetap aktif)"
                        }
                        className={cn(
                          "h-7 gap-1 rounded-sm px-2 text-xs",
                          isSelectedCrmPaused
                            ? "bg-violet-600 text-white hover:bg-violet-700"
                            : "text-foreground hover:bg-accent"
                        )}
                        onClick={() => triggerPauseAction("crm")}
                      >
                        {isSelectedCrmPaused ? (
                          <>
                            <Play className="h-3 w-3" /> Lanjut CRM
                          </>
                        ) : (
                          <>
                            <Pause className="h-3 w-3" /> Jeda CRM
                          </>
                        )}
                      </Button>
                    )}
                  </div>
                )}

                <Button
                  type="button"
                  variant={inChatSearchOpen ? "secondary" : "ghost"}
                  size="icon"
                  title="Cari pesan di chat ini (Ctrl+F)"
                  onClick={() => {
                    setInChatSearchOpen((v) => {
                      const next = !v;
                      if (next) requestAnimationFrame(() => inChatSearchInputRef.current?.focus());
                      else setInChatSearchQuery("");
                      return next;
                    });
                  }}
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                >
                  <Search className="h-4 w-4" />
                </Button>

                {Boolean(selectedLead.is_unread) && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    title="Tandai sudah dibaca (hilangkan notif hijau tanpa membalas)"
                    onClick={() => void handleToggleUnread()}
                    className="h-8 gap-1.5 border-emerald-500/40 bg-emerald-500/10 px-2.5 text-xs text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400"
                  >
                    <MailOpen className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Sudah Dibaca</span>
                  </Button>
                )}

                <div className="relative">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Opsi lainnya"
                    onClick={() => setMenuOpen((v) => !v)}
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </Button>

                  {menuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setMenuOpen(false)}
                      />
                      <div className="absolute right-0 top-9 z-30 w-48 rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg">
                        <button
                          type="button"
                          disabled={syncingLeadHistory}
                          onClick={() => {
                            setMenuOpen(false);
                            void handleSyncLeadHistory(selectedLead.id);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent disabled:opacity-50"
                        >
                          <RefreshCw className={cn("h-3.5 w-3.5 text-muted-foreground", syncingLeadHistory && "animate-spin")} />
                          Sinkron Chat WA
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setConfirmForward({
                              preview:
                                "Ringkasan order terbaru pelanggan ini akan dikirim sesuai template Grup Kurir.",
                            });
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <Forward className="h-3.5 w-3.5 text-muted-foreground" />
                          Teruskan ke Grup Kurir
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            void handleTogglePin();
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          {selectedLead.is_pinned ? (
                            <PinOff className="h-3.5 w-3.5 text-muted-foreground" />
                          ) : (
                            <Pin className="h-3.5 w-3.5 text-muted-foreground" />
                          )}
                          {selectedLead.is_pinned ? "Lepas Sematan Chat" : "Sematkan Chat"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            void handleToggleUnread();
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <MailOpen className="h-3.5 w-3.5 text-muted-foreground" />
                          {selectedLead.is_unread ? "Tandai Sudah Dibaca" : "Tandai Belum Dibaca"}
                        </button>
                        {selectedLead.status !== "WHITELIST" && (
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              triggerPauseAction("fu");
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                          >
                            {selectedLead.followup_paused ? (
                              <Play className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Pause className="h-3.5 w-3.5 text-amber-600" />
                            )}
                            {selectedLead.followup_paused ? "Aktifkan Follow-Up" : "Jeda Follow-Up"}
                          </button>
                        )}
                        {selectedLead.status !== "WHITELIST" && !selectedLead.jid.endsWith("@g.us") && (
                          <button
                            type="button"
                            onClick={() => {
                              setMenuOpen(false);
                              triggerPauseAction("crm");
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                          >
                            {isSelectedCrmPaused ? (
                              <Play className="h-3.5 w-3.5 text-emerald-600" />
                            ) : (
                              <Pause className="h-3.5 w-3.5 text-violet-600" />
                            )}
                            {isSelectedCrmPaused ? "Aktifkan CRM" : "Jeda CRM"}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setNameDraft(
                              selectedLead.custom_name || selectedLead.push_name || ""
                            );
                            setEditingName(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                          Edit Nama
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setConfirmSaveContact(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <UserPlus className="h-3.5 w-3.5 text-muted-foreground" />
                          {selectedLead.contact_saved_at
                            ? "Perbarui Kontak WA"
                            : "Simpan ke Kontak WA"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setConfirmDelete(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-destructive hover:bg-destructive/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Hapus Chat
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </header>

            {(editingNoteOpen || Boolean(selectedLead.notes?.trim())) && (
              <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs">
                {editingNoteOpen ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <StickyNote className="h-4 w-4 shrink-0 text-amber-500" />
                    <Input
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          void handleSaveLeadNote(noteDraft);
                        } else if (e.key === "Escape") {
                          setEditingNoteOpen(false);
                        }
                      }}
                      placeholder="Tulis catatan chat (mis: Kirim Sabtu 28 Des jam 09.00, 2 cup)..."
                      className="h-8 min-w-[200px] flex-1 bg-background text-xs"
                      autoFocus
                    />
                    <div className="flex items-center gap-1.5">
                      {selectedLead.notes?.trim() && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-8 px-2 text-xs text-destructive hover:text-destructive"
                          disabled={savingNote}
                          onClick={() => void handleSaveLeadNote("")}
                        >
                          Hapus
                        </Button>
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 px-2.5 text-xs"
                        disabled={savingNote}
                        onClick={() => setEditingNoteOpen(false)}
                      >
                        Batal
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        className="h-8 px-2.5 text-xs"
                        disabled={savingNote}
                        onClick={() => void handleSaveLeadNote(noteDraft)}
                      >
                        {savingNote ? "Menyimpan..." : "Simpan"}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex min-w-0 items-center gap-1.5 text-amber-900 dark:text-amber-200">
                      <StickyNote className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                      <span className="font-semibold">Catatan:</span>
                      <span className="truncate">{selectedLead.notes}</span>
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setNoteDraft(selectedLead.notes ?? "");
                        setEditingNoteOpen(true);
                      }}
                      className="shrink-0 rounded px-2 py-0.5 text-[11px] font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
                    >
                      Edit
                    </button>
                  </div>
                )}
              </div>
            )}

            {inChatSearchOpen && (
              <div className="flex items-center gap-2 border-b border-border bg-card/90 px-3 py-2">
                <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
                <Input
                  ref={inChatSearchInputRef}
                  value={inChatSearchQuery}
                  onChange={(e) => setInChatSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      jumpToSearchMatch(e.shiftKey ? inChatMatchIdx - 1 : inChatMatchIdx + 1);
                    } else if (e.key === "Escape") {
                      setInChatSearchOpen(false);
                      setInChatSearchQuery("");
                    }
                  }}
                  placeholder="Cari pesan di percakapan ini..."
                  className="h-8 flex-1 text-xs"
                />
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {inChatSearchQuery.trim()
                    ? inChatMatches.length > 0
                      ? `${inChatMatchIdx + 1} / ${inChatMatches.length}`
                      : "0 hasil"
                    : ""}
                </span>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  disabled={inChatMatches.length === 0}
                  onClick={() => jumpToSearchMatch(inChatMatchIdx - 1)}
                  title="Hasil sebelumnya"
                >
                  <ChevronUp className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  disabled={inChatMatches.length === 0}
                  onClick={() => jumpToSearchMatch(inChatMatchIdx + 1)}
                  title="Hasil berikutnya"
                >
                  <ChevronDown className="h-4 w-4" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7"
                  onClick={() => {
                    setInChatSearchOpen(false);
                    setInChatSearchQuery("");
                  }}
                  title="Tutup pencarian"
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            )}

            <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={messagesContainerRef}
              onWheel={() => {
                isRestoringScrollRef.current = false;
              }}
              onTouchStart={() => {
                isRestoringScrollRef.current = false;
              }}
              onScroll={(e) => {
                const el = e.currentTarget;
                const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
                setShowScrollBottom(distanceFromBottom > 180);
                if (
                  !isRestoringScrollRef.current &&
                  selectedLeadId &&
                  messagesLeadId === selectedLeadId &&
                  restoredForLeadRef.current === selectedLeadId
                ) {
                  scrollPositionsRef.current.set(selectedLeadId, {
                    top: el.scrollTop,
                    atBottom: distanceFromBottom < 40,
                  });
                }
              }}
              className="flex-1 overflow-y-auto bg-[#efeae2]/55 px-4 py-3.5 dark:bg-[#0b141a]/60 sm:p-4"
            >
              <div
                ref={messagesInnerRef}
                key={selectedLeadId ?? "empty"}
                className="animate-chat-thread-glide w-full space-y-2"
              >
                {selectedLeadId && messagesLeadId !== selectedLeadId && messages.length === 0 && (
                  <div className="animate-subtle-fade space-y-3 py-4">
                    <div className="flex justify-start">
                      <div className="h-11 w-56 animate-pulse rounded-2xl rounded-tl-xs bg-card/85 shadow-2xs" />
                    </div>
                    <div className="flex justify-end">
                      <div className="h-14 w-64 animate-pulse rounded-2xl rounded-tr-xs bg-primary/15 shadow-2xs" />
                    </div>
                    <div className="flex justify-start">
                      <div className="h-10 w-44 animate-pulse rounded-2xl rounded-tl-xs bg-card/85 shadow-2xs" />
                    </div>
                    <div className="flex items-center justify-center gap-1.5 pt-2 text-[11px] text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      <span>Memuat percakapan...</span>
                    </div>
                  </div>
                )}
                {selectedLeadId && messageLoadError && messages.length === 0 && (
                  <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-muted-foreground">
                    <span>Gagal memuat percakapan ({messageLoadError})</span>
                    <button
                      type="button"
                      onClick={() => {
                        setMessageLoadError(null);
                        setMessagesLeadId(null);
                        setReloadMessagesTick((t) => t + 1);
                      }}
                      className="rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
                    >
                      Coba Muat Ulang
                    </button>
                  </div>
                )}
                {selectedLeadId && messagesLeadId === selectedLeadId && messagesHasMore && messages.length > 0 && (
                  <div className="flex flex-col items-center gap-1 pb-2">
                    <button
                      type="button"
                      disabled={loadingOlderMessages}
                      onClick={() => void handleLoadOlderMessages()}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/95 px-3.5 py-1.5 text-[11px] font-medium text-foreground shadow-2xs transition-colors hover:bg-accent disabled:opacity-60"
                    >
                      {loadingOlderMessages ? (
                        <>
                          <Loader2 className="h-3 w-3 animate-spin text-primary" />
                          Memuat pesan lebih lama...
                        </>
                      ) : (
                        <>
                          <ChevronUp className="h-3 w-3 text-primary" />
                          Muat pesan lebih lama (+150)
                        </>
                      )}
                    </button>
                    <span className="text-[10.5px] text-muted-foreground">
                      Menampilkan {messages.length.toLocaleString("id-ID")}
                      {typeof messagesTotal === "number"
                        ? ` dari ${messagesTotal.toLocaleString("id-ID")}`
                        : ""}{" "}
                      pesan
                      {messages[0]?.created_at
                        ? ` • Terlama: ${formatLayerSentAt(messages[0].created_at) ?? ""}`
                        : ""}
                    </span>
                  </div>
                )}
                {selectedLeadId && messagesLeadId === selectedLeadId && messages.length > 0 && messages.length <= 5 && (
                  <div className="flex justify-center pb-1">
                    <button
                      type="button"
                      disabled={syncingLeadHistory}
                      onClick={() => void handleSyncLeadHistory(selectedLeadId)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/90 px-3 py-1 text-[11px] font-medium text-muted-foreground shadow-2xs transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                    >
                      {syncingLeadHistory ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3 w-3" />
                      )}
                      {syncingLeadHistory ? "Menarik riwayat WA..." : "Tarik Riwayat Chat Sebelumnya"}
                    </button>
                  </div>
                )}
              {messages.map((m, idx) => {
                const dateKey = getChatDateKey(m.created_at);
                const prevDateKey = idx > 0 ? getChatDateKey(messages[idx - 1].created_at) : "";
                const showDateDivider = Boolean(dateKey) && dateKey !== prevDateKey;
                const dateDividerEl = showDateDivider ? (
                  <div className="my-2 flex justify-center">
                    <span className="rounded-full border border-border/70 bg-muted/85 px-3 py-0.5 text-[11px] font-medium text-muted-foreground shadow-2xs">
                      {formatChatDateDivider(m.created_at)}
                    </span>
                  </div>
                ) : null;

                if (m.message_type === "call") {
                  const isMissed = m.content.toLowerCase().includes("tak terjawab");
                  const isAnswered = m.content.toLowerCase().includes("terjawab di");
                  const isVideo = m.content.toLowerCase().includes("video");

                  const CallIcon = isVideo
                    ? isMissed
                      ? VideoOff
                      : Video
                    : isMissed
                      ? PhoneMissed
                      : isAnswered
                        ? PhoneCall
                        : PhoneIncoming;

                  const iconColor = isMissed
                    ? "text-rose-500"
                    : isAnswered
                      ? "text-emerald-500"
                      : "text-amber-500";

                  return (
                    <div key={m.id} className="space-y-2">
                      {dateDividerEl}
                      <div className="flex justify-center">
                        <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs text-muted-foreground shadow-2xs">
                          <CallIcon className={cn("h-3.5 w-3.5", iconColor)} />
                          <span>{m.content}</span>
                          <span className="text-[10px] opacity-70">{formatTime(m.created_at)}</span>
                        </div>
                      </div>
                    </div>
                  );
                }

                const isCustomer = m.sender_type === "customer";
                const isGroupChat = selectedLead.jid.endsWith("@g.us");
                const { senderName: groupSenderName, body: displayBody } = parseGroupMessageSender(
                  m.content,
                  isGroupChat && isCustomer
                );
                const customerHeaderName = !isGroupChat && isCustomer
                  ? selectedLead.custom_name || selectedLead.push_name || SENDER_LABELS[m.sender_type]
                  : SENDER_LABELS[m.sender_type];
                const msgType = m.message_type ?? "text";
                const isDeletedMsg = Boolean(m.is_deleted);
                const canReplyMsg = !isDeletedMsg && Boolean(m.wa_message_id);
                const editRemainingMin = getWaEditRemainingMinutes(m.created_at, nowMs);
                const canEditMsg =
                  !isCustomer &&
                  !isDeletedMsg &&
                  msgType === "text" &&
                  Boolean(m.wa_message_id) &&
                  editRemainingMin > 0;
                const canDeleteMsg = !isCustomer && !isDeletedMsg;
                const isEditingThis = editingMessage?.id === m.id;
                const isMsgMenuOpen = msgMenuOpenId === m.id;
                const hasMoreActions = canReplyMsg || !isDeletedMsg || canEditMsg || canDeleteMsg;
                const actionButtons = !isEditingThis ? (
                  <div
                    className={cn(
                      "relative hidden shrink-0 items-center gap-0.5 rounded-full border border-border bg-white px-1 py-0.5 shadow-sm transition-opacity sm:flex dark:bg-zinc-900",
                      isMsgMenuOpen
                        ? "opacity-100"
                        : "opacity-75 group-hover:opacity-100 focus-within:opacity-100"
                    )}
                  >
                    {!isDeletedMsg && (
                      <button
                        type="button"
                        title="Teruskan pesan"
                        onClick={() => {
                          setMsgMenuOpenId(null);
                          setSelectedMsgIds(new Set([m.id]));
                          setForwardModalOpen(true);
                        }}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground sm:h-6 sm:w-6"
                      >
                        <Forward className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canReplyMsg && (
                      <button
                        type="button"
                        title="Beri reaksi emoji"
                        onClick={() => {
                          setMsgMenuOpenId(null);
                          setReactingMsgId((prev) => (prev === m.id ? null : m.id));
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <SmilePlus className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canReplyMsg && (
                      <button
                        type="button"
                        title="Balas pesan ini"
                        onClick={() => {
                          setMsgMenuOpenId(null);
                          setReplyToMessage(m);
                          setTimeout(() => replyInputRef.current?.focus(), 0);
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Reply className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {hasMoreActions && (
                      <button
                        type="button"
                        title="Menu aksi pesan"
                        onClick={(e) => {
                          e.stopPropagation();
                          setReactingMsgId(null);
                          setMsgMenuOpenId((prev) => (prev === m.id ? null : m.id));
                        }}
                        className="inline-flex h-6 w-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <ChevronDown className="h-3.5 w-3.5" />
                      </button>
                    )}

                    {isMsgMenuOpen && (
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="absolute bottom-8 left-0 z-50 w-52 rounded-xl border border-border bg-white p-1 text-xs text-foreground shadow-2xl dark:bg-zinc-900"
                      >
                        {!isDeletedMsg && (
                          <button
                            type="button"
                            onClick={() => {
                              setMsgMenuOpenId(null);
                              setSelectMode(true);
                              setSelectedMsgIds(new Set([m.id]));
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
                          >
                            <CheckSquare className="h-3.5 w-3.5 text-primary" />
                            <span>Pilih / Teruskan ke Chat</span>
                          </button>
                        )}
                        {canReplyMsg && (
                          <button
                            type="button"
                            onClick={() => {
                              setMsgMenuOpenId(null);
                              setConfirmForward({
                                text: m.content,
                                preview: m.content,
                              });
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
                          >
                            <Forward className="h-3.5 w-3.5 text-amber-500" />
                            <span>Teruskan ke Grup Kurir</span>
                          </button>
                        )}
                        {canEditMsg && (
                          <button
                            type="button"
                            onClick={() => {
                              setMsgMenuOpenId(null);
                              setEditingMessage({ id: m.id, content: m.content });
                            }}
                            className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
                          >
                            <span className="flex items-center gap-2">
                              <Pencil className="h-3.5 w-3.5" />
                              Edit Pesan
                            </span>
                            <span className="text-[10px] text-muted-foreground">
                              {editRemainingMin}m
                            </span>
                          </button>
                        )}
                        {canDeleteMsg && (
                          <button
                            type="button"
                            onClick={() => {
                              setMsgMenuOpenId(null);
                              setConfirmDeleteMsg(m);
                            }}
                            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-destructive hover:bg-destructive/10"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            <span>Tarik / Hapus Pesan</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ) : null;
                return (
                  <div key={m.id} className="space-y-2">
                    {dateDividerEl}
                    <div
                      onClick={() => {
                        if (!selectMode) return;
                        setSelectedMsgIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(m.id)) next.delete(m.id);
                          else next.add(m.id);
                          return next;
                        });
                      }}
                      className={cn(
                        "group flex items-end gap-1.5",
                        isCustomer ? "justify-start" : "justify-end",
                        selectMode && "cursor-pointer rounded-lg px-1 py-0.5 hover:bg-accent/30"
                      )}
                    >
                      {selectMode && (
                        <div className="mb-2 flex shrink-0 items-center">
                          <div
                            className={cn(
                              "flex h-4 w-4 items-center justify-center rounded border",
                              selectedMsgIds.has(m.id)
                                ? "border-primary bg-primary text-primary-foreground"
                                : "border-muted-foreground/50 bg-background"
                            )}
                          >
                            {selectedMsgIds.has(m.id) && <Check className="h-3 w-3" />}
                          </div>
                        </div>
                      )}
                      {!isCustomer && !selectMode && actionButtons}
                    <div
                      ref={(el) => {
                        if (el) messageElsRef.current.set(m.id, el);
                        else messageElsRef.current.delete(m.id);
                      }}
                      className={cn(
                        "max-w-[86%] rounded-2xl px-3.5 py-2 text-sm shadow-2xs transition-all duration-300 sm:max-w-[75%]",
                        isEditingThis && "w-full max-w-[min(88%,620px)]",
                        isCustomer
                          ? "rounded-tl-xs border border-border bg-card text-foreground"
                          : m.sender_type === "bot"
                            ? "rounded-tr-xs bg-primary text-primary-foreground"
                            : "rounded-tr-xs bg-zinc-800 text-white",
                        highlightedMsgId === m.id &&
                          "ring-2 ring-amber-400 ring-offset-2 ring-offset-background"
                      )}
                    >
                      <div className="mb-1 flex items-center justify-between gap-3 text-[10px]">
                        {groupSenderName ? (
                          <button
                            type="button"
                            title={`Klik untuk chat pribadi dengan ${groupSenderName}`}
                            onClick={() =>
                              void handleOpenGroupSenderChat(groupSenderName, selectedLead.jid)
                            }
                            className={cn(
                              "flex items-center gap-1 text-left font-semibold opacity-100 hover:underline",
                              getGroupSenderColorClass(groupSenderName)
                            )}
                          >
                            {groupSenderName}
                          </button>
                        ) : (
                          <span className="flex items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 opacity-80">
                              {m.sender_type === "bot" && <Bot className="h-3 w-3" />}
                              {m.sender_type === "admin" && <User className="h-3 w-3" />}
                              <span>{customerHeaderName}</span>
                            </span>
                            {(m.sender_type === "bot" || m.sender_type === "admin") && (
                              <AutomationChannelBadge
                                channel={m.automation_channel}
                                layer={m.automation_layer}
                              />
                            )}
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 opacity-85">
                          {m.edited_at && !isDeletedMsg ? "diedit · " : ""}
                          {formatTime(m.created_at)}
                          {!isCustomer && !isDeletedMsg && (
                            m.id < 0 ? (
                              <span title="Mengirim..." className="inline-flex items-center gap-1 opacity-75">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                <span className="text-[9px]">Mengirim...</span>
                              </span>
                            ) : (m.wa_ack ?? 0) >= 3 ? (
                              <span
                                title="Dibaca"
                                className={cn(
                                  "inline-flex opacity-100",
                                  m.sender_type === "bot" ? "text-sky-200" : "text-sky-400"
                                )}
                              >
                                <CheckCheck className="h-3.5 w-3.5" />
                              </span>
                            ) : (m.wa_ack ?? 0) === 2 ? (
                              <span title="Terkirim ke HP" className="inline-flex opacity-85">
                                <CheckCheck className="h-3.5 w-3.5" />
                              </span>
                            ) : (
                              <span title="Terkirim" className="inline-flex opacity-75">
                                <Check className="h-3 w-3" />
                              </span>
                            )
                          )}
                          {!selectMode && !isEditingThis && (
                            <button
                              type="button"
                              aria-label="Opsi pesan"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMobileMsgActionTarget(m);
                              }}
                              className="ml-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full opacity-75 transition-colors hover:bg-black/15 active:scale-90 sm:hidden"
                            >
                              <ChevronDown className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </span>
                      </div>

                      {isDeletedMsg ? (
                        <p className="italic opacity-75">🚫 Pesan ini telah ditarik</p>
                      ) : isEditingThis ? (
                        <form
                          className="space-y-2"
                          onSubmit={async (e) => {
                            e.preventDefault();
                            if (!selectedLead || !editingMessage?.content.trim() || savingEdit) return;
                            setSavingEdit(true);
                            try {
                              const res = await api.editLeadMessage(
                                selectedLead.id,
                                m.id,
                                editingMessage.content.trim()
                              );
                              setMessages((prev) =>
                                prev.map((item) => (item.id === res.message.id ? res.message : item))
                              );
                              setEditingMessage(null);
                              toast({ type: "success", title: "Pesan diperbarui" });
                            } catch (err) {
                              toast({
                                type: "error",
                                title: "Gagal mengedit pesan",
                                description: err instanceof Error ? err.message : undefined,
                              });
                            } finally {
                              setSavingEdit(false);
                            }
                          }}
                        >
                          <textarea
                            autoFocus
                            rows={Math.min(10, Math.max(3, editingMessage.content.split("\n").length + 1))}
                            value={editingMessage.content}
                            onChange={(e) =>
                              setEditingMessage((prev) =>
                                prev ? { ...prev, content: e.target.value } : prev
                              )
                            }
                            onKeyDown={(e) => {
                              if (e.key === "Escape") {
                                setEditingMessage(null);
                              } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault();
                                (e.currentTarget.form as HTMLFormElement | null)?.requestSubmit();
                              }
                            }}
                            className="w-full min-h-[76px] max-h-[260px] resize-y rounded-md border border-white/25 bg-black/25 px-3 py-2 text-sm leading-relaxed text-inherit outline-none focus:border-white/60"
                          />
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] opacity-70">
                              Ctrl+Enter simpan · Esc batal
                            </span>
                            <div className="flex justify-end gap-1.5">
                              <button
                                type="button"
                                disabled={savingEdit}
                                onClick={() => setEditingMessage(null)}
                                className="rounded px-2.5 py-1 text-[11px] opacity-85 hover:bg-black/20"
                              >
                                Batal
                              </button>
                              <button
                                type="submit"
                                disabled={savingEdit || !editingMessage.content.trim()}
                                className="rounded bg-white/20 px-3 py-1 text-[11px] font-medium hover:bg-white/30 disabled:opacity-50"
                              >
                                {savingEdit ? "Menyimpan..." : "Simpan"}
                              </button>
                            </div>
                          </div>
                        </form>
                      ) : (
                        <>
                      {m.quoted_content && (() => {
                        const groupSubject = selectedLead.custom_name || selectedLead.push_name;
                        const shouldParseGroupQuote =
                          isGroupChat &&
                          (!m.quoted_sender ||
                            m.quoted_sender === "Pelanggan" ||
                            m.quoted_sender === groupSubject);
                        const parsedQuote = parseGroupMessageSender(
                          m.quoted_content,
                          Boolean(shouldParseGroupQuote)
                        );
                        const qSender =
                          parsedQuote.senderName ||
                          (m.quoted_sender === "Pelanggan" && !isGroupChat
                            ? selectedLead.custom_name || selectedLead.push_name || "Pelanggan"
                            : m.quoted_sender) ||
                          "Pesan";
                        const qBody = parsedQuote.senderName ? parsedQuote.body : m.quoted_content;
                        return (
                        <button
                          type="button"
                          onClick={() => scrollToQuotedMessage(m.quoted_wa_message_id)}
                          title="Klik untuk lompat ke pesan asli"
                          className={cn(
                            "mb-1.5 block w-full cursor-pointer rounded-lg border-l-4 px-2.5 py-1.5 text-left text-xs transition-opacity hover:opacity-90",
                            isCustomer
                              ? "border-primary bg-muted/70 text-foreground"
                              : "border-emerald-300 bg-black/20 text-white/95"
                          )}
                        >
                          <p
                            className={cn(
                              "truncate text-[11px] font-semibold",
                              isCustomer
                                ? isGroupChat && qSender !== "Anda"
                                  ? getGroupSenderColorClass(qSender)
                                  : "text-primary"
                                : "text-emerald-200"
                            )}
                          >
                            {qSender}
                          </p>
                          <p className="line-clamp-2 whitespace-pre-wrap break-words text-[11px] opacity-85">
                            {qBody}
                          </p>
                        </button>
                        );
                      })()}

                      {(msgType === "image" ||
                        (msgType === "sticker" && !m.media_url?.endsWith(".was"))) &&
                        m.media_url && (
                        <button
                          type="button"
                          onClick={() => setPreviewImageUrl(resolveServerUrl(m.media_url ?? "", { withTokenQuery: true }))}
                          className="mb-1.5 block overflow-hidden rounded-lg"
                        >
                          <img
                            src={resolveServerUrl(m.media_url, { withTokenQuery: true })}
                            alt={m.content}
                            loading="lazy"
                            decoding="async"
                            className={cn(
                              "transform-gpu rounded-lg object-contain will-change-transform",
                              msgType === "sticker" ? "max-h-32 max-w-[160px]" : "max-h-52"
                            )}
                          />
                        </button>
                      )}

                      {msgType === "video" &&
                        m.media_url &&
                        (m.content === "🎞️ GIF" ? (
                          <video
                            autoPlay
                            loop
                            muted
                            playsInline
                            src={resolveServerUrl(m.media_url, { withTokenQuery: true })}
                            className="mb-1.5 max-h-56 transform-gpu rounded-lg will-change-transform"
                          />
                        ) : (
                          <video
                            controls
                            src={resolveServerUrl(m.media_url, { withTokenQuery: true })}
                            className="mb-1.5 max-h-64 rounded-lg"
                          />
                        ))}

                      {msgType === "audio" && m.media_url && (
                        <audio controls src={resolveServerUrl(m.media_url, { withTokenQuery: true })} className="mb-1.5 max-w-full" />
                      )}

                      {msgType === "document" && m.media_url && (
                        <a
                          href={resolveServerUrl(m.media_url, { withTokenQuery: true })}
                          download={m.media_name ?? true}
                          target="_blank"
                          rel="noreferrer"
                          className="mb-1.5 flex items-center gap-2 rounded-lg border border-border/50 bg-background/20 px-2.5 py-2 text-xs hover:bg-background/30"
                        >
                          <FileText className="h-4 w-4 shrink-0" />
                          <span className="truncate">{m.media_name || "Unduh Dokumen"}</span>
                          <Download className="ml-auto h-3.5 w-3.5 shrink-0" />
                        </a>
                      )}

                      {(!(msgType === "image" && displayBody === "📷 Foto" && m.media_url) &&
                        !(msgType === "video" && displayBody === "🎞️ GIF" && m.media_url) &&
                        !(
                          msgType === "sticker" &&
                          displayBody === "🎭 Stiker" &&
                          m.media_url &&
                          !m.media_url.endsWith(".was")
                        )) && (
                        <div className="whitespace-pre-wrap break-words leading-relaxed">
                          {renderMessageContent(displayBody, isCustomer)}
                        </div>
                      )}
                        </>
                      )}
                    </div>
                    {isCustomer && !selectMode && actionButtons}
                    </div>
                    {reactingMsgId === m.id && (
                      <div
                        className={cn(
                          "flex items-center gap-1",
                          isCustomer ? "justify-start" : "justify-end"
                        )}
                      >
                        <div className="inline-flex items-center gap-0.5 rounded-full border border-border bg-card px-2 py-1 shadow-md">
                          {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => void handleReactMessage(m, em)}
                              className="rounded-full px-1.5 py-0.5 text-sm transition-transform hover:scale-125 hover:bg-accent"
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {m.reactions_json && !isDeletedMsg && (() => {
                      let list: Array<{ actor: string; emoji: string }> = [];
                      try {
                        const parsed = JSON.parse(m.reactions_json);
                        if (Array.isArray(parsed)) list = parsed;
                      } catch {
                        list = [];
                      }
                      if (list.length === 0) return null;
                      const counts = new Map<string, number>();
                      for (const r of list) {
                        counts.set(r.emoji, (counts.get(r.emoji) ?? 0) + 1);
                      }
                      return (
                        <div
                          className={cn(
                            "flex flex-wrap gap-1",
                            isCustomer ? "justify-start pl-1" : "justify-end pr-1"
                          )}
                        >
                          {Array.from(counts.entries()).map(([em, cnt]) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => void handleReactMessage(m, em)}
                              title="Klik untuk toggle reaksi Anda"
                              className="inline-flex items-center gap-1 rounded-full border border-border bg-card px-2 py-0.5 text-xs shadow-2xs hover:bg-accent"
                            >
                              <span>{em}</span>
                              {cnt > 1 && <span className="text-[10px] text-muted-foreground">{cnt}</span>}
                            </button>
                          ))}
                        </div>
                      );
                    })()}
                  </div>
                );
              })}
              <div ref={bottomRef} />
              </div>
            </div>
            {showScrollBottom && (
              <button
                type="button"
                onClick={() => bottomRef.current?.scrollIntoView({ behavior: "smooth" })}
                title="Lompat ke pesan terbaru"
                aria-label="Lompat ke pesan terbaru"
                className="absolute right-5 bottom-4 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card/95 text-foreground shadow-lg backdrop-blur-xs transition-all hover:scale-105 hover:bg-accent"
              >
                <ArrowDown className="h-4 w-4" />
              </button>
            )}
            </div>

            {selectedLead.status === "WHITELIST" ? (
              <div className="flex items-center border-t border-indigo-500/30 bg-indigo-500/10 px-4 py-1.5 text-xs text-indigo-700 dark:text-indigo-300">
                <span className="flex items-center gap-1.5 font-medium">
                  Nomor Whitelist — AI, Follow-Up, dan CRM otomatis dinonaktifkan untuk kontak ini.
                </span>
              </div>
            ) : globalAiOffForSelected ? (
              <div className="flex items-center justify-between gap-2 border-t border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-300">
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {selectedIsCrm
                    ? "Switch AI CRM sedang OFF — AI tidak membalas otomatis pelanggan CRM ini."
                    : "Switch AI Akuisisi sedang OFF — AI tidak membalas otomatis kontak non-CRM ini."}
                  {Boolean(selectedLead.followup_paused) ? " (Follow-Up juga dijeda)" : ""}
                </span>
                {Boolean(selectedLead.followup_paused) && (
                  <button
                    type="button"
                    onClick={() => triggerPauseAction("fu")}
                    className="shrink-0 rounded border border-amber-500/40 bg-background/70 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-background dark:text-amber-200"
                  >
                    Aktifkan Follow-Up
                  </button>
                )}
              </div>
            ) : selectedLead.is_paused ? (
              <div className="flex items-center justify-between gap-2 border-t border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-300">
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  {selectedLead.followup_paused
                    ? "Mode Ambil Alih Admin aktif — AI & Follow-Up sedang dijeda untuk nomor ini."
                    : "Mode Ambil Alih Admin aktif — AI sedang dijeda untuk nomor ini."}
                </span>
                {Boolean(selectedLead.followup_paused) && (
                  <button
                    type="button"
                    onClick={() => triggerPauseAction("fu")}
                    className="shrink-0 rounded border border-amber-500/40 bg-background/70 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-background dark:text-amber-200"
                  >
                    Aktifkan Follow-Up
                  </button>
                )}
              </div>
            ) : selectedLead.followup_paused ? (
              <div className="flex items-center justify-between gap-2 border-t border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-amber-700 dark:text-amber-300">
                <span className="flex items-center gap-1.5 font-medium">
                  <Pause className="h-3.5 w-3.5 shrink-0" />
                  Follow-Up otomatis sedang dijeda untuk nomor ini (AI tetap aktif).
                </span>
                <button
                  type="button"
                  onClick={() => triggerPauseAction("fu")}
                  className="shrink-0 rounded border border-amber-500/40 bg-background/70 px-2 py-0.5 text-[11px] font-semibold text-amber-800 hover:bg-background dark:text-amber-200"
                >
                  Aktifkan Follow-Up
                </button>
              </div>
            ) : null}

            {replyToMessage && (() => {
              const isGroupReply = Boolean(selectedLead?.jid.endsWith("@g.us"));
              const parsedReply = parseGroupMessageSender(
                replyToMessage.content,
                isGroupReply && replyToMessage.sender_type === "customer"
              );
              const replyTargetName =
                replyToMessage.sender_type === "customer"
                  ? parsedReply.senderName ||
                    selectedLead?.custom_name ||
                    selectedLead?.push_name ||
                    selectedLead?.phone ||
                    "Pelanggan"
                  : "Anda";
              const replyPreviewBody = parsedReply.senderName
                ? parsedReply.body
                : replyToMessage.content;
              return (
              <div className="flex items-center justify-between gap-2 border-t border-border bg-muted/50 px-3 py-2">
                <div className="min-w-0 flex-1 rounded-md border-l-4 border-primary bg-card/90 px-2.5 py-1.5">
                  <p className="truncate text-[11px] font-semibold text-primary">
                    Membalas {replyTargetName}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {replyPreviewBody}
                  </p>
                </div>
                <button
                  type="button"
                  title="Batal balas"
                  onClick={() => setReplyToMessage(null)}
                  className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              );
            })()}

            {pendingImagePreview && (
              <div className="flex items-center justify-between gap-3 border-t border-border bg-card/95 px-3 py-2">
                <div className="flex min-w-0 items-center gap-3">
                  <img
                    src={pendingImagePreview}
                    alt="Pratinjau kirim"
                    className="h-12 w-12 shrink-0 rounded-lg border border-border object-cover"
                  />
                  <div className="min-w-0">
                    <p className="truncate text-xs font-medium text-foreground">
                      {pendingImageFile?.name || "Gambar siap dikirim"}
                    </p>
                    <p className="text-[11px] text-muted-foreground">
                      Ketik caption di kolom pesan di bawah (opsional), lalu tekan Enter atau Kirim.
                    </p>
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={clearPendingImage}
                  disabled={sending}
                  className="shrink-0 text-xs text-muted-foreground hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" />
                  Batal
                </Button>
              </div>
            )}

            {pendingVideoPreview && (
              <form
                onSubmit={handleSendVideo}
                className="flex flex-wrap items-center gap-3 border-t border-border bg-card/95 p-3"
              >
                <video
                  src={pendingVideoPreview}
                  controls
                  className="h-16 w-24 shrink-0 rounded-lg border border-border object-cover"
                />
                <Input
                  value={videoCaption}
                  onChange={(e) => setVideoCaption(e.target.value)}
                  placeholder="Tambah keterangan video (opsional)..."
                  disabled={sending}
                  className="min-w-[180px] flex-1"
                  autoFocus
                />
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={clearPendingVideo}
                    disabled={sending}
                  >
                    Batal
                  </Button>
                  <Button type="submit" size="sm" disabled={sending}>
                    <Send className="h-3.5 w-3.5" />
                    {sending ? "Mengirim..." : "Kirim Video"}
                  </Button>
                </div>
              </form>
            )}

            {pendingDocFile && (
              <form
                onSubmit={handleSendDocument}
                className="flex flex-wrap items-center gap-3 border-t border-border bg-card/95 p-3"
              >
                <div className="flex items-center gap-2 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs">
                  <FileText className="h-4 w-4 shrink-0 text-primary" />
                  <span className="max-w-[160px] truncate font-medium sm:max-w-[240px]">{pendingDocFile.name}</span>
                </div>
                <Input
                  value={docCaption}
                  onChange={(e) => setDocCaption(e.target.value)}
                  placeholder="Tambah keterangan dokumen (opsional)..."
                  disabled={sending}
                  className="min-w-[180px] flex-1"
                  autoFocus
                />
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setPendingDocFile(null);
                      setDocCaption("");
                    }}
                    disabled={sending}
                  >
                    Batal
                  </Button>
                  <Button type="submit" size="sm" disabled={sending}>
                    <Send className="h-3.5 w-3.5" />
                    {sending ? "Mengirim..." : "Kirim Dokumen"}
                  </Button>
                </div>
              </form>
            )}

            {selectMode ? (
              <div className="relative z-30 flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-3">
                <div className="flex items-center gap-2 text-xs font-medium">
                  <CheckSquare className="h-4 w-4 text-primary" />
                  <span>{selectedMsgIds.size} pesan dipilih</span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      setSelectMode(false);
                      setSelectedMsgIds(new Set());
                    }}
                  >
                    Batal
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={selectedMsgIds.size === 0}
                    onClick={() => setForwardModalOpen(true)}
                  >
                    <Forward className="h-3.5 w-3.5" />
                    Teruskan ke...
                  </Button>
                </div>
              </div>
            ) : recordingVoice ? (
              <div className="relative z-30 flex items-center justify-between gap-3 border-t border-border bg-card px-4 py-3">
                <div className="flex items-center gap-2.5 text-xs font-medium">
                  <span className="h-2.5 w-2.5 animate-pulse rounded-full bg-destructive" />
                  <span>
                    Merekam Voice Note... {Math.floor(recordingSeconds / 60)}:
                    {String(recordingSeconds % 60).padStart(2, "0")}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={cancelVoiceRecording}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Batal
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    onClick={stopAndSendVoice}
                  >
                    <Send className="h-3.5 w-3.5" />
                    Kirim Voice Note
                  </Button>
                </div>
              </div>
            ) : (
            <form
              onSubmit={handleSendReply}
              className="relative z-30 flex flex-nowrap items-end gap-2 border-t border-border bg-card px-3.5 py-2.5 pb-safe sm:gap-2 sm:p-3"
            >
              <QuickRepliesPopover
                templates={quickReplies}
                slashQuery={slashQuery}
                selectedIndex={slashIndex}
                onSelectTemplate={applyQuickReply}
                onOpenManager={() => {
                  setSlashDismissed(true);
                  setQuickRepliesModalOpen(true);
                }}
                onClosePopover={() => setSlashDismissed(true)}
              />
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,video/*"
                className="hidden"
                onChange={(e) => {
                  handleSelectAnyDroppedFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <input
                ref={docInputRef}
                type="file"
                accept=".pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.rar"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) {
                    setPendingDocFile(file);
                    setDocCaption("");
                  }
                  e.target.value = "";
                }}
              />
              <div ref={mobileToolsRef} className="sm:hidden">
                {mobileToolsOpen && (
                  <div className="animate-popover-up absolute bottom-full left-2 right-2 z-40 mb-2 grid origin-bottom-left grid-cols-4 gap-1.5 rounded-2xl border border-border bg-card p-2 shadow-2xl">
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => {
                        setMobileToolsOpen(false);
                        fileInputRef.current?.click();
                      }}
                      className="flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-[11px] font-medium hover:bg-accent active:scale-95"
                    >
                      <ImagePlus className="h-5 w-5 text-emerald-500" />
                      <span>Foto</span>
                    </button>
                    <button
                      type="button"
                      disabled={sending}
                      onClick={() => {
                        setMobileToolsOpen(false);
                        docInputRef.current?.click();
                      }}
                      className="flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-[11px] font-medium hover:bg-accent active:scale-95"
                    >
                      <Paperclip className="h-5 w-5 text-sky-500" />
                      <span>Dokumen</span>
                    </button>
                    <button
                      type="button"
                      disabled={sending || draftingAi}
                      onClick={() => {
                        setMobileToolsOpen(false);
                        setSlashDismissed(false);
                        if (!replyText.startsWith("/")) {
                          setReplyText("/");
                        }
                        requestAnimationFrame(() => replyInputRef.current?.focus());
                      }}
                      className="flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-[11px] font-medium hover:bg-accent active:scale-95"
                    >
                      <Zap className="h-5 w-5 text-amber-500" />
                      <span>Cepat (/)</span>
                    </button>
                    <button
                      type="button"
                      disabled={sending || draftingAi}
                      onClick={() => {
                        setMobileToolsOpen(false);
                        void handleGenerateAiDraft();
                      }}
                      className="flex flex-col items-center gap-1 rounded-xl px-2 py-2.5 text-[11px] font-medium hover:bg-accent active:scale-95"
                    >
                      {draftingAi ? (
                        <Loader2 className="h-5 w-5 animate-spin text-primary" />
                      ) : (
                        <Sparkles className="h-5 w-5 text-primary" />
                      )}
                      <span>Saran AI</span>
                    </button>
                  </div>
                )}
                <Button
                  type="button"
                  variant={mobileToolsOpen ? "secondary" : "outline"}
                  size="icon"
                  aria-label="Menu lampiran dan alat cepat"
                  disabled={sending}
                  onClick={() => setMobileToolsOpen((v) => !v)}
                  className="h-9 w-9 shrink-0 rounded-full"
                >
                  <Plus className={cn("h-[18px] w-[18px] transition-transform", mobileToolsOpen && "rotate-45")} />
                </Button>
              </div>
              <div className="hidden w-auto items-center gap-1.5 sm:order-1 sm:flex">
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0 sm:h-9 sm:w-9"
                title="Kirim gambar (atau seret & lepas ke chat)"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0 sm:h-9 sm:w-9"
                title="Kirim dokumen / PDF"
                disabled={sending}
                onClick={() => docInputRef.current?.click()}
              >
                <Paperclip className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0 sm:h-9 sm:w-9"
                title="Balasan Cepat (ketik / di kolom pesan)"
                disabled={sending || draftingAi}
                onClick={() => {
                  setSlashDismissed(false);
                  if (!replyText.startsWith("/")) {
                    setReplyText("/");
                  }
                  requestAnimationFrame(() => replyInputRef.current?.focus());
                }}
              >
                <Zap className="h-4 w-4 text-amber-500" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                className="h-8 w-8 shrink-0 sm:h-9 sm:w-9"
                aria-label="Saran balasan AI"
                title={
                  replyText.trim() && replyText.trim() !== "/"
                    ? "Rapikan teks jadi balasan AI sesuai konteks chat"
                    : "Isi otomatis saran balasan AI sesuai konteks chat"
                }
                disabled={sending || draftingAi}
                onClick={() => void handleGenerateAiDraft()}
              >
                {draftingAi ? (
                  <Loader2 className="h-4 w-4 animate-spin text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                )}
              </Button>
              <EmojiPickerPopover
                disabled={sending}
                onSelectEmoji={(emoji) => {
                  const el = replyInputRef.current;
                  if (el && typeof el.selectionStart === "number") {
                    const start = el.selectionStart;
                    const end = el.selectionEnd ?? start;
                    const nextVal = `${replyText.slice(0, start)}${emoji}${replyText.slice(end)}`;
                    setReplyText(nextVal);
                    requestAnimationFrame(() => {
                      el.focus();
                      const pos = start + emoji.length;
                      el.setSelectionRange(pos, pos);
                    });
                  } else {
                    setReplyText((prev) => `${prev}${emoji}`);
                  }
                }}
              />
              </div>
              <textarea
                ref={replyInputRef}
                rows={1}
                value={replyText}
                onChange={(e) => {
                  const val = e.target.value;
                  setReplyText(val);
                  notifyAdminTyping(val.trim().length > 0);
                  if (slashDismissed && val === "/") {
                    setSlashDismissed(false);
                  } else if (!val.startsWith("/")) {
                    setSlashDismissed(false);
                  }
                }}
                onKeyDown={(e) => {
                  if (slashQuery !== null && filteredQuickReplies.length > 0) {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setSlashIndex((i) => (i + 1) % filteredQuickReplies.length);
                      return;
                    }
                    if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setSlashIndex(
                        (i) => (i - 1 + filteredQuickReplies.length) % filteredQuickReplies.length
                      );
                      return;
                    }
                    if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
                      e.preventDefault();
                      const picked = filteredQuickReplies[slashIndex] ?? filteredQuickReplies[0];
                      if (picked) applyQuickReply(picked);
                      return;
                    }
                    if (e.key === "Escape") {
                      e.preventDefault();
                      setSlashDismissed(true);
                      return;
                    }
                  }
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendReply(e);
                    return;
                  }
                  if (e.key === "Escape") {
                    if (replyToMessage) setReplyToMessage(null);
                    else if (pendingImagePreview) clearPendingImage();
                  }
                }}
                onPaste={(e) => {
                  const items = e.clipboardData?.items;
                  if (!items) return;
                  for (const item of items) {
                    if (item.type.startsWith("image/")) {
                      const file = item.getAsFile();
                      if (file) {
                        e.preventDefault();
                        handleSelectImageFile(file);
                        break;
                      }
                    }
                  }
                }}
                placeholder={
                  draftingAi
                    ? "Menyusun saran balasan AI..."
                    : pendingImagePreview
                      ? "Tambah keterangan gambar (opsional)..."
                      : "Ketik pesan..."
                }
                disabled={draftingAi || sending}
                className="max-h-36 min-h-[38px] min-w-0 flex-1 resize-none rounded-2xl border border-input bg-background px-3.5 py-2 text-[13px] leading-snug outline-none placeholder:text-muted-foreground focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50 sm:order-2 sm:min-h-[38px] sm:rounded-md sm:px-3 sm:text-sm"
              />
              <div className="shrink-0 sm:hidden">
                <EmojiPickerPopover
                  disabled={sending}
                  onSelectEmoji={(emoji) => {
                    const el = replyInputRef.current;
                    if (el && typeof el.selectionStart === "number") {
                      const start = el.selectionStart;
                      const end = el.selectionEnd ?? start;
                      const nextVal = `${replyText.slice(0, start)}${emoji}${replyText.slice(end)}`;
                      setReplyText(nextVal);
                      requestAnimationFrame(() => {
                        el.focus();
                        const pos = start + emoji.length;
                        el.setSelectionRange(pos, pos);
                      });
                    } else {
                      setReplyText((prev) => `${prev}${emoji}`);
                    }
                  }}
                />
              </div>
              {replyText.trim() || pendingImagePreview ? (
                <Button
                  type="submit"
                  className="h-9 w-9 shrink-0 rounded-full p-0 sm:order-3 sm:h-9 sm:w-auto sm:rounded-md sm:px-3"
                  disabled={sending || draftingAi}
                  aria-label={sending ? "Mengirim..." : pendingImagePreview ? "Kirim Gambar" : "Kirim"}
                >
                  <Send className="h-4 w-4" />
                  <span className="hidden sm:inline">
                    {sending ? "Mengirim..." : pendingImagePreview ? "Kirim Gambar" : "Kirim"}
                  </span>
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  className="h-9 w-9 shrink-0 rounded-full sm:order-3 sm:h-9 sm:w-9 sm:rounded-md"
                  title="Rekam & kirim Voice Note"
                  disabled={sending || draftingAi}
                  onClick={() => void startVoiceRecording()}
                >
                  <Mic className="h-4 w-4 text-primary" />
                </Button>
              )}
            </form>
            )}
          </>
        )}
      </div>
      <LabelsModal
        open={labelsModalOpen}
        onClose={() => setLabelsModalOpen(false)}
        labels={waLabels}
      />

      {(() => {
        const dialogCopy = confirmPauseAction
          ? PAUSE_CONFIRM_COPY[confirmPauseAction.kind][
              confirmPauseAction.willPause ? "pause" : "resume"
            ]
          : null;
        return (
          <ConfirmDialog
            open={Boolean(confirmPauseAction)}
            title={dialogCopy?.title ?? ""}
            description={dialogCopy?.description ?? ""}
            confirmLabel={dialogCopy?.confirmLabel ?? "Ya, Lanjutkan"}
            variant="default"
            onCancel={() => setConfirmPauseAction(null)}
            onConfirm={async () => {
              const pending = confirmPauseAction;
              setConfirmPauseAction(null);
              if (pending) {
                await executePauseAction(pending.kind);
              }
            }}
          />
        );
      })()}

      <ForwardMessagesModal
        open={forwardModalOpen}
        messageCount={selectedMsgIds.size}
        leads={leads}
        currentLeadId={selectedLead?.id}
        loading={forwardingMessages}
        onCancel={() => setForwardModalOpen(false)}
        onConfirm={handleForwardSelectedMessages}
      />

      {tabContextMenu &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              left: Math.max(8, Math.min(tabContextMenu.x, window.innerWidth - 236)),
              top: Math.max(8, Math.min(tabContextMenu.y, window.innerHeight - 110)),
            }}
            className="select-none [-webkit-touch-callout:none] fixed z-[70] w-56 rounded-xl border border-border bg-white p-1 text-xs text-foreground shadow-2xl dark:bg-zinc-900"
          >
            {(tabContextMenu.canPin || PINNABLE_FILTER_SET.has(tabContextMenu.tabId)) && (
              <button
                type="button"
                onClick={() => togglePinFilterTab(tabContextMenu.tabId)}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
              >
                {pinnedFilterSet.has(tabContextMenu.tabId) ? (
                  <>
                    <PinOff className="h-3.5 w-3.5 text-muted-foreground" />
                    <span>Lepas Pin &ldquo;{tabContextMenu.label}&rdquo;</span>
                  </>
                ) : (
                  <>
                    <Pin className="h-3.5 w-3.5 text-primary" />
                    <span>Pin Tab &ldquo;{tabContextMenu.label}&rdquo;</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => toggleMuteFilterTab(tabContextMenu.tabId)}
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left hover:bg-accent"
            >
              {mutedFilterTabs.has(tabContextMenu.tabId) ? (
                <>
                  <Bell className="h-3.5 w-3.5 text-emerald-500" />
                  <span>Nyalakan Notif &ldquo;{tabContextMenu.label}&rdquo;</span>
                </>
              ) : (
                <>
                  <BellOff className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>Matikan Notif &ldquo;{tabContextMenu.label}&rdquo;</span>
                </>
              )}
            </button>
          </div>,
          document.body
        )}

      <ForwardCourierGroupModal
        open={Boolean(confirmForward)}
        preview={confirmForward?.preview ?? ""}
        loading={forwardingCourier}
        onCancel={() => setConfirmForward(null)}
        onConfirm={async (selectedGroupJids) => {
          if (!confirmForward) return;
          setForwardingCourier(true);
          try {
            await handleForwardCourierGroup(confirmForward.text, selectedGroupJids);
            setConfirmForward(null);
          } finally {
            setForwardingCourier(false);
          }
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteMsg)}
        title="Tarik Pesan untuk Semua?"
        description="Pesan ini akan ditarik/dihapus dari chat WhatsApp pelanggan maupun riwayat Kotak Masuk aplikasi."
        confirmLabel="Ya, Tarik Pesan"
        variant="danger"
        loading={deletingMsg}
        onCancel={() => setConfirmDeleteMsg(null)}
        onConfirm={async () => {
          if (!selectedLead || !confirmDeleteMsg) return;
          setDeletingMsg(true);
          try {
            const res = await api.deleteLeadMessage(selectedLead.id, confirmDeleteMsg.id);
            setMessages((prev) =>
              prev.map((item) => (item.id === res.message.id ? res.message : item))
            );
            setConfirmDeleteMsg(null);
            toast({ type: "success", title: "Pesan ditarik" });
          } catch (err) {
            toast({
              type: "error",
              title: "Gagal menarik pesan",
              description: err instanceof Error ? err.message : undefined,
            });
          } finally {
            setDeletingMsg(false);
          }
        }}
      />

      <InboxModals
        selectedLead={selectedLead}
        confirmSaveContact={confirmSaveContact}
        setConfirmSaveContact={setConfirmSaveContact}
        savingContact={savingContact}
        onSaveContact={handleSaveContact}
        confirmDelete={confirmDelete}
        setConfirmDelete={setConfirmDelete}
        onDeleteChat={handleDeleteChat}
        previewImageUrl={previewImageUrl}
        setPreviewImageUrl={setPreviewImageUrl}
      />

      <QuickRepliesManagerModal
        open={quickRepliesModalOpen}
        templates={quickReplies}
        saving={savingQuickReplies}
        onClose={() => setQuickRepliesModalOpen(false)}
        onSaveTemplates={handleSaveQuickReplies}
      />

      {mobileFilterSheetOpen &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setMobileFilterSheetOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filter Chat"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[82dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Filter Chat</h3>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={() => {
                      setFilter("all");
                      setStatusFilter("ALL");
                      setLabelFilterId("ALL");
                    }}
                  >
                    Reset
                  </Button>
                  <button
                    type="button"
                    onClick={() => setMobileFilterSheetOpen(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                    aria-label="Tutup filter"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="space-y-4 overflow-y-auto p-4 text-xs">
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Kategori Tambahan
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { id: "all", label: "Semua Chat" },
                        { id: "ai", label: "AI Nyala" },
                        { id: "paused", label: "AI Dijeda" },
                        { id: "followup", label: "Follow-Up" },
                        { id: "crm", label: "CRM" },
                        { id: "non_fb_ads", label: "Non FB Ads" },
                        { id: "broadcast", label: "Broadcast" },
                        { id: "groups", label: "Grup WA" },
                        { id: "whitelist", label: "Whitelist" },
                      ] as const
                    ).map((opt) => {
                      const optMuted = opt.id !== "all" && mutedFilterTabs.has(opt.id);
                      const optPinned = opt.id !== "all" && pinnedFilterSet.has(opt.id);
                      const optUnread =
                        !optMuted && (opt.id === "groups" || opt.id === "whitelist")
                          ? tabAlertBadges[opt.id]?.unread ?? 0
                          : 0;
                      const optCrmNeedHuman =
                        !optMuted && opt.id === "crm" ? crmNeedHumanAlertCount : 0;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          {...(opt.id === "all"
                            ? {
                                onClick: () => {
                                  setFilter(opt.id);
                                  setStatusFilter("ALL");
                                  setMobileFilterSheetOpen(false);
                                },
                              }
                            : createTabGestureProps({
                                tabId: opt.id,
                                label: opt.label,
                                canPin: true,
                                onTap: () => {
                                  setFilter(opt.id);
                                  setStatusFilter("ALL");
                                  setMobileFilterSheetOpen(false);
                                },
                              }))}
                          className={cn(
                            "select-none [-webkit-touch-callout:none] touch-manipulation flex min-h-[40px] items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-left font-medium transition-colors",
                            filter === opt.id
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border bg-background"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate">{opt.label}</span>
                            {optPinned && <Pin className="h-3 w-3 shrink-0 text-primary" />}
                            {optMuted && <BellOff className="h-3 w-3 shrink-0 opacity-55" />}
                          </span>
                          <span className="flex shrink-0 items-center gap-1">
                            {optUnread > 0 && (
                              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                                {optUnread}
                              </span>
                            )}
                            {optCrmNeedHuman > 0 && (
                              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-semibold leading-none text-white tabular-nums">
                                {optCrmNeedHuman}
                              </span>
                            )}
                            {filter === opt.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status Prospek
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("ALL");
                        setMobileFilterSheetOpen(false);
                      }}
                      className={cn(
                        "flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium",
                        statusFilter === "ALL"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      )}
                    >
                      <span>Semua Status</span>
                      {statusFilter === "ALL" && <Check className="h-3.5 w-3.5 shrink-0" />}
                    </button>
                    {FUNNEL_STATUSES.map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => {
                          setStatusFilter(st);
                          if (st === "WHITELIST") setFilter("whitelist");
                          else if (filter === "whitelist" || filter === "groups") setFilter("all");
                          setMobileFilterSheetOpen(false);
                        }}
                        className={cn(
                          "flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium",
                          statusFilter === st
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", LEAD_STATUS_DOT_COLORS[st])} />
                          <span className="truncate">{LEAD_STATUS_LABELS[st]}</span>
                        </span>
                        {statusFilter === st && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>

                {waLabels.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Label WhatsApp
                    </p>
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setLabelFilterId("ALL");
                          setMobileFilterSheetOpen(false);
                        }}
                        className={cn(
                          "flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium",
                          labelFilterId === "ALL"
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        )}
                      >
                        <span>Semua Label</span>
                        {labelFilterId === "ALL" && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setLabelFilterId("NONE");
                          setMobileFilterSheetOpen(false);
                        }}
                        className={cn(
                          "flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium",
                          labelFilterId === "NONE"
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        )}
                      >
                        <span>Tanpa Label</span>
                        {labelFilterId === "NONE" && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                      {waLabels.map((lb) => (
                        <button
                          key={lb.id}
                          type="button"
                          onClick={() => {
                            setLabelFilterId(lb.id);
                            setMobileFilterSheetOpen(false);
                          }}
                          className={cn(
                            "flex min-h-[40px] items-center justify-between rounded-xl border px-3 py-2 text-left font-medium",
                            labelFilterId === lb.id
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border bg-background"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span
                              className="h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: getLabelColorHex(lb.color) }}
                            />
                            <span className="truncate">{lb.name}</span>
                          </span>
                          {labelFilterId === lb.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {labelsDropdownOpen &&
        selectedLead &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setLabelsDropdownOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[75dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Kelola Label WhatsApp</h3>
                <button
                  type="button"
                  onClick={() => setLabelsDropdownOpen(false)}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                  aria-label="Tutup label"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="space-y-1 overflow-y-auto p-3">
                {waLabels.length === 0 ? (
                  <p className="py-6 text-center text-xs text-muted-foreground">Belum ada label.</p>
                ) : (
                  waLabels.map((lb) => {
                    const checked = (selectedLead.labels ?? []).some((item) => item.id === lb.id);
                    const rowPending = pendingLabelOps[`${selectedLead.id}|${lb.id}`];
                    return (
                      <button
                        key={lb.id}
                        type="button"
                        disabled={Boolean(rowPending)}
                        onClick={() => void handleToggleChatLabel(lb)}
                        className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-transparent px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-70"
                      >
                        <span className="flex min-w-0 items-center gap-2.5">
                          <span
                            className="h-3 w-3 shrink-0 rounded-full"
                            style={{ backgroundColor: getLabelColorHex(lb.color) }}
                          />
                          <span className="truncate font-medium">{lb.name}</span>
                        </span>
                        {rowPending ? (
                          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
                        ) : (
                          <input
                            type="checkbox"
                            checked={checked}
                            readOnly
                            className="h-4 w-4 accent-primary"
                          />
                        )}
                      </button>
                    );
                  })
                )}
              </div>
              <div className="border-t border-border p-3">
                <Button
                  type="button"
                  variant="outline"
                  className="w-full justify-center gap-2"
                  onClick={() => {
                    setLabelsDropdownOpen(false);
                    setLabelsModalOpen(true);
                  }}
                >
                  <Plus className="h-4 w-4" />
                  Label baru / Kelola label
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {mobileActionsSheetOpen &&
        selectedLead &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setMobileActionsSheetOpen(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[85dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <div className="min-w-0">
                  <h3 className="truncate text-sm font-semibold">
                    {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  </h3>
                  <p className="text-[11px] text-muted-foreground">{selectedLead.phone}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setMobileActionsSheetOpen(false)}
                  className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                  aria-label="Tutup opsi chat"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4 overflow-y-auto p-4 text-xs">
                {selectedLead.status !== "WHITELIST" && (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Kontrol Otomatisasi
                    </p>
                    <div className="grid grid-cols-3 gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={selectedLead.is_paused ? "default" : "outline"}
                        className="h-10 gap-1.5 text-xs"
                        onClick={() => {
                          setMobileActionsSheetOpen(false);
                          triggerPauseAction("ai");
                        }}
                      >
                        {selectedLead.is_paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                        {selectedLead.is_paused ? "Lanjut AI" : "Jeda AI"}
                      </Button>
                      {!selectedLead.jid.endsWith("@g.us") && (
                        <Button
                          type="button"
                          size="sm"
                          variant={selectedLead.followup_paused ? "default" : "outline"}
                          className={cn(
                            "h-10 gap-1.5 text-xs",
                            selectedLead.followup_paused && "bg-amber-600 text-white hover:bg-amber-700"
                          )}
                          onClick={() => {
                            setMobileActionsSheetOpen(false);
                            triggerPauseAction("fu");
                          }}
                        >
                          {selectedLead.followup_paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                          {selectedLead.followup_paused ? "Lanjut FU" : "Jeda FU"}
                        </Button>
                      )}
                      {!selectedLead.jid.endsWith("@g.us") && (
                        <Button
                          type="button"
                          size="sm"
                          variant={isSelectedCrmPaused ? "default" : "outline"}
                          className={cn(
                            "h-10 gap-1.5 text-xs",
                            isSelectedCrmPaused && "bg-violet-600 text-white hover:bg-violet-700"
                          )}
                          onClick={() => {
                            setMobileActionsSheetOpen(false);
                            triggerPauseAction("crm");
                          }}
                        >
                          {isSelectedCrmPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                          {isSelectedCrmPaused ? "Lanjut CRM" : "Jeda CRM"}
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status Prospek
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {FUNNEL_STATUSES.map((s) => {
                      const active = selectedLead.status === s;
                      return (
                        <button
                          key={s}
                          type="button"
                          onClick={() => {
                            setMobileActionsSheetOpen(false);
                            if (!active) void handleStatusChange(s);
                          }}
                          className={cn(
                            "flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-1.5 text-left font-medium",
                            active
                              ? "border-primary bg-primary/10 text-primary"
                              : "border-border bg-background"
                          )}
                        >
                          <span className="flex min-w-0 items-center gap-2">
                            <span className={cn("h-2.5 w-2.5 shrink-0 rounded-full", LEAD_STATUS_DOT_COLORS[s])} />
                            <span className="truncate">{LEAD_STATUS_LABELS[s]}</span>
                          </span>
                          {active && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-1 border-t border-border pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setNoteDraft(selectedLead.notes ?? "");
                      setEditingNoteOpen(true);
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <StickyNote className="h-4 w-4 text-amber-500" />
                    <span>{selectedLead.notes?.trim() ? "Edit Catatan Chat" : "Tambah Catatan Chat"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setInChatSearchOpen(true);
                      requestAnimationFrame(() => inChatSearchInputRef.current?.focus());
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <Search className="h-4 w-4 text-muted-foreground" />
                    <span>Cari Pesan di Chat Ini</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      void handleToggleUnread();
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <MailOpen className="h-4 w-4 text-muted-foreground" />
                    <span>{selectedLead.is_unread ? "Tandai Sudah Dibaca" : "Tandai Belum Dibaca"}</span>
                  </button>
                  <button
                    type="button"
                    disabled={syncingLeadHistory}
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      void handleSyncLeadHistory(selectedLead.id);
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50"
                  >
                    <RefreshCw className="h-4 w-4 text-muted-foreground" />
                    <span>Sinkron Chat WA</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setConfirmForward({
                        preview:
                          "Ringkasan order terbaru pelanggan ini akan dikirim sesuai template Grup Kurir.",
                      });
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <Forward className="h-4 w-4 text-muted-foreground" />
                    <span>Teruskan ke Grup Kurir</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      void handleTogglePin();
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    {selectedLead.is_pinned ? (
                      <PinOff className="h-4 w-4 text-muted-foreground" />
                    ) : (
                      <Pin className="h-4 w-4 text-muted-foreground" />
                    )}
                    <span>{selectedLead.is_pinned ? "Lepas Sematan Chat" : "Sematkan Chat"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setNameDraft(selectedLead.custom_name || selectedLead.push_name || "");
                      setEditingName(true);
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <Pencil className="h-4 w-4 text-muted-foreground" />
                    <span>Edit Nama Pelanggan</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setConfirmSaveContact(true);
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm hover:bg-accent"
                  >
                    <UserPlus className="h-4 w-4 text-muted-foreground" />
                    <span>
                      {selectedLead.contact_saved_at ? "Perbarui Kontak WA" : "Simpan ke Kontak WA"}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileActionsSheetOpen(false);
                      setConfirmDelete(true);
                    }}
                    className="flex min-h-[42px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-sm text-destructive hover:bg-destructive/10"
                  >
                    <Trash2 className="h-4 w-4" />
                    <span>Hapus Chat</span>
                  </button>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}
      {mobileMsgActionTarget &&
        selectedLead &&
        typeof document !== "undefined" &&
        (() => {
          const m = mobileMsgActionTarget;
          const isCust = m.sender_type === "customer";
          const isDeleted = Boolean(m.is_deleted);
          const msgType = m.message_type ?? "text";
          const canReply = !isDeleted && Boolean(m.wa_message_id);
          const editRemMin = getWaEditRemainingMinutes(m.created_at, nowMs);
          const canEdit =
            !isCust && !isDeleted && msgType === "text" && Boolean(m.wa_message_id) && editRemMin > 0;
          const canDelete = !isCust && !isDeleted;
          const quickEmojis = ["👍", "❤️", "😂", "😮", "😢", "🙏", "🔥", "🎉"];
          return createPortal(
            <div
              className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
              onClick={() => setMobileMsgActionTarget(null)}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="animate-sheet-up flex w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
              >
                <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
                {canReply && (
                  <div className="flex items-center justify-around gap-1 border-b border-border px-3 py-3">
                    {quickEmojis.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          setMobileMsgActionTarget(null);
                          void handleReactMessage(m, em);
                        }}
                        className="flex h-10 w-10 items-center justify-center rounded-full bg-secondary/50 text-xl transition-transform active:scale-90"
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
                <div className="space-y-1 p-3 text-sm">
                  {canReply && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMsgActionTarget(null);
                        setReplyToMessage(m);
                        setTimeout(() => replyInputRef.current?.focus(), 0);
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-accent"
                    >
                      <Reply className="h-4 w-4 text-primary" />
                      <span>Balas Pesan</span>
                    </button>
                  )}
                  {!isDeleted && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMsgActionTarget(null);
                        setSelectMode(true);
                        setSelectedMsgIds(new Set([m.id]));
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-accent"
                    >
                      <CheckSquare className="h-4 w-4 text-primary" />
                      <span>Pilih / Teruskan ke Chat</span>
                    </button>
                  )}
                  {canReply && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMsgActionTarget(null);
                        setConfirmForward({ text: m.content, preview: m.content });
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-accent"
                    >
                      <Forward className="h-4 w-4 text-amber-500" />
                      <span>Teruskan ke Grup Kurir</span>
                    </button>
                  )}
                  {!isDeleted && m.content?.trim() && (
                    <button
                      type="button"
                      onClick={async () => {
                        const textToCopy = m.content;
                        setMobileMsgActionTarget(null);
                        const ok = await copyTextToClipboard(textToCopy);
                        toast(
                          ok
                            ? { type: "success", title: "Pesan disalin" }
                            : { type: "error", title: "Gagal menyalin pesan" }
                        );
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-accent"
                    >
                      <Copy className="h-4 w-4 text-muted-foreground" />
                      <span>Salin Teks Pesan</span>
                    </button>
                  )}
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMsgActionTarget(null);
                        setEditingMessage({ id: m.id, content: m.content });
                      }}
                      className="flex min-h-[44px] w-full items-center justify-between rounded-xl px-3 py-2 text-left hover:bg-accent"
                    >
                      <span className="flex items-center gap-3">
                        <Pencil className="h-4 w-4 text-muted-foreground" />
                        <span>Edit Pesan</span>
                      </span>
                      <span className="text-xs text-muted-foreground">{editRemMin}m</span>
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMsgActionTarget(null);
                        setConfirmDeleteMsg(m);
                      }}
                      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-destructive hover:bg-destructive/10"
                    >
                      <Trash2 className="h-4 w-4" />
                      <span>Tarik / Hapus Pesan</span>
                    </button>
                  )}
                </div>
              </div>
            </div>,
            document.body
          );
        })()}
    </div>
  );
}
