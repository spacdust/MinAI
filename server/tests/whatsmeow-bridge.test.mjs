import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "minai-wm-test-"));
process.env.DB_PATH = path.join(tmpRoot, "bot.db");
process.env.ACTIVITY_LOGS_DIR = path.join(tmpRoot, "logs");

const bridgeMod = await import("../dist/whatsapp/whatsmeowBridge.js");
const messageHandlerMod = await import("../dist/whatsapp/messageHandler.js");

const {
  SidecarProcessManager,
  createWhatsmeowSocket,
  getSidecarBinaryPath,
  isWhatsmeowBinaryAvailable,
  normalizeProtoObjectForBaileys,
  transformSidecarHistorySync,
  RAW_PROTO_MESSAGE_SYMBOL,
} = bridgeMod;
const { parseIncomingMessage } = messageHandlerMod;

test.after(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // ignore cleanup race on Windows file handles
  }
});

test("SidecarProcessManager spawns real compiled wa-sidecar binary and serves /accounts/1/status", async (t) => {
  const binPath = getSidecarBinaryPath();
  if (!isWhatsmeowBinaryAvailable(binPath)) {
    t.skip(`wa-sidecar binary not built at ${binPath}`);
    return;
  }

  const dataDir = path.join(tmpRoot, "sidecar-data");
  const mgr = new SidecarProcessManager({ binPath, dataDir });
  try {
    const baseUrl = await mgr.ensureStarted();
    assert.match(baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);

    const status = await mgr.getAccountStatus(1);
    assert.equal(status.accountId, 1);
    assert.equal(status.status, "disconnected");
    assert.equal(status.connected, false);
    assert.equal(status.registered, false);
  } finally {
    mgr.stop();
  }
});

test("normalizeProtoObjectForBaileys & transformSidecarHistorySync map whatsmeow protojson fields accurately", () => {
  const rawMessage = {
    imageMessage: {
      URL: "https://mmg.whatsapp.net/v/t62/test",
      mimetype: "image/jpeg",
      caption: "Durian Kupas 2 Box",
      fileLength: "54321",
      JPEGThumbnail: "AAAA",
      contextInfo: {
        stanzaID: "QUOTED_99",
        mentionedJID: ["628111222333@s.whatsapp.net"],
        externalAdReply: {
          title: "Promo Jabodetabek",
          sourceURL: "https://fb.me/promo",
          sourceID: "AD_42",
        },
      },
    },
    audioMessage: {
      PTT: true,
      mimetype: "audio/ogg; codecs=opus",
    },
  };

  const normalized = normalizeProtoObjectForBaileys(rawMessage);
  assert.equal(normalized.imageMessage.url, "https://mmg.whatsapp.net/v/t62/test");
  assert.equal(normalized.imageMessage.fileLength, 54321);
  assert.equal(normalized.imageMessage.jpegThumbnail, "AAAA");
  assert.equal(normalized.imageMessage.contextInfo.stanzaId, "QUOTED_99");
  assert.deepEqual(normalized.imageMessage.contextInfo.mentionedJid, [
    "628111222333@s.whatsapp.net",
  ]);
  assert.equal(normalized.imageMessage.contextInfo.externalAdReply.sourceUrl, "https://fb.me/promo");
  assert.equal(normalized.imageMessage.contextInfo.externalAdReply.sourceId, "AD_42");
  assert.equal(normalized.audioMessage.ptt, true);

  const parsed = parseIncomingMessage({
    key: { remoteJid: "6281234567890@s.whatsapp.net", fromMe: false, id: "IMG_1" },
    message: normalized,
  });
  assert.equal(parsed?.messageType, "image");
  assert.equal(parsed?.displayText, "Durian Kupas 2 Box");
  assert.equal(parsed?.hasMedia, true);

  const transformed = transformSidecarHistorySync({
    syncType: 6,
    progress: 100,
    pushnames: [{ ID: "6281234567890@s.whatsapp.net", pushname: "Budi" }],
    phoneNumberToLidMappings: [
      { pnJID: "6281234567890@s.whatsapp.net", lidJID: "1234567890@lid" },
    ],
    conversations: [
      {
        ID: "6281234567890@s.whatsapp.net",
        name: "Budi",
        pnJID: "6281234567890@s.whatsapp.net",
        lidJID: "1234567890@lid",
        conversationTimestamp: "1735000000",
        messages: [
          {
            message: {
              key: {
                remoteJID: "6281234567890@s.whatsapp.net",
                fromMe: false,
                ID: "MSG_HIST_1",
              },
              messageTimestamp: "1735000001",
              pushName: "Budi",
              message: { conversation: "Halo kak mau pesan durian" },
            },
          },
        ],
      },
    ],
  });

  assert.equal(transformed.syncType, 6);
  assert.equal(transformed.isLatest, true);
  assert.equal(transformed.chats.length, 1);
  assert.equal(transformed.chats[0].id, "6281234567890@s.whatsapp.net");
  assert.equal(transformed.chats[0].lidJid, "1234567890@lid");
  assert.equal(transformed.chats[0].conversationTimestamp, 1735000000);
  assert.equal(transformed.contacts.length, 2);
  assert.equal(transformed.lidMappings[0].lid, "1234567890@lid");
  assert.equal(transformed.messages.length, 1);
  assert.equal(transformed.messages[0].key.id, "MSG_HIST_1");
  assert.equal(transformed.messages[0].messageTimestamp, 1735000001);
});

