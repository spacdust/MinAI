export interface ProductVariant {
  id: string;
  name: string;
  normalPrice: string;
  promoPrice: string;
  stockStatus: "Tersedia" | "Habis";
}

export interface ProductItem {
  id: string;
  name: string;
  normalPrice: string;
  promoPrice: string;
  stockStatus: "Tersedia" | "Habis";
  description: string;
  imageUrl?: string;
  realImageUrl?: string;
  realImageUrls?: string[];
  variants: ProductVariant[];
}

export interface ProductsData {
  products: ProductItem[];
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
  extraIdentityLines?: string[];
  extraGuardrailLines?: string[];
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
    const imageMatch = block.match(/\*\*(?:Gambar Produk|Gambar Katalog)\*\*:\s*(.+)/i);
    const realMatches = Array.from(
      block.matchAll(/\*\*(?:Foto Produk Asli|Gambar Produk Asli)\*\*:\s*(.+)/gi)
    );
    const realImageUrls: string[] = [];
    for (const m of realMatches) {
      const parts = m[1]
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      for (const u of parts) {
        if (!realImageUrls.includes(u)) realImageUrls.push(u);
      }
    }
    const descMatch = block.match(/\*\*Deskripsi\*\*:\s*(.+)/i);

    const variants: ProductVariant[] = [];
    const blockLines = block.split("\n").slice(1);
    let inVariants = false;
    const extraLines: string[] = [];

