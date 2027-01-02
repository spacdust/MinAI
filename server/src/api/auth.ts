import crypto from "node:crypto";
import type { NextFunction, Request, Response, Router } from "express";
import { env } from "../config/env.js";

const LEGACY_SESSION_COOKIE_NAME = "minai_session";
const SESSION_TTL_SEC = 30 * 24 * 60 * 60; // 30 days

export function getSessionCookieName(): string {
  const userSlug =
    env.authUser
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "")
      .slice(0, 24) || "admin";
  const port = Number.isFinite(env.port) && env.port > 0 ? Math.floor(env.port) : 3001;
  // Scope cookie name by user & port so multiple ports on the same IP never overwrite each other in browser cookie jars
  return `minai_session_${userSlug}_${port}`;
}

export function isAuthEnabled(): boolean {
  return Boolean(env.authUser && env.authPass);
}

function getSigningKey(): Buffer {
  const seed = env.authSecret || `${env.authUser}:${env.authPass}:minai-session-key`;
  return crypto.createHash("sha256").update(seed).digest();
}

function safeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createSessionToken(username: string): string {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const payload = Buffer.from(`${username}\n${exp}`, "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", getSigningKey()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string | undefined): { valid: boolean; username: string | null } {
  if (!isAuthEnabled()) {
    return { valid: true, username: null };
  }
  if (!token) return { valid: false, username: null };

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return { valid: false, username: null };
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  const expectedSig = crypto.createHmac("sha256", getSigningKey()).update(payload).digest("base64url");
  if (!safeEqualStr(sig, expectedSig)) {
    return { valid: false, username: null };
  }

  try {
    const decoded = Buffer.from(payload, "base64url").toString("utf8");
    const [username, expStr] = decoded.split("\n");
    const exp = Number(expStr);
    if (!username || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
      return { valid: false, username: null };
    }
    if (!safeEqualStr(username, env.authUser)) {
      return { valid: false, username: null };
    }
    return { valid: true, username };
  } catch {
    return { valid: false, username: null };
  }
}

export function extractBearerToken(authHeader: string | undefined): string {
  if (!authHeader) return "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match ? match[1].trim() : "";
}

export function verifySessionCookie(cookieHeader: string | undefined): { valid: boolean; username: string | null } {
  if (!isAuthEnabled()) {
    return { valid: true, username: null };
  }
  if (!cookieHeader) {
    return { valid: false, username: null };
  }
  const parts = cookieHeader.split(";");
  const cookieName = getSessionCookieName();
  let token = "";
  for (const part of parts) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === cookieName || (!token && key === LEGACY_SESSION_COOKIE_NAME)) {
      token = decodeURIComponent(part.slice(idx + 1).trim());
      if (key === cookieName) break;
    }
  }
  return verifySessionToken(token);
}

export function verifyRequestAuth(req: Request): { valid: boolean; username: string | null } {
  if (!isAuthEnabled()) {
    return { valid: true, username: null };
  }
  const bearer = extractBearerToken(req.headers.authorization);
  if (bearer) {
    const check = verifySessionToken(bearer);
    if (check.valid) return check;
  }
  const cookieCheck = verifySessionCookie(req.headers.cookie);
  if (cookieCheck.valid) return cookieCheck;
  if (req.method === "GET" && typeof req.query?.token === "string" && req.query.token) {
    return verifySessionToken(req.query.token);
  }
  return { valid: false, username: null };
}

export function registerAuthRoutes(apiRouter: Router): void {
  apiRouter.get("/auth/status", (req, res) => {
    const authRequired = isAuthEnabled();
    if (!authRequired) {
      res.json({ authRequired: false, authenticated: true, username: null });
      return;
    }
    const check = verifyRequestAuth(req);
    res.json({
      authRequired: true,
      authenticated: check.valid,
      username: check.valid ? check.username : null,
    });
  });

  apiRouter.post("/auth/login", (req, res) => {
    if (!isAuthEnabled()) {
      res.json({ ok: true, authRequired: false, username: null });
      return;
    }
    const body = (req.body ?? {}) as { username?: unknown; password?: unknown };
    const username = String(body.username ?? "").trim();
    const password = String(body.password ?? "");

    if (!safeEqualStr(username, env.authUser) || !safeEqualStr(password, env.authPass)) {
      res.status(401).json({ error: "Username atau password salah" });
      return;
    }

    const token = createSessionToken(username);
    const cookieName = getSessionCookieName();
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}`
    );
    res.json({ ok: true, authRequired: true, username, token });
  });

  apiRouter.post("/auth/logout", (_req, res) => {
    const cookieName = getSessionCookieName();
    res.setHeader(
      "Set-Cookie",
      `${cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
    );
    res.json({ ok: true });
  });
}

const PUBLIC_API_PATHS = new Set([
  "/health",
  "/auth/status",
  "/auth/login",
  "/auth/logout",
  "/system/update-progress",
]);

export function requireAuthMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (!isAuthEnabled() || PUBLIC_API_PATHS.has(req.path)) {
    next();
    return;
  }
  const check = verifyRequestAuth(req);
  if (!check.valid) {
    res.status(401).json({ error: "Silakan login terlebih dahulu", code: "AUTH_REQUIRED" });
    return;
  }
  next();
}
