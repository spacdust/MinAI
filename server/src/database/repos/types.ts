
export interface Account {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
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
export type OrderStatus = "PENDING" | "CONFIRMED" | "CANCELLED";

export interface Lead {
  id: number;
  account_id: number;
  jid: string;
  phone: string;
  push_name: string | null;
  custom_name: string | null;
  avatar_url: string | null;
  address: string | null;
  city: string | null;
  email: string | null;
  notes: string | null;
  shareloc_url: string | null;
  ad_source: string | null;
  ad_title: string | null;
  status: LeadStatus;
  is_paused: number;
  paused_until: string | null;
  contact_saved_at: string | null;
  followup_step: number;
  followup_paused?: number;
  crm_paused?: number;
  last_followup_at: string | null;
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
}

export interface Message {
  id: number;
  account_id: number;
  lead_id: number;
  wa_message_id: string | null;
  sender_type: SenderType;
  message_type: MessageType;
  content: string;
  media_url: string | null;
  media_mime: string | null;
  media_name: string | null;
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

export interface Order {
  id: number;
  account_id: number;
  lead_id: number;
  customer_name: string;
  phone: string;
  address: string;
  items_summary: string;
  notes: string;
  status: OrderStatus;
  created_at: string;
}

export interface WaLabel {
  account_id: number;
  id: string;
  name: string;
  color: number;
  deleted: number;
  updated_at: string;
}

export interface CrmContact {
  id: number;
  account_id: number;
  phone: string;
  name: string;
  source: "order" | "import" | "manual";
  lead_id: number | null;
  last_order_at: string;
  crm_step: number;
  last_crm_at: string | null;
  crm_enabled: number;
  pause_reason?: string | null;
  created_at: string;
  lead_status?: LeadStatus | null;
  labels?: WaLabel[];
}

export interface LeadWithMeta extends Lead {
  last_sender: SenderType | null;
  last_message_preview: string | null;
  labels?: WaLabel[];
  order_count?: number;
}

export interface LeadQueryOptions {
  accountId?: number;
  search?: string;
  status?: string;
  labelId?: string;
  contactSaved?: "all" | "saved" | "unsaved";
  sortBy?: "newest" | "oldest" | "name_asc" | "most_orders";
  pausedOnly?: boolean;
  aiOnly?: boolean;
  followUpOnly?: boolean;
  nonFbAdsOnly?: boolean;
  crmOnly?: boolean;
  excludeCrmOnly?: boolean;
  unreadOnly?: boolean;
  groupsOnly?: boolean;
  broadcastOnly?: boolean;
  fbOnly?: boolean;
  dateRange?: "today" | "7d" | "30d" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  forExport?: boolean;
  excludeGroups?: boolean;
  compact?: boolean;
  page?: number;
  limit?: number;
}

export interface OrderQueryOptions {
  accountId?: number;
  search?: string;
  status?: string;
  dateRange?: "today" | "7d" | "30d" | "all" | "custom";
  startDate?: string;
  endDate?: string;
  forExport?: boolean;
  excludeGroups?: boolean;
  compact?: boolean;
  page?: number;
  limit?: number;
}

export interface DashboardStats {
  totalLeads: number;
  prospectsCount: number;
  leadsToday: number;
  needHumanCount: number;
  crmNeedHumanCount: number;
  pausedCount: number;
  unreadCount: number;
  scheduledCount: number;
  fbLeadsTotal: number;
  totalOrders: number;
  ordersToday: number;
  confirmedOrders: number;
  campaigns: Array<{
    ad_title: string;
    lead_count: number;
    ordered_count: number;
  }>;
  funnel: {
    newLead: number;
    asking: number;
    interested: number;
    closing: number;
    ordered: number;
    scheduled: number;
    needHuman: number;
  };
  pillars: {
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
    costUsdToday: number;
    costUsdInRange: number;
    repliesToday: number;
    repliesInRange: number;
    model: string;
  };
}

export interface EnrichedExportLead extends LeadWithMeta {
  kategori: string;
  labelNames: string[];
  crmInfo: {
    lead_id: number | null;
    phone: string;
    crm_step: number;
    crm_enabled: number;
    last_order_at: string | null;
    last_crm_at: string | null;
    source: string;
  } | null;
  followUpSentCount: number;
}

export interface HistorySyncContactInput {
  jid: string;
  phone: string;
  pushName?: string | null;
  customName?: string | null;
  contactSaved?: boolean;
  lastMessageAt?: string | null;
}

export interface HistorySyncMessageInput {
  jid: string;
  phone: string;
  waMessageId: string;
  senderType: SenderType;
  messageType: MessageType;
  content: string;
  mediaUrl?: string | null;
  mediaMime?: string | null;
  mediaName?: string | null;
  quotedWaMessageId?: string | null;
  quotedSender?: string | null;
  quotedContent?: string | null;
  createdAt: string;
}

export type MetricsDateRange = "today" | "7d" | "30d" | "all" | "custom";

export interface BroadcastFilterCriteria {
  statuses?: LeadStatus[];
  excludeStatuses?: LeadStatus[];
  includeHistoryChat?: boolean;
  labelIds?: string[];
  labelMatchMode?: "any" | "all";
  excludeLabelIds?: string[];
  crmFilter?: "all" | "only" | "exclude";
  minCrmLayer?: number | null;
  maxCrmLayer?: number | null;
  minFollowUpLayer?: number | null;
  maxFollowUpLayer?: number | null;
  orderFilter?: "all" | "ordered" | "never_ordered";
  replyFilter?: "all" | "replied" | "replied_never_ordered" | "no_reply";
  interestFilter?: "all" | "interested_not_closed";
  excludeOutsideJabodetabek?: boolean;
  adSourceFilter?: "all" | "fb_ads" | "non_fb_ads";
  search?: string;
  limit?: number;
}

export interface BroadcastTargetRecipient {
  leadId: number;
  name: string;
  savedName?: string | null;
  phone: string;
  jid: string;
  status: LeadStatus;
  avatarUrl: string | null;
  labels: WaLabel[];
  crmStep: number | null;
  crmEnabled: boolean | null;
  followUpStep: number;
  orderCount: number;
  adSource: string | null;
  adTitle: string | null;
  lastMessageAt: string;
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
