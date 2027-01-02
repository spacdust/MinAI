import {
  getAuthHeaders,
  getAuthToken,
  isCrossOriginServer,
  resolveServerUrl,
  setAuthToken,
} from "@/lib/serverConfig";
import type {
  Account,
  BroadcastPromoValidityMode,
  CrmContact,
  CrmMetrics,
  DashboardStats,
  FollowUpMetrics,
  Lead,
  LeadStatus,
  Message,
  MetricsDateRange,
  Order,
  OrderStatus,
  WaEngineInfo,
  WaEngineType,
  WaLabel,
  WaStatusSnapshot,
} from "@/types";

const ACTIVE_ACCOUNT_STORAGE_KEY = "minai_active_account_id";

export interface SettingsResponse {
  settings: Record<string, string>;
  meta?: {
    hasEnvDefaultKey: boolean;
    defaultBaseUrl: string;
    defaultModel: string;
  };
}

export type StorageMediaCategory = "image" | "video" | "audio" | "document" | "other";

export interface StorageOverview {
  disk: {
    supported: boolean;
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    usedPercent: number;
    status: "safe" | "warning" | "critical";
  };
  database: {
    dbBytes: number;
    walBytes: number;
    shmBytes: number;
    totalBytes: number;
    freelistBytes: number;
    messagesCount: number;
    leadsCount: number;
    ordersCount: number;
  };
  media: {
    totalCount: number;
    totalBytes: number;
    protectedCount: number;
    protectedBytes: number;
    chatCount: number;
    chatBytes: number;
    orphanCount: number;
    orphanBytes: number;
    byAge: {
      gt7dCount: number;
      gt7dBytes: number;
      gt30dCount: number;
      gt30dBytes: number;
      gt90dCount: number;
      gt90dBytes: number;
    };
    byType: Record<StorageMediaCategory, { count: number; bytes: number }>;
    largestFiles: Array<{
      fileName: string;
      sizeBytes: number;
      ageDays: number;
      category: StorageMediaCategory;
      protected: boolean;
      referencedInChat: boolean;
    }>;
  };
  logs: { fileCount: number; totalBytes: number };
  knowledge: { fileCount: number; totalBytes: number };
  temp: { fileCount: number; totalBytes: number };
  minaiTotalBytes: number;
  breakdown?: {
    systemBytes: number;
    allInstancesBytes: number;
    instances: Array<{
      id: string;
      name: string;
      port?: number;
      isCurrent: boolean;
      totalBytes: number;
      dataBytes: number;
      databaseBytes: number;
      mediaBytes: number;
      logsBytes: number;
    }>;
  };
  config: {
    autoCleanupEnabled: boolean;
    mediaRetentionDays: number;
    logsRetentionDays: number;
    emergencyThresholdPercent: number;
    maxIncomingMediaMb: number;
  };
}

export type ClearDataScope = "all" | "non_crm" | "non_crm_messages_only" | "history_chat";

export interface ClearDataPreview {
  ok: boolean;
  scope: ClearDataScope;
  leadsCount: number;
  messagesCount: number;
  protectedCrmCount: number;
}

export interface StorageCleanupResult {
  dryRun: boolean;
  deletedCount: number;
  freedBytes: number;
  skippedProtectedCount?: number;
  sampleFiles?: string[];
}

const settingsCache = new Map<number, SettingsResponse>();
const settingsInFlight = new Map<number, Promise<SettingsResponse>>();
const labelsCache = new Map<number, { labels: WaLabel[] }>();
const labelsInFlight = new Map<number, Promise<{ labels: WaLabel[] }>>();

let activeAccountId = (() => {
  if (typeof window === "undefined") return 1;
  const saved = Number(localStorage.getItem(ACTIVE_ACCOUNT_STORAGE_KEY) || "1");
  return Number.isInteger(saved) && saved > 0 ? saved : 1;
})();

export function getActiveAccountId(): number {
  return activeAccountId;
}

export function setActiveAccountId(accountId: number): void {
  const clean = Number.isInteger(accountId) && accountId > 0 ? accountId : 1;
  activeAccountId = clean;
  if (typeof window !== "undefined") {
    localStorage.setItem(ACTIVE_ACCOUNT_STORAGE_KEY, String(clean));
  }
}

function withAccountQuery(path: string, accountId = activeAccountId): string {
  const sep = path.includes("?") ? "&" : "?";
  return `${path}${sep}accountId=${accountId}`;
}

export function apiFetch(url: string, init?: RequestInit): Promise<Response> {
  return fetch(resolveServerUrl(url), {
    credentials: isCrossOriginServer() ? "omit" : "include",
    ...init,
    headers: {
      ...getAuthHeaders(),
      ...(init?.headers ?? {}),
    },
  });
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const method = (init?.method ?? "GET").toUpperCase();
  const maxAttempts = method === "GET" ? 3 : 1;
  let res: Response | null = null;
  let lastNetworkErr: unknown = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      res = await apiFetch(url, {
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      });
      if (
        method === "GET" &&
        (res.status === 502 || res.status === 503 || res.status === 504) &&
        attempt + 1 < maxAttempts
      ) {
        await new Promise((r) => setTimeout(r, attempt === 0 ? 300 : 800));
        continue;
      }
      break;
    } catch (err) {
      lastNetworkErr = err;
      const isAbort = err instanceof DOMException && err.name === "AbortError";
      if (isAbort || attempt + 1 >= maxAttempts) {
        throw err instanceof Error
          ? new Error(
              err.message === "Failed to fetch"
                ? "Koneksi ke server terputus sementara (Failed to fetch)"
                : err.message
            )
          : new Error("Koneksi ke server terputus sementara");
      }
      await new Promise((r) => setTimeout(r, attempt === 0 ? 300 : 800));
    }
  }

  if (!res) {
    throw lastNetworkErr instanceof Error
      ? lastNetworkErr
      : new Error("Koneksi ke server terputus sementara");
  }

  const text = await res.text();
  let data: (T & { error?: string }) | null = null;
  if (text) {
    try {
      data = JSON.parse(text) as T & { error?: string };
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith("/api/auth/") && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("minai:auth-required"));
    }
    throw new Error(data?.error ?? `Request failed (${res.status})`);
  }
  return (data ?? ({} as T));
}

