export type WaConnectionStatus = "disconnected" | "connecting" | "qr" | "connected";
export type WaEngineType = "whatsmeow" | "baileys";

export interface WaStatusSnapshot {
  accountId?: number;
  status: WaConnectionStatus;
  engine?: WaEngineType | null;
  qr: string | null;
  pairingCode?: string | null;
  phone: string | null;
  name: string | null;
}

export interface WaEngineInfo {
  accountId: number;
  configuredEngine: WaEngineType | "auto";
  effectiveEngine: WaEngineType;
  runningEngine: WaEngineType | null;
  whatsmeowReady: boolean;
  envDefault: WaEngineType;
}

export interface Account {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
  waState?: WaStatusSnapshot;
}

export type LeadStatus =
  | "HISTORY_CHAT"
  | "NEW_LEAD"
  | "ASKING"
  | "INTERESTED"
  | "CLOSING"
  | "ORDERED"
  | "SCHEDULED"
  | "NEED_HUMAN"
  | "CRM_NEED_HUMAN"
  | "WHITELIST";

export interface WaLabel {
  id: string;
  name: string;
  color: number;
  deleted: number;
  updated_at: string;
}

export interface Lead {
  id: number;
  account_id?: number;
  jid: string;
  phone: string;
  push_name: string | null;
  custom_name?: string | null;
  avatar_url?: string | null;
  address?: string | null;
  city?: string | null;
  email?: string | null;
  notes?: string | null;
  shareloc_url?: string | null;
  order_count?: number;
  ad_source: string | null;
  ad_title: string | null;
  status: LeadStatus;
  is_paused: number;
  paused_until: string | null;
  contact_saved_at?: string | null;
  followup_step?: number;
  followup_paused?: number;
  crm_paused?: number;
  last_followup_at?: string | null;
  is_pinned?: number;
  is_unread?: number;
  broadcast_pending_reply?: number;
  broadcast_reply_mode?: string | null;
  broadcast_promo_active?: number;
  broadcast_promo_catalog_id?: string | null;
  broadcast_promo_expires_at?: string | null;
  broadcast_promo_ai_guideline?: string | null;
  last_message_at: string;
  created_at: string;
  last_sender?: SenderType | null;
  last_message_preview?: string | null;
  labels?: WaLabel[];
}

export type CatalogLabelMode = "all" | "no_label" | "has_any_label" | "exclude_labels";
export type BroadcastPromoValidityMode = "always" | "until_datetime" | "duration_hours";

export interface CrmCatalogRule {
  id: string;
  name: string;
  enabled: boolean;
  minLayer: number;
  maxLayer?: number | null;
  labelMode: CatalogLabelMode;
  labelIds: string[];
  scheduleMode: "always" | "window";
  startAt?: string | null;
  endAt?: string | null;
  catalogMarkdown: string;
  aiGuideline?: string;
  broadcastCaption?: string;
  broadcastMediaUrl?: string | null;
  broadcastMediaMime?: string | null;
  broadcastMediaName?: string | null;
}

export interface BroadcastPreset {
  id: string;
  name: string;
  updatedAt: string;
  title?: string;
  targetMode: "filter" | "manual";
  manualPhones?: string;
  filterSearch?: string;
  selectedStatuses?: LeadStatus[];
  includeHistoryChat?: boolean;
  selectedLabelIds?: string[];
  labelMatchMode?: "any" | "all";
  excludeLabelIds?: string[];
  crmFilter?: "all" | "only" | "exclude";
  minCrmLayer?: number;
  maxCrmLayerInput?: string;
  minFollowUpLayer?: number;
  orderFilter?: "all" | "ordered" | "never_ordered";
  replyFilter?: "all" | "replied" | "replied_never_ordered" | "no_reply";
  interestFilter?: "all" | "interested_not_closed";
  excludeOutsideJabodetabek?: boolean;
  adSourceFilter?: "all" | "fb_ads" | "non_fb_ads";
  maxBatch?: number;
  selectedPromoId?: string;
  promoValidityMode?: BroadcastPromoValidityMode;
  promoUntilLocal?: string;
  promoDurationHours?: number;
  promoAiGuideline?: string;
  replyMode?: "ai" | "admin";
  scheduleMode?: "now" | "scheduled";
  delaySeconds?: number;
  randomizeDelay?: boolean;
  batchSize?: number;
  batchPauseSec?: number;
  messageText?: string;
  imageAttachment?: {
    mediaUrl: string;
    mediaMime: string;
    mediaName: string;
  } | null;
}

export interface BroadcastLastConfig {
  selectedPromoId?: string;
  promoValidityMode?: BroadcastPromoValidityMode;
  promoDurationHours?: number;
  replyMode?: "ai" | "admin";
  scheduleMode?: "now" | "scheduled";
  delaySeconds?: number;
  randomizeDelay?: boolean;
  batchSize?: number;
  batchPauseSec?: number;
  maxBatch?: number;
}

export interface BroadcastPromoCatalogProfile {
  id: string;
  name: string;
  enabled: boolean;
  labelMode: CatalogLabelMode;
  labelIds: string[];
  crmFilter: "all" | "only" | "exclude";
  minCrmLayer: number;
  validityMode: BroadcastPromoValidityMode;
  defaultUntilAt?: string | null;
  defaultDurationHours?: number | null;
  catalogMarkdown: string;
  aiGuideline?: string;
  broadcastCaption?: string;
  broadcastMediaUrl?: string | null;
  broadcastMediaMime?: string | null;
  broadcastMediaName?: string | null;
}

