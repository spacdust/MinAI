import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import type { Server as SocketIOServer } from "socket.io";
import {
  evaluateLeadPolicy,
  evaluatePostTurnAiDelivery,
  type OutboundGuardContext,
} from "../automation/policyGate.js";
import { env } from "../config/env.js";
import {
  crmRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type Lead,
  type Message,
} from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";
import { logActivity } from "../utils/activityLogger.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { logger } from "../utils/logger.js";
import { applyAutoLabelRules } from "../whatsapp/autoLabeler.js";
import { sendWhatsAppImage, sendWhatsAppText } from "../whatsapp/client.js";
import type { DebouncedPayload } from "../whatsapp/debouncer.js";
import {
  buildDeepSeekMessages,
  buildDynamicLeadContext,
  buildStaticSystemPrompt,
  extractCatalogProductImages,
  formatMessageContentWithQuote,
  isCatalogOrPriceInquiry,
  isRealProductPhotoInquiry,
  resolveCrmCatalogPromptOptions,
  resolveLeadCatalogPromptOptions,
  type CatalogProductImageEntry,
} from "./promptBuilder.js";
import { retrieveStyleBankContext } from "./styleBankRetriever.js";
import {
  buildFirstChatTemplatePlan,
  isEligibleForFirstChatTemplate,
} from "./firstChatTemplate.js";
import { calculateUsageCostUsd, formatUsdCost } from "./pricing.js";
import { DEEPSEEK_TOOLS, executeToolCall, loadPendingProductImage, type PendingProductImage } from "./tools.js";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

import { formatForWhatsApp, hasCorruptedLlmOutput } from "./outputSanitizer.js";
export { formatForWhatsApp, hasCorruptedLlmOutput };

export function splitReplyIntoNaturalBubbles(
  text: string,
  maxBubbleChars = 240
): string[] {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (!clean) return [];

  // Keep any Order Form block (CS : ... through Nama Pemesan / Alamat / Share Lokasi) intact inside ONE bubble
  const formMatch = clean.match(
    /(?:^|\n)(?=(?:\*?CS\s*:|Nama\s*Pemesan\s*:))/im
  );
  if (formMatch && formMatch.index !== undefined) {
    const splitAt = formMatch.index;
    const before = clean.slice(0, splitAt).trim();
    const formBlock = clean.slice(splitAt).trim();
    if (before.length >= 25 && formBlock.length >= 25) {
      return [before, formBlock];
    }
    return [clean];
  }

  // Pola 2 Bubble (Answer + Contextual Question): if the reply has 2+ paragraphs and the
  // final paragraph is a short standalone question (not a bullet list), split it cleanly
  // even when total length is under maxBubbleChars.
  const paragraphs = clean
    .split(/\n\s*\n+/)
    .map((p) => p.trim())
    .filter(Boolean);
  if (paragraphs.length >= 2) {
    const lastPara = paragraphs[paragraphs.length - 1];
    const beforeLast = paragraphs.slice(0, -1).join("\n\n");
    const isShortContextualQuestion =
      lastPara.includes("?") &&
      lastPara.length >= 12 &&
      lastPara.length <= 160 &&
      !/^[•\-*]\s/m.test(lastPara);
    if (isShortContextualQuestion && beforeLast.length >= 15) {
      return [beforeLast, lastPara];
    }
  }

  if (clean.length <= maxBubbleChars) return [clean];

  // Prefer splitting cleanly on a paragraph boundary (\n\n) closest to the midpoint
  if (paragraphs.length >= 2) {
    const mid = clean.length / 2;
    let bestIdx = -1;
    let bestScore = Infinity;
    for (let i = 1; i < paragraphs.length; i++) {
      const left = paragraphs.slice(0, i).join("\n\n");
      const right = paragraphs.slice(i).join("\n\n");
      if (left.length < 35 || right.length < 35) continue;
      const score = Math.abs(left.length - mid) + Math.abs(right.length - mid);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    if (bestIdx > 0) {
      return [
        paragraphs.slice(0, bestIdx).join("\n\n"),
        paragraphs.slice(bestIdx).join("\n\n"),
      ];
    }
  }

  // Fallback for a single long paragraph: split only at a clean sentence boundary
  const sentenceRe = /(?<=[.!?])\s+(?=[^\s])/g;
  const splitCandidates: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = sentenceRe.exec(clean)) !== null) {
    splitCandidates.push(m.index);
  }
  if (splitCandidates.length > 0) {
    const mid = clean.length / 2;
    let bestPos = -1;
    let bestDist = Infinity;
    for (const pos of splitCandidates) {
      const left = clean.slice(0, pos).trim();
      const right = clean.slice(pos).trim();
      if (left.length < 40 || right.length < 40) continue;
      // Avoid splitting inside an unclosed *bold* span
      if ((left.match(/\*/g)?.length ?? 0) % 2 !== 0) continue;
      const dist = Math.abs(left.length - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestPos = pos;
      }
    }
    if (bestPos > 0) {
      return [clean.slice(0, bestPos).trim(), clean.slice(bestPos).trim()];
    }
  }

  return [clean];
}

function canSendSecondaryAiBubble(accountId: number, leadId: number): boolean {
  const latestLead = leadRepo.findById(leadId);
  if (!latestLead) return false;
  const policy = evaluateLeadPolicy(accountId, latestLead);
  if (!policy.canAutoReplyAi) return false;
  const latestMsg = messageRepo.getRecentForContext(leadId, 1)[0];
  if (latestMsg && latestMsg.sender_type === "customer") {
    return false;
  }
  return true;
}

export interface ResolvedLlmConfig {
  apiKey: string;
  baseURL: string;
  model: string;
}

export function resolveLlmConfig(
  override?: {
    apiKey?: string;
    baseUrl?: string;
    accountId?: number;
  },
  accountId = 1
): ResolvedLlmConfig {
  const targetAccountId = override?.accountId ?? accountId;
  const settings = settingsRepo.getAll(targetAccountId);
  const manualKey = (override?.apiKey ?? settings.llm_api_key ?? "").trim();
  const envKey = env.deepseekApiKey.includes("your-deepseek-api-key")
    ? ""
    : env.deepseekApiKey.trim();

  const apiKey = manualKey || envKey;
  const baseURL =
    (override?.baseUrl ?? settings.llm_base_url ?? "").trim() ||
    DEFAULT_DEEPSEEK_BASE_URL;
  const model = (settings.llm_model ?? "").trim() || env.deepseekModel;

  return { apiKey, baseURL, model };
}

const LLM_CLIENT_CACHE_MAX = 20;
const llmClientCache = new Map<string, OpenAI>();

/** Reuse pooled OpenAI clients per (baseURL, apiKey) to preserve HTTP/TLS keep-alive without altering prompts or context. */
export function createLlmClient(apiKey: string, baseURL: string): OpenAI {
  const normalizedBase = baseURL.trim();
  const normalizedKey = apiKey.trim();
  const cacheKey = `${normalizedBase}\0${normalizedKey}`;
  const existing = llmClientCache.get(cacheKey);
  if (existing) {
    llmClientCache.delete(cacheKey);
    llmClientCache.set(cacheKey, existing);
    return existing;
  }
  const client = new OpenAI({
    apiKey: normalizedKey,
    baseURL: normalizedBase,
    timeout: 45_000,
  });
  llmClientCache.set(cacheKey, client);
  if (llmClientCache.size > LLM_CLIENT_CACHE_MAX) {
    const oldestKey = llmClientCache.keys().next().value;
    if (oldestKey !== undefined) {
      llmClientCache.delete(oldestKey);
    }
  }
  return client;
}

// Global LLM Concurrency Limiter + Priority Queue + Auto-Retry 429
const MAX_CONCURRENT_LLM = 4;
const MIN_LLM_START_SPACING_MS = 150;
const MAX_LLM_RETRIES = 3;

type LlmPriority = "high" | "normal";

