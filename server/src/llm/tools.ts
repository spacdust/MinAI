import type { ChatCompletionTool } from "openai/resources/chat/completions";
import type { Server as SocketIOServer } from "socket.io";
import { env } from "../config/env.js";
import {
  labelRepo,
  leadRepo,
  orderRepo,
  settingsRepo,
  type Lead,
  type LeadStatus,
} from "../database/repositories.js";
import { logger } from "../utils/logger.js";
import { getWaState, sendWhatsAppText, syncAssignChatLabel } from "../whatsapp/client.js";
import { maybeAutoSaveLeadContact } from "../whatsapp/contactSync.js";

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
];

export async function executeToolCall(
  toolName: string,
  rawArgs: string,
  ctx: { lead: Lead; io: SocketIOServer }
): Promise<string> {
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

    const order = orderRepo.create({
      leadId: ctx.lead.id,
      customerName,
      phone,
      address,
      itemsSummary,
      notes,
    });

    leadRepo.updateCustomName(ctx.lead.id, customerName);
    leadRepo.updateStatus(ctx.lead.id, "ORDERED");
    void maybeAutoSaveLeadContact(ctx.lead.id, "on_order", {
      overrideName: customerName,
      io: ctx.io,
    });
    void maybeAutoSaveLeadContact(ctx.lead.id, "on_name_known", {
      overrideName: customerName,
      io: ctx.io,
    });

    const autoHandoverOrder = settingsRepo.get("auto_handover_on_order") !== "false";
    if (autoHandoverOrder) {
      const pauseMinutes = Number(settingsRepo.get("auto_pause_minutes") ?? 60);
      leadRepo.setPaused(ctx.lead.id, true, pauseMinutes);
      ctx.io.emit("bot:escalation", {
        leadId: ctx.lead.id,
        phone: ctx.lead.phone,
        reason: `Order baru lengkap (${itemsSummary}) — dialihkan ke admin`,
      });
      if (env.adminPhones.length > 0 && getWaState().status === "connected") {
        const adminJid = `${env.adminPhones[0]}@s.whatsapp.net`;
        const notifText = `*[Order Masuk — Dialihkan ke Admin]*\nPemesan: ${customerName} (${phone})\nPesanan: ${itemsSummary}\nAlamat: ${address}`;
        void sendWhatsAppText(adminJid, notifText, false).catch((err) =>
          logger.warn({ err }, "Failed to notify admin WhatsApp on order")
        );
      }
    }

    const updatedLead = leadRepo.findById(ctx.lead.id);

    ctx.io.emit("order:created", { order });
    if (updatedLead) {
      ctx.io.emit("lead:updated", { lead: updatedLead });
    }

    logger.info({ orderId: order.id, leadId: ctx.lead.id, autoHandoverOrder }, "Order saved via DeepSeek tool");
    return JSON.stringify({ ok: true, orderId: order.id, handedOverToAdmin: autoHandoverOrder });
  }

  if (toolName === "update_customer_name") {
    const customerName = String(args.customer_name ?? "").trim();
    if (!customerName) {
      return JSON.stringify({ ok: false, error: "Nama pelanggan kosong" });
    }
    const updatedLead = leadRepo.updateCustomName(ctx.lead.id, customerName);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { lead: updatedLead });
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

    leadRepo.updateStatus(ctx.lead.id, status);
    const updatedLead = leadRepo.findById(ctx.lead.id);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { lead: updatedLead });
    }
    return JSON.stringify({ ok: true, status });
  }

  if (toolName === "assign_chat_label") {
    const labelName = String(args.label_name ?? "").trim();
    const label = labelRepo.findByName(labelName);
    if (!label) {
      return JSON.stringify({ ok: false, error: `Daftar '${labelName}' tidak ditemukan` });
    }
    await syncAssignChatLabel(ctx.lead.jid, ctx.lead.id, label.id, true);
    return JSON.stringify({ ok: true, label: label.name });
  }

  if (toolName === "escalate_to_human") {
    const reason = String(args.reason ?? "Permintaan eskalasi customer");
    const pauseMinutes = Number(settingsRepo.get("auto_pause_minutes") ?? 60);

    leadRepo.updateStatus(ctx.lead.id, "NEED_HUMAN");
    const updatedLead = leadRepo.setPaused(ctx.lead.id, true, pauseMinutes);
    if (updatedLead) {
      ctx.io.emit("lead:updated", { lead: updatedLead });
    }
    ctx.io.emit("bot:escalation", {
      leadId: ctx.lead.id,
      phone: ctx.lead.phone,
      reason,
    });

    if (env.adminPhones.length > 0 && getWaState().status === "connected") {
      const adminJid = `${env.adminPhones[0]}@s.whatsapp.net`;
      const notifText = `*[Eskalasi CS Bot]*\nCustomer: ${ctx.lead.push_name ?? ctx.lead.phone} (${ctx.lead.phone})\nAlasan: ${reason}\nBot otomatis di-pause untuk nomor ini.`;
      void sendWhatsAppText(adminJid, notifText, false).catch((err) =>
        logger.warn({ err }, "Failed to notify admin WhatsApp")
      );
    }

    logger.info({ leadId: ctx.lead.id, reason }, "Lead escalated to human");
    return JSON.stringify({ ok: true, paused: true, reason });
  }

  return JSON.stringify({ ok: false, error: `Unknown tool: ${toolName}` });
}