    for (const rawLine of blockLines) {
      const trimmed = rawLine.trim();
      if (/^-\s*\*\*Varian\*\*\s*:/i.test(trimmed)) {
        inVariants = true;
        continue;
      }
      if (inVariants && /^\s{2,}-\s+/.test(rawLine)) {
        const lineBody = trimmed.replace(/^-\s*/, "");
        const parts = lineBody.split("|").map((s) => s.trim());
        const vName = parts[0] ?? "";
        let vNormal = "";
        let vPromo = "";
        let vStock: "Tersedia" | "Habis" = "Tersedia";
        for (const part of parts.slice(1)) {
          if (/^Harga Normal\s*:/i.test(part)) {
            vNormal = part.replace(/^Harga Normal\s*:/i, "").trim();
          } else if (/^Promo\s*:/i.test(part)) {
            vPromo = part.replace(/^Promo\s*:/i, "").trim();
          } else if (/^Stok\s*:/i.test(part)) {
            const st = part.replace(/^Stok\s*:/i, "").trim().toLowerCase();
            vStock = st.includes("habis") ? "Habis" : "Tersedia";
          }
        }
        if (vName || vNormal || vPromo) {
          variants.push({
            id: uid(),
            name: vName,
            normalPrice: vNormal,
            promoPrice: vPromo,
            stockStatus: vStock,
          });
        }
        continue;
      }
      if (trimmed.startsWith("-")) {
        inVariants = false;
        if (
          !/\*\*Harga/i.test(trimmed) &&
          !/\*\*Status Stok/i.test(trimmed) &&
          !/\*\*(?:Gambar Produk|Gambar Katalog|Foto Produk Asli|Gambar Produk Asli)/i.test(trimmed) &&
          !/\*\*Deskripsi/i.test(trimmed)
        ) {
          extraLines.push(trimmed.replace(/^\s*-\s*/, "").trim());
        }
      }
    }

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
      realImageUrl: realImageUrls[0] ?? "",
      realImageUrls,
      variants,
    });
  }

  const areaMatch = md.match(/\*\*Area Pengiriman\*\*:\s*(.+)/i);
  const payMatch = md.match(/\*\*Metode Pembayaran\*\*:\s*(.+)/i);
  const hoursMatch = md.match(/\*\*Jam Operasional[^*]*\*\*:\s*(.+)/i);

  return {
    products,
    shippingArea: areaMatch?.[1]?.trim() ?? "Area pengiriman Anda",
    paymentMethods: payMatch?.[1]?.trim() ?? "Transfer Bank (BCA / Mandiri) atau COD",
    operatingHours: hoursMatch?.[1]?.trim() ?? "Setiap hari pukul 09.00 – 17.00",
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
    const hasVariants = (p.variants ?? []).length > 0;
    lines.push(`### ${idx + 1}. ${p.name || "Produk Tanpa Nama"}`);
    if (!hasVariants && p.normalPrice) lines.push(`- **Harga Normal**: ${p.normalPrice}`);
    if (!hasVariants && p.promoPrice) lines.push(`- **Harga Promo Iklan FB**: ${p.promoPrice}`);
    lines.push(`- **Status Stok**: ${p.stockStatus}`);
    if (p.imageUrl?.trim()) lines.push(`- **Gambar Produk**: ${p.imageUrl.trim()}`);
    const realUrls = (
      p.realImageUrls && p.realImageUrls.length > 0
        ? p.realImageUrls
        : p.realImageUrl?.trim()
          ? [p.realImageUrl.trim()]
          : []
    )
      .map((u) => u.trim())
      .filter((u, i, arr) => u.length > 0 && arr.indexOf(u) === i);
    for (const url of realUrls) {
      lines.push(`- **Foto Produk Asli**: ${url}`);
    }
    if (p.description) lines.push(`- **Deskripsi**: ${p.description}`);
    if (p.variants && p.variants.length > 0) {
      lines.push(`- **Varian**:`);
      for (const v of p.variants) {
        const segs: string[] = [v.name || "Varian"];
        if (v.normalPrice) segs.push(`Harga Normal: ${v.normalPrice}`);
        if (v.promoPrice) segs.push(`Promo: ${v.promoPrice}`);
        segs.push(`Stok: ${v.stockStatus}`);
        lines.push(`  - ${segs.join(" | ")}`);
      }
    }
    lines.push("");
  });

  lines.push("## Informasi Pengiriman & Pembayaran");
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

  const identitySectionMatch = md.match(
    /##\s+1\.\s+Identitas[^\n]*\n([\s\S]*?)(?=\n##\s+2\.|$)/i
  );
  const extraIdentityLines = (identitySectionMatch?.[1] ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        Boolean(l) &&
        !/^-\s+Kamu adalah \*\*/i.test(l) &&
        !/^-\s+Gaya Bahasa:/i.test(l) &&
        !/^-\s+Jawaban harus ringkas/i.test(l)
    );

  const focusSectionMatch = md.match(
    /##\s+2\.\s+Fokus Utama[^\n]*\n([\s\S]*?)(?=\n##\s+3\.|$)/i
  );
  const parsedGuidelines = focusSectionMatch?.[1]
    ? focusSectionMatch[1]
        .trim()
        .replace(/^-\s+/, "")
        .trim()
    : "";

  const guardrailsSectionMatch = md.match(
    /##\s+3\.\s+Aturan Ketat[^\n]*\n([\s\S]*?)(?=\n##\s+4\.|$)/i
  );
  const extraGuardrailLines = (guardrailsSectionMatch?.[1] ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(
      (l) =>
        Boolean(l) &&
        !/^-\s+\*\*DILARANG MENGARANG\*\* harga, varian, promo, garansi, atau ongkos kirim/i.test(l) &&
        !/^-\s+Jika customer komplain berat.*escalate_to_human/i.test(l)
    );

  const orderSection = md.split(/##\s+4\.\s+Alur Pengambilan Order/i)[1] ?? "";
  const orderBodyMatch = orderSection.match(
    /minta data berikut dengan format rapi:\s*\n([\s\S]*?)(?=\n*Setelah data lengkap diterima|$)/i
  );
  const parsedOrderFormat = orderBodyMatch?.[1]?.trim() ?? "";

  return {
    storeName: storeMatch?.[1]?.trim() ?? "Toko Anda",
    csName: nameMatch?.[1]?.trim() ?? "Asisten CS",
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
    extraIdentityLines,
    extraGuardrailLines,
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
    `- Kamu adalah **${data.csName || "Asisten CS"}**, Customer Service resmi dari **${data.storeName || "Toko Anda"}**.`,
    `- Gaya Bahasa: ${data.tone}. ${toneDesc} Sapa customer dengan "${data.greeting || "Kak"}".`,
    ...(data.extraIdentityLines ?? []),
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
  if (data.extraGuardrailLines && data.extraGuardrailLines.length > 0) {
    lines.push(...data.extraGuardrailLines);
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
