export interface ProductItem {
  id: string;
  name: string;
  normalPrice: string;
  promoPrice: string;
  stockStatus: "Tersedia" | "Habis";
  description: string;
  imageUrl?: string;
}

export interface ProductsData {
  products: ProductItem[];
  catalogImageUrl?: string;
  shippingArea: string;
  paymentMethods: string;
  operatingHours: string;
}

export interface RulesData {
  storeName: string;
  csName: string;
  tone: "ramah-santai" | "semi-formal" | "formal";
  greeting: string;
  strictNoHallucination: boolean;
  strictEscalateComplaint: boolean;
  extraGuidelines: string;
  orderFormat: string;
}

export interface FaqItem {
  id: string;
  question: string;
  answer: string;
}

export interface AdCampaignItem {
  id: string;
  keyword: string;
  adName: string;
  context: string;
}

function uid(): string {
  return Math.random().toString(36).slice(2, 9);
}

// === PRODUCTS ===
export function parseProductsMarkdown(md: string): ProductsData {
  const products: ProductItem[] = [];
  const catalogSection = md.split(/\n##\s+Informasi Pengiriman/i)[0] ?? md;
  const productBlocks = catalogSection.split(/\n(?=###\s+\d+\.)/);

  for (const block of productBlocks) {
    const headerMatch = block.match(/^###\s+\d+\.\s+(.+)/);
    if (!headerMatch) continue;

    const name = headerMatch[1].trim();
    const normalMatch = block.match(/\*\*Harga(?:\s+Normal)?\*\*:\s*(.+)/i);
    const promoMatch = block.match(/\*\*Harga Promo[^*]*\*\*:\s*(.+)/i);
    const stockMatch = block.match(/\*\*Status Stok\*\*:\s*(.+)/i);
    const imageMatch = block.match(/\*\*Gambar Produk\*\*:\s*(.+)/i);
    const descMatch = block.match(/\*\*Deskripsi\*\*:\s*(.+)/i);

    const extraLines = block
      .split("\n")
      .slice(1)
      .filter(
        (l) =>
          l.trim().startsWith("-") &&
          !/\*\*Harga/i.test(l) &&
          !/\*\*Status Stok/i.test(l) &&
          !/\*\*Gambar Produk/i.test(l) &&
          !/\*\*Deskripsi/i.test(l)
      )
      .map((l) => l.replace(/^\s*-\s*/, "").trim());

    const description = descMatch?.[1]?.trim() || extraLines.join(" | ");
    const stockRaw = stockMatch?.[1]?.trim().toLowerCase() ?? "tersedia";

    products.push({
      id: uid(),
      name,
      normalPrice: normalMatch?.[1]?.trim() ?? "",
      promoPrice: promoMatch?.[1]?.trim() ?? "",
      stockStatus: stockRaw.includes("habis") ? "Habis" : "Tersedia",
      description,
      imageUrl: imageMatch?.[1]?.trim() ?? "",
    });
  }

  const catalogImgMatch = md.match(/\*\*Gambar Katalog Universal\*\*:\s*(.+)/i);
  const areaMatch = md.match(/\*\*Area Pengiriman\*\*:\s*(.+)/i);
  const payMatch = md.match(/\*\*Metode Pembayaran\*\*:\s*(.+)/i);
  const hoursMatch = md.match(/\*\*Jam Operasional[^*]*\*\*:\s*(.+)/i);

  return {
    products,
    catalogImageUrl: catalogImgMatch?.[1]?.trim() ?? "",
    shippingArea: areaMatch?.[1]?.trim() ?? "Jabodetabek (Instant / Same Day)",
    paymentMethods: payMatch?.[1]?.trim() ?? "Transfer Bank (BCA / Mandiri) atau COD",
    operatingHours: hoursMatch?.[1]?.trim() ?? "Setiap hari pukul 09.00 – 17.00 WIB",
  };
}

export function serializeProductsMarkdown(data: ProductsData): string {
  const lines: string[] = [
    "# Pengetahuan Produk",
    "",
    "## Daftar Produk & Harga",
    "",
  ];

  data.products.forEach((p, idx) => {
    lines.push(`### ${idx + 1}. ${p.name || "Produk Tanpa Nama"}`);
    if (p.normalPrice) lines.push(`- **Harga Normal**: ${p.normalPrice}`);
    if (p.promoPrice) lines.push(`- **Harga Promo Iklan FB**: ${p.promoPrice}`);
    lines.push(`- **Status Stok**: ${p.stockStatus}`);
    if (p.imageUrl?.trim()) lines.push(`- **Gambar Produk**: ${p.imageUrl.trim()}`);
    if (p.description) lines.push(`- **Deskripsi**: ${p.description}`);
    lines.push("");
  });

  lines.push("## Informasi Pengiriman & Pembayaran");
  if (data.catalogImageUrl?.trim()) {
    lines.push(`- **Gambar Katalog Universal**: ${data.catalogImageUrl.trim()}`);
  }
  lines.push(`- **Area Pengiriman**: ${data.shippingArea}`);
  lines.push(`- **Metode Pembayaran**: ${data.paymentMethods}`);
  lines.push(`- **Jam Operasional Pengiriman**: ${data.operatingHours}`);
  lines.push("");

  return lines.join("\n");
}

// === SYSTEM RULES ===
export function parseRulesMarkdown(md: string): RulesData {
  const nameMatch = md.match(/Kamu adalah \*\*([^*]+)\*\*/i);
  const storeMatch = md.match(/Customer Service resmi (?:dari )?\*\*([^*]+)\*\*/i);
  const toneMatch = md.match(/Gaya Bahasa:\s*(ramah-santai|semi-formal|formal)/i);
  const greetMatch = md.match(/sapa dengan "([^"]+)"/i);

  const focusSectionMatch = md.match(
    /##\s+2\.\s+Fokus Utama[^\n]*\n([\s\S]*?)(?=\n##\s+3\.|$)/i
  );
  const parsedGuidelines = focusSectionMatch?.[1]
    ? focusSectionMatch[1]
        .trim()
        .replace(/^-\s+/, "")
        .trim()
    : "";

  const orderSection = md.split(/##\s+4\.\s+Alur Pengambilan Order/i)[1] ?? "";
  const orderBodyMatch = orderSection.match(
    /minta data berikut dengan format rapi:\s*\n([\s\S]*?)(?=\n*Setelah data lengkap diterima|$)/i
  );
  const parsedOrderFormat = orderBodyMatch?.[1]?.trim() ?? "";

  return {
    storeName: storeMatch?.[1]?.trim() ?? "Super Durian",
    csName: nameMatch?.[1]?.trim() ?? "Anin",
    tone: (toneMatch?.[1] as RulesData["tone"]) ?? "ramah-santai",
    greeting: greetMatch?.[1]?.trim() ?? "Kak",
    strictNoHallucination: /DILARANG MENGARANG/i.test(md),
    strictEscalateComplaint: /escalate_to_human/i.test(md),
    extraGuidelines:
      parsedGuidelines ||
      "Jawab setiap chat dengan antusias, jelas, ramah, dan arahkan secara halus menuju pemesanan.",
    orderFormat:
      parsedOrderFormat ||
      "- Nama Penerima:\n- No. WhatsApp Aktif:\n- Alamat Lengkap (termasuk Kecamatan & Kota):\n- Pesanan & Jumlah:\n- Catatan (opsional):",
  };
}

export function serializeRulesMarkdown(data: RulesData): string {
  const toneDesc =
    data.tone === "formal"
      ? "Gunakan bahasa Indonesia yang sopan, rapi, dan profesional."
      : data.tone === "semi-formal"
        ? "Gunakan bahasa Indonesia yang sopan, hangat, dan semi-formal."
        : "Gunakan bahasa Indonesia yang ramah, hangat, santai tapi tetap sopan (hindari bahasa kaku seperti robot).";

  const lines: string[] = [
    "# Persona & Aturan CS Bot",
    "",
    "## 1. Identitas & Gaya Bahasa",
    `- Kamu adalah **${data.csName || "Anin"}**, Customer Service resmi dari **${data.storeName || "Super Durian"}**.`,
    `- Gaya Bahasa: ${data.tone}. ${toneDesc} Sapa customer dengan "${data.greeting || "Kak"}".`,
    "- Jawaban harus ringkas, jelas, dan mudah dibaca di layar HP.",
    "",
    "## 2. Fokus Utama (Lead Iklan Facebook)",
    data.extraGuidelines.trim(),
    "",
    "## 3. Aturan Ketat (Guardrails)",
  ];

  if (data.strictNoHallucination) {
    lines.push(
      "- **DILARANG MENGARANG** harga, varian, promo, garansi, atau ongkos kirim di luar informasi yang tertulis di *Product Knowledge* dan *FAQ*."
    );
  }
  if (data.strictEscalateComplaint) {
    lines.push(
      "- Jika customer komplain berat, minta negosiasi khusus, atau bertanya hal di luar knowledge, katakan dengan sopan akan dibantu tim admin manusia lalu panggil tool `escalate_to_human`."
    );
  }

  lines.push(
    "",
    "## 4. Alur Pengambilan Order",
    "Jika customer sudah tertarik memesan, minta data berikut dengan format rapi:",
    data.orderFormat,
    "",
    "Setelah data lengkap diterima dari customer, panggil tool `save_order` lalu berikan konfirmasi pesanan telah dicatat dan akan segera diproses tim.",
    ""
  );

  return lines.join("\n");
}

// === FAQ ===
export function parseFaqMarkdown(md: string): FaqItem[] {
  const items: FaqItem[] = [];
  const regex = /\*\*Q:\s*([^\n*]+)\*\*\s*\nA:\s*([^\n]+(?:\n(?!\*\*Q:)[^\n]+)*)/g;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(md)) !== null) {
    items.push({
      id: uid(),
      question: match[1].trim(),
      answer: match[2].trim(),
    });
  }
  return items;
}

export function serializeFaqMarkdown(items: FaqItem[]): string {
  const lines = ["# FAQ (Pertanyaan yang Sering Diajukan)", ""];
  for (const item of items) {
    if (!item.question.trim() && !item.answer.trim()) continue;
    lines.push(`**Q: ${item.question.trim()}**`);
    lines.push(`A: ${item.answer.trim()}`);
    lines.push("");
  }
  return lines.join("\n");
}

// === ADS MAPPING ===
export function parseAdsMappingJson(jsonText: string): AdCampaignItem[] {
  try {
    const parsed = JSON.parse(jsonText) as {
      campaigns?: Array<{ keyword?: string; adName?: string; context?: string }>;
    };
    if (!Array.isArray(parsed.campaigns)) return [];
    return parsed.campaigns.map((c) => ({
      id: uid(),
      keyword: c.keyword ?? "",
      adName: c.adName ?? "",
      context: c.context ?? "",
    }));
  } catch {
    return [];
  }
}

export function serializeAdsMappingJson(items: AdCampaignItem[]): string {
  return JSON.stringify(
    {
      campaigns: items.map(({ keyword, adName, context }) => ({
        keyword: keyword.trim(),
        adName: adName.trim(),
        context: context.trim(),
      })),
    },
    null,
    2
  );
}
