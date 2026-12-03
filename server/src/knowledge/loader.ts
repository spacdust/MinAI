import fs from "node:fs";
import path from "node:path";
import { env } from "../config/env.js";
import { logger } from "../utils/logger.js";

export const ALLOWED_KNOWLEDGE_FILES = [
  "system-rules.md",
  "products.md",
  "faq.md",
  "ads-mapping.json",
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
  adsMapping: AdCampaignRule[];
  rawFiles: Record<KnowledgeFilename, string>;
}

let cachedKnowledge: KnowledgeBundle | null = null;
let cachedMtimeSignature = "";

function getKnowledgeDir(): string {
  return path.join(env.rootDir, "knowledge");
}

function computeMtimeSignature(): string {
  const dir = getKnowledgeDir();
  return ALLOWED_KNOWLEDGE_FILES.map((file) => {
    const full = path.join(dir, file);
    if (!fs.existsSync(full)) return "0";
    return String(fs.statSync(full).mtimeMs);
  }).join("|");
}

function readSafe(filePath: string): string {
  if (!fs.existsSync(filePath)) return "";
  return fs.readFileSync(filePath, "utf-8");
}

export function loadKnowledge(): KnowledgeBundle {
  const dir = getKnowledgeDir();
  const rawFiles = {} as Record<KnowledgeFilename, string>;

  for (const file of ALLOWED_KNOWLEDGE_FILES) {
    rawFiles[file] = readSafe(path.join(dir, file));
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
    logger.warn({ err }, "Failed to parse ads-mapping.json, using empty list");
  }

  cachedKnowledge = {
    systemRules: rawFiles["system-rules.md"],
    products: rawFiles["products.md"],
    faq: rawFiles["faq.md"],
    adsMapping,
    rawFiles,
  };

  cachedMtimeSignature = computeMtimeSignature();
  logger.info("Knowledge base loaded into memory");
  return cachedKnowledge;
}

export function getKnowledge(): KnowledgeBundle {
  const sig = computeMtimeSignature();
  if (!cachedKnowledge || sig !== cachedMtimeSignature) {
    return loadKnowledge();
  }
  return cachedKnowledge;
}

export function isAllowedKnowledgeFile(name: string): name is KnowledgeFilename {
  return (ALLOWED_KNOWLEDGE_FILES as readonly string[]).includes(name);
}

export function updateKnowledgeFile(filename: KnowledgeFilename, content: string): KnowledgeBundle {
  if (filename === "ads-mapping.json") {
    JSON.parse(content);
  }

  const dir = getKnowledgeDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  fs.writeFileSync(path.join(dir, filename), content, "utf-8");
  return loadKnowledge();
}