interface LlmQueueEntry<T> {
  priority: LlmPriority;
  task: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

const highLlmQueue: Array<LlmQueueEntry<unknown>> = [];
const normalLlmQueue: Array<LlmQueueEntry<unknown>> = [];
let activeLlmRequests = 0;
let lastLlmStartMs = 0;
let isDrainingLlm = false;

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableLlmError(err: unknown): boolean {
  const obj = err as { status?: number; code?: string; message?: string } | undefined;
  const status = Number(obj?.status ?? 0);
  if (status === 429 || status === 502 || status === 503 || status === 529) {
    return true;
  }
  const msg = String(obj?.message ?? "").toLowerCase();
  return (
    msg.includes("429") ||
    msg.includes("rate limit") ||
    msg.includes("too many requests") ||
    msg.includes("overloaded")
  );
}

async function pumpLlmQueue(): Promise<void> {
  if (isDrainingLlm) return;
  isDrainingLlm = true;
  try {
    while (
      activeLlmRequests < MAX_CONCURRENT_LLM &&
      (highLlmQueue.length > 0 || normalLlmQueue.length > 0)
    ) {
      const next = highLlmQueue.shift() ?? normalLlmQueue.shift();
      if (!next) break;

      const waitMs = Math.max(0, lastLlmStartMs + MIN_LLM_START_SPACING_MS - Date.now());
      if (waitMs > 0) {
        await sleepMs(waitMs);
      }

      lastLlmStartMs = Date.now();
      activeLlmRequests += 1;

      void next
        .task()
        .then((res) => next.resolve(res))
        .catch((err) => next.reject(err))
        .finally(() => {
          activeLlmRequests -= 1;
          void pumpLlmQueue();
        });
    }
  } finally {
    isDrainingLlm = false;
  }
}

function enqueueLlmCall<T>(task: () => Promise<T>, priority: LlmPriority): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const entry: LlmQueueEntry<unknown> = {
      priority,
      task: task as () => Promise<unknown>,
      resolve: resolve as (v: unknown) => void,
      reject,
    };
    if (priority === "high") {
      highLlmQueue.push(entry);
    } else {
      normalLlmQueue.push(entry);
    }
    void pumpLlmQueue();
  });
}

async function createCompletionWithGuard(
  client: OpenAI,
  params: ChatCompletionCreateParamsNonStreaming,
  priority: LlmPriority = "high"
): Promise<ChatCompletion> {
  return enqueueLlmCall(async () => {
    let attempt = 0;
    while (true) {
      try {
        return await client.chat.completions.create(params);
      } catch (err) {
        attempt += 1;
        if (attempt > MAX_LLM_RETRIES || !isRetryableLlmError(err)) {
          throw err;
        }
        const backoffMs = 1500 * Math.pow(2, attempt - 1) + Math.floor(Math.random() * 400);
        logger.warn(
          { attempt, backoffMs, err: err instanceof Error ? err.message : String(err) },
          "LLM rate limit / transient error — retrying automatically"
        );
        await sleepMs(backoffMs);
      }
    }
  }, priority);
}

export async function scanAvailableModels(override?: {
  apiKey?: string;
  baseUrl?: string;
  useDefaultKey?: boolean;
  accountId?: number;
}): Promise<string[]> {
  const { apiKey, baseURL } = resolveLlmConfig(override);
  if (!apiKey) {
    throw new Error("API Key belum diisi (baik di Pengaturan maupun .env)");
  }

  const client = createLlmClient(apiKey, baseURL);
  const page = await client.models.list();
  const models = page.data.map((m) => m.id).filter(Boolean);
  return Array.from(new Set(models)).sort();
}

export interface LlmBalanceResult {
  supported: boolean;
  provider: string;
  isAvailable?: boolean;
  currency?: string;
  totalBalance?: string;
  grantedBalance?: string;
  toppedUpBalance?: string;
  message?: string;
}

