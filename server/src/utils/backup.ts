import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { env } from "../config/env.js";
import { getDb } from "../database/db.js";

interface ZipEntry {
  name: string;
  data: Buffer;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildZipBuffer(entries: ZipEntry[]): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(now.getFullYear(), 1980) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, "/"), "utf8");
    const uncompressed = entry.data;
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(8, 8); // deflate
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(uncompressed.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + compressed.length;
  }

  const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDirSize, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, endRecord]);
}

function collectFilesRecursive(dir: string, baseRelative = ""): Array<{ relPath: string; fullPath: string }> {
  if (!fs.existsSync(dir)) return [];
  const results: Array<{ relPath: string; fullPath: string }> = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".gitkeep") continue;
    const fullPath = path.join(dir, entry.name);
    const relPath = baseRelative ? `${baseRelative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      results.push(...collectFilesRecursive(fullPath, relPath));
    } else if (entry.isFile()) {
      results.push({ relPath, fullPath });
    }
  }
  return results;
}

export function getBackupInfo(): {
  dbSizeBytes: number;
  knowledgeCount: number;
  mediaCount: number;
  mediaSizeBytes: number;
} {
  const dbPath = path.join(env.rootDir, "data", "bot.db");
  const dbSizeBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;

  const knowledgeDir = path.join(env.rootDir, "knowledge");
  const knowledgeCount = collectFilesRecursive(knowledgeDir).length;

  const mediaDir = path.join(env.rootDir, "data", "media");
  let mediaCount = 0;
  let mediaSizeBytes = 0;
  if (fs.existsSync(mediaDir)) {
    for (const file of fs.readdirSync(mediaDir)) {
      const full = path.join(mediaDir, file);
      const st = fs.statSync(full);
      if (st.isFile()) {
        mediaCount++;
        mediaSizeBytes += st.size;
      }
    }
  }

  return { dbSizeBytes, knowledgeCount, mediaCount, mediaSizeBytes };
}

export function createBackupZipBuffer(includeMedia = true): {
  buffer: Buffer;
  filename: string;
  fileCount: number;
} {
  const entries: ZipEntry[] = [];

  // Consistent SQLite snapshot via VACUUM INTO
  const tempDbPath = path.join(
    os.tmpdir(),
    `minai-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`
  );
  try {
    const escapedPath = tempDbPath.replace(/'/g, "''");
    getDb().exec(`VACUUM INTO '${escapedPath}'`);
    entries.push({
      name: "data/bot.db",
      data: fs.readFileSync(tempDbPath),
    });
  } finally {
    if (fs.existsSync(tempDbPath)) {
      fs.unlinkSync(tempDbPath);
    }
  }

  const knowledgeDir = path.join(env.rootDir, "knowledge");
  for (const item of collectFilesRecursive(knowledgeDir)) {
    entries.push({
      name: `knowledge/${item.relPath}`,
      data: fs.readFileSync(item.fullPath),
    });
  }

  if (includeMedia) {
    const mediaDir = path.join(env.rootDir, "data", "media");
    if (fs.existsSync(mediaDir)) {
      for (const file of fs.readdirSync(mediaDir)) {
        const full = path.join(mediaDir, file);
        if (fs.statSync(full).isFile()) {
          entries.push({
            name: `data/media/${file}`,
            data: fs.readFileSync(full),
          });
        }
      }
    }
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  return {
    buffer: buildZipBuffer(entries),
    filename: `minai-backup-${dateStr}.zip`,
    fileCount: entries.length,
  };
}
