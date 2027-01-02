import { accountRepo } from "../database/repositories.js";
import { getKnowledge } from "../knowledge/loader.js";

/**
 * Extracts CS persona name from system-rules.md (e.g. `Kamu adalah **Anin**` or `- **Nama CS**: Anin`).
 */
export function extractCsNameFromSystemRules(systemRules: string): string {
  const byKamuAdalah = systemRules.match(/Kamu adalah \*\*([^*]+)\*\*/i)?.[1]?.trim();
  if (byKamuAdalah) return byKamuAdalah;

  const byField = systemRules.match(/-\s*\*\*Nama\s*CS\*\*\s*:\s*([^\n]+)/i)?.[1]?.trim();
  if (byField) return byField;

  return "";
}

/**
 * Resolves the CS display name for `{cs}` / `{{cs}}` placeholders per account.
 * By default prefers Aturan CS (`system-rules.md`) so customer-facing chats match persona name,
 * falling back to account name and then `"Admin"`.
 */
export function resolveAccountCsName(accountId = 1, preferAccountName = false): string {
  const accountName = accountRepo.findById(accountId)?.name?.trim() || "";
  if (preferAccountName && accountName) return accountName;

  const ruleName = extractCsNameFromSystemRules(getKnowledge(accountId).systemRules);
  if (ruleName) return ruleName;

  if (accountName) return accountName;
  return "Admin";
}

export function replaceCsPlaceholder(template: string, csName: string): string {
  const cleanCs = csName.trim();
  if (!cleanCs || !template) return template;
  return template.replace(/\{\{\s*cs\s*\}\}|\{\s*cs\s*\}/gi, cleanCs);
}
