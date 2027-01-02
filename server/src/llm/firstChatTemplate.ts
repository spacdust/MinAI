import { DEFAULT_ACCOUNT_SETTINGS } from "../database/db.js";
import { settingsRepo, type Lead } from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { formatCustomerCallName } from "../utils/customerName.js";
import { formatForWhatsApp } from "./outputSanitizer.js";
import {
  extractCatalogProductImages,
  isRealProductPhotoInquiry,
  type CatalogProductImageEntry,
} from "./promptBuilder.js";
import { loadPendingProductImage, type PendingProductImage } from "./tools.js";

export interface FirstChatTemplateEligibilityInput {
  accountId: number;
  userText: string;
  isCrm: boolean;
  leadStatus: string;
  leadJid: string;
  canAutoReplyAi: boolean;
  hasPriorBotOrAdminReply: boolean;
  orderCount: number;
}

export interface FirstChatTemplatePlan {
  bubble1Image?: PendingProductImage;
  bubble1ImageUrl?: string;
  bubble1Text: string;
  bubble2Text: string;
  csName: string;
}

const PREFILLED_ORDER_FORM_REGEX =
  /(?:nama\s*(?:pemesan|penerima|lengkap)?\s*:[\s\S]{1,120}(?:alamat|no\.?\s*(?:hp|wa)|jumlah|paket|pesanan)\s*:|jumlah\s*(?:pesanan|cup|order)\s*:)/i;