export async function fetchLlmBalance(override?: {
  apiKey?: string;
  baseUrl?: string;
  accountId?: number;
}): Promise<LlmBalanceResult> {
  const { apiKey, baseURL } = resolveLlmConfig(override);
  if (!apiKey) {
    throw new Error("API Key belum diisi (baik di Pengaturan maupun .env)");
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseURL);
  } catch {
    return {
      supported: false,
      provider: "Custom",
      message: "Format Base URL tidak valid.",
    };
  }

  const host = parsedUrl.hostname.toLowerCase();
  const headers = {
    Authorization: `Bearer ${apiKey}`,
    Accept: "application/json",
  };

  if (host.includes("deepseek.com")) {
    const res = await fetch(`${parsedUrl.origin}/user/balance`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`DeepSeek balance API error (${res.status})`);
    }
    const data = (await res.json()) as {
      is_available?: boolean;
      balance_infos?: Array<{
        currency?: string;
        total_balance?: string;
        granted_balance?: string;
        topped_up_balance?: string;
      }>;
    };
    const info =
      data.balance_infos?.find((b) => b.currency === "USD") ?? data.balance_infos?.[0];
    return {
      supported: true,
      provider: "DeepSeek",
      isAvailable: Boolean(data.is_available),
      currency: info?.currency ?? "USD",
      totalBalance: info?.total_balance ?? "0.00",
      grantedBalance: info?.granted_balance ?? "0.00",
      toppedUpBalance: info?.topped_up_balance ?? "0.00",
    };
  }

  if (host.includes("deepinfra.com")) {
    const meRes = await fetch("https://api.deepinfra.com/v1/me?checklist=true", {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (meRes.status === 401 || meRes.status === 403) {
      throw new Error(`API Key DeepInfra tidak valid (${meRes.status})`);
    }
    const tryExtractBalance = (obj: Record<string, unknown> | null | undefined): number | null => {
      if (!obj || typeof obj !== "object") return null;
      if (obj.stripe_balance !== undefined && Number.isFinite(Number(obj.stripe_balance))) {
        // Stripe customer balance uses negative values for prepaid credit (-7.44 => +7.44 USD credit)
        const recentUsage = Number.isFinite(Number(obj.recent)) ? Number(obj.recent) : 0;
        return -Number(obj.stripe_balance) - recentUsage;
      }
      for (const key of ["balance", "credit_balance", "remaining_balance", "credits"]) {
        const val = Number(obj[key]);
        if (Number.isFinite(val)) return val;
      }
      return null;
    };

    let foundBal: number | null = null;
    if (meRes.ok) {
      const meData = (await meRes.json()) as Record<string, unknown>;
      foundBal =
        tryExtractBalance(meData) ??
        tryExtractBalance(meData.checklist as Record<string, unknown> | undefined);
    }
    if (foundBal === null) {
      const chkRes = await fetch("https://api.deepinfra.com/payment/checklist", {
        headers,
        signal: AbortSignal.timeout(10_000),
      }).catch(() => null);
      if (chkRes?.ok) {
        const chkData = (await chkRes.json()) as Record<string, unknown>;
        foundBal = tryExtractBalance(chkData);
      }
    }

    if (foundBal !== null) {
      return {
        supported: true,
        provider: "DeepInfra",
        isAvailable: foundBal > 0,
        currency: "USD",
        totalBalance: foundBal.toFixed(2),
      };
    }

    return {
      supported: false,
      provider: "DeepInfra",
      isAvailable: meRes.ok,
      message: meRes.ok
        ? "API Key DeepInfra aktif, namun token ini tidak mengekspos saldo billing (cek di dashboard DeepInfra)."
        : `Gagal memeriksa akun DeepInfra (${meRes.status}).`,
    };
  }

  if (host.includes("openrouter.ai")) {
    const res = await fetch("https://openrouter.ai/api/v1/credits", {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`OpenRouter credits API error (${res.status})`);
    }
    const payload = (await res.json()) as {
      data?: { total_credits?: number; total_usage?: number };
    };
    const totalCredits = Number(payload.data?.total_credits ?? 0);
    const totalUsage = Number(payload.data?.total_usage ?? 0);
    const remaining = Math.max(0, totalCredits - totalUsage);
    return {
      supported: true,
      provider: "OpenRouter",
      isAvailable: remaining > 0,
      currency: "USD",
      totalBalance: remaining.toFixed(4),
    };
  }

  return {
    supported: false,
    provider: host,
    message: "Cek saldo otomatis belum didukung untuk endpoint ini.",
  };
}

async function completeTextWithGuard(
  client: OpenAI,
  params: ChatCompletionCreateParamsNonStreaming,
  priority: "high" | "normal",
  costMeta?: { baseURL?: string; accountId?: number }
): Promise<{
  text: string;
  tokensUsed: number;
  cacheHitTokens: number;
  costUsd: number;
  truncated: boolean;
}> {
  const baseURL = costMeta?.baseURL ?? "";
  const accountId = costMeta?.accountId ?? 1;
  const response = await createCompletionWithGuard(client, params, priority);
  const firstUsage = calculateUsageCostUsd(response.usage, params.model, baseURL, accountId);
  let totalTokens = firstUsage.totalTokens;
  let cacheHitTokens = firstUsage.cacheHitTokens;
  let totalCostUsd = firstUsage.costUsd;
  const choice = response.choices[0];
  let content = choice?.message?.content ?? "";
  let truncated = choice?.finish_reason === "length";

  if (hasCorruptedLlmOutput(content)) {
    logger.warn(
      { model: params.model },
      "LLM returned corrupted special token or code block, retrying once"
    );
    const retryClean = await createCompletionWithGuard(client, params, priority);
    const retryUsage = calculateUsageCostUsd(retryClean.usage, params.model, baseURL, accountId);
    totalTokens += retryUsage.totalTokens;
    cacheHitTokens += retryUsage.cacheHitTokens;
    totalCostUsd += retryUsage.costUsd;
    const retryChoice = retryClean.choices[0];
    const retryContent = retryChoice?.message?.content ?? "";
    if (hasCorruptedLlmOutput(retryContent)) {
      logger.error(
        { model: params.model },
        "LLM retry still returned corrupted output — aborting reply to protect customer chat"
      );
      return { text: "", tokensUsed: totalTokens, cacheHitTokens, costUsd: totalCostUsd, truncated: false };
    }
    content = retryContent;
    truncated = retryChoice?.finish_reason === "length";
  }

  if (truncated) {
    const baseMax = params.max_tokens ?? 1000;
    if (!content.trim()) {
      logger.warn(
        { model: params.model, maxTokens: baseMax },
        "LLM hit max_tokens with empty content (thinking budget), retrying with larger limit"
      );
      const retryRes = await createCompletionWithGuard(
        client,
        {
          ...params,
          max_tokens: Math.min(8000, Math.max(baseMax * 2, 1800)),
        },
        priority
      );
      const retryResUsage = calculateUsageCostUsd(retryRes.usage, params.model, baseURL, accountId);
      totalTokens += retryResUsage.totalTokens;
      cacheHitTokens += retryResUsage.cacheHitTokens;
      totalCostUsd += retryResUsage.costUsd;
      const retryChoice = retryRes.choices[0];
      content = retryChoice?.message?.content ?? "";
      truncated = retryChoice?.finish_reason === "length";
    } else {
      logger.warn(
        { model: params.model, maxTokens: baseMax },
        "LLM reply truncated at max_tokens, requesting continuation"
      );
      const contRes = await createCompletionWithGuard(
        client,
        {
          model: params.model,
          temperature: params.temperature,
          max_tokens: Math.min(4000, Math.max(800, baseMax)),
          messages: [
            ...params.messages,
            { role: "assistant", content },
            {
              role: "user",
              content:
                "Lanjutkan bagian kalimat yang terpotong sebelumnya hingga tuntas secara singkat tanpa mengulang.",
            },
          ],
        },
        priority
      );
      const contUsage = calculateUsageCostUsd(contRes.usage, params.model, baseURL, accountId);
      totalTokens += contUsage.totalTokens;
      cacheHitTokens += contUsage.cacheHitTokens;
      totalCostUsd += contUsage.costUsd;
      const contChoice = contRes.choices[0];
      const contText = contChoice?.message?.content?.trim() ?? "";
      if (contText) {
        content = `${content.trimEnd()} ${contText}`;
      }
      truncated = contChoice?.finish_reason === "length";
    }

    if (hasCorruptedLlmOutput(content)) {
      logger.error(
        { model: params.model },
        "LLM continuation returned corrupted output — aborting reply to protect customer chat"
      );
      return { text: "", tokensUsed: totalTokens, cacheHitTokens, costUsd: totalCostUsd, truncated: false };
    }
  }

  return {
    text: formatForWhatsApp(content),
    tokensUsed: totalTokens,
    cacheHitTokens,
    costUsd: totalCostUsd,
    truncated,
  };
}

export function shouldSkipDuplicateProductImage(
  imageUrl: string,
  recentMessages: Message[],
  userText: string
): boolean {
  const cleanUrl = imageUrl.trim();
  if (!cleanUrl) return false;
  const explicitlyAsksResend =
    /\b(?:kirim\s*ulang|kirim\s*lagi|ulang(?:in)?\s*(?:foto|gambar|katalog)|liat\s*lagi|lihat\s*lagi|mana\s*(?:foto|gambar|katalog))\b/i.test(
      userText
    );
  if (explicitlyAsksResend) return false;
  return recentMessages
    .slice(-8)
    .some((m) => m.sender_type === "bot" && (m.media_url ?? "").trim() === cleanUrl);
}

export function selectFallbackCatalogImages(params: {
  productsMarkdown: string;
  userText: string;
  adTitle?: string | null;
  finalReply: string;
  alreadyQueuedCount: number;
  pausedOrEscalated: boolean;
  recentMessages?: Message[];
}): CatalogProductImageEntry[] {
  if (params.alreadyQueuedCount > 0 || params.pausedOrEscalated || !params.finalReply.trim()) {
    return [];
  }
  if (/(?:^|\n)(?:\*?CS\s*:|Nama\s*Pemesan\s*:)/im.test(params.finalReply)) {
    return [];
  }
  const hasBotHistory = Boolean(params.recentMessages?.some((m) => m.sender_type === "bot"));
  const adAsksCatalog = Boolean(
    params.adTitle && /(?:katalog|promo|daftar\s*harga|produk)/i.test(params.adTitle) && !hasBotHistory
  );
  const replyClaimsRealPhoto =
    /\b(?:ini\s+(?:dia\s+)?foto\s+asli|berikut\s+foto\s+asli|foto\s+asli(?:nya)?\s+(?:sudah|udah)?\s*(?:[\w]{2,15}\s+)?(?:kirim|terkirim)|penampakan\s+asli(?:nya)?\s+(?:ini|berikut|ya))\b/i.test(
      params.finalReply
    );
  const replyClaimsCatalog =
    /\b(?:ini\s+(?:dia\s+)?(?:katalog|daftar\s*harga|foto\s*produk)|katalog(?:nya)?\s+(?:sudah|udah)?\s*(?:[\w]{2,15}\s+)?kirim)\b/i.test(
      params.finalReply
    );
  const lastBotMessages = (params.recentMessages ?? [])
    .filter((m) => m.sender_type === "bot")
    .slice(-4);
  const userAcceptedPhotoOffer =
    /^(?:boleh|iya+|ya+|mau|ok+|oke+|sip+|gas+|kirim(?:\s+aja)?|mana|coba\s*liat|liat)\b/i.test(
      params.userText.trim()
    ) &&
    lastBotMessages.some((m) => /\b(?:foto\s+asli|penampakan\s+asli|kirim\s+foto)\b/i.test(m.content || ""));

  if (
    !isCatalogOrPriceInquiry(params.userText) &&
    !adAsksCatalog &&
    !replyClaimsRealPhoto &&
    !replyClaimsCatalog &&
    !userAcceptedPhotoOffer
  ) {
    return [];
  }
  const hasExplicitCatalogWord =
    isRealProductPhotoInquiry(params.userText) ||
    replyClaimsRealPhoto ||
    replyClaimsCatalog ||
    userAcceptedPhotoOffer ||
    /\b(?:cek\s*harga|daftar\s*harga|price\s*list|pricelist|katalog|menu|brosur|gambar|foto|lihat\s+produk|harga|varian|paket)\b/i.test(
      params.userText
    );
  const replyHasPriceOrCatalog = /(?:\brp\s*\d|\d+[.,]000)/i.test(params.finalReply);
  if (!hasExplicitCatalogWord && !replyHasPriceOrCatalog) {
    return [];
  }
  const wantsRealPhoto =
    isRealProductPhotoInquiry(params.userText) || replyClaimsRealPhoto || userAcceptedPhotoOffer;
  const rawCatalogEntries = extractCatalogProductImages(params.productsMarkdown);
  const catalogEntries: CatalogProductImageEntry[] = [];
  for (const entry of rawCatalogEntries) {
    if (wantsRealPhoto && entry.realImageUrls.length > 0) {
      for (const realUrl of entry.realImageUrls) {
        catalogEntries.push({ ...entry, imageUrl: realUrl });
      }
    } else {
      catalogEntries.push({
        ...entry,
        imageUrl: entry.catalogImageUrl || entry.imageUrl,
      });
    }
  }
  if (catalogEntries.length === 0) return [];

  const sentUrls = new Set(
    (params.recentMessages ?? [])
      .filter((m) => m.sender_type === "bot" && m.media_url)
      .map((m) => m.media_url!)
  );
  const unsent = catalogEntries.filter((entry) => !sentUrls.has(entry.imageUrl));
  if (unsent.length === 0) return [];

  if (unsent.length > 1) {
    const lowerUser = params.userText.toLowerCase();
    const matched = unsent.filter((entry) =>
      entry.name
        .toLowerCase()
        .split(/\s+/)
        .some((token) => token.length >= 4 && lowerUser.includes(token))
    );
    if (matched.length > 0 && matched.length < unsent.length) {
      return matched;
    }
  }
  return unsent;
}

export async function testKnowledgeChat(
  userMessage: string,
  adTitle?: string,
  accountId = 1,
  history?: Array<{ role: "user" | "bot" | "assistant"; text: string }>
): Promise<{
  reply: string;
  bubbles?: string[];
  images?: Array<{ imageUrl: string; caption?: string }>;
  toolCalls?: string[];
  tokensUsed: number;
  costUsd: number;
  model: string;
  truncated: boolean;
}> {
  const hasPriorReply = Boolean(history?.some((h) => h.role !== "user"));
  if (
    !hasPriorReply &&
    isEligibleForFirstChatTemplate({
      accountId,
      userText: userMessage,
      isCrm: false,
      leadStatus: "NEW_LEAD",
      leadJid: "simulator@s.whatsapp.net",
      canAutoReplyAi: true,
      hasPriorBotOrAdminReply: false,
      orderCount: 0,
    })
  ) {
    const plan = buildFirstChatTemplatePlan({
      accountId,
      userText: userMessage,
      adTitle,
    });
    if (plan) {
      const bubbles: string[] = [];
      const images: Array<{ imageUrl: string; caption?: string }> = [];
      if (plan.bubble1Image) {
        bubbles.push(
          plan.bubble1Text ? `📷 [Gambar Produk]\n${plan.bubble1Text}` : "📷 [Gambar Produk]"
        );
        images.push({
          imageUrl: plan.bubble1Image.mediaUrl,
          ...(plan.bubble1Text ? { caption: plan.bubble1Text } : {}),
        });
      } else if (plan.bubble1Text) {
        bubbles.push(plan.bubble1Text);
      }
      if (plan.bubble2Text) {
        bubbles.push(plan.bubble2Text);
      }
      return {
        reply: bubbles.join("\n\n"),
        bubbles,
        images,
        toolCalls: ["template_non_ai"],
        tokensUsed: 0,
        costUsd: 0,
        model: "template-non-ai",
        truncated: false,
      };
    }
  }

  const { apiKey, baseURL, model } = resolveLlmConfig(undefined, accountId);
  if (!apiKey) {
    throw new Error("API Key belum diisi di Pengaturan atau .env");
  }

  const client = createLlmClient(apiKey, baseURL);
  const llmParams = settingsRepo.getLlmParams(accountId);
  const systemPrompt = buildStaticSystemPrompt({ accountId });
  const contextLine = adTitle?.trim()
    ? `Customer ini masuk dari iklan Facebook: "${adTitle.trim()}".`
    : "Customer ini masuk via chat langsung.";

  const historyMsgs: ChatCompletionMessageParam[] = (history ?? [])
    .slice(-20)
    .filter((h) => h && typeof h.text === "string" && h.text.trim().length > 0)
    .map((h) => ({
      role: h.role === "user" ? ("user" as const) : ("assistant" as const),
      content: h.text.trim(),
    }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: systemPrompt },
    { role: "system", content: `=== SIMULASI TEST ===\n${contextLine}` },
    ...historyMsgs,
    { role: "user", content: userMessage },
  ];

  let totalTokens = 0;
  let totalCostUsd = 0;
  let finalReply = "";
  let truncated = false;
  const simulatedCaptions: string[] = [];
  const simulatedImages: Array<{ imageUrl: string; caption?: string }> = [];
  const simulatedActions: string[] = [];
  const allToolCalls: string[] = [];

  for (let round = 0; round < 2; round++) {
    const response = await createCompletionWithGuard(
      client,
      {
        model,
        messages,
        tools: DEEPSEEK_TOOLS,
        temperature: llmParams.temperature,
        max_tokens: llmParams.maxTokens,
      },
      "high"
    );
    const roundUsage = calculateUsageCostUsd(response.usage, model, baseURL, accountId);
    totalTokens += roundUsage.totalTokens;
    totalCostUsd += roundUsage.costUsd;
    const choice = response.choices[0];
    const msg = choice?.message;
    if (!msg) break;

    if (msg.tool_calls && msg.tool_calls.length > 0) {
      messages.push(msg);
      for (const tc of msg.tool_calls) {
        if (tc.type !== "function") continue;
        let parsedArgs: Record<string, unknown> = {};
        try {
          parsedArgs = JSON.parse(tc.function.arguments || "{}") as Record<string, unknown>;
        } catch {}

        allToolCalls.push(tc.function.name);
        if (tc.function.name === "send_product_image") {
          const rawUrl = typeof parsedArgs.image_url === "string" ? parsedArgs.image_url.trim() : "";
          const rawCap = typeof parsedArgs.caption === "string" ? parsedArgs.caption.trim() : "";
          const cap = rawCap && !hasCorruptedLlmOutput(rawCap) ? formatForWhatsApp(rawCap) : "";
          simulatedCaptions.push(cap ? `📷 [Gambar Produk]\n${cap}` : "📷 [Gambar Produk]");
          if (rawUrl) {
            simulatedImages.push({ imageUrl: rawUrl, ...(cap ? { caption: cap } : {}) });
          }
        } else {
          simulatedActions.push(tc.function.name);
        }

        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          content: JSON.stringify({
            ok: true,
            simulated: true,
            tool: tc.function.name,
            note: "Simulasi berhasil (tidak disimpan ke DB).",
          }),
        });
      }
      const silentEscalation = settingsRepo.get("auto_escalate_silent", accountId) !== "false";
      if (simulatedActions.includes("escalate_to_human") && silentEscalation) {
        finalReply = "";
        break;
      }
      continue;
    }

    if (hasCorruptedLlmOutput(msg.content ?? "")) {
      const recovered = await completeTextWithGuard(
        client,
        {
          model,
          messages,
          temperature: llmParams.temperature,
          max_tokens: llmParams.maxTokens,
        },
        "high",
        { baseURL, accountId }
      );
      totalTokens += recovered.tokensUsed;
      totalCostUsd += recovered.costUsd;
      finalReply = recovered.text;
      truncated = recovered.truncated;
    } else if (choice?.finish_reason === "length") {
      const recovered = await completeTextWithGuard(
        client,
        {
          model,
          messages: msg.content?.trim()
            ? [
                ...messages,
                { role: "assistant", content: msg.content },
                {
                  role: "user",
                  content:
                    "Lanjutkan bagian kalimat yang terpotong sebelumnya hingga tuntas secara singkat tanpa mengulang.",
                },
              ]
            : messages,
          temperature: llmParams.temperature,
          max_tokens: Math.min(8000, Math.max(llmParams.maxTokens * 2, 1800)),
        },
        "high",
        { baseURL, accountId }
      );
      totalTokens += recovered.tokensUsed;
      totalCostUsd += recovered.costUsd;
      finalReply = msg.content?.trim()
        ? formatForWhatsApp(`${msg.content.trimEnd()} ${recovered.text}`)
        : recovered.text;
      truncated = recovered.truncated;
    } else {
      finalReply = formatForWhatsApp(msg.content ?? "");
      truncated = false;
    }
    break;
  }

  const isSilentEscalation =
    simulatedActions.includes("escalate_to_human") &&
    settingsRepo.get("auto_escalate_silent", accountId) !== "false";

  if (!isSilentEscalation && !finalReply && messages[messages.length - 1]?.role === "tool") {
    const closing = await completeTextWithGuard(
      client,
      {
        model,
        messages,
        temperature: llmParams.temperature,
        max_tokens: Math.min(8000, Math.max(llmParams.maxTokens, 1200)),
      },
      "high",
      { baseURL, accountId }
    );
    totalTokens += closing.tokensUsed;
    totalCostUsd += closing.costUsd;
    finalReply = closing.text;
    truncated = closing.truncated;
  }

  const splitEnabled = settingsRepo.get("ai_split_long_reply", accountId) !== "false";
  const replyBubbles =
    finalReply.trim() && splitEnabled
      ? splitReplyIntoNaturalBubbles(finalReply)
      : finalReply.trim()
        ? [finalReply.trim()]
        : [];

  if (simulatedCaptions.length === 0) {
    const knowledge = getKnowledge(accountId);
    const fallbackEntries = selectFallbackCatalogImages({
      productsMarkdown: knowledge.products,
      userText: userMessage,
      adTitle,
      finalReply,
      alreadyQueuedCount: 0,
      pausedOrEscalated: simulatedActions.some((a) => a === "save_order" || a === "escalate_to_human"),
    });
    if (fallbackEntries.length === 1 && replyBubbles.length > 0) {
      simulatedImages.push({ imageUrl: fallbackEntries[0].imageUrl, caption: replyBubbles[0] });
      replyBubbles[0] = `📷 [Gambar Produk]\n${replyBubbles[0]}`;
    } else if (fallbackEntries.length > 1) {
      for (const entry of fallbackEntries) {
        simulatedImages.push({ imageUrl: entry.imageUrl, caption: entry.summary });
        simulatedCaptions.push(`📷 [Gambar Produk]\n${entry.summary}`);
      }
    }
  }

  const formattedFinal =
    replyBubbles.length > 1 ? replyBubbles.join("\n\n---\n\n") : (replyBubbles[0] ?? finalReply);

  const combinedParts = isSilentEscalation
    ? [`[Simulasi Tool: escalate_to_human — Silent Handover tanpa balasan AI]`]
    : [
        ...simulatedCaptions,
        formattedFinal,
        ...(simulatedActions.length > 0 && !finalReply
          ? [`[Simulasi Tool: ${simulatedActions.join(", ")}]`]
          : []),
      ].filter((p) => p && p.trim().length > 0);

  return {
    reply: combinedParts.join("\n\n"),
    bubbles: isSilentEscalation ? [] : [...simulatedCaptions, ...replyBubbles],
    images: isSilentEscalation ? [] : simulatedImages,
    toolCalls: Array.from(new Set(allToolCalls)),
    tokensUsed: totalTokens,
    costUsd: totalCostUsd,
    model,
    truncated,
  };
}

