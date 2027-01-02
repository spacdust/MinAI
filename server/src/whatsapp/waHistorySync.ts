import type { WASocket } from "@whiskeysockets/baileys";
import type { Server as SocketIOServer } from "socket.io";
import {
  historySyncRepo,
  labelRepo,
  leadRepo,
  messageRepo,
  settingsRepo,
  type HistorySyncContactInput,
  type HistorySyncMessageInput,
} from "../database/repositories.js";
import { logActivity } from "../utils/activityLogger.js";
import { logger } from "../utils/logger.js";
import { extractPhoneFromJid, isPrivateUserJid } from "../utils/phone.js";
import { saveIncomingMedia } from "./media.js";
import { extractQuotedContext, parseIncomingMessage, recoverRecentUnansweredLeads } from "./messageHandler.js";
import { resyncWaLabels } from "./waLabels.js";
import { type AccountRuntime, normalizeDeviceJid, resetHistorySyncState } from "./waRuntime.js";

const lastChatSyncFetchMs = new Map<string, number>();

interface QueuedHistoryFetch {
  fetchKey: string;
  anchorKey: { remoteJid: string; fromMe: boolean; id: string };
  tsMs: number;
  sortMs: number;
}

const chatSyncQueueByAccount = new Map<
  number,
  {
    items: QueuedHistoryFetch[];
    draining: boolean;
  }
>();

function enqueueChatHistoryFetch(
  accountId: number,
  socket: WASocket,
  rt: AccountRuntime,
  item: QueuedHistoryFetch
): void {
  let state = chatSyncQueueByAccount.get(accountId);
  if (!state) {
    state = { items: [], draining: false };
    chatSyncQueueByAccount.set(accountId, state);
  }
  const existingIdx = state.items.findIndex((x) => x.fetchKey === item.fetchKey);
  if (existingIdx >= 0) {
    state.items[existingIdx] = item;
  } else {
    state.items.push(item);
    state.items.sort((a, b) => b.sortMs - a.sortMs);
    if (state.items.length > 100) {
      state.items.length = 100;
    }
  }
  if (state.draining) return;
  state.draining = true;
  void (async () => {
    try {
      while (state.items.length > 0) {
        if (rt.sock !== socket || (rt.state && rt.state.status !== "connected")) {
          state.items.length = 0;
          break;
        }
        const next = state.items.shift();
        if (!next) break;
        try {
          await socket.fetchMessageHistory(15, next.anchorKey, next.tsMs);
        } catch {
          // ignore transient peer fetch error
        }
        await new Promise<void>((r) => setTimeout(r, 600));
      }
    } finally {
      state.draining = false;
    }
  })();
}

export interface WaHistorySyncDeps {
  toSqliteUtc: (ts: unknown) => string | null;
  resolveCanonicalJidAndPhone: (
    rawJid: string,
    altPnJid?: string | null,
    localLidMap?: Map<string, string>
  ) => Promise<{ jid: string; phone: string }>;
  resolveContactInput: (
    c: {
      id: string;
      lid?: string;
      phoneNumber?: string;
      name?: string;
      notify?: string;
      verifiedName?: string;
    },
    opts: { markSaved: boolean; localLidMap?: Map<string, string> }
  ) => Promise<HistorySyncContactInput | null>;
}

