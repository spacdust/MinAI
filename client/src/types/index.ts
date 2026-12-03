export type WaConnectionStatus = "disconnected" | "connecting" | "qr" | "connected";

export interface WaStatusSnapshot {
  status: WaConnectionStatus;
  qr: string | null;
  phone: string | null;
  name: string | null;
}

export type LeadStatus =
  | "HISTORY_CHAT"
  | "NEW_LEAD"
  | "ASKING"
  | "INTERESTED"
  | "CLOSING"
  | "ORDERED"
  | "NEED_HUMAN";

export interface WaLabel {
  id: string;
  name: string;
  color: number;
  deleted: number;
  updated_at: string;
}

export interface Lead {
  id: number;
  jid: string;
  phone: string;
  push_name: string | null;
  custom_name?: string | null;
  avatar_url?: string | null;
  ad_source: string | null;
  ad_title: string | null;
  status: LeadStatus;
  is_paused: number;
  paused_until: string | null;
  contact_saved_at?: string | null;
  followup_step?: number;
  last_followup_at?: string | null;
  last_message_at: string;
  created_at: string;
  last_sender?: SenderType | null;
  last_message_preview?: string | null;
  labels?: WaLabel[];
}

export interface DashboardStats {
  totalLeads: number;
  leadsToday: number;
  needHumanCount: number;
  pausedCount: number;
  fbLeadsTotal: number;
  totalOrders: number;
  ordersToday: number;
  confirmedOrders: number;
  campaigns: Array<{
    ad_title: string;
    lead_count: number;
    ordered_count: number;
  }>;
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
  lead_id: number;
  wa_message_id: string | null;
  sender_type: SenderType;
  message_type?: MessageType;
  content: string;
  media_url?: string | null;
  media_mime?: string | null;
  media_name?: string | null;
  tokens_used: number;
  created_at: string;
}

export type OrderStatus = "PENDING" | "CONFIRMED" | "CANCELLED";

export interface Order {
  id: number;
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
  phone: string;
  name: string;
  source: "order" | "import" | "manual";
  lead_id: number | null;
  last_order_at: string;
  crm_step: number;
  last_crm_at: string | null;
  crm_enabled: number;
  created_at: string;
}

export type NavTab = "overview" | "inbox" | "leads" | "crm" | "knowledge" | "settings";
