const SERVER_URL_STORAGE_KEY = "minai_server_url";
const AUTH_TOKEN_STORAGE_KEY = "minai_auth_token";

function parseUsernamePortMap(raw: string | undefined): Record<string, number> {
  const map: Record<string, number> = {};
  if (!raw || !raw.trim()) return map;
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        const port = Number(v);
        if (k.trim() && Number.isInteger(port) && port > 0 && port <= 65535) {
          map[k.trim().toLowerCase()] = port;
        }
      }
      return map;
    } catch {
      return map;
    }
  }
  for (const entry of trimmed.split(",")) {
    const [name, portStr] = entry.split(":");
    const port = Number(portStr);
    if (name?.trim() && Number.isInteger(port) && port > 0 && port <= 65535) {
      map[name.trim().toLowerCase()] = port;
    }
  }
  return map;
}

export const DEFAULT_SERVER_HOST = normalizeServerBaseUrl(
  String((import.meta.env?.VITE_DEFAULT_SERVER_HOST as string | undefined) ?? "")
);

export const USERNAME_PORT_MAP: Record<string, number> = parseUsernamePortMap(
  import.meta.env?.VITE_USERNAME_PORT_MAP as string | undefined
);

interface CapacitorGlobal {
  Capacitor?: {
    isNativePlatform?: () => boolean;
  };
}

export function isNativeApp(): boolean {
  if (typeof window === "undefined") return false;
  return Boolean((window as unknown as CapacitorGlobal).Capacitor?.isNativePlatform?.());
}

export function normalizeServerBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `http://${trimmed}`;
}

export function resolveServerUrlForUsername(username: string): string | null {
  if (!DEFAULT_SERVER_HOST) return null;
  const cleanUser = username.trim().toLowerCase();
  const port = USERNAME_PORT_MAP[cleanUser];
  if (!port) return null;
  return `${DEFAULT_SERVER_HOST}:${port}`;
}

export function getServerBaseUrl(): string {
  if (typeof window !== "undefined") {
    const saved = window.localStorage.getItem(SERVER_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      return normalizeServerBaseUrl(saved);
    }
  }
  const envUrl = (import.meta.env?.VITE_API_BASE_URL as string | undefined) ?? "";
  return envUrl ? normalizeServerBaseUrl(envUrl) : "";
}

export function setServerBaseUrl(raw: string): string {
  const normalized = normalizeServerBaseUrl(raw);
  if (typeof window !== "undefined") {
    if (normalized) {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
    } else {
      window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
    }
  }
  return normalized;
}

export function isCrossOriginServer(): boolean {
  return isNativeApp() || Boolean(getServerBaseUrl());
}

export function getAuthToken(): string {
  if (typeof window === "undefined") return "";
  return window.localStorage.getItem(AUTH_TOKEN_STORAGE_KEY) ?? "";
}

export function setAuthToken(token: string | null | undefined): void {
  if (typeof window === "undefined") return;
  const clean = (token ?? "").trim();
  if (clean) {
    window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, clean);
  } else {
    window.localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  }
}

export function getAuthHeaders(): Record<string, string> {
  const token = getAuthToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export function resolveServerUrl(
  pathOrUrl: string,
  options?: { withTokenQuery?: boolean }
): string {
  if (!pathOrUrl) return "";
  const isSpecialScheme = /^(?:blob:|data:|capacitor:|file:)/i.test(pathOrUrl);
  if (isSpecialScheme) return pathOrUrl;

  let resolved = pathOrUrl;
  if (!/^https?:\/\//i.test(pathOrUrl)) {
    const base = getServerBaseUrl();
    if (base) {
      const cleanPath = pathOrUrl.startsWith("/") ? pathOrUrl : `/${pathOrUrl}`;
      resolved = `${base}${cleanPath}`;
    }
  }

  if (options?.withTokenQuery) {
    const token = getAuthToken();
    if (token && isCrossOriginServer()) {
      const sep = resolved.includes("?") ? "&" : "?";
      resolved = `${resolved}${sep}token=${encodeURIComponent(token)}`;
    }
  }

  return resolved;
}