function uploadZipWithProgress<T extends { error?: string }>(
  url: string,
  file: File,
  onProgress?: (pct: number, loaded: number, total: number) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.withCredentials = !isCrossOriginServer();
    xhr.open("POST", resolveServerUrl(url));
    const token = getAuthToken();
    if (token) {
      xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    }
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
        onProgress?.(pct, ev.loaded, ev.total);
      }
    };
    xhr.onload = () => {
      let data: T | null = null;
      try {
        data = xhr.responseText ? (JSON.parse(xhr.responseText) as T) : null;
      } catch {
        data = null;
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(data ?? ({} as T));
      } else {
        const fallbackMsg =
          xhr.status === 413
            ? "Ukuran file melebihi batas Nginx VPS (413). Tambahkan 'client_max_body_size 1G;' di config Nginx."
            : xhr.status === 502
              ? "Server VPS terputus/OOM saat memproses ZIP (502 Bad Gateway)."
              : xhr.status === 504
                ? "Server VPS timeout saat memproses ZIP (504 Gateway Timeout)."
                : `Gagal upload backup (${xhr.status})`;
        reject(new Error(data?.error || fallbackMsg));
      }
    };
    xhr.onerror = () => {
      reject(new Error("Koneksi terputus saat mengunggah file backup."));
    };
    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}

