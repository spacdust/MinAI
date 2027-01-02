import fs from "node:fs";
import path from "node:path";
import type { ChatCompletionTool } from "openai/resources/chat/completions";
import type { Server as SocketIOServer } from "socket.io";
import { evaluateLeadPolicy } from "../automation/policyGate.js";
import {
  crmRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  orderRepo,
  settingsRepo,
  type Lead,
  type LeadStatus,
} from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { logger } from "../utils/logger.js";
import { notifyAccountAdmins } from "../whatsapp/adminNotify.js";
import { maybeAutoForwardOrderToCourierGroup } from "../whatsapp/courierGroup.js";
import {
  getWaState,
  sendWhatsAppImage,
  sendWhatsAppText,
  syncAssignChatLabel,
} from "../whatsapp/client.js";
import { applyAutoLabelRules } from "../whatsapp/autoLabeler.js";
import { maybeAutoSaveLeadContact } from "../whatsapp/contactSync.js";
import { getKnowledge } from "../knowledge/loader.js";
import { hasActiveTimedBroadcastPromo } from "../llm/catalogRules.js";
import { getMediaDir } from "../whatsapp/media.js";
import { formatForWhatsApp, hasCorruptedLlmOutput } from "./deepseek.js";
import {
  extractCatalogProductImages,
  isRealProductPhotoInquiry,
  resolveLeadCatalogPromptOptions,
} from "./promptBuilder.js";

