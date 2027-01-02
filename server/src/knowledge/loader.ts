import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

export const ALLOWED_KNOWLEDGE_FILES = [
  "system-rules.md",
  "products.md",
  "faq.md",
  "ads-mapping.json",
  "style-bank.md",
] as const;

export type KnowledgeFilename = (typeof ALLOWED_KNOWLEDGE_FILES)[number];

export interface AdCampaignRule {
  keyword: string;
  adName: string;
  context: string;
}

export interface KnowledgeBundle {
  systemRules: string;
  products: string;
  faq: string;
  styleBank: string;
  adsMapping: AdCampaignRule[];
  rawFiles: Record<KnowledgeFilename, string>;
}

const cachedByAccount = new Map<number, { bundle: KnowledgeBundle; sig: string }>();

function getRootKnowledgeDir(): string {
  return path.join(env.rootDir, "knowledge");
}

function getKnowledgeDir(accountId = 1): string {
  if (accountId <= 1) return getRootKnowledgeDir();
  return path.join(getRootKnowledgeDir(), "accounts", String(accountId));
}

function resolveFilePathForRead(file: KnowledgeFilename, accountId = 1): string {
  const accountPath = path.join(getKnowledgeDir(accountId), file);
  if (fs.existsSync(accountPath)) return accountPath;
  return path.join(getRootKnowledgeDir(), file);
}

function computeMtimeSignature(accountId = 1): string {
  return ALLOWED_KNOWLEDGE_FILES.map((file) => {
    const full = resolveFilePathForRead(file, accountId);
    try {
      return String(fs.statSync(full).mtimeMs);
    } catch {
      return "0";
    }
  }).join("|");
}

function readSafe(filePath: string): string {
  try {
    return fs.readFileSync(filePath, "utf-8");
  } catch {
    return "";
  }
}

export function loadKnowledge(accountId = 1): KnowledgeBundle {
  const rawFiles = {} as Record<KnowledgeFilename, string>;

  for (const file of ALLOWED_KNOWLEDGE_FILES) {
    rawFiles[file] = readSafe(resolveFilePathForRead(file, accountId));
  }

  let adsMapping: AdCampaignRule[] = [];
  try {
    const parsed = JSON.parse(rawFiles["ads-mapping.json"] || "{}") as {
      campaigns?: AdCampaignRule[];
    };
    if (Array.isArray(parsed.campaigns)) {
      adsMapping = parsed.campaigns;
    }
  } catch (err) {
    logger.warn({ err, accountId }, "Failed to parse ads-mapping.json, using empty list");
  }

  const bundle: KnowledgeBundle = {
    systemRules: rawFiles["system-rules.md"],
    products: rawFiles["products.md"],
    faq: rawFiles["faq.md"],
    styleBank: rawFiles["style-bank.md"],
    adsMapping,
    rawFiles,
  };

  cachedByAccount.set(accountId, { bundle, sig: computeMtimeSignature(accountId) });
  if (accountId === 1) {
    logger.info("Knowledge base loaded into memory");
  }
  return bundle;
}

export function getKnowledge(accountId = 1): KnowledgeBundle {
  const sig = computeMtimeSignature(accountId);
  const cached = cachedByAccount.get(accountId);
  if (!cached || sig !== cached.sig) {
    return loadKnowledge(accountId);
  }
  return cached.bundle;
}

export function isAllowedKnowledgeFile(name: string): name is KnowledgeFilename {
  return (ALLOWED_KNOWLEDGE_FILES as readonly string[]).includes(name);
}

export function updateKnowledgeFile(
  filename: KnowledgeFilename,
  content: string,
  accountId = 1
): KnowledgeBundle {
  if (filename === "ads-mapping.json") {
    JSON.parse(content);
  }

  const dir = getKnowledgeDir(accountId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(path.join(dir, filename), content, "utf-8");
  return loadKnowledge(accountId);
}

export function initAccountKnowledge(
  targetAccountId: number,
  options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
): void {
  if (targetAccountId <= 1) return;
  const dir = getKnowledgeDir(targetAccountId);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  if (options?.mode === "copy" && options.copyFromAccountId) {
    const source = getKnowledge(options.copyFromAccountId).rawFiles;
    for (const file of ALLOWED_KNOWLEDGE_FILES) {
      fs.writeFileSync(path.join(dir, file), source[file] ?? "", "utf-8");
    }
  } else {
    const freshTemplates: Record<KnowledgeFilename, string> = {
      "products.md": "# Katalog Produk & Harga\n",
      "system-rules.md": "# Aturan & Persona CS\n",
      "faq.md": "# Tanya Jawab (FAQ)\n",
      "ads-mapping.json": JSON.stringify({ campaigns: [] }, null, 2),
      "style-bank.md": "# Bank Kalimat & Simulasi Percakapan\n",
    };
    for (const file of ALLOWED_KNOWLEDGE_FILES) {
      fs.writeFileSync(path.join(dir, file), freshTemplates[file], "utf-8");
    }
  }
  loadKnowledge(targetAccountId);
}

export function deleteAccountKnowledge(accountId: number): void {
  if (accountId <= 1) return;
  cachedByAccount.delete(accountId);
  const dir = getKnowledgeDir(accountId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
