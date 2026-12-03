import type {
  CrmContact,
  DashboardStats,
  Lead,
  LeadStatus,
  Message,
  Order,
  OrderStatus,
  WaLabel,
  WaStatusSnapshot,
} from "@/types";

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json()) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error ?? `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getWaStatus: () => requestJson<WaStatusSnapshot>("/api/whatsapp/status"),
  getHistorySyncState: () =>
    requestJson<{
      active: boolean;
      progress: number;
      isLatest: boolean;
      totalBytes: number;
      totalContacts: number;
      totalMessages: number;
      chunks: number;
      syncType: string;
    }>("/api/whatsapp/history-sync"),
  connectWa: () => requestJson<{ ok: boolean }>("/api/whatsapp/connect", { method: "POST" }),
  logoutWa: (clearData = false) =>
    requestJson<{ ok: boolean; cleared?: { leadsDeleted: number; messagesDeleted: number } }>(
      "/api/whatsapp/logout",
      {
        method: "POST",
        body: JSON.stringify({ clearData }),
      }
    ),

  getStats: () => requestJson<DashboardStats>("/api/stats"),
  getLeads: (params?: {
    search?: string;
    status?: string;
    pausedOnly?: boolean;
    fbOnly?: boolean;
    dateRange?: "today" | "7d" | "all";
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.pausedOnly) qs.set("pausedOnly", "true");
    if (params?.fbOnly) qs.set("fbOnly", "true");
    if (params?.dateRange) qs.set("dateRange", params.dateRange);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return requestJson<{
      leads: Lead[];
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/leads${q ? `?${q}` : ""}`);
  },
  updateLeadStatus: (leadId: number, status: LeadStatus) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  updateLeadName: (leadId: number, name: string) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/name`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  saveLeadContact: (leadId: number) =>
    requestJson<{ ok: boolean; formattedName: string; lead: Lead }>(
      `/api/leads/${leadId}/save-contact`,
      { method: "POST" }
    ),
  deleteLead: (leadId: number) =>
    requestJson<{ ok: boolean; leadId: number }>(`/api/leads/${leadId}`, {
      method: "DELETE",
    }),

  getLabels: () => requestJson<{ labels: WaLabel[] }>("/api/labels"),
  syncLabels: () => requestJson<{ ok: boolean; labels: WaLabel[] }>("/api/labels/sync", { method: "POST" }),
  createLabel: (name: string, color: number) =>
    requestJson<{ label: WaLabel }>("/api/labels", {
      method: "POST",
      body: JSON.stringify({ name, color }),
    }),
  updateLabel: (id: string, name: string, color: number) =>
    requestJson<{ label: WaLabel }>(`/api/labels/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ name, color }),
    }),
  deleteLabel: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/labels/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  toggleLeadLabel: (leadId: number, labelId: string, assign: boolean) =>
    requestJson<{ ok: boolean; labels: WaLabel[] }>(`/api/leads/${leadId}/labels`, {
      method: "POST",
      body: JSON.stringify({ labelId, assign }),
    }),
  getLeadMessages: (leadId: number) =>
    requestJson<{ lead: Lead; messages: Message[] }>(`/api/leads/${leadId}/messages`),
  toggleLeadPause: (leadId: number) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/toggle-pause`, { method: "POST" }),
  sendAdminReply: (leadId: number, content: string) =>
    requestJson<{ ok: boolean; message: Message; lead: Lead }>(`/api/leads/${leadId}/reply`, {
      method: "POST",
      body: JSON.stringify({ content }),
    }),
  sendAdminImage: async (leadId: number, file: File, caption: string) => {
    const formData = new FormData();
    formData.append("image", file);
    formData.append("caption", caption);
    const res = await fetch(`/api/leads/${leadId}/send-image`, {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { ok: boolean; message: Message; lead: Lead; error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  },

  getOrders: (params?: {
    search?: string;
    status?: string;
    dateRange?: "today" | "7d" | "all";
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.dateRange) qs.set("dateRange", params.dateRange);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return requestJson<{
      orders: Order[];
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/orders${q ? `?${q}` : ""}`);
  },
  updateOrderStatus: (orderId: number, status: OrderStatus) =>
    requestJson<{ order: Order }>(`/api/orders/${orderId}`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),

  getKnowledge: () =>
    requestJson<{ files: string[]; rawFiles: Record<string, string> }>("/api/knowledge"),
  updateKnowledge: (filename: string, content: string) =>
    requestJson<{ ok: boolean; rawFiles: Record<string, string> }>(
      `/api/knowledge/${encodeURIComponent(filename)}`,
      {
        method: "PUT",
        body: JSON.stringify({ content }),
      }
    ),
  uploadKnowledgeImage: async (file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const res = await fetch("/api/knowledge/upload-image", {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `Upload gagal (${res.status})`);
    }
    return res.json() as Promise<{ ok: boolean; imageUrl: string }>;
  },

  getSettings: () =>
    requestJson<{
      settings: Record<string, string>;
      meta?: {
        hasEnvDefaultKey: boolean;
        defaultBaseUrl: string;
        defaultModel: string;
      };
    }>("/api/settings"),
  updateSettings: (settings: Record<string, string>) =>
    requestJson<{ settings: Record<string, string> }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ settings }),
    }),
  scanModels: (payload: {
    apiKey?: string;
    baseUrl?: string;
    useDefaultKey?: boolean;
  }) =>
    requestJson<{ models: string[] }>("/api/llm/models", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getBackupInfo: () =>
    requestJson<{
      dbSizeBytes: number;
      knowledgeCount: number;
      mediaCount: number;
      mediaSizeBytes: number;
    }>("/api/backup/info"),

  // CRM Pelanggan
  getCrmContacts: (params?: { search?: string; filter?: "all" | "active" | "paused" }) => {
    const qs = new URLSearchParams();
    if (params?.search) qs.set("search", params.search);
    if (params?.filter) qs.set("filter", params.filter);
    return requestJson<{ contacts: CrmContact[] }>(`/api/crm/contacts?${qs.toString()}`);
  },
  createCrmContact: (name: string, phone: string) =>
    requestJson<{ ok: boolean; added: number; updated: number }>("/api/crm/contacts", {
      method: "POST",
      body: JSON.stringify({ name, phone }),
    }),
  importCrmContacts: (contacts: Array<{ phone: string; name?: string }>) =>
    requestJson<{ ok: boolean; added: number; updated: number }>("/api/crm/contacts/import", {
      method: "POST",
      body: JSON.stringify({ contacts }),
    }),
  syncCrmFromOrders: () =>
    requestJson<{ ok: boolean; synced: number }>("/api/crm/contacts/sync-orders", {
      method: "POST",
    }),
  updateCrmContact: (id: number, patch: { name?: string; crm_enabled?: boolean }) =>
    requestJson<{ contact: CrmContact }>(`/api/crm/contacts/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteCrmContact: (id: number) =>
    requestJson<{ ok: boolean; id: number }>(`/api/crm/contacts/${id}`, {
      method: "DELETE",
    }),
  sendCrmContactNow: (id: number) =>
    requestJson<{ ok: boolean; contact: CrmContact }>(`/api/crm/contacts/${id}/send-now`, {
      method: "POST",
    }),
  testLlmChat: (payload: { message: string; adTitle?: string }) =>
    requestJson<{ reply: string; tokensUsed: number; model: string }>("/api/llm/test", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  clearContactsAndChats: () =>
    requestJson<{ ok: boolean; leadsDeleted: number; messagesDeleted: number }>(
      "/api/data/clear-contacts-chats",
      { method: "POST" }
    ),
};