export const api = {
  getAuthStatus: () =>
    requestJson<{ authRequired: boolean; authenticated: boolean; username: string | null }>(
      "/api/auth/status"
    ),
  login: async (username: string, password: string) => {
    const res = await requestJson<{
      ok: boolean;
      authRequired: boolean;
      username: string | null;
      token?: string;
    }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    });
    if (res.token) {
      setAuthToken(res.token);
    } else if (isCrossOriginServer() && res.authRequired) {
      throw new Error(
        "Server belum mengirim token sesi APK. Pastikan server VPS sudah di-update & restart ke versi terbaru."
      );
    }
    return res;
  },
  logout: async () => {
    try {
      return await requestJson<{ ok: boolean }>("/api/auth/logout", {
        method: "POST",
      });
    } finally {
      setAuthToken(null);
    }
  },
  getAccounts: () => requestJson<{ accounts: Account[] }>("/api/accounts"),
  createAccount: (
    name: string,
    options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
  ) =>
    requestJson<{ account: Account }>("/api/accounts", {
      method: "POST",
      body: JSON.stringify({ name, ...options }),
    }),
  renameAccount: (id: number, name: string) =>
    requestJson<{ account: Account }>(`/api/accounts/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  copyAccountSettings: (targetAccountId: number, sourceAccountId: number) =>
    requestJson<{ ok: boolean; copiedCount: number; settings: Record<string, string> }>(
      `/api/accounts/${targetAccountId}/copy-from`,
      {
        method: "POST",
        body: JSON.stringify({ sourceAccountId }),
      }
    ),
  deleteAccount: (id: number) =>
    requestJson<{ ok: boolean; id: number }>(`/api/accounts/${id}`, {
      method: "DELETE",
    }),

  getWaStatus: () => requestJson<WaStatusSnapshot>(withAccountQuery("/api/whatsapp/status")),
  getWaEngine: () => requestJson<WaEngineInfo>(withAccountQuery("/api/whatsapp/engine")),
  switchWaEngine: (engine: WaEngineType, reconnect = true) =>
    requestJson<{ ok: boolean } & WaEngineInfo>("/api/whatsapp/engine", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, engine, reconnect }),
    }),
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
    }>(withAccountQuery("/api/whatsapp/history-sync")),
  connectWa: () =>
    requestJson<{ ok: boolean }>("/api/whatsapp/connect", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId }),
    }),
  requestPairingCode: (phone: string) =>
    requestJson<{ ok: boolean; accountId: number; code: string }>("/api/whatsapp/pairing-code", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, phone }),
    }),
  logoutWa: (clearData = false) =>
    requestJson<{ ok: boolean; cleared?: { leadsDeleted: number; messagesDeleted: number } }>(
      "/api/whatsapp/logout",
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, clearData }),
      }
    ),

  getStats: (params?: { dateRange?: MetricsDateRange; startDate?: string; endDate?: string }) => {
    const qs = new URLSearchParams();
    if (params?.dateRange) qs.set("dateRange", params.dateRange);
    if (params?.startDate) qs.set("startDate", params.startDate);
    if (params?.endDate) qs.set("endDate", params.endDate);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return requestJson<DashboardStats>(withAccountQuery(`/api/stats${suffix}`));
  },
  getLeads: (params?: {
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
    excludeGroups?: boolean;
    compact?: boolean;
    dateRange?: "today" | "7d" | "30d" | "all" | "custom";
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set("accountId", String(activeAccountId));
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.labelId) qs.set("labelId", params.labelId);
    if (params?.contactSaved) qs.set("contactSaved", params.contactSaved);
    if (params?.sortBy) qs.set("sortBy", params.sortBy);
    if (params?.pausedOnly) qs.set("pausedOnly", "true");
    if (params?.aiOnly) qs.set("aiOnly", "true");
    if (params?.followUpOnly) qs.set("followUpOnly", "true");
    if (params?.nonFbAdsOnly) qs.set("nonFbAdsOnly", "true");
    if (params?.crmOnly) qs.set("crmOnly", "true");
    if (params?.excludeCrmOnly) qs.set("excludeCrmOnly", "true");
    if (params?.unreadOnly) qs.set("unreadOnly", "true");
    if (params?.groupsOnly) qs.set("groupsOnly", "true");
    if (params?.broadcastOnly) qs.set("broadcastOnly", "true");
    if (params?.fbOnly) qs.set("fbOnly", "true");
    if (params?.excludeGroups) qs.set("excludeGroups", "true");
    if (params?.compact) qs.set("compact", "1");
    if (params?.dateRange) qs.set("dateRange", params.dateRange);
    if (params?.dateRange === "custom" && params.startDate) qs.set("startDate", params.startDate);
    if (params?.dateRange === "custom" && params.endDate) qs.set("endDate", params.endDate);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return requestJson<{
      leads: Lead[];
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/leads?${q}`);
  },
  updateLeadStatus: (leadId: number, status: LeadStatus) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  setLeadPinned: (leadId: number, pinned: boolean) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/pin`, {
      method: "POST",
      body: JSON.stringify({ pinned }),
    }),
  setLeadUnread: (leadId: number, unread: boolean) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/unread`, {
      method: "POST",
      body: JSON.stringify({ unread }),
    }),
  updateLeadName: (leadId: number, name: string) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/name`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    }),
  searchMessages: (query: string) =>
    requestJson<{
      results: Array<{
        id: number;
        lead_id: number;
        sender_type: string;
        content: string;
        created_at: string;
        custom_name: string | null;
        push_name: string | null;
        phone: string;
        avatar_url: string | null;
      }>;
    }>(withAccountQuery(`/api/messages/search?q=${encodeURIComponent(query)}`)),
  editLeadMessage: (leadId: number, msgId: number, message: string) =>
    requestJson<{ ok: boolean; message: Message }>(`/api/leads/${leadId}/messages/${msgId}`, {
      method: "PATCH",
      body: JSON.stringify({ message }),
    }),
  deleteLeadMessage: (leadId: number, msgId: number) =>
    requestJson<{ ok: boolean; message: Message }>(`/api/leads/${leadId}/messages/${msgId}`, {
      method: "DELETE",
    }),
  reactToLeadMessage: (leadId: number, msgId: number, emoji: string) =>
    requestJson<{ ok: boolean; message: Message }>(`/api/leads/${leadId}/messages/${msgId}/react`, {
      method: "POST",
      body: JSON.stringify({ emoji }),
    }),
  getWaGroups: () =>
    requestJson<{ groups: Array<{ id: string; subject: string; size: number }> }>(
      withAccountQuery("/api/whatsapp/groups")
    ),
  forwardLeadToCourierGroup: (leadId: number, text?: string, groupJids?: string[]) =>
    requestJson<{
      ok: boolean;
      groupJid: string;
      waMessageId: string | null;
      results?: Array<{ groupJid: string; waMessageId: string | null }>;
      failed?: Array<{ groupJid: string; error: string }>;
    }>(`/api/leads/${leadId}/forward-courier-group`, {
      method: "POST",
      body: JSON.stringify({
        ...(text !== undefined ? { text } : {}),
        ...(groupJids && groupJids.length > 0 ? { groupJids } : {}),
      }),
    }),
  getLeadProfile: (leadId: number) =>
    requestJson<{ lead: Lead; orders: Order[]; messageCount: number }>(
      `/api/leads/${leadId}/profile`
    ),
  createLeadOrder: (
    leadId: number,
    payload: {
      customerName?: string;
      phone?: string;
      address: string;
      itemsSummary: string;
      notes?: string;
    }
  ) =>
    requestJson<{ ok: boolean; order: Order; lead: Lead }>(`/api/leads/${leadId}/orders`, {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateLeadProfile: (
    leadId: number,
    patch: {
      custom_name?: string | null;
      phone?: string;
      address?: string | null;
      city?: string | null;
      email?: string | null;
      notes?: string | null;
      shareloc_url?: string | null;
    }
  ) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/profile`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  importLeads: (
    contacts: Array<{
      name?: string;
      phone: string;
      city?: string;
      address?: string;
      notes?: string;
    }>
  ) =>
    requestJson<{
      ok: boolean;
      importedCount: number;
      updatedCount: number;
      skippedCount: number;
    }>(withAccountQuery("/api/leads/import"), {
      method: "POST",
      body: JSON.stringify({ contacts }),
    }),
  saveLeadContact: (leadId: number) =>
    requestJson<{ ok: boolean; formattedName: string; lead: Lead }>(
      `/api/leads/${leadId}/save-contact`,
      { method: "POST" }
    ),
  unsaveLeadContact: (leadId: number) =>
    requestJson<{ ok: boolean; removedFromWa: boolean; lead: Lead }>(
      `/api/leads/${leadId}/unsave-contact`,
      { method: "POST" }
    ),
  deleteLead: (leadId: number) =>
    requestJson<{ ok: boolean; leadId: number }>(`/api/leads/${leadId}`, {
      method: "DELETE",
    }),

  invalidateLabelsCache: (accountId?: number) => {
    if (accountId !== undefined) {
      labelsCache.delete(accountId);
      labelsInFlight.delete(accountId);
    } else {
      labelsCache.clear();
      labelsInFlight.clear();
    }
  },
  getLabels: (force = false) => {
    const accId = activeAccountId;
    if (!force) {
      const cached = labelsCache.get(accId);
      if (cached) return Promise.resolve(cached);
      const pending = labelsInFlight.get(accId);
      if (pending) return pending;
    }
    const req = requestJson<{ labels: WaLabel[] }>(withAccountQuery("/api/labels"))
      .then((res) => {
        labelsCache.set(accId, res);
        return res;
      })
      .finally(() => {
        labelsInFlight.delete(accId);
      });
    labelsInFlight.set(accId, req);
    return req;
  },
  syncLabels: () =>
    requestJson<{ ok: boolean; labels: WaLabel[] }>("/api/labels/sync", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId }),
    }).then((res) => {
      labelsCache.set(activeAccountId, { labels: res.labels });
      return res;
    }),
  createLabel: (name: string, color: number) =>
    requestJson<{ label: WaLabel }>("/api/labels", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, name, color }),
    }).then((res) => {
      labelsCache.delete(activeAccountId);
      return res;
    }),
  updateLabel: (id: string, name: string, color: number) =>
    requestJson<{ label: WaLabel }>(`/api/labels/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify({ accountId: activeAccountId, name, color }),
    }).then((res) => {
      labelsCache.delete(activeAccountId);
      return res;
    }),
  deleteLabel: (id: string) =>
    requestJson<{ ok: boolean }>(withAccountQuery(`/api/labels/${encodeURIComponent(id)}`), {
      method: "DELETE",
    }).then((res) => {
      labelsCache.delete(activeAccountId);
      return res;
    }),
  toggleLeadLabel: (leadId: number, labelId: string, assign: boolean) =>
    requestJson<{ ok: boolean; labels: WaLabel[]; lead?: Lead }>(`/api/leads/${leadId}/labels`, {
      method: "POST",
      body: JSON.stringify({ labelId, assign }),
    }),
  openChatFromGroupSender: (query: string, groupJid?: string) =>
    requestJson<{ ok: boolean; lead: Lead }>(withAccountQuery("/api/leads/open-from-group"), {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, query, groupJid }),
    }),
  bulkUpdateLeadStatus: (ids: number[], status: LeadStatus) =>
    requestJson<{ ok: boolean; updated: number; leads: Lead[] }>(
      withAccountQuery("/api/leads/bulk-status"),
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, ids, status }),
      }
    ),
  bulkToggleLeadLabel: (ids: number[], labelId: string, assign: boolean) =>
    requestJson<{ ok: boolean; updated: number; failed: number; leads: Lead[] }>(
      withAccountQuery("/api/leads/bulk-labels"),
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, ids, labelId, assign }),
      }
    ),
  getLeadMessages: (leadId: number, opts?: { limit?: number; beforeId?: number }) => {
    const qs = new URLSearchParams();
    if (opts?.limit) qs.set("limit", String(opts.limit));
    if (opts?.beforeId) qs.set("beforeId", String(opts.beforeId));
    const q = qs.toString();
    return requestJson<{ lead: Lead; messages: Message[]; hasMore?: boolean; total?: number }>(
      `/api/leads/${leadId}/messages${q ? `?${q}` : ""}`,
      {
        signal: typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? AbortSignal.timeout(20_000) : undefined,
      }
    );
  },
  toggleLeadPause: (leadId: number) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/toggle-pause`, { method: "POST" }),
  toggleFollowUpPause: (leadId: number, paused?: boolean) =>
    requestJson<{ lead: Lead }>(`/api/leads/${leadId}/toggle-followup-pause`, {
      method: "POST",
      body: JSON.stringify(typeof paused === "boolean" ? { paused } : {}),
    }),
  toggleCrmPause: (leadId: number, paused?: boolean) =>
    requestJson<{ contact: CrmContact; paused: boolean; lead: Lead }>(
      `/api/leads/${leadId}/toggle-crm-pause`,
      {
        method: "POST",
        body: JSON.stringify(typeof paused === "boolean" ? { paused } : {}),
      }
    ),
  syncLeadHistory: (leadId: number, count = 25) =>
    requestJson<{ ok: boolean; requested: boolean }>(`/api/leads/${leadId}/sync-history`, {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, count }),
    }),
  syncRecentChats: (hours = 24, limit = 25) =>
    requestJson<{ ok: boolean; requestedCount: number }>("/api/leads/sync-recent-history", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, hours, limit }),
    }),
  sendAdminReply: (leadId: number, content: string, replyToMessageId?: number | null) =>
    requestJson<{ ok: boolean; message: Message; lead: Lead }>(`/api/leads/${leadId}/reply`, {
      method: "POST",
      body: JSON.stringify({
        content,
        ...(replyToMessageId ? { replyToMessageId } : {}),
      }),
    }),
  draftAdminReply: (
    leadId: number,
    payload?: { draftInstruction?: string; replyToMessageId?: number | null }
  ) =>
    requestJson<{ ok: boolean; draft: string; tokensUsed: number; costUsd?: number; mode: "reply" | "rewrite" }>(
      withAccountQuery(`/api/leads/${leadId}/draft-reply`),
      {
        method: "POST",
        body: JSON.stringify({
          ...(payload?.draftInstruction ? { draftInstruction: payload.draftInstruction } : {}),
          ...(payload?.replyToMessageId ? { replyToMessageId: payload.replyToMessageId } : {}),
        }),
      }
    ),
  sendAdminImage: async (
    leadId: number,
    file: File,
    caption: string,
    replyToMessageId?: number | null
  ) => {
    const formData = new FormData();
    formData.append("image", file);
    formData.append("caption", caption);
    if (replyToMessageId) {
      formData.append("replyToMessageId", String(replyToMessageId));
    }
    const res = await apiFetch(`/api/leads/${leadId}/send-image`, {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { ok: boolean; message: Message; lead: Lead; error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  },
  sendAdminDocument: async (
    leadId: number,
    file: File,
    caption: string,
    replyToMessageId?: number | null
  ) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("caption", caption);
    if (replyToMessageId) {
      formData.append("replyToMessageId", String(replyToMessageId));
    }
    const res = await apiFetch(`/api/leads/${leadId}/send-document`, {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { ok: boolean; message: Message; lead: Lead; error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  },
  sendLeadVideo: async (
    leadId: number,
    file: File,
    caption = "",
    replyToMessageId?: number | null
  ) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("caption", caption);
    if (replyToMessageId) {
      formData.append("replyToMessageId", String(replyToMessageId));
    }
    const res = await apiFetch(`/api/leads/${leadId}/send-video`, {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { ok: boolean; message: Message; lead: Lead; error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  },
  sendLeadAudio: async (
    leadId: number,
    file: File,
    replyToMessageId?: number | null,
    ptt = true
  ) => {
    const formData = new FormData();
    formData.append("file", file);
    formData.append("ptt", String(ptt));
    if (replyToMessageId) {
      formData.append("replyToMessageId", String(replyToMessageId));
    }
    const res = await apiFetch(`/api/leads/${leadId}/send-audio`, {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as { ok: boolean; message: Message; lead: Lead; error?: string };
    if (!res.ok) {
      throw new Error(data.error ?? `Request failed (${res.status})`);
    }
    return data;
  },
  forwardLeadMessages: (leadId: number, messageIds: number[], targetLeadIds: number[]) =>
    requestJson<{ ok: boolean; forwardedCount: number; targetCount: number }>(
      `/api/leads/${leadId}/forward-messages`,
      {
        method: "POST",
        body: JSON.stringify({ messageIds, targetLeadIds }),
      }
    ),
  sendLeadTyping: (leadId: number, isTyping: boolean) =>
    requestJson<{ ok: boolean; sent: boolean }>(`/api/leads/${leadId}/typing`, {
      method: "POST",
      body: JSON.stringify({ isTyping }),
    }),

  getOrders: (params?: {
    search?: string;
    status?: string;
    dateRange?: "today" | "7d" | "30d" | "all" | "custom";
    startDate?: string;
    endDate?: string;
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set("accountId", String(activeAccountId));
    if (params?.search) qs.set("search", params.search);
    if (params?.status) qs.set("status", params.status);
    if (params?.dateRange) qs.set("dateRange", params.dateRange);
    if (params?.dateRange === "custom" && params.startDate) qs.set("startDate", params.startDate);
    if (params?.dateRange === "custom" && params.endDate) qs.set("endDate", params.endDate);
    if (params?.page) qs.set("page", String(params.page));
    if (params?.limit) qs.set("limit", String(params.limit));
    const q = qs.toString();
    return requestJson<{
      orders: Order[];
      total: number;
      page: number;
      totalPages: number;
    }>(`/api/orders?${q}`);
  },
  updateOrderStatus: (orderId: number, status: OrderStatus) =>
    requestJson<{ order: Order }>(withAccountQuery(`/api/orders/${orderId}`), {
      method: "PATCH",
      body: JSON.stringify({ status }),
    }),
  updateOrder: (
    orderId: number,
    payload: {
      customerName?: string;
      phone?: string;
      address?: string;
      itemsSummary?: string;
      notes?: string;
      status?: OrderStatus;
    }
  ) =>
    requestJson<{ ok: boolean; order: Order }>(withAccountQuery(`/api/orders/${orderId}`), {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteOrder: (orderId: number) =>
    requestJson<{ ok: boolean; deleted: Order }>(withAccountQuery(`/api/orders/${orderId}`), {
      method: "DELETE",
    }),

  getKnowledge: () =>
    requestJson<{ files: string[]; rawFiles: Record<string, string> }>(
      withAccountQuery("/api/knowledge")
    ),
  updateKnowledge: (filename: string, content: string) =>
    requestJson<{ ok: boolean; rawFiles: Record<string, string> }>(
      withAccountQuery(`/api/knowledge/${encodeURIComponent(filename)}`),
      {
        method: "PUT",
        body: JSON.stringify({ content }),
      }
    ),
  uploadKnowledgeImage: async (file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const res = await apiFetch("/api/knowledge/upload-image", {
      method: "POST",
      body: formData,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || `Upload gagal (${res.status})`);
    }
    return res.json() as Promise<{ ok: boolean; imageUrl: string }>;
  },

  getCachedSettings: () => settingsCache.get(activeAccountId) ?? null,
  invalidateSettingsCache: (accountId?: number) => {
    if (accountId !== undefined) {
      settingsCache.delete(accountId);
      settingsInFlight.delete(accountId);
    } else {
      settingsCache.clear();
      settingsInFlight.clear();
    }
  },
  getSettings: (force = false) => {
    const accId = activeAccountId;
    if (!force) {
      const cached = settingsCache.get(accId);
      if (cached) return Promise.resolve(cached);
      const pending = settingsInFlight.get(accId);
      if (pending) return pending;
    }
    const req = requestJson<SettingsResponse>(withAccountQuery("/api/settings"))
      .then((res) => {
        settingsCache.set(accId, res);
        return res;
      })
      .finally(() => {
        settingsInFlight.delete(accId);
      });
    settingsInFlight.set(accId, req);
    return req;
  },
  updateSettings: (settings: Record<string, string>) =>
    requestJson<{ settings: Record<string, string> }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ accountId: activeAccountId, settings }),
    }).then((res) => {
      const prev = settingsCache.get(activeAccountId);
      settingsCache.set(activeAccountId, {
        settings: res.settings,
        ...(prev?.meta ? { meta: prev.meta } : {}),
      });
      return res;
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
  checkLlmBalance: (payload?: { apiKey?: string; baseUrl?: string }) =>
    requestJson<{
      supported: boolean;
      provider: string;
      isAvailable?: boolean;
      currency?: string;
      totalBalance?: string;
      grantedBalance?: string;
      toppedUpBalance?: string;
      message?: string;
    }>(withAccountQuery("/api/llm/balance"), {
      method: payload ? "POST" : "GET",
      ...(payload ? { body: JSON.stringify(payload) } : {}),
    }),
  getBackupInfo: () =>
    requestJson<{
      dbSizeBytes: number;
      knowledgeCount: number;
      mediaCount: number;
      mediaSizeBytes: number;
    }>("/api/backup/info"),
  getStorageOverview: () =>
    requestJson<StorageOverview>("/api/storage/overview"),
  cleanupStorageMedia: (payload: {
    mode: "older_than_days" | "orphans_only" | "all_chat_media" | "specific_files";
    days?: number;
    types?: Array<"image" | "video" | "audio" | "document" | "other">;
    fileNames?: string[];
    dryRun?: boolean;
  }) =>
    requestJson<StorageCleanupResult>("/api/storage/cleanup-media", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cleanupStorageLogs: (payload: { olderThanDays: number; dryRun?: boolean }) =>
    requestJson<StorageCleanupResult>("/api/storage/cleanup-logs", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  cleanupStorageTemp: (payload: { dryRun?: boolean } = {}) =>
    requestJson<StorageCleanupResult>("/api/storage/cleanup-temp", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  optimizeStorageDb: () =>
    requestJson<{ ok: boolean; beforeBytes: number; afterBytes: number; savedBytes: number }>(
      "/api/storage/optimize-db",
      { method: "POST" }
    ),
  updateStorageConfig: (payload: {
    autoCleanupEnabled?: boolean;
    mediaRetentionDays?: number;
    logsRetentionDays?: number;
    emergencyThresholdPercent?: number;
    maxIncomingMediaMb?: number;
  }) =>
    requestJson<{ ok: boolean; overview: StorageOverview }>("/api/storage/config", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),

  // CRM Pelanggan & Metrik
  getCrmMetrics: (
    dateRange: MetricsDateRange = "30d",
    startDate?: string,
    endDate?: string
  ) => {
    const qs = new URLSearchParams({ dateRange });
    if (dateRange === "custom" && startDate) qs.set("startDate", startDate);
    if (dateRange === "custom" && endDate) qs.set("endDate", endDate);
    return requestJson<CrmMetrics>(withAccountQuery(`/api/crm/metrics?${qs.toString()}`));
  },
  getFollowUpMetrics: (
    dateRange: MetricsDateRange = "30d",
    startDate?: string,
    endDate?: string
  ) => {
    const qs = new URLSearchParams({ dateRange });
    if (dateRange === "custom" && startDate) qs.set("startDate", startDate);
    if (dateRange === "custom" && endDate) qs.set("endDate", endDate);
    return requestJson<FollowUpMetrics>(withAccountQuery(`/api/followup/metrics?${qs.toString()}`));
  },
  sendFollowUpNow: (leadId: number) =>
    requestJson<{ ok: boolean; lead: Lead }>(`/api/leads/${leadId}/followup-now`, {
      method: "POST",
    }),
  resetFollowUpStep: (leadId: number) =>
    requestJson<{ ok: boolean; lead: Lead }>(`/api/leads/${leadId}/followup-reset`, {
      method: "POST",
    }),
  updateFollowUpStep: (leadId: number, followup_step: number) =>
    requestJson<{ ok: boolean; lead: Lead }>(`/api/leads/${leadId}/followup-step`, {
      method: "PATCH",
      body: JSON.stringify({ followup_step }),
    }),
  bulkUpdateFollowUpStep: (ids: number[], followup_step: number) =>
    requestJson<{ ok: boolean; updated: number }>("/api/leads/followup-bulk-step", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, ids, followup_step }),
    }),
  previewFollowUpAi: (payload: { layerIndex?: number; guideline?: string; leadId?: number }) =>
    requestJson<{ ok: boolean; text: string; tokensUsed: number; costUsd?: number; leadName: string }>(
      "/api/followup/preview-ai",
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, ...payload }),
      }
    ),
  previewCrmAi: (payload: {
    dayNumber?: number;
    guideline?: string;
    contactId?: number;
    layerNumber?: number;
  }) =>
    requestJson<{ ok: boolean; text: string; tokensUsed: number; costUsd?: number; contactName: string }>(
      "/api/crm/preview-ai",
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, ...payload }),
      }
    ),
  getCrmContacts: (params?: { search?: string; filter?: "all" | "active" | "paused" }) => {
    const qs = new URLSearchParams();
    qs.set("accountId", String(activeAccountId));
    if (params?.search) qs.set("search", params.search);
    if (params?.filter) qs.set("filter", params.filter);
    return requestJson<{ contacts: CrmContact[] }>(`/api/crm/contacts?${qs.toString()}`);
  },
  createCrmContact: (name: string, phone: string) =>
    requestJson<{ ok: boolean; added: number; updated: number }>("/api/crm/contacts", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, name, phone }),
    }),
  importCrmContacts: (contacts: Array<{ phone: string; name?: string }>) =>
    requestJson<{ ok: boolean; added: number; updated: number }>("/api/crm/contacts/import", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, contacts }),
    }),
  syncCrmFromOrders: () =>
    requestJson<{ ok: boolean; synced: number }>("/api/crm/contacts/sync-orders", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId }),
    }),
  updateCrmContact: (
    id: number,
    patch: { name?: string; crm_enabled?: boolean; crm_step?: number }
  ) =>
    requestJson<{ contact: CrmContact }>(`/api/crm/contacts/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  bulkUpdateCrmStep: (ids: number[], crm_step: number) =>
    requestJson<{ ok: boolean; updated: number }>("/api/crm/contacts/bulk-step", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, ids, crm_step }),
    }),
  bulkUpdateCrmEnabled: (ids: number[], crm_enabled: boolean) =>
    requestJson<{ ok: boolean; updated: number; crm_enabled: boolean }>("/api/crm/contacts/bulk-enabled", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, ids, crm_enabled }),
    }),
  bulkUnenrollCrmContacts: (ids: number[], removeLabel = true) =>
    requestJson<{ ok: boolean; deleted: number }>("/api/crm/contacts/bulk-unenroll", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, ids, removeLabel }),
    }),
  deleteCrmContact: (id: number, removeLabel = true) =>
    requestJson<{ ok: boolean; id: number; deleted?: number }>(
      `/api/crm/contacts/${id}?removeLabel=${removeLabel ? "true" : "false"}`,
      {
        method: "DELETE",
      }
    ),
  sendCrmContactNow: (id: number) =>
    requestJson<{ ok: boolean; contact: CrmContact }>(`/api/crm/contacts/${id}/send-now`, {
      method: "POST",
    }),
  testLlmChat: (payload: {
    message: string;
    adTitle?: string;
    history?: Array<{ role: "user" | "bot"; text: string }>;
  }) =>
    requestJson<{
      reply: string;
      bubbles?: string[];
      images?: Array<{ imageUrl: string; caption?: string }>;
      toolCalls?: string[];
      tokensUsed: number;
      costUsd?: number;
      model: string;
      truncated?: boolean;
    }>(
      withAccountQuery("/api/llm/test"),
      {
        method: "POST",
        body: JSON.stringify(payload),
      }
    ),
  previewClearContactsAndChats: (scope: ClearDataScope) =>
    requestJson<ClearDataPreview>(withAccountQuery(`/api/data/clear-preview?scope=${scope}`)),
  clearContactsAndChats: (scope: ClearDataScope = "all") =>
    requestJson<{ ok: boolean; scope?: ClearDataScope; leadsDeleted: number; messagesDeleted: number }>(
      "/api/data/clear-contacts-chats",
      {
        method: "POST",
        body: JSON.stringify({ accountId: activeAccountId, scope }),
      }
    ),
  restoreConfigBackup: (payload: {
    type?: string;
    settings?: Record<string, unknown>;
    knowledge?: Record<string, unknown>;
  }) =>
    requestJson<{
      ok: boolean;
      restoredSettingsCount: number;
      restoredKnowledgeFiles: string[];
    }>("/api/backup/restore-config", {
      method: "POST",
      body: JSON.stringify({ accountId: activeAccountId, ...payload }),
    }),
  restoreConfigZipBackup: async (
    file: File,
    onProgress?: (pct: number, loaded: number, total: number) => void
  ) => {
    const data = await uploadZipWithProgress<{
      ok?: boolean;
      restoredSettingsCount?: number;
      restoredKnowledgeFiles?: string[];
      restoredMediaCount?: number;
      error?: string;
    }>(`/api/backup/restore-config-zip?accountId=${activeAccountId}`, file, onProgress);
    return {
      ok: Boolean(data.ok),
      restoredSettingsCount: Number(data.restoredSettingsCount ?? 0),
      restoredKnowledgeFiles: data.restoredKnowledgeFiles ?? [],
      restoredMediaCount: Number(data.restoredMediaCount ?? 0),
    };
  },

  restoreFullBackupZip: async (
    file: File,
    onProgress?: (pct: number, loaded: number, total: number) => void
  ) => {
    const CHUNK_SIZE = 5 * 1024 * 1024; // 5 MB per request to bypass Nginx body-size & timeout limits
    const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const uploadId = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

    for (let idx = 0; idx < totalChunks; idx++) {
      const start = idx * CHUNK_SIZE;
      const end = Math.min(file.size, start + CHUNK_SIZE);
      const chunkBlob = file.slice(start, end);
      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.withCredentials = !isCrossOriginServer();
        xhr.open("POST", resolveServerUrl(`/api/backup/restore-full/chunk?accountId=${activeAccountId}`));
        const token = getAuthToken();
        if (token) {
          xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        }
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) {
            const overallLoaded = Math.min(file.size, start + ev.loaded);
            const pct = file.size > 0 ? Math.min(99, Math.round((overallLoaded / file.size) * 100)) : 99;
            onProgress?.(pct, overallLoaded, file.size);
          }
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve();
            return;
          }
          let errMsg = `Gagal mengunggah bagian ${idx + 1}/${totalChunks} (${xhr.status})`;
          try {
            const parsed = JSON.parse(xhr.responseText) as { error?: string };
            if (parsed.error) errMsg = parsed.error;
          } catch {
            // keep fallback
          }
          reject(new Error(errMsg));
        };
        xhr.onerror = () => reject(new Error("Koneksi terputus saat mengunggah chunk backup."));
        const fd = new FormData();
        fd.append("uploadId", uploadId);
        fd.append("chunkIndex", String(idx));
        fd.append("totalChunks", String(totalChunks));
        fd.append("file", chunkBlob, `${file.name}.part${idx}`);
        xhr.send(fd);
      });
    }

    onProgress?.(100, file.size, file.size);
    const data = await requestJson<{
      ok?: boolean;
      dbSizeBytes?: number;
      knowledgeFilesCount?: number;
      mediaFilesCount?: number;
    }>(`/api/backup/restore-full/commit?accountId=${activeAccountId}`, {
      method: "POST",
      body: JSON.stringify({ uploadId }),
    });
    return {
      ok: Boolean(data.ok),
      dbSizeBytes: Number(data.dbSizeBytes ?? 0),
      knowledgeFilesCount: Number(data.knowledgeFilesCount ?? 0),
      mediaFilesCount: Number(data.mediaFilesCount ?? 0),
    };
  },

  getSystemUpdateStatus: (refresh = false) =>
    requestJson<{
      supported: boolean;
      supervised: boolean;
      autoUpdateEnabled: boolean;
      intervalMinutes: number;
      currentCommit: string;
      remoteCommit: string;
      behindCount: number;
      commits: string[];
      recentCommits: Array<{ hash: string; date: string; message: string; notes?: string }>;
      updateLogs: Array<{ id: string; ts: string; actor: string; summary: string }>;
      dirtyWorkingTree: boolean;
      dirtyFiles?: string[];
      checkedAt: string;
      activeUpdate?: {
        id: string;
        active: boolean;
        trigger: "manual" | "auto" | "cli";
        phase: string;
        step: number;
        progress: number;
        label: string;
        detail?: string;
        fromCommit?: string;
        targetCommit?: string;
        error?: string;
        startedAt: number;
        updatedAt: number;
        finishedAt?: number;
      } | null;
      error?: string;
    }>(refresh ? "/api/system/update-status?refresh=1" : "/api/system/update-status"),
  getSystemUpdateProgress: () =>
    requestJson<{
      id?: string;
      active: boolean;
      trigger?: "manual" | "auto" | "cli";
      phase: string;
      step: number;
      progress: number;
      label: string;
      detail?: string;
      fromCommit?: string;
      targetCommit?: string;
      error?: string;
      startedAt: number;
      updatedAt: number;
      finishedAt?: number;
    }>("/api/system/update-progress"),
  applySystemUpdate: () =>
    requestJson<{
      ok: boolean;
      updated: boolean;
      updateId?: string;
      startedAt?: number;
      behindCount?: number;
      message: string;
    }>("/api/system/apply-update", { method: "POST" }),

  getActivityLogs: (opts?: {
    date?: string;
    actor?: string;
    category?: string;
    search?: string;
    limit?: number;
  }) => {
    const qs = new URLSearchParams({ accountId: String(activeAccountId) });
    if (opts?.date) qs.set("date", opts.date);
    if (opts?.actor && opts.actor !== "all") qs.set("actor", opts.actor);
    if (opts?.category && opts.category !== "all") qs.set("category", opts.category);
    if (opts?.search) qs.set("search", opts.search);
    if (opts?.limit) qs.set("limit", String(opts.limit));
    return requestJson<import("@/types").ActivityLogsResponse>(`/api/activity-logs?${qs.toString()}`);
  },

  getActivityLogsExportUrl: (
    opts?: {
      date?: string;
      actor?: string;
      category?: string;
      search?: string;
    },
    format: "csv" | "json" = "csv"
  ) => {
    const qs = new URLSearchParams({
      accountId: String(activeAccountId),
      format,
    });
    if (opts?.date) qs.set("date", opts.date);
    if (opts?.actor && opts.actor !== "all") qs.set("actor", opts.actor);
    if (opts?.category && opts.category !== "all") qs.set("category", opts.category);
    if (opts?.search) qs.set("search", opts.search);
    return resolveServerUrl(`/api/activity-logs/export?${qs.toString()}`, { withTokenQuery: true });
  },

  clearActivityLogs: () =>
    requestJson<{ ok: boolean; removedFiles: number }>(
      `/api/activity-logs?accountId=${activeAccountId}`,
      { method: "DELETE" }
    ),

  getBroadcastStatus: () =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/status")),

  uploadBroadcastImage: async (file: File) => {
    const formData = new FormData();
    formData.append("image", file);
    const res = await apiFetch(withAccountQuery("/api/broadcast/upload-image"), {
      method: "POST",
      body: formData,
    });
    const data = (await res.json()) as {
      ok: boolean;
      mediaUrl: string;
      mediaMime: string;
      mediaName: string;
      error?: string;
    };
    if (!res.ok) {
      throw new Error(data.error || "Gagal mengunggah gambar broadcast");
    }
    return data;
  },

  previewBroadcastTargets: (criteria: BroadcastFilterCriteria) =>
    requestJson<{ totalMatched: number; recipients: BroadcastTargetRecipient[] }>(
      withAccountQuery("/api/broadcast/preview-targets"),
      {
        method: "POST",
        body: JSON.stringify(criteria),
      }
    ),

  startBroadcast: (payload: {
    title: string;
    message: string;
    mediaUrl?: string | null;
    mediaMime?: string | null;
    mediaName?: string | null;
    replyMode: "ai" | "admin";
    delayMinSec: number;
    delayMaxSec: number;
    batchSize?: number;
    batchPauseSec?: number;
    scheduledAt?: string | null;
    promoCatalogId?: string | null;
    promoValidityMode?: BroadcastPromoValidityMode | null;
    promoExpiresAt?: string | null;
    promoDurationHours?: number | null;
    promoAiGuideline?: string | null;
    targetType: "manual" | "all" | "status" | "label" | "filter";
    targetStatus?: LeadStatus;
    targetLabelId?: string;
    filterCriteria?: BroadcastFilterCriteria;
    recipients?: Array<{ name?: string; phone: string }>;
  }) =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/start"), {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  startBroadcastNow: (scheduleId?: string) =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/start-now"), {
      method: "POST",
      body: JSON.stringify(scheduleId ? { scheduleId } : {}),
    }),

  cancelScheduledBroadcast: (scheduleId: string) =>
    requestJson<BroadcastStatusSnapshot>(
      withAccountQuery(`/api/broadcast/scheduled/${encodeURIComponent(scheduleId)}`),
      { method: "DELETE" }
    ),

  rescheduleBroadcast: (scheduleId: string, scheduledAt: string) =>
    requestJson<BroadcastStatusSnapshot>(
      withAccountQuery(`/api/broadcast/scheduled/${encodeURIComponent(scheduleId)}`),
      {
        method: "PATCH",
        body: JSON.stringify({ scheduledAt }),
      }
    ),

  pauseBroadcast: () =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/pause"), {
      method: "POST",
    }),

  resumeBroadcast: () =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/resume"), {
      method: "POST",
    }),

  stopBroadcast: () =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/stop"), {
      method: "POST",
    }),

  clearBroadcast: () =>
    requestJson<BroadcastStatusSnapshot>(withAccountQuery("/api/broadcast/clear"), {
      method: "POST",
    }),

  getQueueStatus: () =>
    requestJson<GlobalQueueSnapshot>(withAccountQuery("/api/queue/status")),

  skipQueueWavePause: () =>
    requestJson<GlobalQueueSnapshot & { ok: boolean }>(
      withAccountQuery("/api/queue/skip-wave-pause"),
      { method: "POST" }
    ),
};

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
  labels: import("@/types").WaLabel[];
  crmStep: number | null;
  crmEnabled: boolean | null;
  followUpStep: number;
  orderCount: number;
  adSource: string | null;
  adTitle: string | null;
  lastMessageAt: string;
}

export interface BroadcastQueueItem {
  id: string;
  name: string;
  phone: string;
  jid: string;
  leadId?: number;
  status: "pending" | "sending" | "sent" | "failed" | "skipped";
  error?: string;
  sentAt?: string;
}

export interface BroadcastLogEntry {
  id: string;
  time: string;
  type: "info" | "success" | "warn" | "error";
  text: string;
}

export interface BroadcastHistoryItem {
  id: string;
  title: string;
  messagePreview: string;
  replyMode: "ai" | "admin";
  status: "completed" | "stopped" | "cancelled";
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  scheduledAt?: string | null;
  startedAt: string;
  finishedAt: string;
  promoCatalogName?: string | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
}

export interface ScheduledBroadcastItem {
  id: string;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  replyMode: "ai" | "admin";
  delayMinSec: number;
  delayMaxSec: number;
  batchSize: number;
  batchPauseSec: number;
  scheduledAt: string;
  createdAt: string;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  total: number;
  estimatedDurationMinSec: number;
  estimatedDurationMaxSec: number;
  estimatedFinishMinAt: string | null;
  estimatedFinishMaxAt: string | null;
  waitingForActive: boolean;
  queue: BroadcastQueueItem[];
}

export interface BroadcastStatusSnapshot {
  jobId: string | null;
  accountId: number;
  title: string;
  messageTemplate: string;
  mediaUrl?: string | null;
  replyMode: "ai" | "admin";
  delayMinSec: number;
  delayMaxSec: number;
  batchSize?: number;
  batchPauseSec?: number;
  promoCatalogId?: string | null;
  promoCatalogName?: string | null;
  promoValidityMode?: BroadcastPromoValidityMode | null;
  promoExpiresAt?: string | null;
  promoDurationHours?: number | null;
  promoAiGuideline?: string | null;
  status: "idle" | "scheduled" | "running" | "paused" | "completed" | "stopped";
  scheduledAt?: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  estimatedDurationMinSec?: number;
  estimatedDurationMaxSec?: number;
  estimatedFinishMinAt?: string | null;
  estimatedFinishMaxAt?: string | null;
  total: number;
  sent: number;
  failed: number;
  skipped: number;
  queue: BroadcastQueueItem[];
  logs: BroadcastLogEntry[];
  scheduledJobs?: ScheduledBroadcastItem[];
  history: BroadcastHistoryItem[];
}

export type QueuePriority = "high" | "normal" | "crm";

export interface GlobalQueueItem {
  priority: QueuePriority;
  label: string;
  phone?: string;
  detail?: string;
}

export interface GlobalQueueSnapshot {
  accountId: number;
  nowMs: number;
  waStatus: string;
  isDraining: boolean;
  waitingReason: "idle" | "cooldown" | "wave_pause" | "executing";
  waitingRemainingMs: number;
  counts: {
    aiReply: number;
    followUp: number;
    crm: number;
    totalPending: number;
  };
  wave: {
    cooldownEnabled: boolean;
    enabled: boolean;
    sentInBatch: number;
    batchSize: number;
    pauseMinutes: number;
    pauseRemainingMs: number;
  };
  switches: {
    botEnabled: boolean;
    crmAiEnabled: boolean;
    followUpEnabled: boolean;
    crmEnabled: boolean;
  };
  backlog?: {
    followUp: {
      dueTotal: number;
      inWindow: boolean;
      hoursEnabled: boolean;
      startTime: string;
      endTime: string;
    };
    crm: {
      dueTotal: number;
      inWindow: boolean;
      skipSundayActive: boolean;
      hoursEnabled: boolean;
      startTime: string;
      endTime: string;
    };
  };
  estimate?: {
    sendQueue: {
      totalItems: number;
      durationMinSec: number;
      durationMaxSec: number;
      finishMinAt: string | null;
      finishMaxAt: string | null;
    };
    broadcast: {
      pendingItems: number;
      durationMinSec: number;
      durationMaxSec: number;
      finishMinAt: string | null;
      finishMaxAt: string | null;
    };
    overall: {
      totalItems: number;
      durationMinSec: number;
      durationMaxSec: number;
      finishMinAt: string | null;
      finishMaxAt: string | null;
    };
    config: {
      cooldownEnabled: boolean;
      baseCooldownSec: number;
      followUpCooldownSec: number;
      crmCooldownSec: number;
      waveEnabled: boolean;
      batchSize: number;
      pauseMinutes: number;
    };
  };
  active: (GlobalQueueItem & { elapsedMs: number }) | null;
  upcoming: GlobalQueueItem[];
  broadcast?: {
    status: "idle" | "scheduled" | "running" | "paused" | "completed" | "stopped";
    title: string;
    sent: number;
    failed: number;
    skipped: number;
    total: number;
    pending?: number;
    scheduledCount: number;
    scheduledAt?: string | null;
    delayMinSec?: number;
    delayMaxSec?: number;
    batchSize?: number;
    batchPauseSec?: number;
    estimatedFinishMinAt?: string | null;
    estimatedFinishMaxAt?: string | null;
  };
}