const leadProcessingQueues = new Map<number, Promise<void>>();

function runSerializedForLead(leadId: number, task: () => Promise<void>): Promise<void> {
  const previous = leadProcessingQueues.get(leadId) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(task)
    .finally(() => {
      if (leadProcessingQueues.get(leadId) === next) {
        leadProcessingQueues.delete(leadId);
      }
    });
  leadProcessingQueues.set(leadId, next);
  return next;
}

export async function processCustomerMessage(
  payload: DebouncedPayload,
  io: SocketIOServer
): Promise<void> {
  return runSerializedForLead(payload.leadId, () => processCustomerMessageImpl(payload, io));
}

async function trySendFirstChatTemplateReply(params: {
  accountId: number;
  lead: Lead;
  payload: DebouncedPayload;
  io: SocketIOServer;
  canAutoReplyAi: boolean;
  isCrm: boolean;
}): Promise<boolean> {
  const { accountId, lead, payload, io, canAutoReplyAi, isCrm } = params;
  if (lead.broadcast_promo_active) {
    return false;
  }
  const eligible = isEligibleForFirstChatTemplate({
    accountId,
    userText: payload.combinedText,
    isCrm,
    leadStatus: lead.status,
    leadJid: lead.jid,
    canAutoReplyAi,
    hasPriorBotOrAdminReply: messageRepo.hasBotOrAdminReply(lead.id),
    orderCount: orderRepo.countForLead(lead.id),
  });
  if (!eligible) return false;

  const plan = buildFirstChatTemplatePlan({
    accountId,
    userText: payload.combinedText,
    adTitle: lead.ad_title,
    lead,
  });
  if (!plan) return false;

  const latestLead = leadRepo.findById(lead.id);
  const postTurnDecision = latestLead
    ? evaluatePostTurnAiDelivery(accountId, latestLead, {
        wasCrmAtStart: isCrm,
        toolPausedThisTurn: false,
        toolSavedOrderThisTurn: false,
      })
    : null;
  if (!latestLead || !postTurnDecision?.allowed) {
    if (latestLead) {
      io.emit("lead:updated", {
        accountId,
        lead: { ...latestLead, labels: labelRepo.getForLead(lead.id) },
      });
    }
    logger.info(
      { accountId, leadId: lead.id, reason: postTurnDecision?.reason ?? "lead_missing" },
      "Aborted first-chat non-AI template due to policy change before delivery"
    );
    return true;
  }

  const aiGuard: OutboundGuardContext = {
    channel: "ai_reply",
    leadId: lead.id,
    bypassPaused: false,
    wasCrmAtStart: false,
    toolSavedOrderThisTurn: false,
  };

  let bubble1Sent = false;
  if (plan.bubble1Image) {
    const captionText = plan.bubble1Text || undefined;
    const waMessageId = await sendWhatsAppImage(
      payload.jid,
      plan.bubble1Image.buffer,
      captionText,
      accountId,
      undefined,
      aiGuard
    );
    const savedImg = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId,
      senderType: "bot",
      messageType: "image",
      content: captionText || "📷 Foto",
      mediaUrl: plan.bubble1Image.mediaUrl,
      mediaMime: plan.bubble1Image.mediaMime,
      tokensUsed: 0,
    });
    io.emit("chat:message", { accountId, leadId: lead.id, message: savedImg });
    bubble1Sent = true;
  } else if (plan.bubble1Text) {
    const waMessageId = await sendWhatsAppText(
      payload.jid,
      plan.bubble1Text,
      true,
      accountId,
      undefined,
      aiGuard
    );
    const savedText = messageRepo.create({
      accountId,
      leadId: lead.id,
      waMessageId,
      senderType: "bot",
      messageType: "text",
      content: plan.bubble1Text,
      tokensUsed: 0,
    });
    io.emit("chat:message", { accountId, leadId: lead.id, message: savedText });
    bubble1Sent = true;
  }

  if (plan.bubble2Text) {
    if (!bubble1Sent || canSendSecondaryAiBubble(accountId, lead.id)) {
      const followWaId = await sendWhatsAppText(
        payload.jid,
        plan.bubble2Text,
        true,
        accountId,
        undefined,
        aiGuard
      );
      const savedFollow = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId: followWaId,
        senderType: "bot",
        messageType: "text",
        content: plan.bubble2Text,
        tokensUsed: 0,
      });
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedFollow });
    } else {
      logger.info(
        { accountId, leadId: lead.id },
        "Aborted first-chat secondary bubble due to new incoming message or state change"
      );
    }
  }

  if (latestLead.status === "NEW_LEAD") {
    leadRepo.updateStatus(lead.id, "ASKING");
    void applyAutoLabelRules(lead.id, "on_status", { status: "ASKING" });
  }

  const freshAfterReply = leadRepo.findById(lead.id);
  if (freshAfterReply) {
    io.emit("lead:updated", {
      accountId,
      lead: { ...freshAfterReply, labels: labelRepo.getForLead(lead.id) },
    });
  }

  const previewDetail = [plan.bubble1Text, plan.bubble2Text].filter(Boolean).join(" | ").slice(0, 140);
  logger.info({ accountId, leadId: lead.id }, "First-chat non-AI template reply sent (0 tokens)");
  logActivity({
    accountId,
    actor: "bot",
    category: "chat",
    action: "first_chat_template_sent",
    summary: `Template non-AI membalas chat pertama ${lead.custom_name || lead.push_name || lead.phone} (0 token)`,
    target: lead.phone,
    detail: previewDetail,
  });

  return true;
}

