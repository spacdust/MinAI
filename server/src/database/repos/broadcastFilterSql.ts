import type { BroadcastFilterCriteria } from "./types.js";

const SIBLING_LEAD_SCOPE = (alias = "m", col = "lead_id") =>
  `(${alias}.${col} = l.id OR (COALESCE(trim(l.phone), '') != '' AND ${alias}.${col} IN (SELECT l2.id FROM leads l2 WHERE l2.account_id = l.account_id AND l2.phone = l.phone)))`;

const NEVER_BOUGHT_EXPR = `(
  NOT EXISTS (
    SELECT 1 FROM orders o
    WHERE o.status != 'CANCELLED'
      AND ${SIBLING_LEAD_SCOPE("o", "lead_id")}
  )
  AND l.status NOT IN ('CLOSING', 'ORDERED', 'SCHEDULED', 'CRM_NEED_HUMAN')
  AND cc.id IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM lead_labels ll
    JOIN wa_labels wl ON wl.account_id = ll.account_id AND wl.id = ll.label_id AND wl.deleted = 0
    WHERE ll.account_id = l.account_id
      AND ${SIBLING_LEAD_SCOPE("ll", "lead_id")}
      AND (
        lower(trim(wl.name)) IN ('order baru', 'order selesai', 'orderan baru', 'orderan selesai', 'crm', 'crm new')
        OR lower(trim(wl.name)) LIKE 'ro %'
      )
  )
)`;

const CUSTOMER_REPLIED_EXPR = `(
  EXISTS (
    SELECT 1 FROM messages mc
    WHERE mc.sender_type = 'customer'
      AND ${SIBLING_LEAD_SCOPE("mc", "lead_id")}
      AND mc.id > COALESCE(
        (
          SELECT MIN(mo.id) FROM messages mo
          WHERE mo.sender_type IN ('bot', 'admin')
            AND ${SIBLING_LEAD_SCOPE("mo", "lead_id")}
            AND COALESCE(mo.content, '') NOT LIKE '*[Eskalasi%'
            AND COALESCE(mo.content, '') NOT LIKE '*[Order Masuk%'
        ),
        9223372036854775807
      )
  )
  OR (
    SELECT COUNT(*) FROM messages mc2
    WHERE mc2.sender_type = 'customer'
      AND ${SIBLING_LEAD_SCOPE("mc2", "lead_id")}
  ) >= 2
)`;

const BUYING_INTENT_KEYWORDS = [
  "mau pesan",
  "mau order",
  "mau beli",
  "mau ambil",
  "jd beli",
  "jadi beli",
  "mau dong",
  "pesan 1",
  "pesan 2",
  "pesan 3",
  "order 1",
  "order 2",
  "order 3",
  "beli 1",
  "beli 2",
  "beli 3",
  "1 cup",
  "2 cup",
  "3 cup",
  "paket 1",
  "paket 2",
  "paket 3",
  "cara pesan",
  "cara order",
  "cara beli",
  "format order",
  "bisa cod",
  "bayar cod",
  "rekening",
  "no rek",
  "qris",
  "transfer",
  "ongkir",
  "sharelok",
  "share loc",
  "share lokasi",
  "kirim ke ",
  "dikirim ke ",
  "alamat saya",
  "alamatnya",
  "kecamatan",
] as const;

const BUYING_INTENT_LIKE_SQL = BUYING_INTENT_KEYWORDS.map(
  (kw) => `lower(COALESCE(mc.content, '')) LIKE '%${kw}%'`
).join(" OR ");

const INTERESTED_NOT_CLOSED_EXPR = `(
  ${NEVER_BOUGHT_EXPR}
  AND (
    l.status IN ('INTERESTED', 'NEED_HUMAN')
    OR EXISTS (
      SELECT 1 FROM lead_labels ll
      JOIN wa_labels wl ON wl.account_id = ll.account_id AND wl.id = ll.label_id AND wl.deleted = 0
      WHERE ll.account_id = l.account_id
        AND ${SIBLING_LEAD_SCOPE("ll", "lead_id")}
        AND (
          lower(wl.name) LIKE '%prospek%'
          OR lower(wl.name) LIKE '%tertarik%'
          OR lower(wl.name) LIKE '%minat%'
        )
    )
    OR EXISTS (
      SELECT 1 FROM messages mc
      WHERE mc.sender_type = 'customer'
        AND ${SIBLING_LEAD_SCOPE("mc", "lead_id")}
        AND lower(trim(COALESCE(mc.content, ''))) != 'lihat katalog untuk cek promo'
        AND (${BUYING_INTENT_LIKE_SQL})
    )
  )
)`;

const OUTSIDE_COVERAGE_PHRASES = [
  "luar jabodetabek",
  "di luar jabodetabek",
  "diluar jabodetabek",
  "luar jangkauan",
  "di luar jangkauan",
  "diluar jangkauan",
  "luar area pengiriman",
  "di luar area",
  "diluar area",
  "belum bisa kirim",
  "tidak bisa kirim",
  "belum melayani",
  "belum menjangkau",
  "belum bisa dijangkau",
  "belum terjangkau",
  "hanya melayani jabodetabek",
  "hanya melayani area jabodetabek",
  "baru melayani jabodetabek",
  "baru melayani area jabodetabek",
  "hanya jabodetabek",
  "cuma jabodetabek",
  "khusus jabodetabek",
] as const;

const OUTSIDE_COVERAGE_LIKE_SQL = OUTSIDE_COVERAGE_PHRASES.map(
  (p) => `lower(COALESCE(mo.content, '')) LIKE '%${p}%'`
).join(" OR ");

