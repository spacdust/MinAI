import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import {
  crmRepo,
  labelRepo,
  orderRepo,
  settingsRepo,
  type Lead,
  type Message,
} from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";

function extractShippingPaymentSection(productsMd: string): string {
  const match = productsMd.match(/(?:^|\n)(##\s*Informasi Pengiriman[^\n]*[\s\S]*?)(?=\n##\s+|$)/i);
  return match ? match[1].trim() : "";
}

function stripShippingPaymentSection(productsMd: string): string {
  return productsMd
    .replace(/(?:^|\n)##\s*Informasi Pengiriman[^\n]*[\s\S]*?(?=\n##\s+|$)/gi, "")
    .trim();
}

export function buildStaticSystemPrompt(options?: {
  accountId?: number;
  useCustomProducts?: boolean;
  customProductsMarkdown?: string | null;
}): string {
  const { systemRules, products, faq } = getKnowledge(options?.accountId ?? 1);
  const productSectionTitle = options?.useCustomProducts
    ? "=== PRODUCT KNOWLEDGE (KHUSUS CRM) ==="
    : "=== PRODUCT KNOWLEDGE ===";
  let productContent: string;
  if (options?.useCustomProducts) {
    const customBody = stripShippingPaymentSection(options.customProductsMarkdown ?? "");
    const mainShippingSection = extractShippingPaymentSection(products);
    const parts = [
      customBody || "(Katalog khusus CRM aktif, namun daftar produk CRM belum diisi.)",
      ...(mainShippingSection ? [mainShippingSection] : []),
    ];
    productContent = parts.join("\n\n");
  } else {
    productContent = products;
  }

  const hasConfiguredPromo = /Harga\s*Promo\s*:\s*Rp\s*\d+/i.test(productContent);

  return [
    "=== ATURAN FORMAT & CLOSING WHATSAPP (WAJIB) ===",
    "- Untuk menebalkan teks di WhatsApp, gunakan SATU tanda bintang: *teks* (contoh: *FREE ONGKIR*). DILARANG menggunakan **dua bintang** (**teks**) atau heading Markdown (#).",
    "- Gunakan _miring_ untuk teks miring dan ~coret~ untuk teks dicoret.",
    "- Selalu ikuti identitas CS, nama toko, dan daftar produk TERBARU di bawah ini; abaikan jika di riwayat chat lama pernah tertulis nama CS atau produk berbeda.",
    "- ATURAN BALASAN SINGKAT, HALUS, & CLOSING EFEKTIF: Jawab singkat, hangat, ramah layaknya CS manusia, dan langsung fokus pada konteks chat customer (utamakan 1–3 kalimat ringkas). JANGAN mengulang daftar harga lengkap di setiap balasan jika sudah pernah dikirim sebelumnya; fokus bangun ketertarikan dari keunggulan produk/garansi yang tertulis di Knowledge/FAQ, lalu tutup dengan 1 ajakan closing yang halus.",
    "- ATURAN FORMAT FORM ORDER (WAJIB PERSIS): Saat mengirim Format Data Order, WAJIB salin persis struktur baris beserta `CS : ...` dan tanda titik dua (`:`) di tiap field seperti pada Alur Pengambilan Order. DILARANG keras mengubahnya menjadi bullet list (`- Nama Pemesan`) tanpa `:`, menghilangkan `CS :`, atau mengubah menjadi paragraf biasa. Jangan kirim Form Order jika customer jelas hanya bercanda.",
    ...(hasConfiguredPromo
      ? []
      : [
          '- ATURAN ANTI-PROMO PALSU (WAJIB): Di Product Knowledge saat ini TIDAK ada Harga Promo terpisah. DILARANG menjanjikan "nanti diinfokan promo terbaiknya", "ada promo khusus", atau mengarang diskon yang tidak tertulis di katalog (meskipun customer masuk dari iklan FB berjudul "Promo" atau menanyakan "cek promo"). Sampaikan bahwa harga terbaik yang berlaku adalah paket resmi di katalog (terutama paket multi-cup yang jauh lebih hemat per cup dibanding 1 Cup, plus keuntungan Free Ongkir atau garansi bila tercantum di Knowledge/FAQ).',
        ]),
    "- Jika di PRODUCT KNOWLEDGE terdapat `Gambar Produk` (/api/media/...) pada produk tertentu, HANYA panggil tool `send_product_image` ketika pelanggan menanyakan katalog, daftar produk, daftar harga, atau foto/gambar produk. JANGAN kirim gambar produk saat mengirim form order, proses closing, atau konfirmasi pesanan.",
    "- WAJIB kirim satu per satu per produk jika mengirim lebih dari 1 produk yang memiliki `Gambar Produk`: panggil `send_product_image` untuk masing-masing produk dengan mengisi parameter `caption` berisi nama, harga/varian, dan info produk tersebut saja (1 bubble = 1 gambar + info produk yang sesuai). Setelah semua produk dikirim lewat tool, tulis hanya teks penutup singkat (info ongkir / ajakan order) pada balasan akhir tanpa mengulang daftar produk yang sudah dikirim di caption.",
    "- Jika pelanggan sudah memberikan Nama Pemesan, Jumlah/Paket, dan Alamat Lengkap (meski belum mengirim Share Lokasi), WAJIB langsung panggil tool `save_order` saat itu juga.",
    "",
    "=== ATURAN & PERSONA CS ===",
    systemRules,
    "",
    productSectionTitle,
    productContent,
    "",
    "=== FAQ ===",
    faq,
  ].join("\n");
}

export function resolveCrmCatalogPromptOptions(
  accountId: number,
  isCrmCustomer: boolean,
  activeLayerNumber?: number
): { accountId: number; useCustomProducts: boolean; customProductsMarkdown?: string } {
  if (!isCrmCustomer) return { accountId, useCustomProducts: false };
  const enabled = settingsRepo.get("auto_crm_custom_catalog_enabled", accountId) === "true";
  if (!enabled) return { accountId, useCustomProducts: false };
  const minLayer = Math.max(
    1,
    Math.floor(Number(settingsRepo.get("auto_crm_custom_catalog_min_layer", accountId) ?? "1") || 1)
  );
  if (minLayer > 1 && (activeLayerNumber ?? 0) < minLayer) {
    return { accountId, useCustomProducts: false };
  }
  return {
    accountId,
    useCustomProducts: true,
    customProductsMarkdown: settingsRepo.get("auto_crm_custom_catalog", accountId) ?? "",
  };
}

export function buildDynamicLeadContext(lead: Lead, latestText: string): string {
  const accountId = lead.account_id ?? 1;
  const { adsMapping } = getKnowledge(accountId);
  const matchedCampaign = adsMapping.find(
    (c) =>
      (lead.ad_title && lead.ad_title.toLowerCase().includes(c.adName.toLowerCase())) ||
      (c.keyword && latestText.toLowerCase().includes(c.keyword.toLowerCase()))
  );

  const lines = [
    "=== KONTEKS CUSTOMER SAAT INI ===",
    `Nama Customer: ${lead.custom_name ?? lead.push_name ?? "Belum diketahui"}`,
    `Nomor WA: ${lead.phone}`,
    `Status Funnel: ${lead.status}`,
  ];

  if (lead.ad_title || lead.ad_source) {
    lines.push(`Asal Iklan FB: ${lead.ad_title ?? "-"} (${lead.ad_source ?? "FB Ads"})`);
  }
  if (matchedCampaign) {
    lines.push(`Konteks Promo Iklan: ${matchedCampaign.context}`);
  }

  const availableLabels = labelRepo.listActive(accountId);
  if (availableLabels.length > 0) {
    lines.push(`Daftar WA Tersedia: ${availableLabels.map((l) => l.name).join(", ")}`);
  }

  if (crmRepo.isCrmLead(lead.id, lead.phone, accountId)) {
    const latestOrder = orderRepo.findLatestForLead(lead.id, lead.phone, accountId);
    const repeatMode = settingsRepo.get("auto_crm_repeat_order_mode", accountId) || "confirm_existing";
    const crmGuideline = settingsRepo.get("auto_crm_ai_guideline", accountId)?.trim();
    const savedName = lead.custom_name?.trim() || latestOrder?.customer_name?.trim() || lead.push_name?.trim() || "Belum ada";
    const savedAddress = lead.address?.trim() || latestOrder?.address?.trim() || "Belum ada";
    const savedCity = lead.city?.trim();
    const savedShareloc = lead.shareloc_url?.trim();
    const savedNotes = lead.notes?.trim() || latestOrder?.notes?.trim();

    lines.push("", "=== KONTEKS PELANGGAN CRM / REPEAT ORDER ===");
    lines.push(
      `Customer ini adalah pelanggan lama (CRM) yang baru saja dihubungi oleh pesan follow-up repeat order.`
    );
    lines.push(
      `Data Tersimpan: Nama=${savedName} | No.WA=${lead.phone} | Alamat=${savedAddress}${savedCity ? ` | Kota=${savedCity}` : ""}${savedShareloc ? ` | Sharelok=${savedShareloc}` : ""}${savedNotes ? ` | Catatan=${savedNotes}` : ""}`
    );
    if (latestOrder?.items_summary) {
      lines.push(`Pesanan Terakhir: ${latestOrder.items_summary}`);
    }
    if (repeatMode === "ask_full") {
      lines.push(
        `Aturan Repeat Order CRM: Jika pelanggan ingin memesan ulang, tetap tanyakan ulang data lengkap penerima, produk/jumlah, dan alamat pengirimannya.`
      );
    } else {
      lines.push(
        `Aturan Repeat Order CRM: Karena data pelanggan sudah tersimpan, JANGAN meminta pelanggan mengisi form data dari awal. Jika pelanggan berniat repeat order, kirimkan ulang ringkasan data alamat/penerima terakhir di atas untuk dikonfirmasi (apakah masih sama atau ada perubahan) serta tanyakan varian/jumlah pesanan baru, lalu segera panggil save_order setelah pelanggan mengonfirmasi.`
      );
    }
    if (crmGuideline) {
      lines.push(`Panduan Tambahan AI CRM: ${crmGuideline}`);
    }
  }

  if (settingsRepo.get("auto_use_customer_phone", accountId) !== "false") {
    lines.push(
      `Aturan No. WA Order: Nomor WA pelanggan sudah diketahui otomatis (${lead.phone}). Saat mengirim Format Data Order, tetap CANTUMKAN baris \`No. Wa: ${lead.phone}\` yang sudah terisi otomatis (jangan dikosongkan dan jangan minta pelanggan mengetik ulang, kecuali ada nomor penerima lain), lalu gunakan nomor tersebut saat memanggil save_order.`
    );
  }

  if (settingsRepo.get("auto_handover_on_order", accountId) !== "false") {
    lines.push(
      `Aturan Order Lengkap: Setelah data order lengkap dan kamu memanggil save_order, sampaikan ke pelanggan bahwa data pesanan sudah dicatat dan chat segera diteruskan ke tim admin untuk konfirmasi & pengiriman.`
    );
  }

  if (settingsRepo.get("auto_escalate_unknown", accountId) !== "false") {
    lines.push(
      `Aturan Pertanyaan di Luar Knowledge/FAQ: Jika pelanggan bertanya hal yang TIDAK ada jawabannya di Product Knowledge maupun FAQ (misal: area luar jangkauan, permintaan khusus, komplain, atau stok/harga yang tidak tercantum), JANGAN mengarang jawaban — sampaikan dengan sopan akan dibantu oleh admin lalu segera panggil tool escalate_to_human.`
    );
  } else {
    lines.push(
      `Aturan Pertanyaan di Luar Knowledge/FAQ: Jika ada pertanyaan yang tidak tercantum di Product Knowledge maupun FAQ, sampaikan dengan sopan bahwa informasi tersebut belum tersedia tanpa mengarang jawaban.`
    );
  }

  if (settingsRepo.get("auto_escalate_location", accountId) !== "true") {
    lines.push(
      `Aturan Share Lokasi: Jika pelanggan mengirim titik lokasi/Sharelok (📍 Lokasi: ...), konfirmasi bahwa titik lokasi sudah diterima dan lanjutkan membantu pesanan (tanyakan varian/jumlah/alamat atau lengkapi form order). Panggil escalate_to_human HANYA jika pelanggan menanyakan kepastian jangkauan/ongkir koordinat tersebut dan informasinya tidak bisa dipastikan dari Knowledge.`
    );
  }

  lines.push(
    `Aturan Gaya Balasan: Langsung tulis isi balasan secara natural tanpa awalan atau tag internal apa pun seperti "[Admin Manusia]:", "[Admin]:", "[Bot]:", atau "[CS]:", serta jangan pernah menyebut diri sebagai AI atau bot.`
  );

  return lines.join("\n");
}

export function buildDeepSeekMessages(
  lead: Lead,
  recentMessages: Message[],
  latestText: string
): ChatCompletionMessageParam[] {
  const accountId = lead.account_id ?? 1;
  const crmContact = crmRepo.findForLead(lead.id, lead.phone, accountId);
  const catalogOptions = resolveCrmCatalogPromptOptions(
    accountId,
    Boolean(crmContact),
    crmContact?.crm_step ?? 0
  );
  const result: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt(catalogOptions) },
    { role: "system", content: buildDynamicLeadContext(lead, latestText) },
  ];

  for (const msg of recentMessages) {
    if (msg.sender_type === "customer") {
      const prev = result[result.length - 1];
      if (prev && prev.role === "user" && typeof prev.content === "string") {
        prev.content = `${prev.content}\n${msg.content}`;
      } else {
        result.push({ role: "user", content: msg.content });
      }
    } else if (msg.sender_type === "bot") {
      result.push({ role: "assistant", content: msg.content });
    } else {
      result.push({ role: "assistant", content: msg.content });
    }
  }

  return result;
}
