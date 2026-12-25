import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "minai-fuzz-"));
process.env.DB_PATH = path.join(tmpDir, "fuzz.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpDir, "logs");

// Deterministic PRNG (Mulberry32) so fuzz runs are reproducible
function createRng(seed = 20261215) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randomText(rng, minLen, maxLen) {
  const chars =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _-%\\'\"!@#$&*()\n😊🙏🎉";
  const len = minLen + Math.floor(rng() * (maxLen - minLen + 1));
  let out = "";
  for (let i = 0; i < len; i++) {
    out += chars[Math.floor(rng() * chars.length)];
  }
  return out;
}

describe("MinAI Property-Based / Fuzzing Invariants", () => {
  let dbMod;
  let leadRepo;
  let messageRepo;
  let parserMod;
  let msgHandlerMod;

  before(async () => {
    dbMod = await import("../dist/database/db.js");
    dbMod.initDatabase();
    const repos = await import("../dist/database/repositories.js");
    leadRepo = repos.leadRepo;
    messageRepo = repos.messageRepo;
    parserMod = await import("../dist/whatsapp/manualOrderParser.js");
    msgHandlerMod = await import("../dist/whatsapp/messageHandler.js");
  });

  after(() => {
    try {
      dbMod?.getDb()?.close();
    } catch {
      // ignore
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("fuzzes extractCustomerNameFromText & extractManualOrderFromText across 250 random inputs without crashing or exceeding bounds", () => {
    const rng = createRng(101);
    const labels = ["Nama", "Nama Penerima", "Nama Pemesan", "Nama Lengkap", "CS"];
    for (let i = 0; i < 250; i++) {
      const label = pick(rng, labels);
      const val = randomText(rng, 0, 90).replace(/\n/g, " ");
      const addr = randomText(rng, 0, 80).replace(/\n/g, " ");
      const items = randomText(rng, 0, 40).replace(/\n/g, " ");
      const text = `${label} : ${val}\nAlamat Lengkap : ${addr}\nJumlah Cup : ${items}\nPembayaran : COD`;

      const name = parserMod.extractCustomerNameFromText(text);
      if (name !== null) {
        assert.ok(name.length >= 2 && name.length <= 60, `Name length out of bounds: ${name.length}`);
        assert.notEqual(name, "-");
        assert.equal(name.includes("\n"), false);
      }

      const order = parserMod.extractManualOrderFromText(text);
      if (order !== null) {
        assert.ok(order.customerName.length >= 2 && order.customerName.length <= 60);
        assert.ok(order.address.length >= 5);
        assert.ok(order.itemsSummary.length >= 1);
      }
    }
  });

  it("fuzzes messageRepo.searchGlobal with 120 SQL wildcard & special-char inputs safely", () => {
    const rng = createRng(202);
    const lead = leadRepo.upsertFromIncoming({
      accountId: 1,
      jid: "628111000222@s.whatsapp.net",
      phone: "628111000222",
      pushName: "Fuzz Search",
    });
    messageRepo.create({
      accountId: 1,
      leadId: lead.id,
      waMessageId: "fuzz-msg-1",
      senderType: "customer",
      content: "Promo 50% diskon spesial hari_ini 'test' \\slash",
    });

    for (let i = 0; i < 120; i++) {
      const q = randomText(rng, 1, 20);
      const results = messageRepo.searchGlobal(1, q, 20);
      assert.ok(Array.isArray(results));
      assert.ok(results.length <= 20);
      // Account 2 must remain strictly isolated
      const iso = messageRepo.searchGlobal(2, q, 20);
      assert.equal(iso.length, 0);
    }
  });

  it("fuzzes extractQuotedContext across 120 nested/malformed Baileys message payloads", async () => {
    const rng = createRng(303);
    const wrappers = ["direct", "ephemeral", "viewOnce", "empty"];
    const mediaKeys = ["conversation", "extendedTextMessage", "imageMessage", "videoMessage", "stickerMessage"];

    for (let i = 0; i < 120; i++) {
      const wrap = pick(rng, wrappers);
      const qKey = pick(rng, mediaKeys);
      const stanzaId = rng() > 0.2 ? `stanza-${i}` : "";
      const qText = randomText(rng, 0, 50);

      let inner = undefined;
      if (wrap !== "empty") {
        const quotedMessage =
          qKey === "conversation"
            ? { conversation: qText }
            : qKey === "extendedTextMessage"
              ? { extendedTextMessage: { text: qText } }
              : qKey === "imageMessage"
                ? { imageMessage: { caption: qText } }
                : qKey === "videoMessage"
                  ? { videoMessage: { caption: qText } }
                  : { stickerMessage: {} };

        inner = {
          extendedTextMessage: {
            text: "balasan fuzz",
            contextInfo: {
              stanzaId,
              quotedMessage,
            },
          },
        };
      }

      const message =
        wrap === "ephemeral"
          ? { ephemeralMessage: { message: inner } }
          : wrap === "viewOnce"
            ? { viewOnceMessage: { message: inner } }
            : inner;

      const res = await msgHandlerMod.extractQuotedContext(
        { key: { id: `m-${i}`, remoteJid: "628111000222@s.whatsapp.net", fromMe: false }, message },
        1,
        "Fuzz User"
      );
      assert.ok(res && typeof res === "object");
      if (!stanzaId || wrap === "empty") {
        assert.equal(res.quotedWaMessageId, null);
      } else {
        assert.equal(res.quotedWaMessageId, stanzaId);
        assert.ok(typeof res.quotedContent === "string" && res.quotedContent.length > 0);
      }
    }
  });

  it("fuzzes formatCustomerCallName & extractHonorificPrefix against noisy WhatsApp display names", async () => {
    const { formatCustomerCallName, extractHonorificPrefix } = await import(
      "../dist/utils/customerName.js"
    );
    const samples = [
      "",
      "   ",
      "~~~",
      "Bu   Sari   Wijaya 😊",
      "Pak. Budi Santoso",
      "Oma   Tina",
      "~Mbak_Rina",
      "Dr. Hendra Kusuma, S.Kom",
      "😀🎉   ",
      "6281234567890",
      "A B C D E F",
    ];
    for (const s of samples) {
      const first = formatCustomerCallName(s, "first");
      const full = formatCustomerCallName(s, "full");
      const hon = extractHonorificPrefix(s);
      assert.equal(typeof first, "string");
      assert.equal(typeof full, "string");
      assert.ok(hon === null || typeof hon === "string");
      assert.ok(first.length <= full.length);
    }
  });
});
