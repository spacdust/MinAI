import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, CheckCheck, ExternalLink, MessageSquare, Send, X } from "lucide-react";
import { AutomationChannelBadge } from "@/components/AutomationChannelBadge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { useBackHandler } from "@/lib/mobileBackNav";
import { resolveServerUrl } from "@/lib/serverConfig";
import { getSocket } from "@/lib/socket";
import { cn } from "@/lib/utils";
import { api, getActiveAccountId } from "@/services/api";
import type { Lead, Message } from "@/types";
import {
  formatChatDateDivider,
  getChatDateKey,
  getGroupSenderColorClass,
  parseGroupMessageSender,
  SENDER_LABELS,
} from "@/utils/labels";

interface ChatQuickDrawerProps {
  leadId: number | null;
  onClose: () => void;
  onOpenInInbox?: (leadId: number) => void;
}

export function ChatQuickDrawer({ leadId, onClose, onOpenInInbox }: ChatQuickDrawerProps) {
  useBackHandler(Boolean(leadId), onClose);
  const { toast } = useToast();
  const [lead, setLead] = useState<Lead | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const messageElsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const [highlightedMsgId, setHighlightedMsgId] = useState<number | null>(null);

  const scrollToQuoted = (quotedWaId: string | null | undefined) => {
    if (!quotedWaId) return;
    const target = messages.find((item) => item.wa_message_id === quotedWaId);
    if (!target) return;
    messageElsRef.current.get(target.id)?.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedMsgId(target.id);
    window.setTimeout(() => setHighlightedMsgId((prev) => (prev === target.id ? null : prev)), 1800);
  };
  const initialScrollDoneRef = useRef(false);

  useEffect(() => {
    initialScrollDoneRef.current = false;
    if (!leadId) {
      setLead(null);
      setMessages([]);
      return;
    }

    setLoading(true);
    void api
      .getLeadMessages(leadId)
      .then((res) => {
        setLead(res.lead);
        setMessages(res.messages);
      })
      .catch((err) =>
        toast({
          type: "error",
          title: "Gagal memuat riwayat chat",
          description: err instanceof Error ? err.message : undefined,
        })
      )
      .finally(() => setLoading(false));

    const socket = getSocket();
    const onChatMessage = (payload: { leadId: number; message: Message }) => {
      if (payload.leadId !== leadId) return;
      setMessages((prev) =>
        prev.some((m) => m.id === payload.message.id) ? prev : [...prev, payload.message]
      );
    };
    const onLeadUpdated = (payload: { lead: Lead }) => {
      if (payload.lead.id === leadId) {
        setLead((prev) =>
          prev
            ? {
                ...prev,
                ...payload.lead,
                labels: payload.lead.labels ?? prev.labels ?? [],
              }
            : payload.lead
        );
      }
    };

    const onMessageUpdated = (payload?: { accountId?: number; leadId?: number; message?: Message }) => {
      if (!payload?.message || payload.leadId !== leadId) return;
      if (payload.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      setMessages((prev) => prev.map((m) => (m.id === payload.message!.id ? payload.message! : m)));
    };

    socket.on("chat:message", onChatMessage);
    socket.on("chat:message_updated", onMessageUpdated);
    socket.on("lead:updated", onLeadUpdated);
    return () => {
      socket.off("chat:message", onChatMessage);
      socket.off("chat:message_updated", onMessageUpdated);
      socket.off("lead:updated", onLeadUpdated);
    };
  }, [leadId, toast]);

  useLayoutEffect(() => {
    if (!leadId || loading || messages.length === 0) return;
    if (!initialScrollDoneRef.current) {
      const el = scrollContainerRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      } else {
        bottomRef.current?.scrollIntoView({ behavior: "auto" });
      }
      initialScrollDoneRef.current = true;
      return;
    }
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [leadId, loading, messages.length]);

  useEffect(() => {
    if (!leadId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [leadId, onClose]);

  if (!leadId) return null;

  const displayName = lead?.custom_name || lead?.push_name || lead?.phone || "Pelanggan";

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!replyText.trim() || sending) return;
    setSending(true);
    try {
      const res = await api.sendAdminReply(leadId, replyText.trim());
      setReplyText("");
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim balasan",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-end bg-black/45 animate-backdrop-fade">
      <div className="fixed inset-0" onClick={onClose} />
      <div className="relative z-10 flex h-full w-full max-w-2xl flex-col border-l border-border bg-card shadow-2xl animate-drawer-right">
        <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-3.5">
          <div className="min-w-0">
            <h3 className="truncate text-base font-semibold">{displayName}</h3>
            <p className="font-mono text-xs text-muted-foreground">{lead?.phone ?? ""}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenInInbox && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 px-2.5 text-xs"
                onClick={() => {
                  onOpenInInbox(leadId);
                  onClose();
                }}
              >
                <ExternalLink className="h-3.5 w-3.5" /> Kotak Masuk
              </Button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
              aria-label="Tutup"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div ref={scrollContainerRef} className="flex-1 space-y-3 overflow-y-auto p-5">
          {loading ? (
            <p className="py-10 text-center text-xs text-muted-foreground">Memuat percakapan...</p>
          ) : messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <MessageSquare className="h-7 w-7 text-muted-foreground/40" />
              <p className="text-xs text-muted-foreground">Belum ada riwayat pesan.</p>
            </div>
          ) : (
            messages.map((m, idx) => {
              const isCustomer = m.sender_type === "customer";
              const dateKey = getChatDateKey(m.created_at);
              const prevDateKey = idx > 0 ? getChatDateKey(messages[idx - 1].created_at) : "";
              const showDateDivider = Boolean(dateKey) && dateKey !== prevDateKey;
              const isGroupChat = Boolean(lead?.jid.endsWith("@g.us"));
              const { senderName: groupSenderName, body: displayBody } = parseGroupMessageSender(
                m.content,
                isGroupChat && isCustomer
              );
              const customerHeaderName = !isGroupChat && isCustomer
                ? lead?.custom_name || lead?.push_name || SENDER_LABELS[m.sender_type] || "Pelanggan"
                : SENDER_LABELS[m.sender_type] ?? m.sender_type;
              return (
                <div key={m.id} className="space-y-2">
                  {showDateDivider && (
                    <div className="my-1.5 flex justify-center">
                      <span className="rounded-full border border-border/70 bg-muted/85 px-3 py-0.5 text-[10px] font-medium text-muted-foreground shadow-2xs">
                        {formatChatDateDivider(m.created_at)}
                      </span>
                    </div>
                  )}
                  <div
                    className={cn("flex", isCustomer ? "justify-start" : "justify-end")}
                  >
                  <div
                    ref={(el) => {
                      if (el) messageElsRef.current.set(m.id, el);
                      else messageElsRef.current.delete(m.id);
                    }}
                    className={cn(
                      "max-w-[78%] rounded-xl px-3.5 py-2.5 text-[13px] shadow-xs transition-all duration-300",
                      isCustomer
                        ? "border border-border bg-background text-foreground"
                        : m.sender_type === "bot"
                          ? "bg-primary text-primary-foreground"
                          : "bg-zinc-900 text-white dark:bg-zinc-700",
                      highlightedMsgId === m.id &&
                        "ring-2 ring-amber-400 ring-offset-2 ring-offset-background"
                    )}
                  >
                    <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px]">
                      <span className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            groupSenderName
                              ? cn("font-semibold opacity-100", getGroupSenderColorClass(groupSenderName))
                              : "opacity-75"
                          )}
                        >
                          {groupSenderName || customerHeaderName}
                        </span>
                        {(m.sender_type === "bot" || m.sender_type === "admin") && (
                          <AutomationChannelBadge
                            channel={m.automation_channel}
                            layer={m.automation_layer}
                          />
                        )}
                      </span>
                      <span className="inline-flex items-center gap-1 opacity-75">
                        {m.edited_at && !m.is_deleted ? "diedit · " : ""}
                        {new Date(`${m.created_at}Z`).toLocaleTimeString("id-ID", {
                          hour: "2-digit",
                          minute: "2-digit",
                          hour12: false,
                        })}
                        {!isCustomer && !m.is_deleted && (
                          (m.wa_ack ?? 0) >= 3 ? (
                            <CheckCheck
                              className={cn(
                                "h-3 w-3",
                                m.sender_type === "bot" ? "text-sky-200" : "text-sky-400"
                              )}
                            />
                          ) : (m.wa_ack ?? 0) === 2 ? (
                            <CheckCheck className="h-3 w-3 opacity-85" />
                          ) : (
                            <Check className="h-3 w-3 opacity-75" />
                          )
                        )}
                      </span>
                    </div>
                    {m.quoted_content && !m.is_deleted && (
                      <button
                        type="button"
                        onClick={() => scrollToQuoted(m.quoted_wa_message_id)}
                        className={cn(
                          "mb-1.5 block w-full cursor-pointer rounded border-l-2 px-2 py-1 text-left text-[11px] hover:opacity-90",
                          isCustomer
                            ? "border-primary bg-muted/70 text-foreground"
                            : "border-emerald-300 bg-black/20 text-white/95"
                        )}
                      >
                        <p
                          className={cn(
                            "truncate font-semibold",
                            isCustomer ? "text-primary" : "text-emerald-200"
                          )}
                        >
                          {m.quoted_sender || "Pesan"}
                        </p>
                        <p className="line-clamp-2 whitespace-pre-wrap break-words opacity-85">
                          {m.quoted_content}
                        </p>
                      </button>
                    )}
                    {m.media_url && m.message_type === "image" && !m.is_deleted && (
                      <img
                        src={resolveServerUrl(m.media_url, { withTokenQuery: true })}
                        alt="Media"
                        className="mb-1.5 max-h-48 rounded border border-white/10 object-cover"
                      />
                    )}
                    {m.is_deleted ? (
                      <p className="italic opacity-75">🚫 Pesan ini telah ditarik</p>
                    ) : (
                      <p className="whitespace-pre-wrap break-words leading-relaxed">{displayBody}</p>
                    )}
                  </div>
                  </div>
                  {m.reactions_json && !m.is_deleted && (() => {
                    let list: Array<{ actor: string; emoji: string }> = [];
                    try {
                      const parsed = JSON.parse(m.reactions_json);
                      if (Array.isArray(parsed)) list = parsed;
                    } catch {
                      list = [];
                    }
                    if (list.length === 0) return null;
                    return (
                      <div className={cn("mt-0.5 flex flex-wrap gap-1", isCustomer ? "justify-start" : "justify-end")}>
                        {list.map((r, idx) => (
                          <span key={idx} className="rounded-full border border-border bg-card px-1.5 py-0.5 text-[11px]">
                            {r.emoji}
                          </span>
                        ))}
                      </div>
                    );
                  })()}
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        <form onSubmit={handleSend} className="flex items-center gap-2.5 border-t border-border p-4">
          <Input
            value={replyText}
            onChange={(e) => setReplyText(e.target.value)}
            placeholder="Balas cepat sebagai admin..."
            className="h-10 text-sm"
          />
          <Button type="submit" size="sm" className="h-10 px-4" disabled={!replyText.trim() || sending}>
            <Send className="h-4 w-4" />
          </Button>
        </form>
      </div>
    </div>,
    document.body
  );
}