export const DEEPSEEK_TOOLS: ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "save_order",
      description:
        "Simpan pesanan customer ke database setelah nama penerima, no WA, alamat lengkap, dan rincian produk/jumlah sudah lengkap.",
      parameters: {
        type: "object",
        properties: {
          customer_name: { type: "string", description: "Nama penerima pesanan" },
          phone: { type: "string", description: "Nomor WhatsApp / HP aktif penerima" },
          address: { type: "string", description: "Alamat lengkap pengiriman" },
          items_summary: { type: "string", description: "Rincian produk dan jumlah" },
          notes: { type: "string", description: "Catatan tambahan pesanan (opsional)" },
        },
        required: ["customer_name", "phone", "address", "items_summary"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_customer_name",
      description:
        "Simpan atau perbarui nama asli pelanggan/penerima segera setelah pelanggan menyebutkan namanya atau mengisi Nama Penerima.",
      parameters: {
        type: "object",
        properties: {
          customer_name: { type: "string", description: "Nama asli pelanggan atau penerima" },
        },
        required: ["customer_name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_lead_status",
      description: "Perbarui status funnel customer sesuai progres percakapan.",
      parameters: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["ASKING", "INTERESTED", "CLOSING", "ORDERED"],
            description: "Status funnel terbaru",
          },
        },
        required: ["status"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "assign_chat_label",
      description:
        "Pasang Daftar/Label WhatsApp ke chat pelanggan ini sesuai nama daftar yang tersedia (misal: Prospek, Orderan baru, Menunggu pembayaran).",
      parameters: {
        type: "object",
        properties: {
          label_name: { type: "string", description: "Nama daftar WhatsApp yang tersedia" },
        },
        required: ["label_name"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "pause_followup",
      description:
        "Jeda Follow-Up otomatis untuk pelanggan ini jika pelanggan dengan jelas menunda, menolak halus, atau salah kirim (misalnya bilang pending dulu, nanti saja, belum minat, tidak jadi, atau salah kirim), agar sistem tidak mengirim pesan Follow-Up berulang.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", description: "Alasan singkat jeda Follow-Up" },
        },
        required: ["reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "escalate_to_human",
      description:
        "Alihkan percakapan ke admin manusia dan pause bot jika customer komplain, minta negosiasi khusus, atau bertanya hal di luar product knowledge.",
      parameters: {
        type: "object",
        properties: {
          reason: { type: "string", description: "Alasan eskalasi ke admin manusia" },
        },
        required: ["reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "send_product_image",
      description:
        "HANYA panggil tool ini jika pelanggan benar-benar menanyakan harga, cek harga, katalog, daftar produk, menu, varian, atau foto/penampakan produk yang memiliki path gambar (/api/media/...) di PRODUCT KNOWLEDGE. Jika pelanggan meminta foto produk asli/penampakan/bentuknya, pilih path `Foto Produk Asli` (bukan gambar katalog); jika pelanggan menanyakan harga/katalog/pricelist, pilih path `Gambar Produk` (katalog). DILARANG keras memanggil tool ini jika pelanggan hanya menyapa santai, bercanda, atau bertanya di luar topik toko (seperti soal matematika atau tebak-tebakan).",
      parameters: {
        type: "object",
        properties: {
          image_url: {
            type: "string",
            description: "Path Gambar dari PRODUCT KNOWLEDGE (contoh: /api/media/...)",
          },
          caption: {
            type: "string",
            description:
              "Isi/rincian khusus produk ini (nama produk, harga/varian, deskripsi singkat) untuk dikirim bersama gambar ini dalam 1 bubble. Gunakan format WhatsApp (*tebal* 1 bintang).",
          },
        },
        required: ["image_url"],
      },
    },
  },
];

export interface PendingProductImage {
  buffer: Buffer;
  mediaUrl: string;
  mediaMime: string;
  caption?: string;
}

const PRODUCT_IMAGE_MIME_MAP: Record<string, string> = {
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
};

export function loadPendingProductImage(
  rawUrl: string,
  caption?: string
): { image?: PendingProductImage; error?: string } {
  const cleanUrl = String(rawUrl ?? "").trim();
  if (!cleanUrl.startsWith("/api/media/")) {
    return { error: "URL gambar produk tidak valid" };
  }
  const fileName = path.basename(cleanUrl);
  const filePath = path.join(getMediaDir(), fileName);
  if (!fs.existsSync(filePath)) {
    return { error: "File gambar produk tidak ditemukan" };
  }
  const buffer = fs.readFileSync(filePath);
  const ext = path.extname(fileName).toLowerCase();
  const mediaMime = PRODUCT_IMAGE_MIME_MAP[ext] ?? "image/jpeg";
  const mediaUrl = `/api/media/${fileName}`;
  const cleanCaption = caption?.trim() ?? "";
  return {
    image: {
      buffer,
      mediaUrl,
      mediaMime,
      ...(cleanCaption ? { caption: cleanCaption } : {}),
    },
  };
}

export async function executeToolCall(
  toolName: string,
  rawArgs: string,
  ctx: { lead: Lead; io: SocketIOServer; pendingImages?: PendingProductImage[] }
): Promise<string> {
  const accountId = ctx.lead.account_id ?? 1;
  let args: Record<string, unknown> = {};
  try {
    args = JSON.parse(rawArgs || "{}") as Record<string, unknown>;
  } catch {
    return JSON.stringify({ ok: false, error: "Invalid JSON arguments" });
  }

  if (toolName === "save_order") {
    const customerName = String(args.customer_name ?? ctx.lead.push_name ?? "").trim();
    const phone = String(args.phone ?? ctx.lead.phone).trim();
    const address = String(args.address ?? "").trim();
    const itemsSummary = String(args.items_summary ?? "").trim();
    const notes = String(args.notes ?? "").trim();

    if (!customerName || !address || !itemsSummary) {
      return JSON.stringify({
        ok: false,
        error: "Data pesanan belum lengkap (nama, alamat, atau rincian produk kosong).",
      });
    }

    const isCrmOrder = crmRepo.isCrmLead(ctx.lead.id, phone, accountId);

    const normField = (v: string): string =>
      v.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
    const latest = orderRepo.findLatestForLead(ctx.lead.id, phone, accountId);
    const latestMs = latest ? Date.parse(`${latest.created_at.replace(" ", "T")}Z`) : NaN;
    const ageMs = Number.isFinite(latestMs) ? Date.now() - latestMs : Infinity;
    const isDuplicatePending =
      Boolean(latest) &&
      latest!.status === "PENDING" &&
      ageMs >= 0 &&
      (ageMs < 5 * 60_000 ||
        (ageMs < 30 * 60_000 && normField(latest!.address) === normField(address)));

    let wasCreated = false;
    let order = latest;
    if (isDuplicatePending && latest) {
      order =
        orderRepo.update(latest.id, {
          customerName,
          address,
          itemsSummary,
          notes: notes || latest.notes,
        }) ?? latest;
    } else {
      order = orderRepo.create({
        accountId,
        leadId: ctx.lead.id,
        customerName,
        phone,
        address,
        itemsSummary,
        notes,
      });
      wasCreated = true;
    }

    if (ctx.lead.status !== "WHITELIST") {
      leadRepo.updateCustomName(ctx.lead.id, customerName);
      leadRepo.updateStatus(ctx.lead.id, "CLOSING");
    }
    if (ctx.lead.broadcast_promo_active && !hasActiveTimedBroadcastPromo(accountId, ctx.lead)) {
      leadRepo.setBroadcastPromoActive(ctx.lead.id, false);
    }
    const orderCount = orderRepo.countForLead(ctx.lead.id);
    if (ctx.lead.status !== "WHITELIST") {
      await applyAutoLabelRules(ctx.lead.id, "on_order", { orderCount });
      await applyAutoLabelRules(ctx.lead.id, "on_status", { status: "CLOSING" });
    }
    if (wasCreated) {
      void maybeAutoForwardOrderToCourierGroup(accountId, order, ctx.lead, ctx.io);
    }
    void maybeAutoSaveLeadContact(ctx.lead.id, "on_order", {
      overrideName: customerName,
      io: ctx.io,
    });
    void maybeAutoSaveLeadContact(ctx.lead.id, "on_name_known", {
      overrideName: customerName,
      io: ctx.io,
    });

    const autoHandoverOrder = settingsRepo.get("auto_handover_on_order", accountId) !== "false";
    if (autoHandoverOrder) {
      const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
      leadRepo.setPaused(ctx.lead.id, true, pauseMinutes);
      ctx.io.emit("bot:escalation", {
        accountId,
        leadId: ctx.lead.id,
        phone: ctx.lead.phone,
        reason: `Order baru lengkap (${itemsSummary}) — dialihkan ke admin`,
      });
      notifyAccountAdmins(
        accountId,
        isCrmOrder ? "admin_notify_template_crm_order" : "admin_notify_template_order",
        {
          nama: customerName,
          phone,
          pesanan: itemsSummary,
          alamat: address,
        },
        isCrmOrder ? "crm_order" : "order"
      );
    }

    const autoOrderLabelName = settingsRepo.get("auto_label_on_order_name", accountId)?.trim();
    if (autoOrderLabelName) {
      const orderLabel = labelRepo.findByName(autoOrderLabelName, accountId);
      if (orderLabel) {
        await syncAssignChatLabel(ctx.lead.jid, ctx.lead.id, orderLabel.id, true, false, accountId).catch((err) =>
          logger.warn({ err, accountId, leadId: ctx.lead.id }, "Failed to auto-apply order label")
        );
      }
    }

    const updatedLead = leadRepo.findById(ctx.lead.id);
    ctx.io.emit(wasCreated ? "order:created" : "order:updated", { accountId, order });
    ctx.io.emit("crm:updated", { accountId, source: "order" });
    if (updatedLead) {
      ctx.io.emit("lead:updated", {
        accountId,
        lead: { ...updatedLead, labels: labelRepo.getForLead(ctx.lead.id) },
      });
    }

    logger.info({ orderId: order.id, leadId: ctx.lead.id, autoHandoverOrder, deduplicated: !wasCreated }, "Order saved via DeepSeek tool");
    logActivity({
      accountId,
      actor: "bot",
      category: "order",
      action: "save_order",
      summary: wasCreated
        ? `Bot mencatat Order #${order.id} untuk ${customerName} (${itemsSummary})`
        : `Bot memperbarui Order #${order.id} (deduplikasi form) untuk ${customerName} (${itemsSummary})`,
      target: phone,
      detail: autoHandoverOrder ? "Auto-handover ke admin" : undefined,
    });
    return JSON.stringify({
      ok: true,
      orderId: order.id,
      deduplicated: !wasCreated,
      handedOverToAdmin: autoHandoverOrder,
    });
  }

  if (toolName === "update_customer_name") {
    const customerName = String(args.customer_name ?? "").trim();
    if (!customerName) {
      return JSON.stringify({ ok: false, error: "Nama pelanggan kosong" });
    }
    if (ctx.lead.status === "WHITELIST") {
      return JSON.stringify({ ok: false, error: "Kontak WHITELIST terkunci dari perubahan otomatis" });
    }
    const updatedLead = leadRepo.updateCustomName(ctx.lead.id, customerName);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { accountId, lead: updatedLead });
    }
    void maybeAutoSaveLeadContact(ctx.lead.id, "on_name_known", {
      overrideName: customerName,
      io: ctx.io,
    });
    return JSON.stringify({ ok: true, customer_name: customerName });
  }

  if (toolName === "update_lead_status") {
    const status = String(args.status ?? "ASKING") as LeadStatus;
    const allowed: LeadStatus[] = ["ASKING", "INTERESTED", "CLOSING", "ORDERED"];
    if (!allowed.includes(status)) {
      return JSON.stringify({ ok: false, error: "Status tidak valid" });
    }

    if (ctx.lead.status === "WHITELIST") {
      return JSON.stringify({ ok: false, error: "Status WHITELIST terkunci dari perubahan otomatis" });
    }
    leadRepo.updateStatus(ctx.lead.id, status);
    void applyAutoLabelRules(ctx.lead.id, "on_status", { status });
    const updatedLead = leadRepo.findById(ctx.lead.id);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { accountId, lead: updatedLead });
    }
    return JSON.stringify({ ok: true, status });
  }

  if (toolName === "assign_chat_label") {
    const labelName = String(args.label_name ?? "").trim();
    const label = labelRepo.findByName(labelName, accountId);
    if (!label) {
      return JSON.stringify({ ok: false, error: `Daftar '${labelName}' tidak ditemukan` });
    }
    await syncAssignChatLabel(ctx.lead.jid, ctx.lead.id, label.id, true, false, accountId);
    return JSON.stringify({ ok: true, label: label.name });
  }

  if (toolName === "pause_followup") {
    const reason = String(args.reason ?? "Pelanggan menunda atau menolak halus").trim();
    const updatedLead = leadRepo.setFollowUpPaused(ctx.lead.id, true);
    if (updatedLead) {
      ctx.io.emit("lead:updated", {
        accountId,
        lead: { ...updatedLead, labels: labelRepo.getForLead(ctx.lead.id) },
      });
    }
    logActivity({
      accountId,
      actor: "bot",
      category: "followup",
      action: "pause_followup",
      summary: `AI menjeda Follow-Up untuk ${ctx.lead.custom_name || ctx.lead.push_name || ctx.lead.phone}`,
      target: ctx.lead.phone,
      detail: reason,
    });
    return JSON.stringify({ ok: true, followupPaused: true });
  }

  if (toolName === "escalate_to_human") {
    const reason = String(args.reason ?? "Permintaan eskalasi customer");
    const pauseMinutes = settingsRepo.getAutoPauseMinutes(accountId);
    const isCrm = evaluateLeadPolicy(accountId, ctx.lead).isCrm;
    const nextStatus: LeadStatus = isCrm ? "CRM_NEED_HUMAN" : "NEED_HUMAN";

    leadRepo.updateStatus(ctx.lead.id, nextStatus);
    void applyAutoLabelRules(ctx.lead.id, "on_status", { status: nextStatus });
    const updatedLead = leadRepo.setPaused(ctx.lead.id, true, pauseMinutes);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { accountId, lead: updatedLead });
    }
    ctx.io.emit("bot:escalation", {
      accountId,
      leadId: ctx.lead.id,
      phone: ctx.lead.phone,
      reason,
    });

    notifyAccountAdmins(
      accountId,
      isCrm ? "admin_notify_template_crm_escalation" : "admin_notify_template_escalation",
      {
        nama: ctx.lead.custom_name ?? ctx.lead.push_name ?? ctx.lead.phone,
        phone: ctx.lead.phone,
        alasan: reason,
      },
      isCrm ? "crm_escalation" : "escalation"
    );

    logger.info({ leadId: ctx.lead.id, reason }, "Lead escalated to human");
    logActivity({
      accountId,
      actor: "bot",
      category: "chat",
      action: "escalate_to_human",
      summary: `Bot mengalihkan ${ctx.lead.custom_name || ctx.lead.push_name || ctx.lead.phone} ke Admin (${nextStatus})`,
      target: ctx.lead.phone,
      detail: reason,
    });
    return JSON.stringify({ ok: true, paused: true, reason });
  }

  if (toolName === "send_product_image") {
    const rawCaption = typeof args.caption === "string" ? args.caption.trim() : "";
    const caption =
      rawCaption && !hasCorruptedLlmOutput(rawCaption) ? formatForWhatsApp(rawCaption) : "";
    const recentCust = messageRepo
      .getRecentForContext(ctx.lead.id, 3)
      .filter((m) => m.sender_type === "customer");
    const lastCustomerText = recentCust[recentCust.length - 1]?.content ?? "";
    const hasProductAsk =
      isRealProductPhotoInquiry(lastCustomerText) ||
      /\b(harga|pricelist|list|katalog|menu|varian|foto|gambar|produk|promo|diskon|paket|cup|box|ongkir|order|pesan|beli|penampakan|realpic)\b/i.test(
        lastCustomerText
      );
    const captionHasCatalogPrice = /(?:\brp\s*\d|\d+[.,]000|\bdaftar\s+(?:produk|harga)\b)/i.test(
      caption
    );
    if (!hasProductAsk && !captionHasCatalogPrice) {
      logger.info(
        { leadId: ctx.lead.id },
        "Blocked off-topic send_product_image call (no product/price ask or catalog caption)"
      );
      return JSON.stringify({
        ok: false,
        error:
          "Pelanggan tidak sedang menanyakan harga, katalog, atau foto produk. Balas dengan teks biasa tanpa mengirim gambar.",
      });
    }
    let resolvedRequestedUrl = String(args.image_url ?? "").trim();
    const isCrm = crmRepo.isCrmLead(ctx.lead.id, ctx.lead.phone, accountId);
    const crmContact = isCrm ? crmRepo.findForLead(ctx.lead.id, ctx.lead.phone, accountId) : undefined;
    const catalogOpts = resolveLeadCatalogPromptOptions(accountId, ctx.lead, {
      isCrmCustomer: isCrm,
      activeCrmLayer: crmContact?.crm_step ?? 0,
    });
    const activeProductsMd = catalogOpts.useCustomProducts
      ? catalogOpts.customProductsMarkdown ?? ""
      : getKnowledge(accountId).products;
    const catalogEntries = extractCatalogProductImages(activeProductsMd);
    const wantsRealPhoto = isRealProductPhotoInquiry(lastCustomerText);
    const matchedEntry = catalogEntries.find(
      (e) =>
        e.catalogImageUrl === resolvedRequestedUrl ||
        e.realImageUrls.includes(resolvedRequestedUrl) ||
        e.imageUrl === resolvedRequestedUrl
    );
    if (matchedEntry) {
      if (wantsRealPhoto && matchedEntry.realImageUrls.length > 0) {
        if (!matchedEntry.realImageUrls.includes(resolvedRequestedUrl)) {
          resolvedRequestedUrl = matchedEntry.realImageUrls[0];
        }
      } else if (!wantsRealPhoto && matchedEntry.catalogImageUrl) {
        resolvedRequestedUrl = matchedEntry.catalogImageUrl;
      }
    }
    const isCatalogImageSend =
      !wantsRealPhoto &&
      (!matchedEntry ||
        matchedEntry.catalogImageUrl === resolvedRequestedUrl ||
        !matchedEntry.realImageUrls.includes(resolvedRequestedUrl));
    const catalogTemplate =
      !catalogOpts.useCustomProducts && isCatalogImageSend && catalogEntries.length <= 1
        ? replaceCsPlaceholder(
            (settingsRepo.get("catalog_caption_template", accountId) ?? "")
              .replace(/\r\n/g, "\n")
              .trim(),
            resolveAccountCsName(accountId)
          )
        : "";
    const effectiveCaption = catalogTemplate || caption;

    const loaded = loadPendingProductImage(resolvedRequestedUrl, effectiveCaption);
    if (!loaded.image) {
      return JSON.stringify({ ok: false, error: loaded.error ?? "Gambar produk tidak tersedia" });
    }
    if (getWaState(accountId).status !== "connected") {
      return JSON.stringify({ ok: false, error: "WhatsApp belum terhubung" });
    }
    const { buffer, mediaUrl, mediaMime } = loaded.image;

    if (ctx.pendingImages) {
      if (!ctx.pendingImages.some((img) => img.mediaUrl === mediaUrl)) {
        ctx.pendingImages.push(loaded.image);
      }
      if (wantsRealPhoto && matchedEntry && matchedEntry.realImageUrls.length > 1) {
        for (const extraRealUrl of matchedEntry.realImageUrls) {
          if (ctx.pendingImages.some((img) => img.mediaUrl === extraRealUrl)) continue;
          const extraLoaded = loadPendingProductImage(extraRealUrl);
          if (extraLoaded.image) {
            ctx.pendingImages.push(extraLoaded.image);
          }
        }
      }
      logger.info({ leadId: ctx.lead.id, mediaUrl, hasCaption: Boolean(effectiveCaption) }, "Queued product image for reply");
      return JSON.stringify({
        ok: true,
        queued: true,
        note: catalogTemplate
          ? "Gambar + Template Teks Katalog sudah masuk antrean sebagai Bubble 1 yang lengkap. JANGAN menulis 'Ini katalognya...', 'Ini daftar harga...', atau kalimat pengantar katalog lagi. Cukup tulis HANYA 1 pertanyaan lanjutan singkat maksimal 12 kata (mis. menanyakan kecamatan jika belum diketahui), kecuali ada pertanyaan spesifik lain dari pelanggan yang belum terjawab."
          : effectiveCaption
            ? "Gambar + caption produk ini sudah masuk antrean dan akan dikirim sebagai 1 bubble khusus produk ini."
            : "Gambar akan otomatis dikirim bersama teks balasan akhirmu dalam 1 bubble.",
      });
    }

    const waMessageId = await sendWhatsAppImage(
      ctx.lead.jid,
      buffer,
      effectiveCaption || undefined,
      accountId,
      undefined,
      { channel: "ai_reply", leadId: ctx.lead.id }
    );
    const savedMsg = messageRepo.create({
      accountId,
      leadId: ctx.lead.id,
      waMessageId,
      senderType: "bot",
      messageType: "image",
      content: "📷 Foto",
      mediaUrl,
      mediaMime,
    });
    ctx.io.emit("chat:message", { accountId, leadId: ctx.lead.id, message: savedMsg });
    logger.info({ leadId: ctx.lead.id, mediaUrl }, "Sent product image via DeepSeek tool");
    return JSON.stringify({ ok: true, sent: true, image_url: mediaUrl });
  }

  return JSON.stringify({ ok: false, error: `Unknown tool: ${toolName}` });
}
