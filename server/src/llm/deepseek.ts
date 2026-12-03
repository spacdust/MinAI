import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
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
} from "./promptBuilder.js";
import { DEEPSEEK_TOOLS, executeToolCall, type PendingProductImage } from "./tools.js";

export const DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com";

export function formatForWhatsApp(text: string): string {
  return text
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
  adTitle?: string
): Promise<{ reply: string; tokensUsed: number; model: string }> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new Error("API Key belum diisi di Pengaturan atau .env");
  }

  const client = createLlmClient(apiKey, baseURL);
  const systemPrompt = buildStaticSystemPrompt();
  const contextLine = adTitle?.trim()
    ? `Customer ini masuk dari iklan Facebook: "${adTitle.trim()}".`
    : "Customer ini masuk via chat langsung.";

  const response = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "system", content: `=== SIMULASI TEST ===\n${contextLine}` },
      { role: "user", content: userMessage },
    ],
    temperature: 0.4,
    max_tokens: 600,
  });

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

  try {
    for (let round = 0; round < 3; round++) {
      const response = await client.chat.completions.create({
        model,
        messages,
        tools: DEEPSEEK_TOOLS,
        temperature: 0.4,
        max_tokens: 600,
      });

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
      const firstImg = pendingImages[0];
      const waMessageId = await sendWhatsAppImage(
        payload.jid,
        firstImg.buffer,
        finalReply || undefined
      );
      const savedReply = messageRepo.create({
        leadId: lead.id,
        waMessageId,
        senderType: "bot",
        messageType: "image",
        content: finalReply || "📷 Foto",
        mediaUrl: firstImg.mediaUrl,
        mediaMime: firstImg.mediaMime,
        tokensUsed: totalTokens,
      });
      io.emit("chat:message", { leadId: lead.id, message: savedReply });

      for (const extraImg of pendingImages.slice(1)) {
        const extraId = await sendWhatsAppImage(payload.jid, extraImg.buffer);
        const savedExtra = messageRepo.create({
          leadId: lead.id,
          waMessageId: extraId,
          senderType: "bot",
          messageType: "image",
          content: "📷 Foto",
          mediaUrl: extraImg.mediaUrl,
          mediaMime: extraImg.mediaMime,
        });
        io.emit("chat:message", { leadId: lead.id, message: savedExtra });
      }
    } else {
      const waMessageId = await sendWhatsAppText(payload.jid, finalReply, true);
      const savedReply = messageRepo.create({
        leadId: lead.id,
        waMessageId,
        senderType: "bot",
        messageType: "text",
        content: finalReply,
        tokensUsed: totalTokens,
      });
      io.emit("chat:message", { leadId: lead.id, message: savedReply });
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
    { role: "system", content: buildStaticSystemPrompt() },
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

  const response = await client.chat.completions.create({
    model,
    messages,
    temperature: 0.5,
    max_tokens: 220,
  });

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
  lead?: Lead
): Promise<{ text: string; tokensUsed: number }> {
  const { apiKey, baseURL, model } = resolveLlmConfig();
  if (!apiKey) {
    throw new Error("API Key LLM belum diisi");
  }

  const client = createLlmClient(apiKey, baseURL);
  const recentMessages = lead ? messageRepo.getRecentForContext(lead.id, 10) : [];
  const history: ChatCompletionMessageParam[] = recentMessages.map((m) => ({
    role: m.sender_type === "customer" ? "user" : "assistant",
    content: m.content,
  }));

  const messages: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt() },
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

  const response = await client.chat.completions.create({
    model,
    messages,
    temperature: 0.6,
    max_tokens: 220,
  });

  const text = formatForWhatsApp(response.choices[0]?.message?.content ?? "");
  return {
    text,
    tokensUsed: response.usage?.total_tokens ?? 0,
  };
}
