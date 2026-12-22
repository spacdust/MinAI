import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const candidates = [
  path.resolve(__dirname, "../node_modules/@whiskeysockets/baileys/lib/Utils/chat-utils.js"),
  path.resolve(__dirname, "../../node_modules/@whiskeysockets/baileys/lib/Utils/chat-utils.js"),
];

const targetPath = candidates.find((p) => fs.existsSync(p));
if (!targetPath) {
  console.log("[patch-baileys] chat-utils.js not found, skipping.");
  process.exit(0);
}

let content = fs.readFileSync(targetPath, "utf8");
const MARKER = "skipMissingKeys = false";

if (content.includes(MARKER)) {
  console.log("[patch-baileys] Already patched.");
  process.exit(0);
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
  console.warn("[patch-baileys] Expected Baileys signatures not found; skipping.");
  process.exit(0);
}

content = content.replace(sigOld, sigNew);
if (content.includes(throwOld)) {
  content = content.replace(throwOld, throwNew);
} else if (content.includes(throwOldCrlf)) {
  content = content.replace(throwOldCrlf, throwNew);
} else {
  console.warn("[patch-baileys] Expected missing-key throw not found; skipping.");
  process.exit(0);
}
content = content.replace(snapCallOld, snapCallNew);

fs.writeFileSync(targetPath, content, "utf8");
console.log(`[patch-baileys] Patched ${targetPath} (decodeSyncdSnapshot skips missing-key records).`);