async function processCustomerMessageImpl(
  payload: DebouncedPayload,
  io: SocketIOServer
): Promise<void> {
  const lead = leadRepo.findById(payload.leadId);
  if (!lead || lead.status === "WHITELIST") return;
  const accountId = lead.account_id ?? payload.accountId ?? 1;

  const initialPolicy = evaluateLeadPolicy(accountId, lead);
  const wasCrmAtStart = initialPolicy.isCrm;
  if (!initialPolicy.canAutoReplyAi) {
    logger.debug({ leadId: lead.id, reason: initialPolicy.aiBlockReason }, "Lead paused or AI disabled for lead type before LLM call, skipping");
    return;
  }

  try {
    const handledByTemplate = await trySendFirstChatTemplateReply({
      accountId,
      lead,
      payload,
      io,
      canAutoReplyAi: initialPolicy.canAutoReplyAi,
      isCrm: wasCrmAtStart,
    });
    if (handledByTemplate) {
      return;
    }
  } catch (err) {
    logger.error({ err, leadId: lead.id }, "Error sending first-chat non-AI template reply");
    logActivity({
      accountId,
      actor: "system",
      category: "chat",
      action: "ai_reply_error",
      summary: `Gagal mengirim template chat pertama untuk ${lead.custom_name || lead.push_name || lead.phone}`,
      target: lead.phone,
      detail: err instanceof Error ? err.message : String(err),
    });
    return;
  }

  const { apiKey, baseURL, model } = resolveLlmConfig(undefined, accountId);
  if (!apiKey) {
    logger.warn({ accountId }, "API Key LLM belum diisi di Pengaturan atau .env — pesan tidak dibalas otomatis");
    return;
  }

  const client = createLlmClient(apiKey, baseURL);

  const llmParams = settingsRepo.getLlmParams(accountId);
  const recentMessages = messageRepo.getRecentForContext(lead.id, llmParams.contextMessages);
  const messages: ChatCompletionMessageParam[] = buildDeepSeekMessages(
    lead,
    recentMessages,
    payload.combinedText
  );

  let totalTokens = 0;
  let totalCacheHitTokens = 0;
  let totalCostUsd = 0;
  let finalReply = "";
  let toolPausedThisTurn = false;
  let toolSavedOrderThisTurn = false;
  let toolEscalatedThisTurn = false;
  const pendingImages: PendingProductImage[] = [];

  try {
    for (let round = 0; round < 3; round++) {
      const response = await createCompletionWithGuard(
        client,
        {
          model,
          messages,
          tools: DEEPSEEK_TOOLS,
          temperature: llmParams.temperature,
          max_tokens: llmParams.maxTokens,
        },
        "high"
      );

      const roundUsage = calculateUsageCostUsd(response.usage, model, baseURL, accountId);
      totalTokens += roundUsage.totalTokens;
      totalCacheHitTokens += roundUsage.cacheHitTokens;
      totalCostUsd += roundUsage.costUsd;
      const choice = response.choices[0];
      const msg = choice?.message;
      if (!msg) break;

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        messages.push(msg);
        for (const tc of msg.tool_calls) {
          if (tc.type !== "function") continue;
          let toolResult: string;
          if (tc.function.name === "send_product_image") {
            let requestedUrl = "";
            try {
              const parsedArgs = JSON.parse(tc.function.arguments || "{}") as { image_url?: string };
              requestedUrl = typeof parsedArgs.image_url === "string" ? parsedArgs.image_url : "";
            } catch {
              // let executeToolCall handle invalid JSON
            }
            if (shouldSkipDuplicateProductImage(requestedUrl, recentMessages, payload.combinedText)) {
              toolResult = JSON.stringify({
                ok: true,
                skippedDuplicate: true,
                note: "Gambar ini baru saja dikirim ke pelanggan di chat terbaru; jangan kirim ulang gambar dan langsung jawab pertanyaan pelanggan dalam teks.",
              });
            } else {
              toolResult = await executeToolCall(tc.function.name, tc.function.arguments, {
                lead,
                io,
                pendingImages,
              });
            }
          } else {
            toolResult = await executeToolCall(tc.function.name, tc.function.arguments, {
              lead,
              io,
              pendingImages,
            });
          }
          if (tc.function.name === "save_order" || tc.function.name === "escalate_to_human") {
            toolPausedThisTurn = true;
          }
          if (tc.function.name === "escalate_to_human") {
            toolEscalatedThisTurn = true;
          }
          if (tc.function.name === "save_order") {
            try {
              const parsedRes = JSON.parse(toolResult) as { ok?: boolean };
              if (parsedRes?.ok) toolSavedOrderThisTurn = true;
            } catch {
              // ignore non-JSON tool result
            }
          }
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: toolResult,
          });
        }
        if (toolEscalatedThisTurn && settingsRepo.get("auto_escalate_silent", accountId) !== "false") {
          const freshAfterReply = leadRepo.findById(lead.id);
    if (freshAfterReply) {
      io.emit("lead:updated", {
        accountId,
        lead: { ...freshAfterReply, labels: labelRepo.getForLead(lead.id) },
      });
    }
    logger.info(
            { accountId, leadId: lead.id },
            "Silent escalation active — skipped AI reply after escalate_to_human"
          );
          return;
        }
        continue;
      }

      if (hasCorruptedLlmOutput(msg.content ?? "")) {
        const recovered = await completeTextWithGuard(
          client,
          {
            model,
            messages,
            temperature: llmParams.temperature,
            max_tokens: llmParams.maxTokens,
          },
          "high",
          { baseURL, accountId }
        );
        totalTokens += recovered.tokensUsed;
        totalCacheHitTokens += recovered.cacheHitTokens;
        totalCostUsd += recovered.costUsd;
        finalReply = recovered.text;
      } else if (choice?.finish_reason === "length") {
        const recovered = await completeTextWithGuard(
          client,
          {
            model,
            messages: msg.content?.trim()
              ? [
                  ...messages,
                  { role: "assistant", content: msg.content },
                  {
                    role: "user",
                    content:
                      "Lanjutkan bagian kalimat yang terpotong sebelumnya hingga tuntas secara singkat tanpa mengulang.",
                  },
                ]
              : messages,
            temperature: llmParams.temperature,
            max_tokens: Math.min(8000, Math.max(llmParams.maxTokens * 2, 1800)),
          },
          "high",
          { baseURL, accountId }
        );
        totalTokens += recovered.tokensUsed;
        totalCacheHitTokens += recovered.cacheHitTokens;
        totalCostUsd += recovered.costUsd;
        finalReply = msg.content?.trim()
          ? formatForWhatsApp(`${msg.content.trimEnd()} ${recovered.text}`)
          : recovered.text;
      } else {
        finalReply = formatForWhatsApp(msg.content ?? "");
      }
      break;
    }

    if (!finalReply && messages[messages.length - 1]?.role === "tool") {
      const closing = await completeTextWithGuard(
        client,
        {
          model,
          messages,
          temperature: llmParams.temperature,
          max_tokens: Math.min(8000, Math.max(llmParams.maxTokens, 1200)),
        },
        "high",
        { baseURL, accountId }
      );
      totalTokens += closing.tokensUsed;
      totalCacheHitTokens += closing.cacheHitTokens;
      totalCostUsd += closing.costUsd;
      finalReply = closing.text;
    }

    if (hasCorruptedLlmOutput(finalReply)) {
      logger.error({ leadId: lead.id }, "Corrupted LLM reply blocked before outbound delivery");
      finalReply = "";
    }

    if (!finalReply && pendingImages.length === 0) {
      logger.warn({ leadId: lead.id }, "DeepSeek returned empty response");
      return;
    }

    // Re-check pause/bot state right before sending in case admin took over during LLM call
    const latestLead = leadRepo.findById(lead.id);
    const postTurnDecision = latestLead
      ? evaluatePostTurnAiDelivery(accountId, latestLead, {
          wasCrmAtStart,
          toolPausedThisTurn,
          toolSavedOrderThisTurn,
        })
      : null;
    if (!latestLead || !postTurnDecision?.allowed) {
      const freshAfterReply = leadRepo.findById(lead.id);
    if (freshAfterReply) {
      io.emit("lead:updated", {
        accountId,
        lead: { ...freshAfterReply, labels: labelRepo.getForLead(lead.id) },
      });
    }
    logger.info(
        { accountId, leadId: lead.id, reason: postTurnDecision?.reason ?? "lead_missing" },
        "Aborted AI reply because admin paused/took over or bot was disabled during generation"
      );
      return;
    }

    const aiGuard: OutboundGuardContext = {
      channel: "ai_reply",
      leadId: lead.id,
      bypassPaused: toolPausedThisTurn,
      wasCrmAtStart,
      toolSavedOrderThisTurn,
    };

    if (pendingImages.length === 0) {
      const isCrm = wasCrmAtStart || (!toolSavedOrderThisTurn && postTurnDecision.policy.isCrm);
      const crmContact = isCrm ? crmRepo.findForLead(lead.id, lead.phone, accountId) : undefined;
      const catalogOpts = resolveLeadCatalogPromptOptions(accountId, lead, {
        isCrmCustomer: isCrm,
        activeCrmLayer: crmContact?.crm_step ?? 0,
      });
      const activeProductsMd = catalogOpts.useCustomProducts
        ? catalogOpts.customProductsMarkdown ?? ""
        : getKnowledge(accountId).products;
      const fallbackEntries = selectFallbackCatalogImages({
        productsMarkdown: activeProductsMd,
        userText: payload.combinedText,
        adTitle: lead.ad_title,
        finalReply,
        alreadyQueuedCount: pendingImages.length,
        pausedOrEscalated: toolPausedThisTurn,
        recentMessages,
      });
      const distinctFallbackProducts = new Set(fallbackEntries.map((e) => e.name)).size;
      for (const entry of fallbackEntries) {
        const useEntryCaption = distinctFallbackProducts > 1 ? entry.summary : undefined;
        const loaded = loadPendingProductImage(entry.imageUrl, useEntryCaption);
        if (loaded.image) {
          pendingImages.push(loaded.image);
        }
      }
    }

    if (pendingImages.length > 0) {
      const hasPerImageCaptions = pendingImages.some((img) => Boolean(img.caption?.trim()));
      const splitEnabled = settingsRepo.get("ai_split_long_reply", accountId) !== "false";
      const replyBubbles =
        finalReply.trim() && splitEnabled
          ? splitReplyIntoNaturalBubbles(finalReply)
          : finalReply.trim()
            ? [finalReply.trim()]
            : [];

      if (hasPerImageCaptions) {
        if (
          (settingsRepo.get("catalog_caption_template", accountId) ?? "").trim() &&
          replyBubbles.length >= 2 &&
          /^(?:ini\s+(?:dia\s+)?(?:katalog|daftar\s+harga|pilihan|harga)|berikut\s+(?:katalog|daftar\s+harga))/i.test(
            replyBubbles[0].trim()
          ) &&
          replyBubbles[replyBubbles.length - 1].includes("?")
        ) {
          replyBubbles.splice(0, replyBubbles.length - 1);
        }
        for (let idx = 0; idx < pendingImages.length; idx++) {
          const img = pendingImages[idx];
          const captionText =
            img.caption && !hasCorruptedLlmOutput(img.caption)
              ? formatForWhatsApp(img.caption) || undefined
              : undefined;
          const waMessageId = await sendWhatsAppImage(payload.jid, img.buffer, captionText, accountId, undefined, aiGuard);
          const savedImgMsg = messageRepo.create({
            accountId,
            leadId: lead.id,
            waMessageId,
            senderType: "bot",
            messageType: "image",
            content: captionText || "📷 Foto",
            mediaUrl: img.mediaUrl,
            mediaMime: img.mediaMime,
            tokensUsed: idx === 0 && !finalReply ? totalTokens : undefined,
            costUsd: idx === 0 && !finalReply ? totalCostUsd : undefined,
          });
          io.emit("chat:message", { accountId, leadId: lead.id, message: savedImgMsg });
        }

        if (replyBubbles.length > 0) {
          for (let bIdx = 0; bIdx < replyBubbles.length; bIdx++) {
            if (bIdx > 0 && !canSendSecondaryAiBubble(accountId, lead.id)) {
              logger.info({ accountId, leadId: lead.id }, "Aborted secondary AI bubble due to new message or state change");
              break;
            }
            const bubbleText = replyBubbles[bIdx];
            const waMessageId = await sendWhatsAppText(payload.jid, bubbleText, true, accountId, undefined, aiGuard);
            const savedReply = messageRepo.create({
              accountId,
              leadId: lead.id,
              waMessageId,
              senderType: "bot",
              messageType: "text",
              content: bubbleText,
              tokensUsed: bIdx === 0 ? totalTokens : undefined,
              costUsd: bIdx === 0 ? totalCostUsd : undefined,
            });
            io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });
          }
        }
      } else {
        const firstImg = pendingImages[0];
        const primaryCaption = replyBubbles[0] || finalReply || undefined;
        const waMessageId = await sendWhatsAppImage(
          payload.jid,
          firstImg.buffer,
          primaryCaption,
          accountId,
          undefined,
          aiGuard
        );
        const savedReply = messageRepo.create({
          accountId,
          leadId: lead.id,
          waMessageId,
          senderType: "bot",
          messageType: "image",
          content: primaryCaption || "📷 Foto",
          mediaUrl: firstImg.mediaUrl,
          mediaMime: firstImg.mediaMime,
          tokensUsed: totalTokens,
          costUsd: totalCostUsd,
        });
        io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });

        for (const extraImg of pendingImages.slice(1)) {
          const extraId = await sendWhatsAppImage(payload.jid, extraImg.buffer, undefined, accountId, undefined, aiGuard);
          const savedExtra = messageRepo.create({
            accountId,
            leadId: lead.id,
            waMessageId: extraId,
            senderType: "bot",
            messageType: "image",
            content: "📷 Foto",
            mediaUrl: extraImg.mediaUrl,
            mediaMime: extraImg.mediaMime,
          });
          io.emit("chat:message", { accountId, leadId: lead.id, message: savedExtra });
        }

        for (const extraBubble of replyBubbles.slice(1)) {
          if (!canSendSecondaryAiBubble(accountId, lead.id)) {
            logger.info({ accountId, leadId: lead.id }, "Aborted secondary AI bubble due to new message or state change");
            break;
          }
          const followId = await sendWhatsAppText(payload.jid, extraBubble, true, accountId, undefined, aiGuard);
          const savedFollow = messageRepo.create({
            accountId,
            leadId: lead.id,
            waMessageId: followId,
            senderType: "bot",
            messageType: "text",
            content: extraBubble,
          });
          io.emit("chat:message", { accountId, leadId: lead.id, message: savedFollow });
        }
      }
    } else {
      const splitEnabled = settingsRepo.get("ai_split_long_reply", accountId) !== "false";
      const replyBubbles = splitEnabled
        ? splitReplyIntoNaturalBubbles(finalReply)
        : [finalReply.trim()];
      for (let bIdx = 0; bIdx < replyBubbles.length; bIdx++) {
        if (bIdx > 0 && !canSendSecondaryAiBubble(accountId, lead.id)) {
          logger.info({ accountId, leadId: lead.id }, "Aborted secondary AI bubble due to new message or state change");
          break;
        }
        const bubbleText = replyBubbles[bIdx];
        const waMessageId = await sendWhatsAppText(payload.jid, bubbleText, true, accountId, undefined, aiGuard);
        const savedReply = messageRepo.create({
          accountId,
          leadId: lead.id,
          waMessageId,
          senderType: "bot",
          messageType: "text",
          content: bubbleText,
          tokensUsed: bIdx === 0 ? totalTokens : undefined,
          costUsd: bIdx === 0 ? totalCostUsd : undefined,
        });
        io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });
      }
    }
    const freshAfterReply = leadRepo.findById(lead.id);
    if (freshAfterReply) {
      io.emit("lead:updated", {
        accountId,
        lead: { ...freshAfterReply, labels: labelRepo.getForLead(lead.id) },
      });
    }
    logger.info(
      { leadId: lead.id, model, tokensUsed: totalTokens, costUsd: totalCostUsd, promptCacheHitTokens: totalCacheHitTokens },
      "DeepSeek reply sent via WhatsApp"
    );
    logActivity({
      accountId,
      actor: "bot",
      category: "chat",
      action: "ai_reply",
      summary: `Bot AI membalas ${lead.custom_name || lead.push_name || lead.phone} (${totalTokens} token • ${formatUsdCost(totalCostUsd)})`,
      target: lead.phone,
      detail: finalReply.slice(0, 140),
    });
  } catch (err) {
    logger.error({ err, leadId: lead.id }, "Error processing message with DeepSeek");
    logActivity({
      accountId,
      actor: "system",
      category: "chat",
      action: "ai_reply_error",
      summary: `Gagal memproses balasan AI untuk ${lead.custom_name || lead.push_name || lead.phone}`,
      target: lead.phone,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function generateFollowUpMessage(
  lead: Lead,
  layerIndex: number,
  guideline?: string
): Promise<{ text: string; tokensUsed: number; costUsd: number }> {
  const accountId = lead.account_id ?? 1;
  const { apiKey, baseURL, model } = resolveLlmConfig(undefined, accountId);
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi");
  }

  const client = createLlmClient(apiKey, baseURL);
  const llmParams = settingsRepo.getLlmParams(accountId);
  const recentMessages = messageRepo.getRecentForContext(lead.id, llmParams.contextMessages);
  const lastMsg = recentMessages[recentMessages.length - 1];
  const lastWasAdmin = lastMsg?.sender_type === "admin";
  const history: ChatCompletionMessageParam[] = recentMessages.map((m) => ({
    role: m.sender_type === "customer" ? "user" : "assistant",
    content: formatMessageContentWithQuote(m),
  }));

  const styleRef = retrieveStyleBankContext({
    styleBank: getKnowledge(accountId).styleBank,
    recentMessages,
    isFollowUp: true,
    followUpStep: layerIndex,
  });

  const effectiveFollowUpCatalog = resolveLeadCatalogPromptOptions(accountId, lead);
  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt(effectiveFollowUpCatalog) },
    { role: "system", content: buildDynamicLeadContext(lead, "", effectiveFollowUpCatalog) },
    ...(styleRef.text
      ? [
          {
            role: "system" as const,
            content:
              `=== REFERENSI GAYA KALIMAT FOLLOW-UP (HANYA GAYA BAHASA, MAKS 12 KATA, 1 BUBBLE) ===\n` +
              `PERHATIAN: Jangan mengambil angka harga/promo/stok dari contoh ini — seluruh fakta wajib dari PRODUCT KNOWLEDGE & FAQ aktif.\n${styleRef.text}`,
          },
        ]
      : []),
    ...history,
    {
      role: "system",
      content: [
        `=== TUGAS FOLLOW-UP LAYER #${layerIndex + 1} ===`,
        "Pelanggan belum membalas chat terakhirmu.",
        "Buat 1 pesan follow-up WhatsApp yang singkat (1-3 kalimat), ramah, natural, dan langsung nyambung dengan konteks/pertanyaan terakhir pelanggan (serta memperhatikan balasan admin bila ada).",
        ...(lastWasAdmin
          ? [
              "PERHATIAN: Pesan terakhir sebelum follow-up ini adalah balasan dari Admin manual. JANGAN mengulang pertanyaan atau kalimat Admin secara persis; cukup sapa singkat dan ringan menanyakan kelanjutannya.",
            ]
          : []),
        "DILARANG mengulang kalimat, pembuka, atau sudut pandang yang sama persis dengan pesan Follow-Up sebelumnya di riwayat chat — gunakan variasi angle yang segar dan tetap sopan.",
        "Jangan mengulang salam pembuka panjang atau daftar harga lengkap kecuali memang relevan dengan konteks terakhir.",
        guideline?.trim()
          ? `Arahan khusus layer ini: ${replaceCsPlaceholder(guideline.trim(), resolveAccountCsName(accountId))}`
          : "Tanyakan dengan ramah apakah ada yang masih ingin ditanyakan atau mau dilanjutkan ke pemesanan.",
      ].join("\n"),
    },
  ];

  const result = await completeTextWithGuard(
    client,
    {
      model,
      messages,
      temperature: llmParams.temperature,
      max_tokens: llmParams.followUpMaxTokens,
    },
    "normal",
    { baseURL, accountId }
  );

  return {
    text: replaceCsPlaceholder(result.text, resolveAccountCsName(accountId)),
    tokensUsed: result.tokensUsed,
    costUsd: result.costUsd,
  };
}

