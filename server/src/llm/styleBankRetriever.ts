export interface StyleBankSection {
  id: string;
  title: string;
  body: string;
}

export interface RetrieveStyleBankOptions {
  styleBank: string;
  latestText?: string;
  recentMessages?: Array<{ sender_type: string; content: string }>;
  isFollowUp?: boolean;
  followUpStep?: number;
  maxChars?: number;
}

export interface RetrieveStyleBankResult {
  text: string;
  matchedIds: string[];
}

const CATEGORY_MATCHERS: Array<{
  id: string;
  keywords: RegExp[];
  matchBonus?: number;
}> = [
  {
    id: "1",
    keywords: [/\b(halo|hai|hi|pagi|siang|sore|malam|assalamualaikum|p|permisi|katalog|pricelist|menu|ada\??)\b/i],
  },
  {
    id: "2",
    keywords: [
      /\b(kecamatan|domisili|jakarta|bogor|depok|tangerang|bekasi|jabodetabek|daerah|wilayah|area|alamat|kirim ke|rumah|gudang)\b/i,
    ],
  },
  {
    id: "3",
    keywords: [/\b(baru pertama|belum pernah|pernah beli|utuh|biasa beli|baru lihat|kenalan)\b/i],
  },
  {
    id: "4",
    keywords: [/\b(berapa gram|gram|berat|keluarga|acara|stok|sendiri|rame|berdua|orang)\b/i],
  },
  {
    id: "5",
    keywords: [/\b(coba dulu|coba satu|1 cup|satu cup|satu dulu|sendiri aja|budget|takut nggak cocok|belum yakin)\b/i],
  },
  {
    id: "6",
    keywords: [/\b(keluarga|anak|acara|rame|simpan|stok|cukup nggak|2 cup|3 cup|dua cup|tiga cup)\b/i],
  },
  {
    id: "6A",
    keywords: [
      /\b(harga|berapa|brp|katalog|paket|2 cup|dua cup|lebih hemat|untung mana|127|197|287)\b/i,
    ],
  },
  {
    id: "7",
    keywords: [/\b(cod|bayar di tempat|transfer|tf|bayar|ketipu|pembayaran|bayarnya)\b/i],
    matchBonus: 3,
  },
  {
    id: "8",
    keywords: [/\b(ragu|toko online|toko beneran|takut beda|aman|asli|garansi|zonk|hambar|asam|nggak cocok)\b/i],
    matchBonus: 2,
  },
  {
    id: "9",
    keywords: [/\b(biji|kupas|kulit|frozen|beku|fresh|segar|asal|palu|bali|gram|isi)\b/i],
  },
  {
    id: "10",
    keywords: [/\b(mahal|kemahalan|kurang|diskon|nego|budget|murah|di tempat lain)\b/i],
    matchBonus: 3,
  },
  {
    id: "11",
    keywords: [/\b(promo|diskon|potongan|iklan|harga spesial|di bawah 100)\b/i],
    matchBonus: 3,
  },
  {
    id: "12",
    keywords: [/\b(kirim|same-?day|hari ini|jam berapa|cepat|cepet|malam ini|luar jabodetabek|luar kota|ongkir|sampai|sampe)\b/i],
    matchBonus: 2,
  },
  {
    id: "13",
    keywords: [/\b(foto|gambar|lihat|liat|penampakan|bentuk|kayak gimana|siung|isi kotak|aslinya)\b/i],
    matchBonus: 3,
  },
  {
    id: "14",
    keywords: [/\b(lihat dulu|liat dulu|mikir dulu|pikir dulu|cek sama keluarga|bingung pilih)\b/i],
    matchBonus: 4,
  },
  {
    id: "19",
    keywords: [/\b(kayaknya|cocok|enak kayaknya|mau deh|mau 1|mau 2|mau dua|mau satu|ambil dua|ambil satu)\b/i],
    matchBonus: 2,
  },
  {
    id: "20",
    keywords: [/\b(mau order|order|pesan|pesen|format|nama saya|alamat|sharelok|share lokasi|kirim ke)\b/i],
    matchBonus: 3,
  },
  {
    id: "21",
    keywords: [/\b(nanti aja|chat lagi nanti|besok|ingetin|nanti sore|bulan depan|tunda|pending)\b/i],
    matchBonus: 4,
  },
  {
    id: "22",
    keywords: [/\b(tidak berminat|nggak minat|ga minat|gak jadi|nggak jadi|jangan chat|stop|berhenti|udah beli)\b/i],
    matchBonus: 5,
  },
];