test("createWhatsmeowSocket dispatches sidecar events and executes all outbound RPCs cleanly", async () => {
  const rpcCalls = [];
  let streamRes = null;

  const mockSrv = http.createServer(async (req, res) => {
    if (req.url === "/events-stream") {
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.write(JSON.stringify({ type: "stream_ready" }) + "\n");
      streamRes = res;
      return;
    }

    const chunks = [];
    for await (const c of req) chunks.push(c);
    const bodyText = Buffer.concat(chunks).toString("utf8");
    const parsedBody = bodyText ? JSON.parse(bodyText) : undefined;
    rpcCalls.push({ method: req.method, url: req.url, body: parsedBody });

    res.setHeader("Content-Type", "application/json");
    if (req.url === "/accounts/1/connect") {
      res.end(JSON.stringify({ ok: true, state: { registered: true, phone: "628111000222", name: "Dewi" } }));
      return;
    }
    if (req.url === "/accounts/1/send-text") {
      res.end(JSON.stringify({ ok: true, messageId: "WM_TEXT_1" }));
      return;
    }
    if (req.url === "/accounts/1/send-media") {
      res.end(JSON.stringify({ ok: true, messageId: "WM_IMG_1" }));
      return;
    }
    if (req.url === "/accounts/1/download-media") {
      // Confirm raw uppercase protojson field survived for whatsmeow DownloadAny!
      assert.equal(parsedBody.rawMessage.imageMessage.URL, "https://mmg.whatsapp.net/raw/pic");
      res.end(JSON.stringify({ ok: true, dataBase64: Buffer.from("imgbytes").toString("base64") }));
      return;
    }
    if (req.url === "/accounts/1/resolve-jid") {
      res.end(
        JSON.stringify({
          ok: true,
          resolvedJid:
            parsedBody.mode === "pn_for_lid" ? "628999888777@s.whatsapp.net" : "999888777@lid",
        })
      );
      return;
    }
    if (req.url?.startsWith("/accounts/1/profile-picture")) {
      res.end(JSON.stringify({ ok: true, url: "https://pps.whatsapp.net/avatar.jpg" }));
      return;
    }
    if (req.url?.startsWith("/accounts/1/group-metadata")) {
      res.end(JSON.stringify({ ok: true, group: { id: "123@g.us", subject: "Kurir Jakarta", participants: [] } }));
      return;
    }
    res.end(JSON.stringify({ ok: true }));
  });

  await new Promise((resolve) => mockSrv.listen(0, "127.0.0.1", resolve));
  const addr = mockSrv.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  const mgr = new SidecarProcessManager({ baseUrl, token: "test-token" });
  const sock = createWhatsmeowSocket({ accountId: 1, sidecar: mgr });

  const seenEvents = [];
  sock.ev.on("connection.update", (u) => seenEvents.push(["connection.update", u]));
  sock.ev.on("messages.upsert", (u) => seenEvents.push(["messages.upsert", u]));
  sock.ev.on("messages.update", (u) => seenEvents.push(["messages.update", u]));
  sock.ev.on("labels.edit", (u) => seenEvents.push(["labels.edit", u]));
  sock.ev.on("labels.association", (u) => seenEvents.push(["labels.association", u]));

  try {
    await sock.connect(true, false);
    // Wait briefly for stream_ready
    await new Promise((r) => setTimeout(r, 80));
    assert.ok(streamRes, "Event stream should be connected");

    const pushEvt = (evt) => streamRes.write(JSON.stringify(evt) + "\n");

    pushEvt({ type: "connection", accountId: 1, status: "connected", phone: "628111000222", name: "Dewi" });
    pushEvt({ type: "connection", accountId: 1, status: "disconnected", reason: "disconnected" });
    pushEvt({
      type: "message",
      accountId: 1,
      upsertType: "notify",
      waMessage: {
        key: { remoteJid: "628999@s.whatsapp.net", fromMe: false, id: "IN_IMG_1" },
        messageTimestamp: 1735000010,
        message: {
          imageMessage: {
            URL: "https://mmg.whatsapp.net/raw/pic",
            mimetype: "image/jpeg",
            caption: "Bukti TF",
          },
        },
      },
    });
    pushEvt({
      type: "message",
      accountId: 1,
      upsertType: "notify",
      waMessage: {
        key: { remoteJid: "628999@s.whatsapp.net", fromMe: false, id: "REV_1" },
        message: { protocolMessage: { type: 0, key: { id: "IN_IMG_1" } } },
      },
    });
    pushEvt({
      type: "label_edit",
      accountId: 1,
      label: { id: "1", name: "Order baru", color: 4, deleted: false },
    });
    pushEvt({
      type: "label_association",
      accountId: 1,
      chatId: "628999@s.whatsapp.net",
      labelId: "1",
      assocType: "add",
      fromFullSync: false,
    });

    await new Promise((r) => setTimeout(r, 100));

    assert.equal(seenEvents.filter((e) => e[0] === "connection.update").length, 2);
    assert.equal(seenEvents[1][1].connection, "connecting");

    const upsert = seenEvents.find((e) => e[0] === "messages.upsert");
    assert.ok(upsert);
    const inMsg = upsert[1].messages[0];
    assert.equal(inMsg.message.imageMessage.url, "https://mmg.whatsapp.net/raw/pic");
    assert.ok(inMsg.message[RAW_PROTO_MESSAGE_SYMBOL]);

    const msgUpdate = seenEvents.find((e) => e[0] === "messages.update");
    assert.equal(msgUpdate[1][0].update.message.protocolMessage.type, 0);

    const dl = await sock.downloadMediaBuffer(inMsg);
    assert.equal(dl.toString("utf8"), "imgbytes");

    const sentText = await sock.sendMessage("628999@s.whatsapp.net", { text: "Siap kak!" });
    assert.equal(sentText.key.id, "WM_TEXT_1");

    const sentImg = await sock.sendMessage("628999@s.whatsapp.net", {
      image: Buffer.from("abc"),
      caption: "Foto produk",
      mimetype: "image/jpeg",
    });
    assert.equal(sentImg.key.id, "WM_IMG_1");

    await sock.addLabel({ id: "1", name: "Order baru", color: 4 });
    await sock.addChatLabel("628999@s.whatsapp.net", "1");
    await sock.removeChatLabel("628999@s.whatsapp.net", "1");
    await sock.addOrEditContact("628999@s.whatsapp.net", {
      fullName: "Dewi Test",
      saveOnPrimaryAddressbook: true,
    });
    assert.equal(
      await sock.signalRepository.lidMapping.getPNForLID("999888777@lid"),
      "628999888777@s.whatsapp.net"
    );
    assert.equal(await sock.profilePictureUrl("628999@s.whatsapp.net", "preview"), "https://pps.whatsapp.net/avatar.jpg");
    const gm = await sock.groupMetadata("123@g.us");
    assert.equal(gm.subject, "Kurir Jakarta");

    assert.ok(rpcCalls.some((c) => c.url === "/accounts/1/labels/edit"));
    assert.ok(rpcCalls.some((c) => c.url === "/accounts/1/labels/chat" && c.body.labeled === true));
    assert.ok(rpcCalls.some((c) => c.url === "/accounts/1/labels/chat" && c.body.labeled === false));
    assert.ok(rpcCalls.some((c) => c.url === "/accounts/1/contact" && c.body.action === "upsert"));
  } finally {
    sock.end();
    mgr.stop();
    if (streamRes) {
      try {
        streamRes.end();
      } catch {
        // ignore
      }
    }
    await new Promise((resolve) => mockSrv.close(resolve));
  }
});