export function registerWaHistorySyncHandlers(
  socket: WASocket,
  rt: AccountRuntime,
  io: SocketIOServer,
  accountId: number,
  deps: WaHistorySyncDeps
): void {
  const { toSqliteUtc, resolveCanonicalJidAndPhone, resolveContactInput } = deps;
    socket.ev.on("contacts.upsert", async (contacts) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        for (const c of contacts) {
          const item = await resolveContactInput(c, { markSaved: true });
          if (item) resolved.push(item);
        }
        if (resolved.length === 0) return;
        const result = historySyncRepo.ingestChunk({ contacts: resolved, messages: [] }, accountId);
        if (result.contactsSynced > 0) {
          logger.info({ accountId, contactsSynced: result.contactsSynced }, "WA contacts.upsert synced");
          io.emit("history:synced", { accountId, ...result, source: "contacts" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync contacts.upsert");
      }
    });

    socket.ev.on("contacts.update", async (updates) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        for (const c of updates) {
          if (!c.id) continue;
          const item = await resolveContactInput(
            {
              id: c.id,
              phoneNumber: (c as { phoneNumber?: string }).phoneNumber,
              name: c.name ?? undefined,
              notify: c.notify ?? undefined,
              verifiedName: c.verifiedName ?? undefined,
            },
            { markSaved: true }
          );
          if (item) resolved.push(item);
        }
        if (resolved.length === 0) return;
        const result = historySyncRepo.ingestChunk({ contacts: resolved, messages: [] }, accountId);
        if (result.contactsSynced > 0) {
          io.emit("history:synced", { accountId, ...result, source: "contacts" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync contacts.update");
      }
    });

    socket.ev.on("chats.upsert", async (chats) => {
      try {
        const resolved: HistorySyncContactInput[] = [];
        const liveCutoffMs = Date.now() - 30_000;
        const chatEmbeddedMessages: HistorySyncMessageInput[] = [];
        for (const chat of chats) {
          if (!chat.id || !isPrivateUserJid(chat.id)) continue;
          const pnJid = (chat as { pnJid?: string }).pnJid ?? null;
          const canonical = await resolveCanonicalJidAndPhone(chat.id, pnJid);
          if (!canonical.phone || canonical.phone.length < 7) continue;
          const lastMsgIso = toSqliteUtc(chat.conversationTimestamp);
          const lastMsgMs = lastMsgIso ? Date.parse(`${lastMsgIso.replace(" ", "T")}Z`) : NaN;
          const existingLead =
            leadRepo.findByJid(canonical.jid, accountId) ??
            leadRepo.findByPhone(canonical.phone, accountId);
          // Skip pre-creating HISTORY_CHAT only for brand-new live chats (< 30s) so live messages.upsert creates them as NEW_LEAD
          if (!existingLead && Number.isFinite(lastMsgMs) && lastMsgMs >= liveCutoffMs) {
            continue;
          }

          // Extract any embedded latest messages on chat.messages (e.g. after offline outage)
          const rawChatMsgs = Array.isArray((chat as { messages?: unknown[] }).messages)
            ? ((chat as { messages?: Array<{ message?: unknown }> }).messages ?? [])
            : [];
          let newestEmbeddedAnchor: {
            id: string;
            fromMe: boolean;
            tsMs: number;
          } | null = null;
          for (const item of rawChatMsgs) {
            const wMsg = (item as { message?: Parameters<typeof parseIncomingMessage>[0] })?.message;
            if (!wMsg?.key?.id) continue;
            const parsedChatMsg = parseIncomingMessage(wMsg);
            const msgIso = toSqliteUtc(wMsg.messageTimestamp) ?? lastMsgIso;
            const msgTsMs = msgIso ? Date.parse(`${msgIso.replace(" ", "T")}Z`) : Date.now();
            if (!newestEmbeddedAnchor || msgTsMs > newestEmbeddedAnchor.tsMs) {
              newestEmbeddedAnchor = {
                id: wMsg.key.id,
                fromMe: Boolean(wMsg.key.fromMe),
                tsMs: Number.isFinite(msgTsMs) ? msgTsMs : Date.now(),
              };
            }
            if (parsedChatMsg && msgIso) {
              chatEmbeddedMessages.push({
                jid: canonical.jid,
                phone: canonical.phone,
                waMessageId: wMsg.key.id,
                senderType: wMsg.key.fromMe ? "admin" : "customer",
                messageType: parsedChatMsg.messageType,
                content: parsedChatMsg.displayText,
                createdAt: msgIso,
              });
            }
          }

          if (existingLead && Number.isFinite(lastMsgMs)) {
            const dbLastMs = existingLead.last_message_at
              ? Date.parse(`${existingLead.last_message_at.replace(" ", "T")}Z`)
              : 0;
            const fetchKey = `${accountId}:${existingLead.id}`;
            const lastFetched = lastChatSyncFetchMs.get(fetchKey) ?? 0;
            if (lastMsgMs - dbLastMs > 5_000 && Date.now() - lastFetched > 120_000) {
              lastChatSyncFetchMs.set(fetchKey, Date.now());
              const recent = messageRepo.listByLeadId(existingLead.id, 5);
              const dbAnchor = [...recent].reverse().find((m) => Boolean(m.wa_message_id));
              const anchorKey = newestEmbeddedAnchor
                ? {
                    remoteJid: existingLead.jid,
                    fromMe: newestEmbeddedAnchor.fromMe,
                    id: newestEmbeddedAnchor.id,
                  }
                : dbAnchor?.wa_message_id
                  ? {
                      remoteJid: existingLead.jid,
                      fromMe: dbAnchor.sender_type !== "customer",
                      id: dbAnchor.wa_message_id,
                    }
                  : {
                      remoteJid: existingLead.jid,
                      fromMe: false,
                      id: "0",
                    };
              enqueueChatHistoryFetch(accountId, socket, rt, {
                fetchKey,
                anchorKey,
                tsMs: newestEmbeddedAnchor?.tsMs ?? Date.now(),
                sortMs: lastMsgMs,
              });
            }
          } else if (
            !existingLead &&
            Number.isFinite(lastMsgMs) &&
            Date.now() - lastMsgMs <= 24 * 3600_000
          ) {
            const newFetchKey = `${accountId}:jid:${chat.id}`;
            const lastFetched = lastChatSyncFetchMs.get(newFetchKey) ?? 0;
            if (Date.now() - lastFetched > 120_000) {
              lastChatSyncFetchMs.set(newFetchKey, Date.now());
              const anchorKey = newestEmbeddedAnchor
                ? {
                    remoteJid: chat.id,
                    fromMe: newestEmbeddedAnchor.fromMe,
                    id: newestEmbeddedAnchor.id,
                  }
                : {
                    remoteJid: chat.id,
                    fromMe: false,
                    id: "0",
                  };
              enqueueChatHistoryFetch(accountId, socket, rt, {
                fetchKey: newFetchKey,
                anchorKey,
                tsMs: newestEmbeddedAnchor?.tsMs ?? lastMsgMs,
                sortMs: lastMsgMs,
              });
            }
          }
          resolved.push({
            jid: canonical.jid,
            phone: canonical.phone,
            pushName: chat.name || null,
            lastMessageAt: lastMsgIso,
          });
        }
        if (resolved.length === 0 && chatEmbeddedMessages.length === 0) return;
        const result = historySyncRepo.ingestChunk(
          { contacts: resolved, messages: chatEmbeddedMessages },
          accountId
        );
        if (result.contactsSynced > 0 || result.messagesInserted > 0) {
          io.emit("history:synced", { accountId, ...result, source: "chats" });
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync chats.upsert");
      }
    });

    socket.ev.on("chats.delete", async (deletedJids) => {
      try {
        await handleWaChatsDeleted(accountId, deletedJids, io, resolveCanonicalJidAndPhone);
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to sync chats.delete");
      }
    });

    socket.ev.on("messaging-history.set", async ({ chats, contacts, messages, syncType, progress, isLatest }) => {
      try {
        const localLidMap = new Map<string, string>();
        for (const c of contacts) {
          const lid = (c as { lid?: string }).lid;
          const pn = c.phoneNumber ? `${extractPhoneFromJid(c.phoneNumber)}@s.whatsapp.net` : null;
          if (c.id?.endsWith("@lid") && pn) localLidMap.set(c.id, pn);
          if (lid?.endsWith("@lid") && c.id?.endsWith("@s.whatsapp.net")) localLidMap.set(lid, c.id);
        }
        for (const chat of chats) {
          const pnJid = (chat as { pnJid?: string }).pnJid;
          const lidJid = (chat as { lidJid?: string }).lidJid;
          if (chat.id?.endsWith("@lid") && pnJid?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(chat.id, pnJid);
          }
          if (lidJid?.endsWith("@lid") && chat.id?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(lidJid, chat.id);
          }
        }
        for (const msg of messages) {
          const rJid = msg.key?.remoteJid;
          const rAlt = (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt;
          if (rJid?.endsWith("@lid") && rAlt?.endsWith("@s.whatsapp.net")) {
            localLidMap.set(rJid, rAlt);
          }
        }

        const resolvedContacts: HistorySyncContactInput[] = [];
        for (const c of contacts) {
          const item = await resolveContactInput(c, { markSaved: true, localLidMap });
          if (item) resolvedContacts.push(item);
        }

        for (const chat of chats) {
          if (!chat.id || !isPrivateUserJid(chat.id)) continue;
          const pnJid = (chat as { pnJid?: string }).pnJid ?? null;
          const canonical = await resolveCanonicalJidAndPhone(chat.id, pnJid, localLidMap);
          if (!canonical.phone || canonical.phone.length < 7) continue;
          resolvedContacts.push({
            jid: canonical.jid,
            phone: canonical.phone,
            pushName: chat.name || null,
            lastMessageAt: toSqliteUtc(chat.conversationTimestamp),
          });
        }

        const resolvedMessages: HistorySyncMessageInput[] = [];
        const fallbackNow = new Date().toISOString().replace("T", " ").slice(0, 19);

        let processedMsgIdx = 0;
        for (const msg of messages) {
          processedMsgIdx += 1;
          if (processedMsgIdx % 100 === 0) {
            await new Promise<void>((r) => setImmediate(r));
          }
          const remoteJid = msg.key?.remoteJid;
          const waMessageId = msg.key?.id;
          if (!remoteJid || !waMessageId || !isPrivateUserJid(remoteJid)) continue;
          const parsed = parseIncomingMessage(msg);
          if (!parsed) continue;

          const canonical = await resolveCanonicalJidAndPhone(
            remoteJid,
            (msg.key as { remoteJidAlt?: string } | undefined)?.remoteJidAlt ?? null,
            localLidMap
          );
          if (!canonical.phone || canonical.phone.length < 7) continue;

          const quoted = await extractQuotedContext(
            msg,
            accountId,
            msg.pushName?.trim() || canonical.phone
          );

          let mediaUrl: string | null = null;
          if (Number(syncType) === 6 && parsed.hasMedia && parsed.messageType === "image") {
            try {
              mediaUrl = await Promise.race<string | null>([
                saveIncomingMedia(msg, socket, parsed.mimeType, parsed.fileName),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
              ]);
            } catch {
              mediaUrl = null;
            }
          }

          resolvedMessages.push({
            jid: canonical.jid,
            phone: canonical.phone,
            waMessageId,
            senderType: msg.key?.fromMe ? "admin" : "customer",
            messageType: parsed.messageType,
            content: parsed.displayText,
            mediaUrl,
            mediaMime: parsed.mimeType ?? null,
            mediaName: parsed.fileName ?? null,
            quotedWaMessageId: quoted.quotedWaMessageId,
            quotedSender: quoted.quotedSender,
            quotedContent: quoted.quotedContent,
            createdAt: toSqliteUtc(msg.messageTimestamp) ?? fallbackNow,
          });
        }

        if (resolvedContacts.length === 0 && resolvedMessages.length === 0) return;

        const chunkBytes = Buffer.byteLength(
          JSON.stringify({ contacts: resolvedContacts, messages: resolvedMessages }),
          "utf8"
        );

        const result = historySyncRepo.ingestChunk(
          {
            contacts: resolvedContacts,
            messages: resolvedMessages,
          },
          accountId
        );

        // Flush any label associations that arrived before history sync created the leads
        if (rt.pendingLabelAssocs.size > 0) {
          for (const [key, ops] of Array.from(rt.pendingLabelAssocs.entries())) {
            const lead =
              (key.includes("@")
                ? leadRepo.findByJid(key, accountId)
                : leadRepo.findByPhone(key, accountId)) ?? undefined;
            if (!lead) continue;
            for (const op of ops) {
              if (op.type === "add") {
                labelRepo.attachToLead(lead.id, op.labelId, accountId);
              } else {
                labelRepo.removeChatLabelMapping(
                  accountId,
                  [lead.jid, lead.phone, ...labelRepo.getLeadLids(accountId, lead.id)],
                  op.labelId
                );
                labelRepo.detachFromLead(lead.id, op.labelId, accountId);
              }
            }
            rt.pendingLabelAssocs.delete(key);
          }
        }

        if (rt.historySyncState.isLatest && !rt.historySyncState.active) {
          resetHistorySyncState(rt);
        }
        if (rt.historySyncIdleTimer) {
          clearTimeout(rt.historySyncIdleTimer);
          rt.historySyncIdleTimer = null;
        }

        const nextProgress =
          typeof progress === "number"
            ? Math.min(100, Math.max(0, Math.round(progress)))
            : isLatest
              ? 100
              : Math.min(95, Math.max(rt.historySyncState.progress + 10, 15));
        const finished = Boolean(isLatest) || nextProgress >= 100;

        rt.historySyncState.chunks += 1;
        rt.historySyncState.totalBytes += chunkBytes;
        rt.historySyncState.totalContacts += result.contactsSynced;
        rt.historySyncState.totalMessages += result.messagesInserted;
        rt.historySyncState.syncType = syncType != null ? String(syncType) : "HISTORY";
        rt.historySyncState.progress = finished ? 100 : nextProgress;
        rt.historySyncState.isLatest = finished;
        rt.historySyncState.active = !finished;

        if (!finished) {
          rt.historySyncIdleTimer = setTimeout(() => {
            rt.historySyncIdleTimer = null;
            if (!rt.historySyncState.active) return;
            rt.historySyncState.active = false;
            rt.historySyncState.isLatest = true;
            rt.historySyncState.progress = 100;
            io.emit("history:synced", {
              accountId,
              contactsSynced: 0,
              messagesInserted: 0,
              ...rt.historySyncState,
              chunkBytes: 0,
              source: "history",
            });
            if (!rt.hasSyncedLabelsSinceConnect || (Number(syncType) !== 6 && Date.now() - rt.lastAppStateEventAtMs > 120_000)) {
              void resyncWaLabels(accountId).catch(() => {});
            } else {
              labelRepo.sweepPendingChatLabelsForAccount(accountId);
            }
          }, 8000);
        } else if (!rt.hasSyncedLabelsSinceConnect || (Number(syncType) !== 6 && result.contactsSynced > 0 && Date.now() - rt.lastAppStateEventAtMs > 120_000)) {
          void resyncWaLabels(accountId).catch(() => {});
        } else {
          labelRepo.sweepPendingChatLabelsForAccount(accountId);
        }

        logger.info(
          {
            accountId,
            syncType,
            progress: rt.historySyncState.progress,
            isLatest: rt.historySyncState.isLatest,
            chunkBytes,
            contactsSynced: result.contactsSynced,
            messagesInserted: result.messagesInserted,
          },
          "Baileys history sync chunk ingested"
        );

        io.emit("history:synced", {
          accountId,
          ...result,
          ...rt.historySyncState,
          chunkBytes,
          source: "history",
        });

        if (result.messagesInserted > 0) {
          const affectedPhones = Array.from(new Set(resolvedMessages.map((m) => m.phone))).slice(0, 20);
          for (const ph of affectedPhones) {
            const updatedLead = leadRepo.findByPhone(ph, accountId);
            if (updatedLead) {
              io.emit("lead:updated", {
                accountId,
                lead: { ...updatedLead, labels: labelRepo.getForLead(updatedLead.id) },
              });
            }
          }
          setTimeout(() => {
            void recoverRecentUnansweredLeads(accountId, io, 15).catch(() => {});
          }, 1500);
        }
      } catch (err) {
        logger.warn({ err, accountId }, "Failed to ingest messaging-history.set chunk");
      }
    });
}

export async function handleWaChatsDeleted(
  accountId: number,
  deletedJids: string[],
  io: SocketIOServer,
  resolveCanonicalJidAndPhone?: WaHistorySyncDeps["resolveCanonicalJidAndPhone"]
): Promise<number> {
  let deletedCount = 0;
  for (const rawJid of deletedJids) {
    if (!rawJid || !isPrivateUserJid(rawJid)) continue;

    let lead = leadRepo.findByJid(rawJid, accountId);
    let canonicalJid = rawJid;
    let canonicalPhone = extractPhoneFromJid(rawJid);

    if (!lead && resolveCanonicalJidAndPhone) {
      const canonical = await resolveCanonicalJidAndPhone(rawJid).catch(() => ({
        jid: rawJid,
        phone: extractPhoneFromJid(rawJid),
      }));
      canonicalJid = canonical.jid;
      canonicalPhone = canonical.phone;
      lead =
        leadRepo.findByJid(canonicalJid, accountId) ??
        (canonicalPhone ? leadRepo.findByPhone(canonicalPhone, accountId) : undefined);
    } else if (!lead && canonicalPhone) {
      lead = leadRepo.findByPhone(canonicalPhone, accountId);
    }

    if (!lead) continue;

    const chatKeys = Array.from(
      new Set(
        [
          rawJid,
          canonicalJid,
          lead.jid,
          lead.phone,
          lead.phone ? `${lead.phone}@s.whatsapp.net` : "",
          ...labelRepo.getLeadLids(accountId, lead.id),
        ].filter(Boolean)
      )
    );
    labelRepo.clearChatLabelsForKeys(accountId, chatKeys);

    if (leadRepo.deleteById(lead.id)) {
      deletedCount += 1;
      io.emit("lead:deleted", { accountId, leadId: lead.id });
      logActivity({
        accountId,
        actor: "device",
        category: "chat",
        action: "device_delete_chat",
        summary: `HP Utama menghapus chat ${lead.custom_name || lead.push_name || lead.phone}`,
        target: lead.phone,
      });
    }
  }
  return deletedCount;
}
