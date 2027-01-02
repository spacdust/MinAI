import fs from "node:fs";
import path from "node:path";
import {
  downloadContentFromMessage,
  downloadMediaMessage,
  type MediaType,
  type WAMessage,
  type WASocket,
} from "@whiskeysockets/baileys";
import { env } from "../config/env.js";
import { settingsRepo } from "../database/repositories.js";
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

async function streamToBuffer(stream: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function downloadViaContentFallback(msg: WAMessage): Promise<Buffer | null> {
  const m = msg.message;
  if (!m) return null;

  const candidates: Array<{ type: MediaType; media: unknown }> = [
    { type: "sticker", media: m.stickerMessage },
    { type: "image", media: m.imageMessage },
    { type: "video", media: m.videoMessage },
    { type: "audio", media: m.audioMessage },
    { type: "document", media: m.documentMessage },
  ];

  let lastErr: unknown = null;
  for (const item of candidates) {
    const media = item.media as
      | { mediaKey?: Uint8Array | null; directPath?: string | null; url?: string | null }
      | null
      | undefined;
    if (!media || (!media.url && !(media.directPath && media.mediaKey))) continue;

    const attempts: Array<Parameters<typeof downloadContentFromMessage>> = [];
    if (media.url && media.mediaKey) {
      attempts.push([
        { mediaKey: media.mediaKey, url: media.url },
        item.type,
      ]);
    }
    if (media.directPath && media.mediaKey) {
      attempts.push([
        { mediaKey: media.mediaKey, directPath: media.directPath },
        item.type,
        { host: "mmg.whatsapp.net" } as never,
      ]);
    }

    for (const [dlArg, dlType, dlOpts] of attempts) {
      try {
        const stream = await downloadContentFromMessage(dlArg, dlType, dlOpts);
        const buf = await streamToBuffer(stream);
        if (buf.length > 0) return buf;
      } catch (err) {
        lastErr = err;
      }
    }
  }

  if (lastErr) throw lastErr;
  return null;
}

export async function saveIncomingMedia(
  msg: WAMessage,
  sock: WASocket | null,
  mimeType?: string | null,
  originalName?: string | null
): Promise<string | null> {
  let maxIncomingBytes = 0;
  try {
    const maxMb = Number(settingsRepo.get("storage_max_incoming_media_mb", 1) ?? 0) || 0;
    if (maxMb > 0) {
      maxIncomingBytes = maxMb * 1024 * 1024;
      const m = msg.message;
      const declaredLen = Number(
        m?.videoMessage?.fileLength ??
          m?.documentMessage?.fileLength ??
          m?.audioMessage?.fileLength ??
          m?.imageMessage?.fileLength ??
          m?.stickerMessage?.fileLength ??
          0
      );
      if (declaredLen > maxIncomingBytes) {
        logger.info(
          { msgId: msg.key.id, declaredLen, maxIncomingBytes },
          "Skipped downloading incoming media exceeding storage limit"
        );
        return null;
      }
    }
  } catch {
    // ignore if settings unavailable
  }

  let buffer: Buffer | null = null;
  let primaryErrMsg: string | null = null;
  let primaryCause: string | null = null;
  let fallbackErrMsg: string | null = null;
  let fallbackCause: string | null = null;
  try {
    const sockWithWm = sock as
      | (WASocket & { downloadMediaBuffer?: (m: WAMessage) => Promise<Buffer> })
      | null;
    if (sockWithWm?.downloadMediaBuffer) {
      buffer = await sockWithWm.downloadMediaBuffer(msg);
    } else {
      buffer = await downloadMediaMessage(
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
    }
  } catch (primaryErr) {
    primaryErrMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
    const pCause = (primaryErr as { cause?: unknown })?.cause;
    if (pCause) {
      primaryCause = pCause instanceof Error ? `${pCause.message} (${(pCause as { code?: string }).code ?? ""})` : String(pCause);
    }
    try {
      buffer = await downloadViaContentFallback(msg);
    } catch (fallbackErr) {
      fallbackErrMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
      const fCause = (fallbackErr as { cause?: unknown })?.cause;
      if (fCause) {
        fallbackCause = fCause instanceof Error ? `${fCause.message} (${(fCause as { code?: string }).code ?? ""})` : String(fCause);
      }
    }
  }

  if (!buffer || buffer.length === 0) {
    const stickerKeys = msg.message?.stickerMessage
      ? Object.keys(msg.message.stickerMessage)
      : [];
    logger.warn(
      { msgId: msg.key.id, primaryErrMsg, primaryCause, fallbackErrMsg, fallbackCause, stickerKeys },
      "Failed to download WA media"
    );
    try {
      fs.writeFileSync(
        path.join(env.rootDir, "data", "last-media-error.json"),
        JSON.stringify(
          {
            at: new Date().toISOString(),
            msgId: msg.key.id,
            primaryErrMsg,
            primaryCause,
            fallbackErrMsg,
            fallbackCause,
            stickerKeys,
            urlHost: msg.message?.stickerMessage?.url
              ? new URL(msg.message.stickerMessage.url).hostname
              : null,
          },
          null,
          2
        )
      );
    } catch {
      // ignore debug write failure
    }
    return null;
  }

  if (maxIncomingBytes > 0 && buffer.length > maxIncomingBytes) {
    logger.info(
      { msgId: msg.key.id, sizeBytes: buffer.length, maxIncomingBytes },
      "Skipped saving incoming media exceeding storage limit"
    );
    return null;
  }

  const ext = guessExt(mimeType, originalName);
  const fileName = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
  const targetPath = path.join(getMediaDir(), fileName);
  fs.writeFileSync(targetPath, buffer);

  return `/api/media/${fileName}`;
}
