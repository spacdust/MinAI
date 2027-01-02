import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { env } from "../config/env.js";
import { closeDatabase, getDb, getDbFilePath, initDatabase } from "../database/db.js";

export interface ZipEntry {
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

export function createBackupZipFile(includeMedia = true): {
  filePath: string;
  filename: string;
  sizeBytes: number;
  fileCount: number;
} {
  const outPath = path.join(
    os.tmpdir(),
    `minai-full-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.zip`
  );
  const fd = fs.openSync(outPath, "w");
  const centralParts: Buffer[] = [];
  let offset = 0;
  let fileCount = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(now.getFullYear(), 1980) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  const writeEntry = (entryName: string, uncompressed: Buffer) => {
    const nameBuf = Buffer.from(entryName.replace(/\\/g, "/"), "utf8");
    const compressed = zlib.deflateRawSync(uncompressed);
    const crc = crc32(uncompressed);

    if (offset + 30 + nameBuf.length + compressed.length > 0xffffffff) {
      throw new Error("Ukuran backup melebihi batas 4 GB standar ZIP. Nonaktifkan folder media sementara.");
    }

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(uncompressed.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    fs.writeSync(fd, localHeader);
    fs.writeSync(fd, nameBuf);
    fs.writeSync(fd, compressed);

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
    fileCount += 1;
  };

  try {
    const tempDbPath = path.join(
      os.tmpdir(),
      `minai-backup-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.db`
    );
    try {
      const escapedPath = tempDbPath.replace(/'/g, "''");
      getDb().exec(`VACUUM INTO '${escapedPath}'`);
      writeEntry("data/bot.db", fs.readFileSync(tempDbPath));
    } finally {
      if (fs.existsSync(tempDbPath)) {
        fs.unlinkSync(tempDbPath);
      }
    }

    const knowledgeDir = path.join(env.rootDir, "knowledge");
    for (const item of collectFilesRecursive(knowledgeDir)) {
      writeEntry(`knowledge/${item.relPath}`, fs.readFileSync(item.fullPath));
    }

    if (includeMedia) {
      const mediaDir = path.join(env.rootDir, "data", "media");
      if (fs.existsSync(mediaDir)) {
        for (const file of fs.readdirSync(mediaDir)) {
          const full = path.join(mediaDir, file);
          if (fs.statSync(full).isFile()) {
            writeEntry(`data/media/${file}`, fs.readFileSync(full));
          }
        }
      }
    }

    const centralDirBuf = Buffer.concat(centralParts);
    const endRecord = Buffer.alloc(22);
    endRecord.writeUInt32LE(0x06054b50, 0);
    endRecord.writeUInt16LE(0, 4);
    endRecord.writeUInt16LE(0, 6);
    endRecord.writeUInt16LE(fileCount, 8);
    endRecord.writeUInt16LE(fileCount, 10);
    endRecord.writeUInt32LE(centralDirBuf.length, 12);
    endRecord.writeUInt32LE(offset, 16);
    endRecord.writeUInt16LE(0, 20);

    fs.writeSync(fd, centralDirBuf);
    fs.writeSync(fd, endRecord);
    const totalBytes = offset + centralDirBuf.length + endRecord.length;
    const dateStr = new Date().toISOString().slice(0, 10);
    return {
      filePath: outPath,
      filename: `minai-backup-${dateStr}.zip`,
      sizeBytes: totalBytes,
      fileCount,
    };
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    if (fs.existsSync(outPath)) {
      try {
        fs.unlinkSync(outPath);
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    try {
      fs.closeSync(fd);
    } catch {
      // already closed on error
    }
  }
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

export function parseZipBuffer(zipBuffer: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuffer.length - 65557);
  for (let i = zipBuffer.length - 22; i >= minOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error("File ZIP tidak valid (EOCD tidak ditemukan)");
  }

  const totalEntries = zipBuffer.readUInt16LE(eocdOffset + 10);
  let cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);

  for (let idx = 0; idx < totalEntries; idx++) {
    if (cdOffset + 46 > zipBuffer.length || zipBuffer.readUInt32LE(cdOffset) !== 0x02014b50) {
      throw new Error("Header ZIP rusak");
    }
    const method = zipBuffer.readUInt16LE(cdOffset + 10);
    const compressedSize = zipBuffer.readUInt32LE(cdOffset + 20);
    const nameLen = zipBuffer.readUInt16LE(cdOffset + 28);
    const extraLen = zipBuffer.readUInt16LE(cdOffset + 30);
    const commentLen = zipBuffer.readUInt16LE(cdOffset + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cdOffset + 42);
    const name = zipBuffer.toString("utf8", cdOffset + 46, cdOffset + 46 + nameLen);
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith("/")) continue;
    if (localHeaderOffset + 30 > zipBuffer.length || zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error("Local file header ZIP rusak");
    }
    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = zipBuffer.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (method === 0) {
      data = Buffer.from(rawSlice);
    } else if (method === 8) {
      data = zlib.inflateRawSync(rawSlice);
    } else {
      throw new Error(`Metode kompresi ZIP tidak didukung (${method})`);
    }
    entries.push({ name, data });
  }

  return entries;
}

export function collectReferencedMediaFiles(
  settings: Record<string, string>,
  knowledgeRawFiles: Record<string, string>
): string[] {
  const mediaDir = path.join(env.rootDir, "data", "media");
  const texts: string[] = [
    ...Object.values(knowledgeRawFiles),
    settings.auto_crm_custom_catalog ?? "",
    settings.auto_crm_custom_catalog_rules_json ?? "",
    settings.broadcast_promo_catalog ?? "",
    settings.broadcast_promo_catalog_rules_json ?? "",
    settings.broadcast_presets_json ?? "",
    settings.auto_followup_rules ?? "",
    settings.auto_crm_rules ?? "",
  ];
  const seen = new Set<string>();
  const regex = /\/api\/media\/([^\s)"'\\>]+)/gi;
  for (const text of texts) {
    if (!text) continue;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const fileName = path.basename(decodeURIComponent(match[1]));
      if (!fileName || fileName === "." || fileName === "..") continue;
      if (fs.existsSync(path.join(mediaDir, fileName))) {
        seen.add(fileName);
      }
    }
  }
  return Array.from(seen).sort();
}

export function createConfigZipBuffer(
  accountId: number,
  settings: Record<string, string>,
  knowledgeRawFiles: Record<string, string>
): { buffer: Buffer; filename: string; mediaFiles: string[] } {
  const mediaDir = path.join(env.rootDir, "data", "media");
  const mediaFiles = collectReferencedMediaFiles(settings, knowledgeRawFiles);
  const configPayload = {
    app: "MinAI",
    type: "settings_and_knowledge_bundle",
    version: 2,
    exportedAt: new Date().toISOString(),
    settings,
    knowledge: knowledgeRawFiles,
    mediaFiles,
  };

  const entries: ZipEntry[] = [
    {
      name: "config.json",
      data: Buffer.from(JSON.stringify(configPayload, null, 2), "utf8"),
    },
  ];
  for (const fileName of mediaFiles) {
    const full = path.join(mediaDir, fileName);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      entries.push({
        name: `media/${fileName}`,
        data: fs.readFileSync(full),
      });
    }
  }

  const dateStr = new Date().toISOString().slice(0, 10);
  return {
    buffer: buildZipBuffer(entries),
    filename: `minai-template-cs${accountId}-${dateStr}.zip`,
    mediaFiles,
  };
}

export function restoreMediaFilesFromZip(entries: ZipEntry[]): string[] {
  const mediaDir = path.join(env.rootDir, "data", "media");
  fs.mkdirSync(mediaDir, { recursive: true });
  const restored: string[] = [];
  for (const entry of entries) {
    const normalized = entry.name.replace(/\\/g, "/");
    if (!normalized.startsWith("media/")) continue;
    const safeName = path.basename(normalized);
    if (!safeName || safeName === "." || safeName === "..") continue;
    fs.writeFileSync(path.join(mediaDir, safeName), entry.data);
    restored.push(safeName);
  }
  return restored;
}

export function restoreFullBackupZipFromFile(zipFilePath: string): {
  dbSizeBytes: number;
  knowledgeFilesCount: number;
  mediaFilesCount: number;
} {
  const stat = fs.statSync(zipFilePath);
  const fileSize = stat.size;
  if (fileSize < 22) {
    throw new Error("File ZIP tidak valid (ukuran terlalu kecil)");
  }

  const fd = fs.openSync(zipFilePath, "r");
  try {
    // 1. Read tail (up to 65557 bytes) to locate EOCD without loading entire 500MB+ ZIP into RAM
    const tailLen = Math.min(fileSize, 65557);
    const tailStart = fileSize - tailLen;
    const tailBuf = Buffer.allocUnsafe(tailLen);
    fs.readSync(fd, tailBuf, 0, tailLen, tailStart);

    let eocdRel = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (tailBuf.readUInt32LE(i) === 0x06054b50) {
        eocdRel = i;
        break;
      }
    }
    if (eocdRel < 0) {
      throw new Error("File ZIP tidak valid (EOCD tidak ditemukan)");
    }

    const totalEntries = tailBuf.readUInt16LE(eocdRel + 10);
    const cdSize = tailBuf.readUInt32LE(eocdRel + 12);
    const cdOffset = tailBuf.readUInt32LE(eocdRel + 16);
    if (cdOffset + cdSize > fileSize) {
      throw new Error("Central directory ZIP tidak valid");
    }

    const cdBuf = Buffer.allocUnsafe(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);

    interface CdItem {
      name: string;
      method: number;
      compressedSize: number;
      localHeaderOffset: number;
    }
    const items: CdItem[] = [];
    let pos = 0;
    for (let idx = 0; idx < totalEntries; idx++) {
      if (pos + 46 > cdBuf.length || cdBuf.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error("Header ZIP rusak");
      }
      const method = cdBuf.readUInt16LE(pos + 10);
      const compressedSize = cdBuf.readUInt32LE(pos + 20);
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const localHeaderOffset = cdBuf.readUInt32LE(pos + 42);
      const name = cdBuf.toString("utf8", pos + 46, pos + 46 + nameLen);
      pos += 46 + nameLen + extraLen + commentLen;
      if (!name.endsWith("/")) {
        items.push({ name, method, compressedSize, localHeaderOffset });
      }
    }

    const readEntryData = (item: CdItem): Buffer => {
      const localHdr = Buffer.allocUnsafe(30);
      fs.readSync(fd, localHdr, 0, 30, item.localHeaderOffset);
      if (localHdr.readUInt32LE(0) !== 0x04034b50) {
        throw new Error("Local file header ZIP rusak");
      }
      const localNameLen = localHdr.readUInt16LE(26);
      const localExtraLen = localHdr.readUInt16LE(28);
      const dataStart = item.localHeaderOffset + 30 + localNameLen + localExtraLen;
      const rawBuf = Buffer.allocUnsafe(item.compressedSize);
      fs.readSync(fd, rawBuf, 0, item.compressedSize, dataStart);
      if (item.method === 0) return rawBuf;
      if (item.method === 8) return zlib.inflateRawSync(rawBuf);
      throw new Error(`Metode kompresi ZIP tidak didukung (${item.method})`);
    };

    const dbItem = items.find((e) => {
      const n = e.name.replace(/\\/g, "/").replace(/^\/+/, "");
      return n === "data/bot.db" || n === "bot.db";
    });

    if (!dbItem) {
      const hasConfigJson = items.some((e) => e.name.replace(/\\/g, "/") === "config.json");
      if (hasConfigJson) {
        throw new Error(
          "File ini adalah Backup Pengaturan/Template (config.json), bukan Full Backup Database. Gunakan tombol Restore di kartu Pengaturan & Knowledge."
        );
      }
      throw new Error("File data/bot.db tidak ditemukan di dalam arsip ZIP.");
    }

    const dbData = readEntryData(dbItem);
    const magic = dbData.subarray(0, 16).toString("utf8");
    if (!magic.startsWith("SQLite format 3")) {
      throw new Error("Isi data/bot.db di dalam ZIP bukan database SQLite yang valid.");
    }

    const targetDbPath = getDbFilePath();
    fs.mkdirSync(path.dirname(targetDbPath), { recursive: true });
    closeDatabase();
    try {
      for (const suffix of ["-wal", "-shm"]) {
        const sidecar = `${targetDbPath}${suffix}`;
        if (fs.existsSync(sidecar)) {
          fs.unlinkSync(sidecar);
        }
      }
      fs.writeFileSync(targetDbPath, dbData);
    } finally {
      initDatabase();
    }

    const knowledgeDir = path.join(env.rootDir, "knowledge");
    fs.mkdirSync(knowledgeDir, { recursive: true });
    const mediaDir = path.join(env.rootDir, "data", "media");
    fs.mkdirSync(mediaDir, { recursive: true });

    let knowledgeFilesCount = 0;
    let mediaFilesCount = 0;

    for (const item of items) {
      const normalized = item.name.replace(/\\/g, "/").replace(/^\/+/, "");
      if (normalized.startsWith("knowledge/")) {
        const rel = normalized.slice("knowledge/".length);
        if (!rel || rel.includes("..") || path.isAbsolute(rel)) continue;
        const dest = path.join(knowledgeDir, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, readEntryData(item));
        knowledgeFilesCount += 1;
      } else if (normalized.startsWith("data/media/") || normalized.startsWith("media/")) {
        const safeName = path.basename(normalized);
        if (!safeName || safeName === "." || safeName === "..") continue;
        fs.writeFileSync(path.join(mediaDir, safeName), readEntryData(item));
        mediaFilesCount += 1;
      }
    }

    return {
      dbSizeBytes: dbData.length,
      knowledgeFilesCount,
      mediaFilesCount,
    };
  } finally {
    fs.closeSync(fd);
  }
}