const OUTSIDE_CITIES = [
  "surabaya",
  "bandung",
  "lampung",
  "semarang",
  "jogja",
  "yogya",
  "yogyakarta",
  "palembang",
  "makassar",
  "malang",
  "sidoarjo",
  "gresik",
  "cirebon",
  "tegal",
  "purwakarta",
  "subang",
  "indramayu",
  "karawang",
  "cilegon",
  "pandeglang",
  "sukabumi",
  "cianjur",
  "garut",
  "tasikmalaya",
  "pekanbaru",
  "batam",
  "pontianak",
  "banjarmasin",
  "balikpapan",
  "samarinda",
  "manado",
  "singkawang",
  "denpasar",
  "lombok",
  "mataram",
  "kupang",
  "ambon",
  "jayapura",
  "surakarta",
  "jawa tengah",
  "jawa timur",
  "kalimantan",
  "sumatera",
  "sumatra",
  "sulawesi",
] as const;

const OUTSIDE_CITIES_LIKE_SQL = [
  ...OUTSIDE_CITIES.map((c) => `lower(COALESCE(mc.content, '')) LIKE '%${c}%'`),
  `(lower(COALESCE(mc.content, '')) LIKE '%medan%' AND lower(COALESCE(mc.content, '')) NOT LIKE '%medan satria%')`,
  `(
    (
      (' ' || replace(lower(COALESCE(mc.content, '')), char(10), ' ') || ' ') LIKE '% serang %'
      OR (' ' || replace(lower(COALESCE(mc.content, '')), char(10), ' ') || ' ') LIKE '% serang,%'
      OR (' ' || replace(lower(COALESCE(mc.content, '')), char(10), ' ') || ' ') LIKE '% serang?%'
      OR (' ' || replace(lower(COALESCE(mc.content, '')), char(10), ' ') || ' ') LIKE '% serang.%'
    )
    AND lower(COALESCE(mc.content, '')) NOT LIKE '%serang baru%'
  )`,
].join(" OR ");

const OUTSIDE_JABODETABEK_EXPR = `(
  EXISTS (
    SELECT 1 FROM lead_labels ll
    JOIN wa_labels wl ON wl.account_id = ll.account_id AND wl.id = ll.label_id AND wl.deleted = 0
    WHERE ll.account_id = l.account_id
      AND ${SIBLING_LEAD_SCOPE("ll", "lead_id")}
      AND (
        lower(wl.name) LIKE '%luar jabodetabek%'
        OR lower(wl.name) LIKE '%diluar jabodetabek%'
        OR lower(wl.name) LIKE '%luar kota%'
      )
  )
  OR lower(COALESCE(l.city, '') || ' ' || COALESCE(l.address, '') || ' ' || COALESCE(l.notes, '')) LIKE '%luar jabodetabek%'
  OR lower(COALESCE(l.city, '') || ' ' || COALESCE(l.address, '') || ' ' || COALESCE(l.notes, '')) LIKE '%diluar jabodetabek%'
  OR lower(COALESCE(l.city, '') || ' ' || COALESCE(l.address, '') || ' ' || COALESCE(l.notes, '')) LIKE '%luar kota%'
  OR EXISTS (
    SELECT 1 FROM messages mo
    WHERE ${SIBLING_LEAD_SCOPE("mo", "lead_id")}
      AND COALESCE(mo.content, '') NOT LIKE '*[Eskalasi%'
      AND COALESCE(mo.content, '') NOT LIKE '*[Order Masuk%'
      AND (${OUTSIDE_COVERAGE_LIKE_SQL})
  )
  OR (
    NOT EXISTS (
      SELECT 1 FROM orders o
      WHERE o.status != 'CANCELLED'
        AND ${SIBLING_LEAD_SCOPE("o", "lead_id")}
    )
    AND EXISTS (
      SELECT 1 FROM messages mc
      WHERE mc.sender_type = 'customer'
        AND ${SIBLING_LEAD_SCOPE("mc", "lead_id")}
        AND lower(COALESCE(mc.content, '')) NOT LIKE '%jakarta%'
        AND lower(COALESCE(mc.content, '')) NOT LIKE '%bogor%'
        AND lower(COALESCE(mc.content, '')) NOT LIKE '%depok%'
        AND lower(COALESCE(mc.content, '')) NOT LIKE '%tangerang%'
        AND lower(COALESCE(mc.content, '')) NOT LIKE '%bekasi%'
        AND (${OUTSIDE_CITIES_LIKE_SQL})
    )
  )
)`;

/**
 * Builds SQL WHERE predicates for customer reply engagement, purchase interest,
 * and Jabodetabek service-area exclusion on broadcast target queries.
 */
export function buildBroadcastChatAudienceConditions(
  criteria: BroadcastFilterCriteria
): string[] {
  const conditions: string[] = [];

  if (criteria.replyFilter === "replied") {
    conditions.push(CUSTOMER_REPLIED_EXPR);
  } else if (criteria.replyFilter === "replied_never_ordered") {
    conditions.push(CUSTOMER_REPLIED_EXPR, NEVER_BOUGHT_EXPR);
  } else if (criteria.replyFilter === "no_reply") {
    conditions.push(`NOT ${CUSTOMER_REPLIED_EXPR}`);
  }

  if (criteria.interestFilter === "interested_not_closed") {
    conditions.push(INTERESTED_NOT_CLOSED_EXPR);
  }

  if (criteria.excludeOutsideJabodetabek) {
    conditions.push(`NOT ${OUTSIDE_JABODETABEK_EXPR}`);
  }

  return conditions;
}
