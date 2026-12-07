import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import { labelRepo, settingsRepo, type Lead, type Message } from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";

export function buildStaticSystemPrompt(): string {
  const { systemRules, products, faq } = getKnowledge();

  return [
    "=== ATURAN FORMAT WHATSAPP (WAJIB) ===",
    "- Untuk menebalkan teks di WhatsApp, gunakan SATU tanda bintang: *teks* (contoh: *FREE ONGKIR*). DILARANG menggunakan **dua bintang** (**teks**) atau heading Markdown (#).",
    "- Gunakan _miring_ untuk teks miring dan ~coret~ untuk teks dicoret.",
    "- Selalu ikuti identitas CS, nama toko, dan daftar produk TERBARU di bawah ini; abaikan jika di riwayat chat lama pernah tertulis nama CS atau produk berbeda.",
    "- Jika di PRODUCT KNOWLEDGE terdapat `Gambar Produk` (/api/media/...) pada produk tertentu, HANYA panggil tool `send_product_image` ketika pelanggan menanyakan katalog, daftar produk, daftar harga, atau foto/gambar produk. JANGAN kirim gambar produk saat mengirim form order, proses closing, atau konfirmasi pesanan.",
    "- WAJIB kirim satu per satu per produk jika mengirim lebih dari 1 produk yang memiliki `Gambar Produk`: panggil `send_product_image` untuk masing-masing produk dengan mengisi parameter `caption` berisi nama, harga/varian, dan info produk tersebut saja (1 bubble = 1 gambar + info produk yang sesuai). Setelah semua produk dikirim lewat tool, tulis hanya teks penutup singkat (info ongkir / ajakan order) pada balasan akhir tanpa mengulang daftar produk yang sudah dikirim di caption.",
    "- Jika pelanggan sudah memberikan Nama Pemesan, Jumlah/Paket, dan Alamat Lengkap (meski belum mengirim Share Lokasi), WAJIB langsung panggil tool `save_order` saat itu juga.",
    "",
    "=== ATURAN & PERSONA CS ===",
    systemRules,
    "",
    "=== PRODUCT KNOWLEDGE ===",
    products,
    "",
    "=== FAQ ===",
    faq,
  ].join("\n");
}

export function buildDynamicLeadContext(lead: Lead, latestText: string): string {
  const { adsMapping } = getKnowledge();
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

  const accountId = lead.account_id ?? 1;
  const availableLabels = labelRepo.listActive(accountId);
  if (availableLabels.length > 0) {
    lines.push(`Daftar WA Tersedia: ${availableLabels.map((l) => l.name).join(", ")}`);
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
  const result: ChatCompletionMessageParam[] = [
    { role: "system", content: buildStaticSystemPrompt() },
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
