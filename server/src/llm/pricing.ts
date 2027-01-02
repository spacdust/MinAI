import { settingsRepo } from "../database/repos/settingsRepo.js";

export interface ModelPricingRates {
  cacheHitPer1M: number;
  inputPer1M: number;
  outputPer1M: number;
  isPeakUtc: boolean;
  source: "custom" | "model_table" | "fallback";
}

export interface UsageCostBreakdown {
  totalTokens: number;
  promptTokens: number;
  cacheHitTokens: number;
  completionTokens: number;
  costUsd: number;
}

/**
 * Checks DeepSeek UTC peak window: Monday–Friday, 01:00–04:00 & 06:00–10:00 UTC.
 */
export function isDeepSeekPeakUtc(nowMs = Date.now()): boolean {
  const d = new Date(nowMs);
  const day = d.getUTCDay();
  if (day === 0 || day === 6) return false;
  const hour = d.getUTCHours();
  return (hour >= 1 && hour < 4) || (hour >= 6 && hour < 10);
}

function parseOptionalRate(raw: string | undefined): number | null {
  const clean = (raw ?? "").trim().replace(",", ".");
  if (!clean) return null;
  const val = Number(clean);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

export function resolveModelPricingPer1M(
  model: string,
  baseURL = "",
  accountId = 1,
  nowMs = Date.now()
): ModelPricingRates {
  const customHit = parseOptionalRate(settingsRepo.get("llm_price_cache_hit_per_1m", accountId));
  const customIn = parseOptionalRate(settingsRepo.get("llm_price_input_per_1m", accountId));
  const customOut = parseOptionalRate(settingsRepo.get("llm_price_output_per_1m", accountId));
  const isPeak = isDeepSeekPeakUtc(nowMs);

  if (customIn !== null || customOut !== null || customHit !== null) {
    const input = customIn ?? 0;
    return {
      cacheHitPer1M: customHit ?? input,
      inputPer1M: input,
      outputPer1M: customOut ?? 0,
      isPeakUtc: false,
      source: "custom",
    };
  }

  const m = String(model ?? "").toLowerCase();
  const host = String(baseURL ?? "").toLowerCase();

  if (m.includes("v4-pro") || m.includes("reasoner")) {
    const mult = !host || host.includes("deepseek.com") ? (isPeak ? 2 : 1) : 1;
    return {
      cacheHitPer1M: 0.022 * mult,
      inputPer1M: 0.66 * mult,
      outputPer1M: 1.98 * mult,
      isPeakUtc: mult === 2,
      source: "model_table",
    };
  }

  if (m.includes("deepseek")) {
    const mult = !host || host.includes("deepseek.com") ? (isPeak ? 2 : 1) : 1;
    return {
      cacheHitPer1M: 0.003 * mult,
      inputPer1M: 0.15 * mult,
      outputPer1M: 0.6 * mult,
      isPeakUtc: mult === 2,
      source: "model_table",
    };
  }

  if (m.includes("gpt-4o-mini")) {
    return {
      cacheHitPer1M: 0.075,
      inputPer1M: 0.15,
      outputPer1M: 0.6,
      isPeakUtc: false,
      source: "model_table",
    };
  }

  if (m.includes("gpt-4o")) {
    return {
      cacheHitPer1M: 1.25,
      inputPer1M: 2.5,
      outputPer1M: 10.0,
      isPeakUtc: false,
      source: "model_table",
    };
  }

  return {
    cacheHitPer1M: 0.003,
    inputPer1M: 0.15,
    outputPer1M: 0.6,
    isPeakUtc: false,
    source: "fallback",
  };
}

export function extractUsageCacheHits(usage: unknown): number {
  if (!usage || typeof usage !== "object") return 0;
  const u = usage as {
    prompt_cache_hit_tokens?: unknown;
    prompt_tokens_details?: { cached_tokens?: unknown };
  };
  if (typeof u.prompt_cache_hit_tokens === "number" && Number.isFinite(u.prompt_cache_hit_tokens)) {
    return Math.max(0, u.prompt_cache_hit_tokens);
  }
  if (
    u.prompt_tokens_details &&
    typeof u.prompt_tokens_details.cached_tokens === "number" &&
    Number.isFinite(u.prompt_tokens_details.cached_tokens)
  ) {
    return Math.max(0, u.prompt_tokens_details.cached_tokens);
  }
  return 0;
}

export function calculateUsageCostUsd(
  usage: unknown,
  model: string,
  baseURL = "",
  accountId = 1,
  nowMs = Date.now()
): UsageCostBreakdown {
  if (!usage || typeof usage !== "object") {
    return { totalTokens: 0, promptTokens: 0, cacheHitTokens: 0, completionTokens: 0, costUsd: 0 };
  }
  const u = usage as {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    total_tokens?: unknown;
    cost?: unknown;
  };
  const promptTokens =
    typeof u.prompt_tokens === "number" && Number.isFinite(u.prompt_tokens)
      ? Math.max(0, u.prompt_tokens)
      : 0;
  const completionTokens =
    typeof u.completion_tokens === "number" && Number.isFinite(u.completion_tokens)
      ? Math.max(0, u.completion_tokens)
      : 0;
  const totalTokens =
    typeof u.total_tokens === "number" && Number.isFinite(u.total_tokens)
      ? Math.max(0, u.total_tokens)
      : promptTokens + completionTokens;
  const cacheHitTokens = Math.min(promptTokens, extractUsageCacheHits(usage));
  const cacheMissTokens = Math.max(0, promptTokens - cacheHitTokens);

  // Some providers (e.g. OpenRouter) include exact USD cost directly on usage.cost
  if (
    typeof u.cost === "number" &&
    Number.isFinite(u.cost) &&
    (u.cost > 0 || totalTokens === 0 || String(model ?? "").includes(":free"))
  ) {
    return {
      totalTokens,
      promptTokens,
      cacheHitTokens,
      completionTokens,
      costUsd: u.cost,
    };
  }

  const rates = resolveModelPricingPer1M(model, baseURL, accountId, nowMs);
  const costUsd =
    promptTokens > 0 || completionTokens > 0
      ? (cacheHitTokens * rates.cacheHitPer1M +
          cacheMissTokens * rates.inputPer1M +
          completionTokens * rates.outputPer1M) /
        1_000_000
      : (totalTokens * rates.inputPer1M) / 1_000_000;

  return {
    totalTokens,
    promptTokens,
    cacheHitTokens,
    completionTokens,
    costUsd: Number.isFinite(costUsd) && costUsd > 0 ? costUsd : 0,
  };
}

export function estimateLegacyTokensCostUsd(
  tokens: number,
  model: string,
  baseURL = "",
  accountId = 1,
  nowMs = Date.now()
): number {
  if (!Number.isFinite(tokens) || tokens <= 0) return 0;
  const rates = resolveModelPricingPer1M(model, baseURL, accountId, nowMs);
  // Estimasi campuran untuk pesan lama yang belum menyimpan pecahan cache hit / output:
  // ~70% cached input, ~22% uncached input, ~8% completion output.
  const blendedPer1M = 0.7 * rates.cacheHitPer1M + 0.22 * rates.inputPer1M + 0.08 * rates.outputPer1M;
  const est = (tokens * blendedPer1M) / 1_000_000;
  return Number.isFinite(est) && est > 0 ? est : 0;
}

export function formatUsdCost(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.0001) return `$${usd.toFixed(6).replace(/0+$/, "").replace(/\.$/, ".00")}`;
  if (usd < 0.01) return `$${usd.toFixed(5).replace(/0+$/, "").replace(/\.$/, ".00")}`;
  if (usd < 1) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