export async function generateCrmMessage(
  contactName: string,
  phone: string,
  dayNumber: number,
  guideline?: string,
  lead?: Lead,
  accountIdOverride?: number,
  layerNumber = 1
): Promise<{ text: string; tokensUsed: number; costUsd: number }> {
  const resolvedAccountId = accountIdOverride ?? lead?.account_id ?? 1;
  const { apiKey, baseURL, model } = resolveLlmConfig(undefined, resolvedAccountId);
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi");
  }

  const client = createLlmClient(apiKey, baseURL);
  const llmParams = settingsRepo.getLlmParams(resolvedAccountId);
  const effectiveLayer = Math.max(1, Math.floor(Number(layerNumber) || 1));
  const catalogOptions = lead
    ? resolveLeadCatalogPromptOptions(resolvedAccountId, lead, {
        isCrmCustomer: true,
        activeCrmLayer: effectiveLayer,
      })
    : resolveCrmCatalogPromptOptions(resolvedAccountId, true, effectiveLayer, undefined);
  const recentMessages = lead
    ? messageRepo.getRecentForContext(lead.id, llmParams.crmContextMessages)
    : [];
  const history: ChatCompletionMessageParam[] = recentMessages.map((m) => ({
    role: m.sender_type === "customer" ? "user" : "assistant",
    content: formatMessageContentWithQuote(m),
  }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt(catalogOptions) },
    ...(lead
      ? [{ role: "system" as const, content: buildDynamicLeadContext(lead, "", catalogOptions) }]
      : []),
    ...history,
    {
      role: "system",
      content: [
        `=== TUGAS FOLLOW-UP CRM PASCA-ORDER (HARI KE-${dayNumber}) ===`,
        `Nama Customer: ${contactName.trim() ? contactName.trim() : 'Belum diketahui (cukup sapa "Kak" tanpa nama)'} (${phone})`,
        `Ini adalah pesan CRM berkala hari ke-${dayNumber} setelah pembelian/interaksi terakhir.`,
        "Buat 1 pesan WhatsApp yang hangat, personal, singkat (1-3 kalimat), tidak terasa seperti spam robot/memaksa beli, dan ikuti arahan tahap ini.",
        guideline?.trim()
          ? `Arahan khusus CRM tahap ini: ${replaceCsPlaceholder(guideline.trim(), resolveAccountCsName(resolvedAccountId))}`
          : "Sapa dengan ramah dan tanyakan kesan/kabar setelah pesanan sampai secara santai.",
      ].join("\n"),
    },
  ];

  const result = await completeTextWithGuard(
    client,
    {
      model,
      messages,
      temperature: llmParams.temperature,
      max_tokens: llmParams.followUpMaxTokens,
    },
    "normal",
    { baseURL, accountId: resolvedAccountId }
  );

  return {
    text: replaceCsPlaceholder(result.text, resolveAccountCsName(resolvedAccountId)),
    tokensUsed: result.tokensUsed,
    costUsd: result.costUsd,
  };
}

