export type AiNameCallMode = "full" | "first";

const HONORIFIC_PREFIXES = new Set([
  "bu",
  "ibu",
  "pak",
  "bapak",
  "bpk",
  "oma",
  "opa",
  "om",
  "tante",
  "mba",
  "mbak",
  "mas",
  "bang",
  "abang",
  "kak",
  "ka",
  "kakak",
  "bunda",
  "bund",
  "umi",
  "ummi",
  "abi",
  "koh",
  "ko",
  "koko",
  "ci",
  "cici",
  "cece",
  "ny",
  "nyonya",
  "tn",
  "tuan",
  "h",
  "hj",
  "ust",
  "ustadz",
  "ustadzah",
  "dr",
  "drs",
  "prof",
]);

function normalizeTokenForHonorificCheck(token: string): string {
  return token
    .toLowerCase()
    .replace(/^[~"'`([{\s]+|[.,!?:;)\]}"'\s]+$/g, "");
}

/**
 * Removes leading internal contact prefixes such as "CS - ", "CS-", "Admin - ", "CRM - ".
 */
export function stripInternalContactPrefix(rawName: string): string {
  return rawName
    .trim()
    .replace(/^~+\s*/, "")
    .replace(/^(?:(?:cs|admin|crm|fu)\s*[-:|–—]+\s*|cs\s+(?=\p{L}))+/iu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts a leading Indonesian honorific / family prefix (e.g. "Bu", "Pak", "Oma") if present.
 */
export function extractHonorificPrefix(rawName: string): string | null {
  const cleaned = stripInternalContactPrefix(rawName);
  if (!cleaned) return null;
  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  const norm = normalizeTokenForHonorificCheck(tokens[0]);
  return HONORIFIC_PREFIXES.has(norm) ? tokens[0] : null;
}

/**
 * Formats a customer name for AI/template greetings according to `mode` ("first" vs "full"),
 * skipping internal prefixes like "CS - " and preserving leading honorifics like "Bu", "Pak", "Oma".
 */
export function formatCustomerCallName(rawName: string, mode: AiNameCallMode = "full"): string {
  const cleaned = stripInternalContactPrefix(rawName);
  if (!cleaned) return "";
  if (mode !== "first") return cleaned;

  const tokens = cleaned.split(" ").filter(Boolean);
  if (tokens.length <= 1) return cleaned;

  const firstNorm = normalizeTokenForHonorificCheck(tokens[0]);
  if (HONORIFIC_PREFIXES.has(firstNorm)) {
    const secondNorm = normalizeTokenForHonorificCheck(tokens[1]);
    if (HONORIFIC_PREFIXES.has(secondNorm) && tokens.length >= 3) {
      return `${tokens[0]} ${tokens[1]} ${tokens[2]}`;
    }
    return `${tokens[0]} ${tokens[1]}`;
  }

  return tokens[0];
}
