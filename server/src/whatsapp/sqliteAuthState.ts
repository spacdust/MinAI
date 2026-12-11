import fs from "node:fs";
import path from "node:path";
import {
  BufferJSON,
  initAuthCreds,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataTypeMap,
} from "@whiskeysockets/baileys";
import { getDb } from "../database/db.js";
import { logger } from "../utils/logger.js";

function fixFileName(name: string): string {
  return name.replace(/\//g, "__").replace(/:/g, "-");
}

function unfixFileNameToKeyId(fileName: string): string {
  return fileName.replace(/\.json$/i, "");
}

function migrateLegacyFilesIfNeeded(accountId: number, legacyAuthDir?: string): void {
  if (!legacyAuthDir || !fs.existsSync(legacyAuthDir)) return;
  const db = getDb();
  const existingCreds = db
    .prepare(`SELECT 1 FROM wa_auth_state WHERE account_id = ? AND key_id = 'creds' LIMIT 1`)
    .get(accountId);
  if (existingCreds) return;

  const credsPath = path.join(legacyAuthDir, "creds.json");
  if (!fs.existsSync(credsPath)) return;

  const files = fs.readdirSync(legacyAuthDir).filter((f) => f.endsWith(".json"));
  if (files.length === 0) return;

  const insertStmt = db.prepare(
    `INSERT OR REPLACE INTO wa_auth_state (account_id, key_id, value, updated_at)
     VALUES (?, ?, ?, datetime('now'))`
  );

  let migrated = 0;
  db.exec("BEGIN");
  try {
    for (const file of files) {
      const fullPath = path.join(legacyAuthDir, file);
      if (!fs.statSync(fullPath).isFile()) continue;
      const content = fs.readFileSync(fullPath, "utf8");
      if (!content.trim()) continue;
      const keyId = unfixFileNameToKeyId(file);
      insertStmt.run(accountId, keyId, content);
      migrated += 1;
    }
    db.exec("COMMIT");
    logger.info({ accountId, migrated }, "Migrated legacy Baileys JSON auth files into SQLite");
  } catch (err) {
    db.exec("ROLLBACK");
    logger.warn({ err, accountId }, "Failed to migrate legacy Baileys auth files to SQLite");
  }
}

export function clearSqliteAuthState(accountId: number): void {
  getDb().prepare(`DELETE FROM wa_auth_state WHERE account_id = ?`).run(accountId);
}

export async function useSqliteAuthState(
  accountId: number,
  legacyAuthDir?: string
): Promise<{ state: AuthenticationState; saveCreds: () => Promise<void> }> {
  migrateLegacyFilesIfNeeded(accountId, legacyAuthDir);

  const db = getDb();
  const readStmt = db.prepare(
    `SELECT value FROM wa_auth_state WHERE account_id = ? AND key_id = ? LIMIT 1`
  );
  const writeStmt = db.prepare(
    `INSERT INTO wa_auth_state (account_id, key_id, value, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(account_id, key_id) DO UPDATE SET
       value = excluded.value,
       updated_at = datetime('now')`
  );
  const deleteStmt = db.prepare(
    `DELETE FROM wa_auth_state WHERE account_id = ? AND key_id = ?`
  );

  const readData = (keyId: string): unknown | null => {
    const row = readStmt.get(accountId, fixFileName(keyId)) as { value: string } | undefined;
    if (!row?.value) return null;
    try {
      return JSON.parse(row.value, BufferJSON.reviver);
    } catch {
      return null;
    }
  };

  const writeData = (keyId: string, data: unknown): void => {
    writeStmt.run(accountId, fixFileName(keyId), JSON.stringify(data, BufferJSON.replacer));
  };

  const creds: AuthenticationCreds =
    (readData("creds") as AuthenticationCreds | null) ?? initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
          const data: { [id: string]: SignalDataTypeMap[T] } = {};
          for (const id of ids) {
            let value = readData(`${type}-${id}`);
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(
                value as Record<string, unknown>
              );
            }
            if (value !== null && value !== undefined) {
              data[id] = value as SignalDataTypeMap[T];
            }
          }
          return data;
        },
        set: async (data) => {
          db.exec("BEGIN");
          try {
            for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
              const entries = data[category];
              if (!entries) continue;
              for (const id of Object.keys(entries)) {
                const value = entries[id];
                const keyId = fixFileName(`${category}-${id}`);
                if (value) {
                  writeStmt.run(accountId, keyId, JSON.stringify(value, BufferJSON.replacer));
                } else {
                  deleteStmt.run(accountId, keyId);
                }
              }
            }
            db.exec("COMMIT");
          } catch (err) {
            db.exec("ROLLBACK");
            throw err;
          }
        },
      },
    },
    saveCreds: async () => {
      writeData("creds", creds);
    },
  };
}
