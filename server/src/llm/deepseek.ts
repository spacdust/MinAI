import OpenAI from "openai";
import type {
  ChatCompletion,
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from "openai/resources/chat/completions";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import { leadRepo, messageRepo, settingsRepo, type Lead } from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { sendWhatsAppImage, sendWhatsAppText } from "../whatsapp/client.js";
import type { DebouncedPayload } from "../whatsapp/debouncer.js";
import {
  buildDeepSeekMessages,
  buildDynamicLeadContext,
  buildStaticSystemPrompt,
  resolveCrmCatalogPromptOptions,
} from "./promptBuilder.js";
import { DEEPSEEK_TOOLS, executeToolCall, type PendingProductImage } from "./tools.js";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export function formatForWhatsApp(text: string): string {
  return text
    .replace(/^\s*\[(?:Admin Manusia|Admin|Bot|AI|CS|Pelanggan)\]\s*:\s*/i, "")
    .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
    .replace(/^#{1,6}\s+(.+)$/gm, "*$1*")
    .trim();
}

export interface ResolvedLlmConfig {
  apiKey: string;
  baseURL: string;
  model: string;
}

export function resolveLlmConfig(override?: {
  apiKey?: string;
  baseUrl?: string;
}): ResolvedLlmConfig {
  const settings = settingsRepo.getAll();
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

function createLlmClient(apiKey: string, baseURL: string): OpenAI {
  return new OpenAI({
    apiKey,
    baseURL,
  });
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

export async function testKnowledgeChat(
  userMessage: string,
  adTitle?: string,
  accountId = 1
): Promise<{ reply: string; tokensUsed: number; model: string }> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new Error("API Key belum diisi di Pengaturan atau .env");
  }

  const client = createLlmClient(apiKey, baseURL);
  const llmParams = settingsRepo.getLlmParams(accountId);
  const systemPrompt = buildStaticSystemPrompt({ accountId });
  const contextLine = adTitle?.trim()
    ? `Customer ini masuk dari iklan Facebook: "${adTitle.trim()}".`
    : "Customer ini masuk via chat langsung.";

  const response = await createCompletionWithGuard(
    client,
    {
      model,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "system", content: `=== SIMULASI TEST ===\n${contextLine}` },
        { role: "user", content: userMessage },
      ],
      temperature: llmParams.temperature,
      max_tokens: llmParams.maxTokens,
    },
    "high"
  );

  return {
    reply: formatForWhatsApp(response.choices[0]?.message?.content ?? ""),
    tokensUsed: response.usage?.total_tokens ?? 0,
    model,
  };
}

export async function processCustomerMessage(
  payload: DebouncedPayload,
  io: SocketIOServer
): Promise<void> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    logger.warn("API Key DeepSeek belum diisi di Pengaturan atau .env — pesan tidak dibalas otomatis");
    return;
  }

  const client = createLlmClient(apiKey, baseURL);
  const lead = leadRepo.findById(payload.leadId);
  if (!lead) return;
  const accountId = lead.account_id ?? payload.accountId ?? 1;

  if (leadRepo.isCurrentlyPaused(lead)) {
    logger.debug({ leadId: lead.id }, "Lead paused before LLM call, skipping");
    return;
  }

  const recentMessages = messageRepo.getRecentForContext(lead.id, 14);
  const messages: ChatCompletionMessageParam[] = buildDeepSeekMessages(
    lead,
    recentMessages,
    payload.combinedText
  );

  let totalTokens = 0;
  let finalReply = "";
  const pendingImages: PendingProductImage[] = [];
  const llmParams = settingsRepo.getLlmParams(accountId);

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

      totalTokens += response.usage?.total_tokens ?? 0;
      const choice = response.choices[0];
      const msg = choice?.message;
      if (!msg) break;

      if (msg.tool_calls && msg.tool_calls.length > 0) {
        messages.push(msg);
        for (const tc of msg.tool_calls) {
          if (tc.type !== "function") continue;
          const toolResult = await executeToolCall(
            tc.function.name,
            tc.function.arguments,
            { lead, io, pendingImages }
          );
          messages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: toolResult,
          });
        }
        continue;
      }

      finalReply = formatForWhatsApp(msg.content ?? "");
      break;
    }

    if (!finalReply && pendingImages.length === 0) {
      logger.warn({ leadId: lead.id }, "DeepSeek returned empty response");
      return;
    }

    if (pendingImages.length > 0) {
      const hasPerImageCaptions = pendingImages.some((img) => Boolean(img.caption?.trim()));

      if (hasPerImageCaptions) {
        for (let idx = 0; idx < pendingImages.length; idx++) {
          const img = pendingImages[idx];
          const captionText = img.caption ? formatForWhatsApp(img.caption) : undefined;
          const waMessageId = await sendWhatsAppImage(payload.jid, img.buffer, captionText, accountId);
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
          });
          io.emit("chat:message", { accountId, leadId: lead.id, message: savedImgMsg });
        }

        if (finalReply.trim()) {
          const waMessageId = await sendWhatsAppText(payload.jid, finalReply, true, accountId);
          const savedReply = messageRepo.create({
            accountId,
            leadId: lead.id,
            waMessageId,
            senderType: "bot",
            messageType: "text",
            content: finalReply,
            tokensUsed: totalTokens,
          });
          io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });
        }
      } else {
        const firstImg = pendingImages[0];
        const waMessageId = await sendWhatsAppImage(
          payload.jid,
          firstImg.buffer,
          finalReply || undefined,
          accountId
        );
        const savedReply = messageRepo.create({
          accountId,
          leadId: lead.id,
          waMessageId,
          senderType: "bot",
          messageType: "image",
          content: finalReply || "📷 Foto",
          mediaUrl: firstImg.mediaUrl,
          mediaMime: firstImg.mediaMime,
          tokensUsed: totalTokens,
        });
        io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });

        for (const extraImg of pendingImages.slice(1)) {
          const extraId = await sendWhatsAppImage(payload.jid, extraImg.buffer, undefined, accountId);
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
      }
    } else {
      const waMessageId = await sendWhatsAppText(payload.jid, finalReply, true, accountId);
      const savedReply = messageRepo.create({
        accountId,
        leadId: lead.id,
        waMessageId,
        senderType: "bot",
        messageType: "text",
        content: finalReply,
        tokensUsed: totalTokens,
      });
      io.emit("chat:message", { accountId, leadId: lead.id, message: savedReply });
    }
    logger.info(
      { leadId: lead.id, model, tokensUsed: totalTokens },
      "DeepSeek reply sent via WhatsApp"
    );
  } catch (err) {
    logger.error({ err, leadId: lead.id }, "Error processing message with DeepSeek");
  }
}

