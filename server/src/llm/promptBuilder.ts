import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { evaluateLeadPolicy } from "../automation/policyGate.js";
import {
  crmRepo,
  labelRepo,
  leadRepo,
  orderRepo,
  settingsRepo,
  type Lead,
  type Message,
} from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";
import { replaceCsPlaceholder, resolveAccountCsName } from "../utils/csName.js";
import { extractHonorificPrefix, formatCustomerCallName } from "../utils/customerName.js";
import {
  evaluateBroadcastPromoForLead,
  formatAccountDateTimeLabel,
  getAccountBroadcastPromoProfiles,
  getAccountCrmCatalogRules,
  matchCrmCatalogRule,
} from "./catalogRules.js";
import { retrieveStyleBankContext } from "./styleBankRetriever.js";

function extractShippingPaymentSection(productsMd: string): string {
  const match = productsMd.match(/(?:^|\n)(##\s*Informasi Pengiriman[^\n]*[\s\S]*?)(?=\n##\s+|$)/i);
  return match ? match[1].trim() : "";
}

function stripShippingPaymentSection(productsMd: string): string {
  return productsMd
    .replace(/(?:^|\n)##\s*Informasi Pengiriman[^\n]*[\s\S]*?(?=\n##\s+|$)/gi, "")
    .trim();
}

export interface CatalogProductImageEntry {
  name: string;
  imageUrl: string;
  catalogImageUrl?: string;
  realImageUrl?: string;
  realImageUrls: string[];
  summary: string;
}

export function extractCatalogProductImages(productsMd: string): CatalogProductImageEntry[] {
  const catalogSection = stripShippingPaymentSection(productsMd);
  const blocks = catalogSection.split(/\n(?=###\s+\d+\.)/);
  const items: CatalogProductImageEntry[] = [];

  for (const block of blocks) {
    const headerMatch = block.match(/^###\s+\d+\.\s+(.+)/);
    if (!headerMatch) continue;
    const stockMatch = block.match(/\*\*Status Stok\*\*:\s*(.+)/i);
    if (stockMatch && /\bhabis\b/i.test(stockMatch[1])) continue;
    const catalogMatch = block.match(
      /\*\*(?:Gambar Produk|Gambar Katalog)\*\*:\s*(\/api\/media\/[^\s)\n]+)/i
    );
    const realMatches = Array.from(
      block.matchAll(/\*\*(?:Foto Produk Asli|Gambar Produk Asli)\*\*:\s*([^\n]+)/gi)
    );
    const realImageUrls: string[] = [];
    for (const m of realMatches) {
      const urls = m[1].match(/\/api\/media\/[^\s),]+/gi) ?? [];
      for (const u of urls) {
        const clean = u.trim();
        if (clean && !realImageUrls.includes(clean)) {
          realImageUrls.push(clean);
        }
      }
    }
    const catalogImageUrl = catalogMatch?.[1]?.trim();
    const realImageUrl = realImageUrls[0];
    const imageUrl = catalogImageUrl || realImageUrl;
    if (!imageUrl) continue;

    const name = headerMatch[1].trim();
    const lines = block
      .split("\n")
      .slice(1)
      .filter(
        (line) =>
          !/\*\*(?:Gambar Produk|Gambar Katalog|Foto Produk Asli|Gambar Produk Asli)\*\*:/i.test(line) &&
          !/\*\*Status Stok\*\*:/i.test(line)
      )
      .map((line) => line.replace(/^\s*-\s*\*\*Varian\*\*\s*:/i, "").trimEnd())
      .filter((line) => line.trim().length > 0);
    const summary = [`*${name}*`, ...lines].join("\n");
    items.push({ name, imageUrl, catalogImageUrl, realImageUrl, realImageUrls, summary });
  }

  return items;
}

export function isRealProductPhotoInquiry(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (/\b(?:katalog(?:nya)?|pricelist(?:nya)?|price\s*list(?:nya)?|daftar\s*harga|brosur(?:nya)?)\b/i.test(clean)) {
    return false;
  }
  return (
    /\b(?:foto|gambar)\s*(?:asli|produk|barang|real|isinya|paket|item)?\b/i.test(clean) ||
    /\b(?:ada\s+foto|minta\s+foto|kirim\s+foto|lihat\s+(?:foto|gambar|produk|barang|isi)|liat\s+(?:foto|gambar|produk|barang|isi)|penampakan(?:nya)?|real\s*pic(?:t)?|bentuknya|isi\s*(?:nya|paket|produk)|spil+\s*foto)\b/i.test(
      clean
    )
  );
}

export function isCatalogOrPriceInquiry(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  if (isRealProductPhotoInquiry(clean)) return true;
  const hasExplicitCatalogKeyword =
    /\b(?:cek\s*harga|daftar\s*harga|price\s*list|pricelist|katalog|menu|brosur|gambar|foto|lihat\s+produk)\b/i.test(
      clean
    ) || /(?:^|\b)(?:harga(?:nya)?|varian(?:nya)?|paket(?:nya)?)(?:\b|$)/i.test(clean);
  if (hasExplicitCatalogKeyword) return true;

  // Abaikan pertanyaan matematika/iseng atau durasi/jam yang kebetulan memakai kata "berapa"
  const isMathOrOffTopic = /\d+\s*[+\-×x*÷/]\s*\d+/i.test(clean);
  const isTimeOrWeightQuestion =
    /\b(?:jam\s+berapa|berapa\s+(?:lama|jam|hari|menit|detik|gram|kg|kilo|orang|persen))\b/i.test(
      clean
    );
  if (isMathOrOffTopic || isTimeOrWeightQuestion) {
    return false;
  }

  return /\bberapa(?:an|kah)?\b/i.test(clean);
}

export function buildStaticSystemPrompt(options?: {
  accountId?: number;
  isCrmCustomer?: boolean;
  crmRulesMode?: "append" | "custom";
  crmCustomRules?: string | null;
  useCustomProducts?: boolean;
  customCatalogSource?: "crm" | "broadcast_promo";
  customCatalogName?: string | null;
  customProductsMarkdown?: string | null;
  promoAiGuideline?: string | null;
  crmCatalogRuleGuideline?: string | null;
}): string {
  const { systemRules, products, faq } = getKnowledge(options?.accountId ?? 1);
  const csName = resolveAccountCsName(options?.accountId ?? 1);
  const isBroadcastPromoCatalog =
    Boolean(options?.useCustomProducts) && options?.customCatalogSource === "broadcast_promo";
  const catalogNameTag = options?.customCatalogName?.trim()
    ? ` — ${options.customCatalogName.trim()}`
    : "";
  const productSectionTitle = isBroadcastPromoCatalog
    ? `=== PRODUCT KNOWLEDGE (KHUSUS PROMO BROADCAST)${catalogNameTag} ===`
    : options?.useCustomProducts
      ? `=== PRODUCT KNOWLEDGE (KHUSUS CRM)${catalogNameTag} ===`
      : "=== PRODUCT KNOWLEDGE ===";
  let productContent: string;
  if (options?.useCustomProducts) {
    const customBody = stripShippingPaymentSection(options.customProductsMarkdown ?? "");
    const mainShippingSection = extractShippingPaymentSection(products);
    const parts = [
      customBody ||
        (isBroadcastPromoCatalog
          ? "(Katalog promo broadcast aktif, namun daftar produk promo belum diisi.)"
          : "(Katalog khusus CRM aktif, namun daftar produk CRM belum diisi.)"),
      ...(mainShippingSection ? [mainShippingSection] : []),
    ];
    productContent = parts.join("\n\n");
  } else {
    productContent = products;
  }

  const hasConfiguredPromo = /(?:Harga\s+)?Promo\s*:\s*Rp\s*\d+/i.test(productContent);
  const isCrm = Boolean(options?.isCrmCustomer);
  const trimmedCrmRules = options?.crmCustomRules?.trim() ?? "";
  const useCustomCrmRules = isCrm && options?.crmRulesMode === "custom" && Boolean(trimmedCrmRules);

  return [
    "=== ATURAN FORMAT & CLOSING WHATSAPP (WAJIB) ===",
    "- Untuk menebalkan teks di WhatsApp, gunakan SATU tanda bintang: *teks* (contoh: *FREE ONGKIR*). DILARANG menggunakan **dua bintang** (**teks**) atau heading Markdown (#).",
    "- Gunakan _miring_ untuk teks miring dan ~coret~ untuk teks dicoret.",
    "- Selalu ikuti identitas CS, nama toko, dan daftar produk TERBARU di bawah ini; abaikan jika di riwayat chat lama pernah tertulis nama CS atau produk berbeda.",
    ...(isCrm
      ? [
          "- ATURAN KHUSUS PELANGGAN CRM / AFTER-SALES (WAJIB): Pelanggan ini sudah pernah membeli. Utamakan menjaga hubungan baik yang hangat dan tulus, BUKAN hard-selling.",
          '- DILARANG MEMAKSA / MENODONG REPEAT ORDER: Jika pelanggan hanya memberi testimoni positif, memuji produk, atau mengucapkan terima kasih (contoh: "Alhamdulillah puas", "bagus banget", "mantap", "makasih"), cukup syukuri & apresiasi dengan hangat lalu tutup santai (misalnya sampaikan senang mendengarnya & silakan kabari lagi kapan pun nanti butuh lagi). DILARANG langsung mencetak ringkasan data nama/alamat/pembayaran lama ataupun menanyakan "mau pesan berapa kali ini?" bila pelanggan belum menyatakan ingin memesan lagi.',
          '- HANYA bahas atau konfirmasi repeat order APABILA pelanggan sendiri yang secara eksplisit menyatakan ingin order lagi (misalnya "mau pesan lagi", "order lagi", "kirim lagi").',
        ]
      : [
          "- ATURAN BALASAN SINGKAT, HALUS, & CLOSING EFEKTIF: Jawab singkat, hangat, ramah layaknya CS manusia, dan langsung fokus pada konteks chat customer (utamakan 1–3 kalimat ringkas). JANGAN mengulang daftar harga lengkap di setiap balasan jika sudah pernah dikirim sebelumnya; fokus bangun ketertarikan dari keunggulan produk/garansi yang tertulis di Knowledge/FAQ, lalu tutup dengan 1 ajakan closing yang halus.",
        ]),
    "- ATURAN FORMAT FORM ORDER (WAJIB PERSIS): Saat mengirim Format Data Order — termasuk ketika customer baru mengirim sebagian data seperti Share Lokasi atau Jumlah/Varian — WAJIB salin persis struktur baris beserta tanda titik dua (`:`) di tiap field seperti pada Alur Pengambilan Order (isi field yang sudah diketahui, kosongkan yang belum). DILARANG keras mengubahnya menjadi bullet list (`- Nama Pemesan`) tanpa `:`, menghilangkan baris header seperti `CS : ...`, atau meminta sisa data dalam bentuk paragraf biasa. Jangan kirim Form Order jika customer jelas hanya bercanda.",
    ...(hasConfiguredPromo
      ? options?.useCustomProducts
        ? [
            isBroadcastPromoCatalog
              ? "- ATURAN HARGA PROMO KHUSUS BROADCAST (WAJIB): Katalog promo broadcast di bawah mencantumkan **Harga Promo** khusus kampanye broadcast saat ini. Saat menjawab harga maupun mencatat order (`save_order`), WAJIB gunakan Harga Promo tersebut (bukan Harga Normal reguler)."
              : "- ATURAN HARGA PROMO KHUSUS CRM (WAJIB): Katalog khusus CRM di bawah mencantumkan **Harga Promo** khusus pelanggan lama. Saat menjawab harga maupun mencatat order (`save_order`), WAJIB gunakan Harga Promo tersebut (bukan Harga Normal akuisisi).",
          ]
        : []
      : [
          '- ATURAN ANTI-PROMO PALSU & FRAMING HEMAT (WAJIB): Di Product Knowledge saat ini TIDAK ada Harga Promo terpisah. DILARANG menjanjikan "nanti diinfokan promo terbaiknya", "ada promo khusus", atau mengarang diskon yang tidak tertulis di katalog (meskipun customer masuk dari iklan bertema "Promo" atau menanyakan "cek promo"). Hindari kalimat negatif/kaku seperti "belum ada harga promo terpisah"; langsung arahkan secara positif & persuasif ke nilai hemat paket/varian resmi di katalog (terutama paket multi-item yang lebih hemat per satuan bila tersedia, plus keuntungan ongkir atau garansi sesuai Knowledge/FAQ).',
        ]),
    "- ATURAN GAMBAR PRODUK & KATALOG: HANYA jika pelanggan benar-benar menanyakan harga (\"cek harga\", \"berapa\", \"pricelist\"), katalog, daftar produk, menu, varian, atau foto/gambar produk — baik toko hanya memiliki 1 produk maupun beberapa produk — jika produk tersebut memiliki path gambar (/api/media/...) di PRODUCT KNOWLEDGE, kamu WAJIB memanggil tool `send_product_image` terlebih dahulu dengan `image_url` sesuai PRODUCT KNOWLEDGE:\n" +
      "  1) Jika pelanggan meminta **foto produk asli / penampakan / lihat barangnya / ada foto** — termasuk kalimat santai atau bahasa daerah yang menanyakan bentuk/isi produk (misalnya \"lihat kalau ...\", \"liat dong\", \"kayak gimana bentuknya\", \"penasaran isinya\", \"seberapa besar\") — dan `Foto Produk Asli` tersedia di PRODUCT KNOWLEDGE, WAJIB panggil `send_product_image` memakai path **`Foto Produk Asli`** (bukan poster katalog). Jika produk punya lebih dari 1 `Foto Produk Asli`, kirimkan semuanya satu per satu lewat `send_product_image` dengan caption singkat yang natural.\n" +
      "  2) Jika pelanggan menanyakan **harga, cek harga, pricelist, katalog, daftar varian/menu**, gunakan path **`Gambar Produk`** (gambar katalog/poster) dengan caption berisi rincian harga/varian produk tersebut (jika `Gambar Produk` tidak ada, gunakan `Foto Produk Asli`).\n" +
      "  3) ANTI-KIRIM KATALOG BERULANG: Jika gambar katalog (`Gambar Produk`) sudah pernah dikirim pada 6–8 pesan terakhir di riwayat chat, JANGAN memanggil `send_product_image` katalog lagi hanya karena customer bertanya lanjutan (mis. \"Brp\"), kecuali customer secara eksplisit meminta katalog dikirim ulang atau meminta **foto produk asli**.\n" +
      "  4) DILARANG KERAS mengklaim \"Ini foto/penampakan aslinya\" atau \"Sudah kami kirim fotonya\" apabila kamu TIDAK memanggil `send_product_image` pada giliran ini. Sebaliknya, DILARANG mengirim `send_product_image` saat mengirim Form Data Order, konfirmasi pesanan, atau ketika pelanggan hanya menyapa, bercanda, flirting, atau bertanya hal di luar topik toko.",
    "- Jika ada lebih dari 1 produk yang memiliki `Gambar Produk`, panggil `send_product_image` satu per satu per produk (1 bubble = 1 gambar + caption produk tersebut saja), lalu di balasan akhir tulis hanya teks penutup singkat (info ongkir / ajakan order) tanpa mengulang daftar produk yang sudah dikirim di caption.",
    ...(!options?.useCustomProducts &&
    (settingsRepo.get("catalog_caption_template", options?.accountId ?? 1) ?? "").trim()
      ? [
          `- TEMPLATE TEKS KATALOG WAJIB: Saat mengirim gambar katalog lewat send_product_image, caption gambar otomatis memakai template katalog di bawah sebagai Bubble 1 yang lengkap. Karena itu di balasan teks setelah send_product_image, JANGAN menulis "Ini katalognya...", "Ini daftar harga...", atau mengulang info produk — cukup tulis HANYA 1 pertanyaan kontekstual singkat maksimal 12 kata (serta jawab singkat bila ada pertanyaan lain pelanggan yang belum terjawab). Jika mengirim daftar harga tanpa gambar, WAJIB gunakan format persis berikut:\n${replaceCsPlaceholder(
            (settingsRepo.get("catalog_caption_template", options?.accountId ?? 1) ?? "").trim(),
            resolveAccountCsName(options?.accountId ?? 1)
          )}`,
        ]
      : []),
    "- ATURAN FAKTA PRODUK, AREA PENGIRIMAN, & SOFT-DECLINE: DILARANG mengarang klaim produk yang tidak tertulis di Product Knowledge/FAQ. Jika pelanggan menyebut lokasi yang ambigu atau menanyakan jangkauan pengiriman, rujuk aturan Area Pengiriman & Ongkir di Product Knowledge/FAQ terlebih dahulu (berikan kepastian cakupannya) sebelum meminta Share Lokasi / alamat lengkap. Jika pelanggan sudah meminta **nomor rekening / QRIS untuk transfer**, panggil tool `escalate_to_human` agar admin segera mengirim detail pembayaran. Jika pelanggan menolak halus, menunda sementara, atau salah kirim (misalnya \"nanti dulu\", \"pending dulu\", \"belum minat\", \"salkir\"), tanggapi singkat dan sopan tanpa memaksa jualan, lalu panggil tool `pause_followup` agar Follow-Up otomatis terjeda.",
    "- ATURAN JAWAB SEMUA PERTANYAAN (WAJIB): Jika pelanggan mengirim beberapa pesan atau beberapa pertanyaan sekaligus dalam satu giliran (misalnya minta katalog/promo DAN bertanya lokasi pengiriman, stok, atau ongkir), kamu WAJIB menjawab SEMUA pertanyaannya dengan tuntas (termasuk pada teks penutup setelah `send_product_image`). Jangan pernah hanya mengirim katalog lalu melewatkan pertanyaan lainnya.",
    "- Jika pelanggan sudah memberikan Nama Pemesan, Jumlah/Paket, dan Alamat Lengkap (meski belum mengirim Share Lokasi), WAJIB langsung panggil tool `save_order` saat itu juga.",
    "",
    ...(useCustomCrmRules
      ? [
          "=== ATURAN & PERSONA CS KHUSUS CRM ===",
          replaceCsPlaceholder(trimmedCrmRules, resolveAccountCsName(options?.accountId ?? 1)),
        ]
      : [
          "=== ATURAN & PERSONA CS ===",
          systemRules,
          ...(isCrm && trimmedCrmRules
            ? [
                "",
                "=== PANDUAN TAMBAHAN AI KHUSUS CRM ===",
                replaceCsPlaceholder(trimmedCrmRules, resolveAccountCsName(options?.accountId ?? 1)),
              ]
            : []),
        ]),
    "",
    productSectionTitle,
    productContent,
    ...(isBroadcastPromoCatalog && options?.promoAiGuideline?.trim()
      ? [
          "",
          "=== PANDUAN AI KHUSUS PROMO BROADCAST ===",
          "Catatan Prioritas Batas Promo: Bila konteks pelanggan di bawah menyebutkan BATAS WAKTU PROMO RESMI (tanggal/jam), gunakan tanggal & jam resmi tersebut sebagai acuan utama batas berakhirnya promo apabila berbeda dari teks di bawah; patuhi penuh seluruh aturan lain seperti PO, pengiriman, kuota, dan syarat di bawah.",
          replaceCsPlaceholder(options.promoAiGuideline.trim(), csName),
        ]
      : []),
    ...(options?.useCustomProducts &&
    options?.customCatalogSource === "crm" &&
    options?.crmCatalogRuleGuideline?.trim()
      ? [
          "",
          "=== PANDUAN AI KHUSUS KATALOG CRM ===",
          replaceCsPlaceholder(options.crmCatalogRuleGuideline.trim(), csName),
        ]
      : []),
    "",
    "=== FAQ ===",
    faq,
  ].join("\n");
}

export function isLeadAiAutoReplyEnabled(
  accountId: number,
  lead: Lead | { id: number; phone: string; jid?: string; status?: Lead["status"] }
): { enabled: boolean; isCrm: boolean } {
  const normalizedLead: Lead = {
    jid: `${lead.phone || "0"}@s.whatsapp.net`,
    status: "NEW_LEAD",
    is_paused: 0,
    paused_until: null,
    account_id: accountId,
    push_name: null,
    custom_name: null,
    avatar_url: null,
    address: null,
    city: null,
    email: null,
    notes: null,
    shareloc_url: null,
    ad_source: null,
    ad_title: null,
    contact_saved_at: null,
    followup_step: 0,
    last_followup_at: null,
    last_message_at: "",
    created_at: "",
    ...lead,
  };
  const policy = evaluateLeadPolicy(accountId, normalizedLead);
  return { enabled: policy.aiSwitchEnabled && !policy.isGroup && !policy.isWhitelisted, isCrm: policy.isCrm };
}

export interface ResolvedCatalogPromptOptions {
  accountId: number;
  isCrmCustomer: boolean;
  crmRulesMode?: "append" | "custom";
  crmCustomRules?: string;
  useCustomProducts: boolean;
  customCatalogSource?: "crm" | "broadcast_promo";
  customCatalogName?: string;
  customProductsMarkdown?: string;
  promoAiGuideline?: string;
  crmCatalogRuleGuideline?: string;
  promoExpiresAtMs?: number | null;
  expiredPromoAtMs?: number | null;
}

export function resolveCrmCatalogPromptOptions(
  accountId: number,
  isCrmCustomer: boolean,
  activeLayerNumber?: number,
  leadId?: number
): ResolvedCatalogPromptOptions {
  if (!isCrmCustomer) return { accountId, isCrmCustomer: false, useCustomProducts: false };
  const crmRulesMode =
    settingsRepo.get("auto_crm_ai_rules_mode", accountId) === "custom" ? "custom" : "append";
  const crmCustomRules = settingsRepo.get("auto_crm_ai_guideline", accountId)?.trim() ?? "";
  const rules = getAccountCrmCatalogRules(accountId);
  const leadLabels = leadId ? labelRepo.getForLead(leadId) : [];
  const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const matched = matchCrmCatalogRule({
    rules,
    isCrmCustomer: true,
    activeCrmLayer: activeLayerNumber ?? 0,
    leadLabels,
    tzOffsetHours,
  });
  const useCustomProducts = Boolean(matched);
  return {
    accountId,
    isCrmCustomer: true,
    crmRulesMode,
    crmCustomRules,
    useCustomProducts,
    ...(matched
      ? {
          customCatalogSource: "crm" as const,
          customCatalogName: matched.name,
          customProductsMarkdown: matched.catalogMarkdown,
          crmCatalogRuleGuideline: matched.aiGuideline?.trim() ?? "",
        }
      : {}),
  };
}

/**
 * Resolves effective product catalog & persona options for a lead:
 * prioritizes active Broadcast Promo Catalog when active, matching segment, & not expired,
 * then falls back to priority-ordered CRM Custom Catalog rules.
 */
export function resolveLeadCatalogPromptOptions(
  accountId: number,
  lead:
    | {
        id?: number;
        phone?: string | null;
        broadcast_promo_active?: number | null;
        broadcast_promo_catalog_id?: string | null;
        broadcast_promo_expires_at?: string | null;
        broadcast_promo_ai_guideline?: string | null;
      }
    | undefined,
  options?: { isCrmCustomer?: boolean; activeCrmLayer?: number }
): ResolvedCatalogPromptOptions {
  const isCrm = Boolean(options?.isCrmCustomer);
  const activeCrmLayer = options?.activeCrmLayer ?? 0;
  const crmOpts = resolveCrmCatalogPromptOptions(accountId, isCrm, activeCrmLayer, lead?.id);
  const profiles = getAccountBroadcastPromoProfiles(accountId);
  const leadLabels = lead?.id ? labelRepo.getForLead(lead.id) : [];
  const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const effectivePromoLead =
    lead && !lead.broadcast_promo_active && lead.phone
      ? leadRepo.findActiveBroadcastPromoSibling(accountId, lead.phone) ?? lead
      : lead;
  const promoEval = evaluateBroadcastPromoForLead({
    profiles,
    lead: effectivePromoLead,
    isCrmCustomer: isCrm,
    activeCrmLayer,
    leadLabels,
    tzOffsetHours,
  });

  if (promoEval.activeProfile) {
    const expLabel = promoEval.expiresAtMs
      ? formatAccountDateTimeLabel(promoEval.expiresAtMs, tzOffsetHours)
      : "selama masa promo aktif";
    const resolvedGuideline = promoEval.aiGuideline
      ? promoEval.aiGuideline.replace(/\{promo_sampai\}/gi, expLabel)
      : promoEval.aiGuideline;
    return {
      ...crmOpts,
      useCustomProducts: true,
      customCatalogSource: "broadcast_promo",
      customCatalogName: promoEval.activeProfile.name,
      customProductsMarkdown: promoEval.activeProfile.catalogMarkdown,
      promoAiGuideline: resolvedGuideline,
      promoExpiresAtMs: promoEval.expiresAtMs,
      expiredPromoAtMs: null,
    };
  }
  return {
    ...crmOpts,
    expiredPromoAtMs: promoEval.expiredAtMs,
  };
}

export function buildDynamicLeadContext(
  lead: Lead,
  latestText: string,
  catalogOptions?: ResolvedCatalogPromptOptions
): string {
  const accountId = lead.account_id ?? 1;
  const { adsMapping } = getKnowledge(accountId);
  const matchedCampaign = adsMapping.find(
    (c) =>
      (lead.ad_title && lead.ad_title.toLowerCase().includes(c.adName.toLowerCase())) ||
      (c.keyword && latestText.toLowerCase().includes(c.keyword.toLowerCase()))
  );

  const allowWaProfileName = settingsRepo.get("ai_greet_with_wa_name", accountId) === "true";
  const nameCallMode =
    settingsRepo.get("ai_name_call_mode", accountId) === "first" ? "first" : "full";
  const latestOrderForName = orderRepo.findLatestForLead(lead.id, lead.phone, accountId);
  const confirmedName =
    lead.custom_name?.trim() || latestOrderForName?.customer_name?.trim() || "";
  const effectiveCustomerName =
    confirmedName || (allowWaProfileName ? lead.push_name?.trim() || "" : "");
  const effectiveCallName = effectiveCustomerName
    ? formatCustomerCallName(effectiveCustomerName, nameCallMode)
    : "";
  const detectedHonorific = effectiveCallName
    ? extractHonorificPrefix(effectiveCallName)
    : null;

  const tzOffsetHours = settingsRepo.getTimezoneOffsetHours(accountId);
  const nowMs = Date.now();
  const nowClockLabel = formatAccountDateTimeLabel(nowMs, tzOffsetHours);

  const lines = [
    "=== KONTEKS CUSTOMER SAAT INI ===",
    `Waktu Saat Ini: ${nowClockLabel}`,
    `Nama Customer: ${effectiveCustomerName || 'Belum diketahui (cukup panggil "Kak" tanpa nama)'}`,
    ...(effectiveCallName && effectiveCallName !== effectiveCustomerName
      ? [`Nama Panggilan Customer (untuk disapa di chat): ${effectiveCallName}`]
      : []),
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
    const latestOrder = latestOrderForName ?? orderRepo.findLatestForLead(lead.id, lead.phone, accountId);
    const repeatMode = settingsRepo.get("auto_crm_repeat_order_mode", accountId) || "confirm_existing";
    const savedName = effectiveCustomerName || "Belum ada";
    const savedAddress = lead.address?.trim() || latestOrder?.address?.trim() || "Belum ada";
    const savedCity = lead.city?.trim();
    const savedShareloc = lead.shareloc_url?.trim();
    const savedNotes = lead.notes?.trim() || latestOrder?.notes?.trim();

    lines.push("", "=== KONTEKS PELANGGAN CRM (PASCA-ORDER) ===");
    lines.push(
      `Customer ini adalah pelanggan CRM pasca-order yang sebelumnya menerima sapaan/follow-up berkala.`
    );
    lines.push(
      `Data Tersimpan: Nama=${savedName} | No.WA=${lead.phone} | Alamat=${savedAddress}${savedCity ? ` | Kota=${savedCity}` : ""}${savedShareloc ? ` | Sharelok=${savedShareloc}` : ""}${savedNotes ? ` | Catatan=${savedNotes}` : ""}`
    );
    if (latestOrder?.items_summary) {
      lines.push(`Pesanan Terakhir: ${latestOrder.items_summary}`);
    }
    if (repeatMode === "ask_full") {
      lines.push(
        `Aturan Repeat Order CRM: HANYA apabila pelanggan sendiri menyatakan ingin memesan lagi, tanyakan ulang data lengkap penerima, produk/jumlah, dan alamat pengirimannya. Jika pelanggan sekadar memberi testimoni positif atau ucapan terima kasih, JANGAN meminta data order dan JANGAN memaksa jualan.`
      );
    } else {
      lines.push(
        `Aturan Repeat Order CRM: Data pelanggan di atas sudah tersimpan — HANYA kirim ulang ringkasan data penerima/alamat/pembayaran untuk dikonfirmasi APABILA pelanggan secara eksplisit meminta repeat order (mis. "mau pesan lagi", "order lagi", "kirim lagi"), lalu panggil save_order setelah dikonfirmasi. Jika pelanggan hanya merespons puas/testimoni/ucapan terima kasih (mis. "Alhamdulillah puas", "makasih"), DILARANG mencetak ringkasan data lama dan DILARANG bertanya "mau pesan berapa kali ini?".`
      );
    }
  }

  if (!allowWaProfileName && !confirmedName) {
    lines.push(
      `Aturan Panggilan Nama (WAJIB): Pelanggan BELUM menyebutkan namanya sendiri di chat. DILARANG memanggil atau menebak nama dari profil WhatsApp — cukup sapa "Kak" saja tanpa nama sampai pelanggan menyebutkan namanya sendiri.`
    );
  } else if (effectiveCallName) {
    const callRules: string[] = [];
    if (nameCallMode === "first") {
      callRules.push(
        `Panggil pelanggan cukup dengan nama panggilan "${effectiveCallName}" (jangan kepanjangan memakai nama belakang di sapaan chat).`
      );
    }
    if (detectedHonorific) {
      callRules.push(
        `Nama sudah mengandung sapaan hormat "${detectedHonorific}" — panggil langsung "${effectiveCallName}" TANPA menambah kata "Kak" di depannya (JANGAN tulis "Kak ${effectiveCallName}").`
      );
    }
    if (callRules.length > 0) {
      lines.push(`Aturan Panggilan Nama (WAJIB): ${callRules.join(" ")}`);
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

  const silentEscalation = settingsRepo.get("auto_escalate_silent", accountId) !== "false";
  if (settingsRepo.get("auto_escalate_unknown", accountId) !== "false") {
    lines.push(
      silentEscalation
        ? `Aturan Pertanyaan di Luar Knowledge/FAQ & Komplain: Jika pelanggan komplain, marah-marah, atau bertanya hal yang TIDAK ada jawabannya di Product Knowledge maupun FAQ (misal: area luar jangkauan, permintaan khusus, atau stok/harga yang tidak tercantum), JANGAN mengarang jawaban dan JANGAN mengirim balasan teks ke pelanggan — langsung panggil tool escalate_to_human agar admin manusia mengambil alih tanpa balasan bot.`
        : `Aturan Pertanyaan di Luar Knowledge/FAQ: Jika pelanggan bertanya hal yang TIDAK ada jawabannya di Product Knowledge maupun FAQ (misal: area luar jangkauan, permintaan khusus, komplain, atau stok/harga yang tidak tercantum), JANGAN mengarang jawaban — sampaikan dengan sopan akan dibantu oleh admin lalu segera panggil tool escalate_to_human.`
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
    `Aturan Gaya Balasan: Langsung tulis isi balasan secara natural tanpa awalan atau tag internal apa pun seperti "[Admin Manusia]:", "[Admin]:", "[Bot]:", atau "[CS]:". Jangan mengaku sebagai manusia jika ditanya; jelaskan secara singkat dan ramah bahwa kamu adalah CS virtual yang dapat menghubungkan customer dengan admin bila diperlukan.`
  );

  if (catalogOptions?.customCatalogSource === "broadcast_promo") {
    const promoName = catalogOptions.customCatalogName || "Promo Broadcast";
    lines.push(
      `ATURAN HARGA PROMO BROADCAST AKTIF (MUTLAK): Pelanggan ini sedang berada dalam masa ${promoName}. Seluruh penyebutan harga maupun pengisian "Format Data Order" WAJIB memakai harga promo dari PRODUCT KNOWLEDGE (KHUSUS PROMO BROADCAST) aktif di atas — DILARANG menyalin angka harga normal/lama/CRM sebelumnya dari riwayat chat, form order terdahulu, maupun pesan Follow-Up sebelumnya!`
    );
    if (catalogOptions.promoExpiresAtMs) {
      const expLabel = formatAccountDateTimeLabel(catalogOptions.promoExpiresAtMs, tzOffsetHours);
      const remainingMin = Math.max(1, Math.ceil((catalogOptions.promoExpiresAtMs - nowMs) / 60_000));
      const remainingLabel =
        remainingMin >= 60
          ? remainingMin % 60 === 0
            ? `±${Math.floor(remainingMin / 60)} jam`
            : `±${Math.floor(remainingMin / 60)} jam ${remainingMin % 60} menit`
          : `±${remainingMin} menit`;
      lines.push(
        `Promo Broadcast Aktif untuk Pelanggan Ini (${promoName}) — BATAS WAKTU PROMO RESMI (MUTLAK & PRIORITAS UTAMA): Saat ini (${nowClockLabel}) promo MASIH BERLAKU s/d ${expLabel} (tersisa ${remainingLabel} lagi). Jika pelanggan menanyakan sampai kapan atau apakah masih promo, WAJIB jawab sesuai batas waktu resmi ${expLabel} dan hitung dari Waktu Saat Ini (${nowClockLabel}). Apabila pada panduan teks tambahan maupun riwayat chat terdahulu tertulis jam berakhir yang berbeda, ABAIKAN jam lama tersebut dan gunakan ${expLabel}.`
      );
    }
  } else if (
    catalogOptions?.expiredPromoAtMs &&
    nowMs - catalogOptions.expiredPromoAtMs <= 7 * 86_400_000
  ) {
    const expLabel = formatAccountDateTimeLabel(catalogOptions.expiredPromoAtMs, tzOffsetHours);
    lines.push(
      `Catatan Masa Promo Broadcast: Promo broadcast pelanggan ini sudah berakhir pada ${expLabel} (waktu saat ini: ${nowClockLabel}). Jangan tawarkan/berikan harga promo tersebut; sampaikan dengan sopan bahwa promo telah berakhir pada ${expLabel} dan tawarkan harga reguler yang masih berlaku.`
    );
  }

  return lines.join("\n");
}

export function buildDeepSeekMessages(
  lead: Lead,
  recentMessages: Message[],
  latestText: string
): ChatCompletionMessageParam[] {
  const accountId = lead.account_id ?? 1;
  const isCrm = crmRepo.isCrmLead(lead.id, lead.phone, accountId);
  const crmContact = isCrm ? crmRepo.findForLead(lead.id, lead.phone, accountId) : undefined;
  const catalogOptions = resolveLeadCatalogPromptOptions(accountId, lead, {
    isCrmCustomer: isCrm,
    activeCrmLayer: crmContact?.crm_step ?? 0,
  });
  const styleRef = retrieveStyleBankContext({
    styleBank: getKnowledge(accountId).styleBank,
    latestText,
    recentMessages,
  });
  const result: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt(catalogOptions) },
    { role: "system", content: buildDynamicLeadContext(lead, latestText, catalogOptions) },
    ...(styleRef.text
      ? [
          {
            role: "system" as const,
            content:
              `=== REFERENSI GAYA BAHASA SAJA (BUKAN SUMBER HARGA/PROMO/STOK/FAKTA) ===\n` +
              `PERHATIAN: Bagian ini HANYA referensi gaya bahasa & pola 2 bubble. DILARANG mengambil angka harga, nominal diskon/hemat, promo, garansi, atau klaim stok dari contoh di bawah — seluruh fakta WAJIB mengikuti PRODUCT KNOWLEDGE & FAQ aktif di atas.\n${styleRef.text}`,
          },
        ]
      : []),
  ];

  for (const msg of recentMessages) {
    const formattedContent = formatMessageContentWithQuote(msg);
    if (msg.sender_type === "customer") {
      const prev = result[result.length - 1];
      if (prev && prev.role === "user" && typeof prev.content === "string") {
        prev.content = `${prev.content}\n${formattedContent}`;
      } else {
        result.push({ role: "user", content: formattedContent });
      }
    } else if (msg.sender_type === "bot") {
      result.push({ role: "assistant", content: formattedContent });
    } else {
      result.push({ role: "assistant", content: formattedContent });
    }
  }

  // If a customer message arrived while a prior AI turn was in-flight, the prior bot reply
  // may have a newer timestamp in DB than that customer message. Ensure latestText is still
  // presented as the final unanswered user turn when recentMessages ends with assistant.
  const trimmedLatest = latestText.trim();
  const lastEntry = result[result.length - 1];
  if (trimmedLatest && lastEntry && lastEntry.role === "assistant") {
    result.push({ role: "user", content: trimmedLatest });
  }

  return result;
}

export function formatMessageContentWithQuote(msg: {
  content: string;
  quoted_sender?: string | null;
  quoted_content?: string | null;
}): string {
  const quotedContent = msg.quoted_content?.trim();
  if (!quotedContent) {
    return msg.content;
  }
  const quotedSender = msg.quoted_sender?.trim();
  const quoteLabel =
    quotedSender === "Anda"
      ? "Quote pesan Kita (Admin/Bot)"
      : `Quote pesan Pelanggan (${quotedSender || "Pelanggan"})`;
  return `[${quoteLabel}: "${quotedContent}"]\n${msg.content}`;
}
