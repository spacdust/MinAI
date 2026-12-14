import type { Request } from "express";
import multer from "multer";

export const uploadImage = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

export const uploadBackupZip = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
});

export function parseAccountId(req: Request): number {
  const fromQuery = (req.query as Record<string, unknown> | undefined)?.accountId;
  const fromBody = (req.body as Record<string, unknown> | undefined)?.accountId;
  const raw = Number(fromQuery ?? fromBody ?? 1);
  return Number.isInteger(raw) && raw > 0 ? raw : 1;
}
