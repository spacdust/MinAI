import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function resolveBaileysFile(relPath) {
  const candidates = [
    path.resolve(__dirname, `../node_modules/@whiskeysockets/baileys/lib/${relPath}`),
    path.resolve(__dirname, `../../node_modules/@whiskeysockets/baileys/lib/${relPath}`),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function patchChatUtils() {
  const targetPath = resolveBaileysFile("Utils/chat-utils.js");
  if (!targetPath) {
    console.log("[patch-baileys] chat-utils.js not found, skipping.");
    return;
  }

  let content = fs.readFileSync(targetPath, "utf8");
  const MARKER = "skipMissingKeys = false";
  if (content.includes(MARKER)) {
    console.log("[patch-baileys] chat-utils.js already patched.");
    return;
  }

  const sigOld =
    "export const decodeSyncdMutations = async (msgMutations, initialState, getAppStateSyncKey, onMutation, validateMacs) => {";
  const sigNew =
    "export const decodeSyncdMutations = async (msgMutations, initialState, getAppStateSyncKey, onMutation, validateMacs, skipMissingKeys = false) => {";

  const throwOld = "            if (isMissingKeyError(err))\n                throw err;";
  const throwOldCrlf = "            if (isMissingKeyError(err))\r\n                throw err;";
  const throwNew = "            if (isMissingKeyError(err) && !skipMissingKeys)\n                throw err;";

  const snapCallOld = "        : () => { }, validateMacs);";
  const snapCallNew = "        : () => { }, validateMacs, true);";

  if (!content.includes(sigOld) || !content.includes(snapCallOld)) {
    console.warn("[patch-baileys] Expected chat-utils.js signatures not found; skipping.");
    return;
  }

  content = content.replace(sigOld, sigNew);
  if (content.includes(throwOld)) {
    content = content.replace(throwOld, throwNew);
  } else if (content.includes(throwOldCrlf)) {
    content = content.replace(throwOldCrlf, throwNew);
  } else {
    console.warn("[patch-baileys] Expected missing-key throw not found; skipping.");
    return;
  }
  content = content.replace(snapCallOld, snapCallNew);

  fs.writeFileSync(targetPath, content, "utf8");
  console.log(`[patch-baileys] Patched ${targetPath} (decodeSyncdSnapshot skips missing-key records).`);
}

function patchMessagesSend() {
  const targetPath = resolveBaileysFile("Socket/messages-send.js");
  if (!targetPath) {
    console.log("[patch-baileys] messages-send.js not found, skipping.");
    return;
  }

  let content = fs.readFileSync(targetPath, "utf8");
  const MARKER = "isPeerRelay ? message : (meMsg || message)";
  if (content.includes(MARKER)) {
    console.log("[patch-baileys] messages-send.js already patched.");
    return;
  }

  const targetOld =
    "                    createParticipantNodes(meRecipients, meMsg || message, extraAttrs),";
  const targetNew =
    "                    // Never wrap category=\"peer\" protocol stanzas in deviceSentMessage\n" +
    "                    createParticipantNodes(meRecipients, (additionalAttributes?.['category'] === 'peer') ? message : (meMsg || message), extraAttrs),\n" +
    "                    // patched: isPeerRelay ? message : (meMsg || message)";

  if (!content.includes(targetOld)) {
    console.warn("[patch-baileys] Expected messages-send.js peer relay target not found; skipping.");
    return;
  }

  content = content.replace(targetOld, targetNew);
  fs.writeFileSync(targetPath, content, "utf8");
  console.log(`[patch-baileys] Patched ${targetPath} (category="peer" bypasses deviceSentMessage wrapper).`);
}

function patchProcessMessage() {
  const targetPath = resolveBaileysFile("Utils/process-message.js");
  if (!targetPath) {
    console.log("[patch-baileys] process-message.js not found, skipping.");
    return;
  }

  let content = fs.readFileSync(targetPath, "utf8");
  const MARKER = "if (!keyData || !keyId?.keyId)";
  if (content.includes(MARKER)) {
    console.log("[patch-baileys] process-message.js already patched.");
    return;
  }

  const targetOld =
    "                        for (const { keyData, keyId } of keys) {\n" +
    "                            const strKeyId = Buffer.from(keyId.keyId).toString('base64');\n" +
    "                            newKeys.push(strKeyId);\n" +
    "                            await keyStore.set({ 'app-state-sync-key': { [strKeyId]: keyData } });\n" +
    "                            newAppStateSyncKeyId = strKeyId;\n" +
    "                        }\n" +
    "                        logger?.info({ newAppStateSyncKeyId, newKeys }, 'injecting new app state sync keys');\n" +
    "                    }, meId);\n" +
    "                    ev.emit('creds.update', { myAppStateKeyId: newAppStateSyncKeyId });";
  const targetOldCrlf = targetOld.replace(/\n/g, "\r\n");

  const targetNew =
    "                        for (const { keyData, keyId } of keys) {\n" +
    "                            if (!keyData || !keyId?.keyId)\n" +
    "                                continue;\n" +
    "                            const strKeyId = Buffer.from(keyId.keyId).toString('base64');\n" +
    "                            newKeys.push(strKeyId);\n" +
    "                            await keyStore.set({ 'app-state-sync-key': { [strKeyId]: keyData } });\n" +
    "                            newAppStateSyncKeyId = strKeyId;\n" +
    "                        }\n" +
    "                        logger?.info({ newAppStateSyncKeyId, newKeys }, 'injecting new app state sync keys');\n" +
    "                    }, meId);\n" +
    "                    if (newAppStateSyncKeyId) {\n" +
    "                        ev.emit('creds.update', { myAppStateKeyId: newAppStateSyncKeyId });\n" +
    "                    }";

  if (content.includes(targetOld)) {
    content = content.replace(targetOld, targetNew);
  } else if (content.includes(targetOldCrlf)) {
    content = content.replace(targetOldCrlf, targetNew);
  } else {
    console.warn("[patch-baileys] Expected process-message.js APP_STATE_SYNC_KEY_SHARE block not found; skipping.");
    return;
  }

  fs.writeFileSync(targetPath, content, "utf8");
  console.log(`[patch-baileys] Patched ${targetPath} (ignore empty keyData in APP_STATE_SYNC_KEY_SHARE).`);
}

patchChatUtils();
patchMessagesSend();
patchProcessMessage();