export function buildInboxReplyDraftMessages(params: {
  lead: Lead;
  recentMessages: Message[];
  instructionDraft?: string;
  quotedContent?: string;
  quotedSenderType?: "customer" | "admin" | "bot";
}): { messages: ChatCompletionMessageParam[]; mode: "reply" | "rewrite" } {
  const cleanInstruction = (params.instructionDraft ?? "").trim();
  const cleanQuoted = (params.quotedContent ?? "").trim();
  const mode: "reply" | "rewrite" =
    cleanInstruction && cleanInstruction !== "/" ? "rewrite" : "reply";

  const baseMessages = buildDeepSeekMessages(params.lead, params.recentMessages, "");
  const lastMsg = params.recentMessages[params.recentMessages.length - 1];
  const taskLines = [
    "=== TUGAS ASISTEN ADMIN: DRAFT BALASAN CHAT KOTAK MASUK ===",
    "Kamu sedang membuat DRAFT balasan yang akan masuk ke kolom ketik admin (TIDAK langsung dikirim ke pelanggan dan TIDAK memanggil tool).",
    "PENTING (PEMISAHAN PENGIRIM): Pesan ber-role 'user' adalah ucapan PELANGGAN; pesan ber-role 'assistant' adalah ucapan KITA (Admin/Bot). Jangan pernah mengira ucapan pelanggan sebagai ucapan kita, maupun sebaliknya. Jika ada awalan [Quote pesan Pelanggan (...): ...] vs [Quote pesan Kita (Admin/Bot): ...], bedakan secara akurat siapa yang menulis pesan yang di-quote.",
    "Hasil akhir harus berupa 1 pesan WhatsApp siap kirim yang langsung menjawab konteks chat pelanggan dengan bahasa ramah-hangat sesuai gaya CS toko, ringkas (1-3 kalimat kecuali mengirim Format Data Order), dan halus mengarahkan ke closing.",
    "Jangan menulis penjelasan meta, jangan awali dengan label seperti 'Draft:' atau '[Admin]:', dan jangan gunakan tanda **dua bintang**.",
  ];

  if (cleanQuoted) {
    if (params.quotedSenderType === "admin" || params.quotedSenderType === "bot") {
      taskLines.push(
        `Admin sedang me-reply (quote) pesan ADMIN/BOT SENDIRI sebelumnya: "${cleanQuoted}".`,
        "PERHATIAN: Pesan yang di-quote ini BUKAN ucapan pelanggan, melainkan pesan yang sebelumnya kita kirim. Buat balasan lanjutan untuk pelanggan yang merujuk, menindaklanjuti, atau memperjelas pesan kita tersebut sesuai konteks percakapan terbaru."
      );
    } else {
      taskLines.push(
        `Admin sedang me-reply (quote) pesan PELANGGAN ini: "${cleanQuoted}".`,
        "Fokus utama balasan adalah menanggapi pesan pelanggan yang di-quote tersebut secara tepat sambil tetap menyambung dengan konteks percakapan."
      );
    }
  }

  if (mode === "rewrite") {
    taskLines.push(
      `Admin menulis poin/catatan kasar di kolom ketik: "${cleanInstruction}".`,
      "Rapikan dan susun poin dari admin tersebut menjadi 1 balasan CS WhatsApp yang lembut, sopan, nyambung dengan konteks chat (serta pesan yang di-quote bila ada), dan tetap patuh pada fakta harga/garansi di Knowledge (tanpa mengarang promo)."
    );
  } else if (cleanQuoted) {
    taskLines.push(
      "Kolom ketik admin masih kosong. Buatkan 1 saran balasan yang paling pas menanggapi/menindaklanjuti pesan yang sedang di-quote di atas sesuai Knowledge/FAQ."
    );
  } else if (lastMsg && lastMsg.sender_type !== "customer") {
    taskLines.push(
      "Kolom ketik admin masih kosong dan pesan terakhir di chat adalah dari kita (Admin/Bot). Baca seluruh riwayat chat dari awal hingga akhir, lalu buatkan 1 saran pesan lanjutan/follow-up yang natural, ramah, dan relevan untuk melanjutkan percakapan dengan pelanggan."
    );
  } else {
    taskLines.push(
      "Kolom ketik admin masih kosong. Baca seluruh alur percakapan dari awal hingga akhir, lalu buatkan 1 saran balasan yang paling pas menanggapi pesan terakhir pelanggan dan konteks keseluruhan sesuai Knowledge/FAQ."
    );
  }

  return {
    mode,
    messages: [...baseMessages, { role: "system", content: taskLines.join("\n") }],
  };
}