const NON_TEXT_MEDIA_ONLY_REGEX =
  /^\[Pelanggan mengirim (?:gambar\/media non-teks|stiker|audio\/voice note|dokumen|video)|^\[Lokasi diterima:/i;

const COMPLAINT_SIGNAL_REGEX =
  /\b(?:komplain|complain|rusak|basi|asam|kecut|busuk|kecewa|refund|belum\s+sampai|ga\s+sampai|nggak\s+sampai|gak\s+sampai|penipuan|bohong|kurang\s+lengkap|salah\s+kirim)\b/i;

function buildTextOnlyProductSummary(productsMarkdown: string): string {
  const catalogSection = productsMarkdown
    .replace(/(?:^|\n)##\s*Informasi Pengiriman[^\n]*[\s\S]*?(?=\n##\s+|$)/gi, "")
    .trim();
  const blocks = catalogSection.split(/\n(?=###\s+\d+\.)/);
  const parts: string[] = [];

  for (const block of blocks) {
    const headerMatch = block.match(/^###\s+\d+\.\s+(.+)/);
    if (!headerMatch) continue;
    const stockMatch = block.match(/\*\*Status Stok\*\*:\s*(.+)/i);
    if (stockMatch && /\bhabis\b/i.test(stockMatch[1])) continue;
    const name = headerMatch[1].trim();
    const lines = block
      .split("\n")
      .slice(1)
      .filter(
        (line) =>
          !/\*\*(?:Gambar Produk|Gambar Katalog|Foto Produk Asli|Gambar Produk Asli)\*\*:/i.test(
            line
          ) && !/\*\*Status Stok\*\*:/i.test(line)
      )
      .map((line) => line.replace(/^\s*-\s*\*\*Varian\*\*\s*:/i, "").trimEnd())
      .filter((line) => line.trim().length > 0);
    parts.push([`*${name}*`, ...lines].join("\n"));
    if (parts.length >= 2) break;
  }

  return parts.join("\n\n");
}

function pickCatalogEntry(
  entries: CatalogProductImageEntry[],
  userText: string,
  adTitle?: string | null
): CatalogProductImageEntry | undefined {
  if (entries.length === 0) return undefined;
  if (entries.length === 1) return entries[0];

  const haystack = `${userText} ${adTitle ?? ""}`.toLowerCase();
  const scored = entries.map((entry) => {
    const tokens = entry.name
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3);
    const score = tokens.reduce((sum, token) => sum + (haystack.includes(token) ? 1 : 0), 0);
    return { entry, score };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored[0].entry;
}

export function isEligibleForFirstChatTemplate(
  input: FirstChatTemplateEligibilityInput
): boolean {
  if (settingsRepo.get("first_chat_template_enabled", input.accountId) !== "true") {
    return false;
  }
  if (!input.canAutoReplyAi) return false;
  if (input.isCrm) return false;
  if (input.leadStatus === "WHITELIST") return false;
  if (input.leadJid.endsWith("@g.us")) return false;
  if (input.hasPriorBotOrAdminReply) return false;
  if (input.orderCount > 0) return false;

  const clean = input.userText.trim();
  if (!clean) return false;
  if (NON_TEXT_MEDIA_ONLY_REGEX.test(clean)) return false;
  if (PREFILLED_ORDER_FORM_REGEX.test(clean)) return false;
  if (COMPLAINT_SIGNAL_REGEX.test(clean)) return false;

  return true;
}

export function resolveFirstChatFollowUpText(params: {
  accountId: number;
  lead?: Pick<Lead, "custom_name" | "push_name"> | null;
  csName?: string;
}): { text: string; csName: string } {
  const csName = params.csName?.trim() || resolveAccountCsName(params.accountId);
  const rawStored = settingsRepo.get("first_chat_followup_text", params.accountId);
  const template = (
    rawStored === undefined ? DEFAULT_ACCOUNT_SETTINGS.first_chat_followup_text : rawStored
  )
    .replace(/\r\n/g, "\n")
    .trim();

  if (!template) {
    return { text: "", csName };
  }

  const allowWaName = settingsRepo.get("ai_greet_with_wa_name", params.accountId) === "true";
  const nameMode =
    settingsRepo.get("ai_name_call_mode", params.accountId) === "first" ? "first" : "full";
  const rawCustomerName =
    params.lead?.custom_name?.trim() ||
    (allowWaName ? params.lead?.push_name?.trim() || "" : "");
  const callName = rawCustomerName ? formatCustomerCallName(rawCustomerName, nameMode) : "Kak";

  const interpolated = replaceCsPlaceholder(template, csName).replace(
    /\{\{\s*(?:nama|name)\s*\}\}|\{(?:nama|name)\}/gi,
    callName
  );

  return {
    text: formatForWhatsApp(interpolated),
    csName,
  };
}

export function buildFirstChatTemplatePlan(params: {
  accountId: number;
  userText: string;
  adTitle?: string | null;
  lead?: Pick<Lead, "custom_name" | "push_name"> | null;
}): FirstChatTemplatePlan | null {
  const { accountId, userText, adTitle, lead } = params;
  const csName = resolveAccountCsName(accountId);
  const productsMd = getKnowledge(accountId).products;
  const entries = extractCatalogProductImages(productsMd);
  const catalogTemplate = (settingsRepo.get("catalog_caption_template", accountId) ?? "")
    .replace(/\r\n/g, "\n")
    .trim();

  const chosenEntry = pickCatalogEntry(entries, userText, adTitle);
  const wantsRealPhoto = isRealProductPhotoInquiry(userText);
  const chosenImageUrl = chosenEntry
    ? wantsRealPhoto && chosenEntry.realImageUrls.length > 0
      ? chosenEntry.realImageUrls[0]
      : chosenEntry.catalogImageUrl || chosenEntry.imageUrl
    : "";

  const bubble1RawText =
    catalogTemplate ||
    chosenEntry?.summary ||
    buildTextOnlyProductSummary(productsMd);
  const bubble1Text = bubble1RawText
    ? formatForWhatsApp(replaceCsPlaceholder(bubble1RawText, csName))
    : "";

  let bubble1Image: PendingProductImage | undefined;
  let resolvedImageUrl: string | undefined;
  if (chosenImageUrl) {
    const loaded = loadPendingProductImage(chosenImageUrl, bubble1Text || undefined);
    if (loaded.image) {
      bubble1Image = loaded.image;
      resolvedImageUrl = loaded.image.mediaUrl;
    }
  }

  const { text: bubble2Text } = resolveFirstChatFollowUpText({
    accountId,
    lead,
    csName,
  });

  if (!bubble1Image && !bubble1Text && !bubble2Text) {
    return null;
  }

  return {
    ...(bubble1Image ? { bubble1Image } : {}),
    ...(resolvedImageUrl ? { bubble1ImageUrl: resolvedImageUrl } : {}),
    bubble1Text,
    bubble2Text,
    csName,
  };
}