export function parseStyleBankSections(markdown: string): StyleBankSection[] {
  const clean = (markdown ?? "").replace(/\r\n/g, "\n").trim();
  if (!clean) return [];

  const sections: StyleBankSection[] = [];
  const headingRe = /^###\s+([0-9]+[A-Z]?)\.\s+([^\n]+)$/gm;
  const matches: Array<{ id: string; title: string; start: number; bodyStart: number }> = [];

  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(clean)) !== null) {
    matches.push({
      id: m[1].toUpperCase(),
      title: m[2].trim(),
      start: m.index,
      bodyStart: m.index + m[0].length,
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextStart = i + 1 < matches.length ? matches[i + 1].start : clean.length;
    const body = clean.slice(cur.bodyStart, nextStart).trim();
    if (body) {
      sections.push({ id: cur.id, title: cur.title, body });
    }
  }

  return sections;
}

export function retrieveStyleBankContext(opts: RetrieveStyleBankOptions): RetrieveStyleBankResult {
  const sections = parseStyleBankSections(opts.styleBank);
  if (sections.length === 0) {
    return { text: "", matchedIds: [] };
  }

  const maxChars = opts.maxChars ?? 4800;
  const latest = (opts.latestText ?? "").trim();
  const recentCustomerText = (opts.recentMessages ?? [])
    .filter((m) => m.sender_type === "customer")
    .slice(-3)
    .map((m) => m.content)
    .join(" ");
  const queryText = `${latest} ${recentCustomerText}`.trim();

  const scores = new Map<string, number>();
  for (const s of sections) {
    scores.set(s.id, 0);
  }

  // Keyword scoring against latest text (weighted 3x) and recent customer context (1x)
  for (const rule of CATEGORY_MATCHERS) {
    if (!scores.has(rule.id)) continue;
    let score = 0;
    for (const re of rule.keywords) {
      const globalRe = new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`);
      const latestHits = latest ? (latest.match(globalRe)?.length ?? 0) : 0;
      const recentHits = recentCustomerText ? (recentCustomerText.match(globalRe)?.length ?? 0) : 0;
      score += latestHits * 5 + recentHits * 2;
    }
    if (score > 0) {
      scores.set(rule.id, (scores.get(rule.id) ?? 0) + score + (rule.matchBonus ?? 0));
    }
  }

  // Stage & Follow-Up boosts
  const msgCount = opts.recentMessages?.length ?? 0;
  if (opts.isFollowUp) {
    const fuStep = opts.followUpStep ?? 0;
    const fuCategoryByStep = ["15", "16", "17", "18"];
    const targetFuId = fuCategoryByStep[Math.min(fuStep, fuCategoryByStep.length - 1)];
    if (scores.has(targetFuId)) {
      scores.set(targetFuId, (scores.get(targetFuId) ?? 0) + 12);
    }
  } else if (msgCount <= 2) {
    if (scores.has("1")) scores.set("1", (scores.get("1") ?? 0) + 2);
    if (scores.has("2")) scores.set("2", (scores.get("2") ?? 0) + 1);
  }

  // Sort by score desc, keep up to 2 sections within maxChars (preferring top 2-3)
  const ranked = sections
    .map((s) => ({ section: s, score: scores.get(s.id) ?? 0 }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  // Fallback for very short/unmatched first message
  if (ranked.length === 0 && queryText.length > 0) {
    const fallback = sections.find((s) => s.id === "1") ?? sections[0];
    ranked.push({ section: fallback, score: 1 });
  }

  const chosen: StyleBankSection[] = [];
  let totalChars = 0;
  for (const item of ranked.slice(0, 3)) {
    const block = `### ${item.section.id}. ${item.section.title}\n${item.section.body}`;
    if (chosen.length > 0 && totalChars + block.length > maxChars) {
      // Allow a truncated slice only if we only have 1 section so far and remaining budget >= 600
      break;
    }
    if (block.length > maxChars && chosen.length === 0) {
      chosen.push({
        ...item.section,
        body: item.section.body.slice(0, maxChars - 80).trimEnd() + "\n...",
      });
      totalChars = maxChars;
      break;
    }
    chosen.push(item.section);
    totalChars += block.length + 2;
  }

  const text = chosen.map((s) => `### ${s.id}. ${s.title}\n${s.body}`).join("\n\n");
  return {
    text,
    matchedIds: chosen.map((s) => s.id),
  };
}
