import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, "../../../.env");

dotenv.config({ path: rootEnvPath });

function parseAdminPhones(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim().replace(/\D/g, ""))
    .filter(Boolean);
}

export type WaEngine = "whatsmeow" | "baileys";

function parseWaEngine(raw: string | undefined): WaEngine {
  const normalized = (raw ?? "").trim().toLowerCase();
  if (normalized === "baileys") return "baileys";
  return "whatsmeow";
}

export const env = {
  port: Number(process.env.PORT ?? 3001),
  nodeEnv: process.env.NODE_ENV ?? "development",
  deepseekApiKey: process.env.DEEPSEEK_API_KEY ?? "",
  deepseekModel: process.env.DEEPSEEK_MODEL ?? "deepseek-chat",
  debounceMs: Number(process.env.DEBOUNCE_MS ?? 2800),
  autoPauseMinutes: Number(process.env.AUTO_PAUSE_MINUTES ?? 60),
  adminPhones: parseAdminPhones(process.env.ADMIN_PHONES),
  authUser: (process.env.AUTH_USER ?? process.env.MINAI_AUTH_USER ?? "").trim(),
  authPass: process.env.AUTH_PASS ?? process.env.MINAI_AUTH_PASS ?? "",
  authSecret: (process.env.AUTH_SECRET ?? "").trim(),
  waEngine: parseWaEngine(process.env.WA_ENGINE),
  rootDir: path.resolve(__dirname, "../../.."),
};