export async function generateInboxReplyDraft(
  lead: Lead,
  options?: {
    instructionDraft?: string;
    quotedContent?: string;
    quotedSenderType?: "customer" | "admin" | "bot";
  }
): Promise<{ draft: string; tokensUsed: number; costUsd: number; mode: "reply" | "rewrite" }> {
  const accountId = lead.account_id ?? 1;
  const { apiKey, baseURL, model } = resolveLlmConfig(undefined, accountId);
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi di Pengaturan atau .env");
  }

  const client = createLlmClient(apiKey, baseURL);
  const llmParams = settingsRepo.getLlmParams(accountId);
  const recentMessages = messageRepo.getRecentForContext(lead.id, llmParams.contextMessages);
  const { messages, mode } = buildInboxReplyDraftMessages({
    lead,
    recentMessages,
    instructionDraft: options?.instructionDraft,
    quotedContent: options?.quotedContent,
    quotedSenderType: options?.quotedSenderType,
  });

  const result = await completeTextWithGuard(
    client,
    {
      model,
      messages,
      temperature: llmParams.temperature,
      max_tokens: llmParams.maxTokens,
    },
    "high",
    { baseURL, accountId }
  );

  const draft = result.text.trim();
  if (!draft) {
    throw new Error("AI tidak menghasilkan saran balasan. Silakan coba lagi.");
  }

  return {
    draft,
    tokensUsed: result.tokensUsed,
    costUsd: result.costUsd,
    mode,
  };
}