export async function generateFollowUpMessage(
  lead: Lead,
  layerIndex: number,
  guideline?: string
): Promise<{ text: string; tokensUsed: number }> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi");
  }

  const client = createLlmClient(apiKey, baseURL);
  const recentMessages = messageRepo.getRecentForContext(lead.id, 14);
  const history: ChatCompletionMessageParam[] = recentMessages.map((m) => ({
    role: m.sender_type === "customer" ? "user" : "assistant",
    content: m.content,
  }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt({ accountId: lead.account_id ?? 1 }) },
    { role: "system", content: buildDynamicLeadContext(lead, "") },
    ...history,
    {
      role: "system",
      content: [
        `=== TUGAS FOLLOW-UP LAYER #${layerIndex + 1} ===`,
        "Pelanggan belum membalas chat terakhirmu.",
        "Buat 1 pesan follow-up WhatsApp yang singkat (1-3 kalimat), ramah, natural, dan langsung nyambung dengan konteks/pertanyaan terakhir pelanggan.",
        "Jangan mengulang salam pembuka panjang atau daftar harga lengkap kecuali memang relevan dengan konteks terakhir.",
        guideline?.trim()
          ? `Arahan khusus layer ini: ${guideline.trim()}`
          : "Tanyakan dengan ramah apakah ada yang masih ingin ditanyakan atau mau dilanjutkan ke pemesanan.",
      ].join("\n"),
    },
  ];

  const llmParams = settingsRepo.getLlmParams(lead.account_id ?? 1);
  const response = await createCompletionWithGuard(
    client,
    {
      model,
      messages,
      temperature: llmParams.temperature,
      max_tokens: llmParams.followUpMaxTokens,
    },
    "normal"
  );

  const text = formatForWhatsApp(response.choices[0]?.message?.content ?? "");
  return {
    text,
    tokensUsed: response.usage?.total_tokens ?? 0,
  };
}

export async function generateCrmMessage(
  contactName: string,
  phone: string,
  dayNumber: number,
  guideline?: string,
  lead?: Lead,
  accountIdOverride?: number
): Promise<{ text: string; tokensUsed: number }> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi");
  }

  const client = createLlmClient(apiKey, baseURL);
  const resolvedAccountId = accountIdOverride ?? lead?.account_id ?? 1;
  const catalogOptions = resolveCrmCatalogPromptOptions(resolvedAccountId, true);
  const recentMessages = lead ? messageRepo.getRecentForContext(lead.id, 10) : [];
  const history: ChatCompletionMessageParam[] = recentMessages.map((m) => ({
    role: m.sender_type === "customer" ? "user" : "assistant",
    content: m.content,
  }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt(catalogOptions) },
    ...(lead
      ? [{ role: "system" as const, content: buildDynamicLeadContext(lead, "") }]
      : []),
    ...history,
    {
      role: "system",
      content: [
        `=== TUGAS CRM REPEAT ORDER (HARI KE-${dayNumber}) ===`,
        `Nama Customer: ${contactName || "Kak"} (${phone})`,
        `Ini adalah pesan CRM berkala hari ke-${dayNumber} setelah pembelian/interaksi terakhir.`,
        "Buat 1 pesan WhatsApp yang hangat, personal, singkat (1-3 kalimat), tidak terasa seperti spam robot, dan sesuai gaya bahasa CS toko.",
        guideline?.trim()
          ? `Arahan khusus CRM tahap ini: ${guideline.trim()}`
          : "Sapa dengan ramah dan tanyakan kabar atau tawarkan repeat order.",
      ].join("\n"),
    },
  ];

  const llmParams = settingsRepo.getLlmParams(resolvedAccountId);
  const response = await createCompletionWithGuard(
    client,
    {
      model,
      messages,
      temperature: llmParams.temperature,
      max_tokens: llmParams.followUpMaxTokens,
    },
    "normal"
  );

  const text = formatForWhatsApp(response.choices[0]?.message?.content ?? "");
  return {
    text,
    tokensUsed: response.usage?.total_tokens ?? 0,
  };
}
