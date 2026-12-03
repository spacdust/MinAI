import fs from "node:fs";
import path from "node:path";
import { downloadMediaMessage, type WAMessage, type WASocket } from "@whiskeysockets/baileys";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

const MIME_EXT_MAP: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "audio/ogg": "ogg",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "application/pdf": "pdf",
};

export function getMediaDir(): string {
  const dir = path.join(env.rootDir, "data", "media");
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function guessExt(mimeType?: string | null, originalName?: string | null): string {
  if (originalName && originalName.includes(".")) {
    const ext = originalName.split(".").pop()?.replace(/[^a-zA-Z0-9]/g, "");
    if (ext) return ext.toLowerCase();
  }
  if (mimeType) {
    const baseMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    if (MIME_EXT_MAP[baseMime]) return MIME_EXT_MAP[baseMime];
    const sub = baseMime.split("/")[1]?.replace(/[^a-zA-Z0-9]/g, "");
    if (sub) return sub;
  }
  return "bin";
}

export function saveOutgoingMediaBuffer(
  buffer: Buffer,
  mimeType?: string | null,
  originalName?: string | null
): string {
  const ext = guessExt(mimeType, originalName);
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const targetPath = path.join(getMediaDir(), fileName);
  fs.writeFileSync(targetPath, buffer);
  return `/api/media/${fileName}`;
}

export async function saveIncomingMedia(
  msg: WAMessage,
  sock: WASocket | null,
  mimeType?: string | null,
  originalName?: string | null
): Promise<string | null> {
  try {
    const buffer = await downloadMediaMessage(
      msg,
      "buffer",
      {},
      sock
        ? {
            logger: logger.child({ module: "media" }, { level: "warn" }),
            reuploadRequest: sock.updateMediaMessage,
          }
        : undefined
    );

    const ext = guessExt(mimeType, originalName);
    const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const targetPath = path.join(getMediaDir(), fileName);
    fs.writeFileSync(targetPath, buffer);

    return `/api/media/${fileName}`;
  } catch (err) {
    logger.warn({ err, msgId: msg.key.id }, "Failed to download WA media");
    return null;
  }
}