export interface DashboardStats {
  totalLeads: number;
  prospectsCount?: number;
  leadsToday: number;
  needHumanCount: number;
  crmNeedHumanCount?: number;
  pausedCount: number;
  unreadCount?: number;
  scheduledCount?: number;
  fbLeadsTotal: number;
  totalOrders: number;
  ordersToday: number;
  confirmedOrders: number;
  campaigns: Array<{
    ad_title: string;
    lead_count: number;
    ordered_count: number;
  }>;
  funnel?: {
    newLead: number;
    asking: number;
    interested: number;
    closing: number;
    ordered: number;
    scheduled?: number;
    needHuman: number;
  };
  pillars?: {
    followUpEnabled: boolean;
    followUpQueue: number;
    followUpSent30d: number;
    followUpConverted30d: number;
    followUpWindowActive?: boolean;
    followUpWindowLabel?: string;
    crmEnabled: boolean;
    crmActive: number;
    crmSent30d: number;
    crmConverted30d: number;
    crmWindowActive?: boolean;
    crmWindowLabel?: string;
  };
  dailyTrend?: Array<{
    date: string;
    leads: number;
    orders: number;
  }>;
  aiUsage?: {
    tokensToday: number;
    tokensInRange: number;
    costUsdToday?: number;
    costUsdInRange?: number;
    repliesToday: number;
    repliesInRange: number;
    model: string;
  };
}

export type SenderType = "customer" | "bot" | "admin";
export type MessageType =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "document"
  | "sticker"
  | "location"
  | "contact"
  | "call"
  | "other";

export interface Message {
  id: number;
  account_id?: number;
  lead_id: number;
  wa_message_id: string | null;
  sender_type: SenderType;
  message_type?: MessageType;
  content: string;
  media_url?: string | null;
  media_mime?: string | null;
  media_name?: string | null;
  tokens_used: number;
  cost_usd?: number;
  edited_at?: string | null;
  is_deleted?: number;
  quoted_wa_message_id?: string | null;
  quoted_sender?: string | null;
  quoted_content?: string | null;
  wa_ack?: number;
  reactions_json?: string | null;
  automation_channel?: "followup" | "crm" | "broadcast" | null;
  automation_layer?: number | null;
  created_at: string;
}

export type OrderStatus = "PENDING" | "CONFIRMED" | "CANCELLED";

export interface Order {
  id: number;
  account_id?: number;
  lead_id: number;
  customer_name: string;
  phone: string;
  address: string;
  items_summary: string;
  notes: string;
  status: OrderStatus;
  created_at: string;
}

export interface CrmContact {
  id: number;
  account_id?: number;
  phone: string;
  name: string;
  source: "order" | "import" | "manual";
  lead_id: number | null;
  lead_status?: LeadStatus | null;
  avatar_url?: string | null;
  last_message_at?: string | null;
  last_sender?: SenderType | null;
  last_message_preview?: string | null;
  last_order_at: string;
  crm_step: number;
  last_crm_at: string | null;
  crm_enabled: number;
  created_at: string;
  labels?: WaLabel[];
}

export type MetricsDateRange = "today" | "7d" | "30d" | "all" | "custom";

export interface AutomationLayerMetric {
  layer: number;
  sentCount: number;
  repliedCount: number;
  convertedCount: number;
}

export interface CrmMetrics {
  totalContacts: number;
  activeContacts: number;
  pausedContacts: number;
  completedContacts: number;
  sentCount: number;
  repliedCount: number;
  convertedCount: number;
  replyRate: number;
  conversionRate: number;
  customersTargeted?: number;
  customersReplied?: number;
  customersConverted?: number;
  customerResponseRate?: number;
  customerConversionRate?: number;
  avgReplyMinutes?: number | null;
  byLayer: AutomationLayerMetric[];
  recentLogs: Array<{
    id: number;
    phone: string;
    layer: number;
    sent_at: string;
    replied_at: string | null;
    converted_order_id: number | null;
    customer_name: string;
  }>;
}

export interface FollowUpMetrics {
  eligibleQueueCount: number;
  waLabelSyncReady?: boolean;
  sentCount: number;
  repliedCount: number;
  convertedCount: number;
  replyRate: number;
  conversionRate: number;
  customersFollowedUp?: number;
  customersReplied?: number;
  customersConverted?: number;
  customerResponseRate?: number;
  customerConversionRate?: number;
  avgReplyMinutes?: number | null;
  byMode?: {
    manual: { sentCount: number; repliedCount: number; responseRate: number };
    ai: { sentCount: number; repliedCount: number; responseRate: number };
  };
  byLayer: AutomationLayerMetric[];
  queue: Array<{
    id: number;
    phone: string;
    avatar_url?: string | null;
    customer_name: string;
    status: LeadStatus;
    is_paused: number;
    followup_paused?: number;
    followup_step: number;
    last_followup_at: string | null;
    last_message_at: string;
    last_sender: SenderType | null;
    last_message_preview?: string | null;
    labels?: WaLabel[];
  }>;
}

export type NavTab =
  | "overview"
  | "inbox"
  | "leads"
  | "followup"
  | "crm"
  | "broadcast"
  | "knowledge"
  | "settings"
  | "logs";

export type ActivityActor = "admin" | "device" | "bot" | "system";

export type ActivityCategory =
  | "wa"
  | "chat"
  | "order"
  | "label"
  | "followup"
  | "crm"
  | "knowledge"
  | "settings"
  | "data";

export interface ActivityLogEntry {
  id: string;
  ts: string;
  accountId: number;
  actor: ActivityActor;
  category: ActivityCategory;
  action: string;
  summary: string;
  target?: string;
  detail?: string;
}

export interface ActivityLogsResponse {
  logs: ActivityLogEntry[];
  total: number;
  availableDates: string[];
}
