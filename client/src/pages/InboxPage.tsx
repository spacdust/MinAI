import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Bot,
  Check,
  ChevronDown,
  Download,
  FileText,
  ImagePlus,
  MessageSquare,
  MoreVertical,
  Pause,
  Pencil,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  Play,
  Plus,
  Search,
  Send,
  Tag,
  Trash2,
  User,
  UserPlus,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { LabelsModal } from "@/components/LabelsModal";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { cn } from "@/lib/utils";
import { api } from "@/services/api";
import {
  getLabelColorHex,
  LEAD_STATUS_BADGE_STYLES,
  LEAD_STATUS_DOT_COLORS,
  LEAD_STATUS_LABELS,
  LEAD_STATUS_TEXT_STYLES,
  SENDER_LABELS,
} from "@/utils/labels";
import type { Lead, LeadStatus, Message, WaLabel } from "@/types";

interface InboxPageProps {
  leads: Lead[];
  waLabels: WaLabel[];
  onLeadUpdated: (lead: Lead) => void;
  onLeadDeleted: (leadId: number) => void;
  incomingMessage: { leadId: number; message: Message } | null;
}

type InboxFilter = "all" | "need_human" | "ai" | "paused";

const FUNNEL_STATUSES: LeadStatus[] = [
  "HISTORY_CHAT",
  "NEW_LEAD",
  "ASKING",
  "INTERESTED",
  "CLOSING",
  "ORDERED",
  "NEED_HUMAN",
];

function formatTime(iso: string): string {
  const date = new Date(iso.includes("T") ? iso : `${iso}Z`);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleTimeString("id-ID", { hour: "2-digit", minute: "2-digit" });
}

export function InboxPage({
  leads,
  waLabels,
  onLeadUpdated,
  onLeadDeleted,
  incomingMessage,
}: InboxPageProps) {
  const { toast } = useToast();
  const [selectedLeadId, setSelectedLeadId] = useState<number | null>(leads[0]?.id ?? null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [labelFilterId, setLabelFilterId] = useState<string>("ALL");
  const [replyText, setReplyText] = useState("");
  const [sending, setSending] = useState(false);

  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState("");
  const [labelsDropdownOpen, setLabelsDropdownOpen] = useState(false);
  const [labelsModalOpen, setLabelsModalOpen] = useState(false);
  const [statusDropdownOpen, setStatusDropdownOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [previewImageUrl, setPreviewImageUrl] = useState<string | null>(null);
  const [pendingImageFile, setPendingImageFile] = useState<File | null>(null);
  const [pendingImagePreview, setPendingImagePreview] = useState<string | null>(null);
  const [imageCaption, setImageCaption] = useState("");
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollPositionsRef = useRef<Map<number, number>>(new Map());
  const restoredForLeadRef = useRef<number | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const selectedLead = useMemo(
    () => leads.find((l) => l.id === selectedLeadId) ?? null,
    [leads, selectedLeadId]
  );

  const filteredLeads = useMemo(() => {
    const q = search.trim().toLowerCase();
    return leads.filter((l) => {
      if (!l.last_message_preview) return false;
      if (filter === "need_human" && l.status !== "NEED_HUMAN") return false;
      if (filter === "ai" && l.is_paused) return false;
      if (filter === "paused" && !l.is_paused) return false;
      if (labelFilterId !== "ALL" && !(l.labels ?? []).some((lb) => lb.id === labelFilterId)) {
        return false;
      }
      if (!q) return true;
      return (
        (l.custom_name ?? "").toLowerCase().includes(q) ||
        (l.push_name ?? "").toLowerCase().includes(q) ||
        l.phone.includes(q) ||
        (l.ad_title ?? "").toLowerCase().includes(q)
      );
    });
  }, [leads, search, filter, labelFilterId]);

  useEffect(() => {
    if (!selectedLeadId && leads.length > 0) {
      const firstWithChat = leads.find((l) => Boolean(l.last_message_preview));
      if (firstWithChat) {
        setSelectedLeadId(firstWithChat.id);
      }
    }
  }, [leads, selectedLeadId]);

  useEffect(() => {
    restoredForLeadRef.current = null;
    setEditingName(false);
    setLabelsDropdownOpen(false);
    setMenuOpen(false);
    setConfirmDelete(false);
    setPendingImageFile(null);
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setImageCaption("");
    if (!selectedLeadId) {
      setMessages([]);
      return;
    }
    void api
      .getLeadMessages(selectedLeadId)
      .then((res) => setMessages(res.messages))
      .catch((err) =>
        toast({
          type: "error",
          title: "Gagal memuat percakapan",
          description: err instanceof Error ? err.message : undefined,
        })
      );

    const socket = getSocket();
    const onReconnect = () => {
      void api
        .getLeadMessages(selectedLeadId)
        .then((res) => setMessages(res.messages))
        .catch(() => {});
    };
    socket.on("connect", onReconnect);
    return () => {
      socket.off("connect", onReconnect);
    };
  }, [selectedLeadId, toast]);

  useEffect(() => {
    if (!incomingMessage || incomingMessage.leadId !== selectedLeadId) return;
    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.id === incomingMessage.message.id);
      if (idx !== -1) {
        const next = [...prev];
        next[idx] = incomingMessage.message;
        return next;
      }
      return [...prev, incomingMessage.message];
    });
  }, [incomingMessage, selectedLeadId]);

  useLayoutEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || !selectedLeadId || messages.length === 0) return;

    if (restoredForLeadRef.current !== selectedLeadId) {
      const savedTop = scrollPositionsRef.current.get(selectedLeadId);
      container.scrollTop = savedTop !== undefined ? savedTop : container.scrollHeight;
      restoredForLeadRef.current = selectedLeadId;
      return;
    }

    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    if (distanceFromBottom < 140) {
      bottomRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [messages.length, selectedLeadId]);

  const handleTogglePause = async () => {
    if (!selectedLead) return;
    try {
      const res = await api.toggleLeadPause(selectedLead.id);
      onLeadUpdated(res.lead);
      toast({
        type: "info",
        title: res.lead.is_paused ? "AI Dijeda (Mode Admin)" : "AI Diaktifkan Kembali",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status AI",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleStatusChange = async (status: LeadStatus) => {
    if (!selectedLead) return;
    try {
      const res = await api.updateLeadStatus(selectedLead.id, status);
      onLeadUpdated(res.lead);
      toast({ type: "success", title: `Status diubah ke ${LEAD_STATUS_LABELS[status]}` });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveName = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!selectedLead) return;
    try {
      const res = await api.updateLeadName(selectedLead.id, nameDraft);
      onLeadUpdated(res.lead);
      setEditingName(false);
      toast({ type: "success", title: "Nama pelanggan diperbarui" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah nama",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSaveContact = async () => {
    if (!selectedLead) return;
    try {
      const res = await api.saveLeadContact(selectedLead.id);
      onLeadUpdated(res.lead);
      toast({
        type: "success",
        title: "Kontak disimpan ke WhatsApp",
        description: `Tersimpan sebagai "${res.formattedName}"`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan kontak WA",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleToggleChatLabel = async (label: WaLabel) => {
    if (!selectedLead) return;
    const currentlyAssigned = (selectedLead.labels ?? []).some((l) => l.id === label.id);
    try {
      const res = await api.toggleLeadLabel(selectedLead.id, label.id, !currentlyAssigned);
      onLeadUpdated({ ...selectedLead, labels: res.labels });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memperbarui daftar chat",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleDeleteChat = async () => {
    if (!selectedLead) return;
    const deletedId = selectedLead.id;
    try {
      await api.deleteLead(deletedId);
      setConfirmDelete(false);
      setSelectedLeadId(null);
      setMessages([]);
      onLeadDeleted(deletedId);
      toast({ type: "info", title: "Chat berhasil dihapus" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menghapus chat",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSelectImageFile = (file: File | null | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast({
        type: "error",
        title: "Format tidak didukung",
        description: "Pilih file gambar (JPG, PNG, WEBP, GIF).",
      });
      return;
    }
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return URL.createObjectURL(file);
    });
    setPendingImageFile(file);
    setImageCaption(replyText);
  };

  const clearPendingImage = () => {
    setPendingImageFile(null);
    setPendingImagePreview((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setImageCaption("");
  };

  const handleSendImage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead || !pendingImageFile || sending) return;
    setSending(true);
    try {
      const res = await api.sendAdminImage(selectedLead.id, pendingImageFile, imageCaption.trim());
      clearPendingImage();
      setReplyText("");
      onLeadUpdated(res.lead);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim gambar",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  const handleSendReply = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead || !replyText.trim() || sending) return;
    setSending(true);
    try {
      const res = await api.sendAdminReply(selectedLead.id, replyText.trim());
      setReplyText("");
      onLeadUpdated(res.lead);
      setMessages((prev) =>
        prev.some((m) => m.id === res.message.id) ? prev : [...prev, res.message]
      );
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengirim pesan WhatsApp",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[calc(100vh-7.5rem)] overflow-hidden rounded-lg border border-border bg-card shadow-xs">
      {/* Left: Lead List */}
      <div className="flex w-80 shrink-0 flex-col border-r border-border">
        <div className="space-y-2.5 border-b border-border p-3">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari nama, nomor, iklan..."
              className="pl-8"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                { id: "all", label: "Semua" },
                { id: "need_human", label: "Butuh Admin" },
                { id: "ai", label: "AI" },
                { id: "paused", label: "Dijeda" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setFilter(f.id)}
                className={cn(
                  "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                  filter === f.id
                    ? "bg-primary text-primary-foreground"
                    : "bg-secondary text-muted-foreground hover:text-foreground"
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
          {waLabels.length > 0 && (
            <select
              value={labelFilterId}
              onChange={(e) => setLabelFilterId(e.target.value)}
              className="h-7 w-full rounded-md border border-input bg-background px-2 text-[11px] font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="ALL">Semua Daftar WA</option>
              {waLabels.map((lb) => (
                <option key={lb.id} value={lb.id}>
                  Daftar: {lb.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex-1 divide-y divide-border overflow-y-auto">
          {filteredLeads.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
              <MessageSquare className="h-7 w-7 text-muted-foreground/40" />
              <p className="text-xs text-muted-foreground">Tidak ada chat sesuai filter.</p>
            </div>
          ) : (
            filteredLeads.map((lead) => {
              const active = lead.id === selectedLeadId;
              const displayName = lead.custom_name || lead.push_name || lead.phone;
              const waitingReply = lead.last_sender === "customer";
              const needHuman = lead.status === "NEED_HUMAN";
              return (
                <button
                  key={lead.id}
                  type="button"
                  onClick={() => setSelectedLeadId(lead.id)}
                  className={cn(
                    "flex w-full items-start gap-3 p-3 text-left transition-colors hover:bg-accent/60",
                    needHuman &&
                      "border-l-[3px] border-l-rose-500 bg-rose-50/45 hover:bg-rose-50/80 dark:bg-rose-950/20 dark:hover:bg-rose-950/35",
                    active && (needHuman ? "bg-rose-100/60 dark:bg-rose-950/40" : "bg-primary/10")
                  )}
                >
                  <div className="relative shrink-0">
                    <LeadAvatar name={displayName} avatarUrl={lead.avatar_url} />
                    {needHuman ? (
                      <span
                        title="Butuh Admin"
                        className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full border-2 border-card bg-rose-500"
                      />
                    ) : waitingReply ? (
                      <span
                        title="Menunggu balasan"
                        className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full border-2 border-card bg-amber-500"
                      />
                    ) : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-medium">{displayName}</span>
                      <div className="flex shrink-0 items-center gap-1">
                        {(lead.followup_step ?? 0) > 0 && (
                          <span
                            title={`Sudah follow-up layer #${lead.followup_step}`}
                            className="text-[10px] font-semibold leading-none text-sky-600 dark:text-sky-400"
                          >
                            FU #{lead.followup_step}
                          </span>
                        )}
                        <span
                          className={cn(
                            "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-medium leading-none",
                            lead.is_paused
                              ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                              : "bg-muted text-muted-foreground"
                          )}
                        >
                          {lead.is_paused ? "Dijeda" : "AI"}
                        </span>
                      </div>
                    </div>
                    <p
                      className={cn(
                        "mt-0.5 truncate text-xs",
                        waitingReply ? "font-medium text-foreground" : "text-muted-foreground"
                      )}
                    >
                      {lead.last_message_preview || "Belum ada pesan"}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                      <span className="min-w-0 truncate text-primary">
                        {lead.ad_title ? `Iklan FB: ${lead.ad_title}` : lead.phone}
                      </span>
                      <span
                        className={cn(
                          "shrink-0 text-[10.5px] font-semibold leading-tight",
                          LEAD_STATUS_TEXT_STYLES[lead.status]
                        )}
                      >
                        {LEAD_STATUS_LABELS[lead.status]}
                      </span>
                    </div>
                    {(lead.labels ?? []).length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {(lead.labels ?? []).map((lb) => (
                          <span
                            key={lb.id}
                            className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-1.5 py-0.5 text-[10px]"
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ backgroundColor: getLabelColorHex(lb.color) }}
                            />
                            {lb.name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Right: Conversation */}
      <div
        className="relative flex flex-1 flex-col bg-secondary/20"
        onDragOver={(e) => {
          if (!selectedLead) return;
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDragging(false);
          }
        }}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          if (!selectedLead) return;
          const file = e.dataTransfer.files?.[0];
          handleSelectImageFile(file);
        }}
      >
        {isDragging && selectedLead && (
          <div className="pointer-events-none absolute inset-0 z-40 flex flex-col items-center justify-center gap-2 border-2 border-dashed border-primary bg-primary/10 backdrop-blur-[2px]">
            <ImagePlus className="h-10 w-10 text-primary" />
            <p className="text-sm font-semibold text-primary">
              Lepas gambar di sini untuk mengirim ke chat
            </p>
          </div>
        )}
        {!selectedLead ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center text-muted-foreground">
            <MessageSquare className="h-10 w-10 opacity-30" />
            <p className="text-sm font-medium">Pilih percakapan di sebelah kiri</p>
            <p className="text-xs">Anda dapat memantau balasan AI atau mengambil alih chat secara langsung.</p>
          </div>
        ) : (
          <>
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-4 py-3">
              <div className="flex items-center gap-3">
                <LeadAvatar
                  name={selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  avatarUrl={selectedLead.avatar_url}
                />
                <div>
                  {editingName ? (
                    <form onSubmit={handleSaveName} className="flex items-center gap-1.5">
                      <Input
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        placeholder="Nama asli pelanggan..."
                        className="h-7 w-44 text-xs"
                        autoFocus
                      />
                      <Button type="submit" size="icon" className="h-7 w-7">
                        <Check className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7"
                        onClick={() => setEditingName(false)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-semibold">
                        {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                      </h3>
                      <button
                        type="button"
                        title="Edit nama pelanggan"
                        onClick={() => {
                          setNameDraft(selectedLead.custom_name || selectedLead.push_name || "");
                          setEditingName(true);
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      {(selectedLead.followup_step ?? 0) > 0 && (
                        <span
                          title={`Sudah terkirim Follow-Up Layer #${selectedLead.followup_step}`}
                          className="rounded-md bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-sky-600 dark:text-sky-400"
                        >
                          Follow-Up #{selectedLead.followup_step}
                        </span>
                      )}
                    </div>
                  )}
                  <p className="text-xs text-muted-foreground">
                    {selectedLead.phone}
                    {selectedLead.custom_name && selectedLead.push_name
                      ? ` • WA: ${selectedLead.push_name}`
                      : ""}
                    {selectedLead.ad_title ? ` • Iklan: ${selectedLead.ad_title}` : ""}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Dropdown Daftar WA (mirip WA Web) */}
                <div className="relative">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setLabelsDropdownOpen((v) => !v)}
                    className="h-8 gap-1.5 text-xs"
                  >
                    <Tag className="h-3.5 w-3.5 text-primary" />
                    <span>Daftar</span>
                    {(selectedLead.labels ?? []).length > 0 && (
                      <Badge variant="secondary" className="h-4 px-1 text-[10px]">
                        {(selectedLead.labels ?? []).length}
                      </Badge>
                    )}
                  </Button>

                  {labelsDropdownOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setLabelsDropdownOpen(false)}
                      />
                      <div className="absolute right-0 top-9 z-30 w-60 rounded-lg border border-border bg-card p-1.5 text-card-foreground shadow-xl">
                        <div className="max-h-56 space-y-0.5 overflow-y-auto">
                          {waLabels.length === 0 ? (
                            <p className="px-2 py-3 text-center text-xs text-muted-foreground">
                              Belum ada daftar.
                            </p>
                          ) : (
                            waLabels.map((lb) => {
                              const checked = (selectedLead.labels ?? []).some(
                                (item) => item.id === lb.id
                              );
                              return (
                                <button
                                  key={lb.id}
                                  type="button"
                                  onClick={() => void handleToggleChatLabel(lb)}
                                  className="flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent"
                                >
                                  <span className="flex items-center gap-2 truncate">
                                    <span
                                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                                      style={{ backgroundColor: getLabelColorHex(lb.color) }}
                                    />
                                    <span className="truncate">{lb.name}</span>
                                  </span>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    readOnly
                                    className="h-3.5 w-3.5 accent-primary"
                                  />
                                </button>
                              );
                            })
                          )}
                        </div>
                        <div className="mt-1.5 border-t border-border pt-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setLabelsDropdownOpen(false);
                              setLabelsModalOpen(true);
                            }}
                            className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-primary hover:bg-accent"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            Daftar baru / Kelola daftar
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>

                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setStatusDropdownOpen((v) => !v)}
                    className={cn(
                      "inline-flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      LEAD_STATUS_BADGE_STYLES[selectedLead.status]
                    )}
                  >
                    <span
                      className={cn(
                        "h-2 w-2 shrink-0 rounded-full",
                        LEAD_STATUS_DOT_COLORS[selectedLead.status]
                      )}
                    />
                    <span>{LEAD_STATUS_LABELS[selectedLead.status]}</span>
                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                  </button>

                  {statusDropdownOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setStatusDropdownOpen(false)}
                      />
                      <div className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-border bg-card p-1.5 shadow-lg">
                        <div className="space-y-0.5">
                          {FUNNEL_STATUSES.map((s) => {
                            const active = selectedLead.status === s;
                            return (
                              <button
                                key={s}
                                type="button"
                                onClick={() => {
                                  setStatusDropdownOpen(false);
                                  if (!active) void handleStatusChange(s);
                                }}
                                className={cn(
                                  "flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-accent",
                                  active ? "bg-accent font-semibold" : "font-medium"
                                )}
                              >
                                <span className="flex items-center gap-2">
                                  <span
                                    className={cn(
                                      "h-2.5 w-2.5 shrink-0 rounded-full",
                                      LEAD_STATUS_DOT_COLORS[s]
                                    )}
                                  />
                                  <span>{LEAD_STATUS_LABELS[s]}</span>
                                </span>
                                {active && <Check className="h-3.5 w-3.5 text-primary" />}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
                <Button
                  variant={selectedLead.is_paused ? "default" : "outline"}
                  size="sm"
                  onClick={handleTogglePause}
                >
                  {selectedLead.is_paused ? (
                    <>
                      <Play className="h-3.5 w-3.5" /> Lanjutkan AI
                    </>
                  ) : (
                    <>
                      <Pause className="h-3.5 w-3.5" /> Jeda AI (Ambil Alih)
                    </>
                  )}
                </Button>

                <div className="relative">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Opsi lainnya"
                    onClick={() => setMenuOpen((v) => !v)}
                    className="h-8 w-8 text-muted-foreground hover:text-foreground"
                  >
                    <MoreVertical className="h-4 w-4" />
                  </Button>

                  {menuOpen && (
                    <>
                      <div
                        className="fixed inset-0 z-20"
                        onClick={() => setMenuOpen(false)}
                      />
                      <div className="absolute right-0 top-9 z-30 w-44 rounded-lg border border-border bg-card p-1 text-card-foreground shadow-lg">
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setNameDraft(
                              selectedLead.custom_name || selectedLead.push_name || ""
                            );
                            setEditingName(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <Pencil className="h-3.5 w-3.5 text-muted-foreground" />
                          Edit Nama
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            void handleSaveContact();
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium hover:bg-accent"
                        >
                          <UserPlus className="h-3.5 w-3.5 text-muted-foreground" />
                          {selectedLead.contact_saved_at
                            ? "Perbarui Kontak WA"
                            : "Simpan ke Kontak WA"}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMenuOpen(false);
                            setConfirmDelete(true);
                          }}
                          className="flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs font-medium text-destructive hover:bg-destructive/10"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Hapus Chat
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </header>

            {confirmDelete && (
              <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                <div className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl">
                  <div className="flex items-start gap-3">
                    <div className="rounded-full bg-destructive/10 p-2 text-destructive">
                      <Trash2 className="h-5 w-5" />
                    </div>
                    <div className="space-y-1">
                      <h4 className="text-sm font-semibold">Hapus Chat Permanen?</h4>
                      <p className="text-xs text-muted-foreground">
                        Seluruh riwayat percakapan dan data prospek{" "}
                        <span className="font-semibold text-foreground">
                          {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                        </span>{" "}
                        akan dihapus permanen dan tidak bisa dikembalikan.
                      </p>
                    </div>
                  </div>
                  <div className="mt-5 flex justify-end gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setConfirmDelete(false)}
                    >
                      Batal
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      onClick={() => void handleDeleteChat()}
                    >
                      Ya, Hapus Permanen
                    </Button>
                  </div>
                </div>
              </div>
            )}

            <div
              ref={messagesContainerRef}
              onScroll={(e) => {
                if (selectedLeadId && restoredForLeadRef.current === selectedLeadId) {
                  scrollPositionsRef.current.set(selectedLeadId, e.currentTarget.scrollTop);
                }
              }}
              className="flex-1 space-y-3 overflow-y-auto p-4"
            >
              {messages.map((m) => {
                if (m.message_type === "call") {
                  const isMissed = m.content.toLowerCase().includes("tak terjawab");
                  const isAnswered = m.content.toLowerCase().includes("terjawab di");
                  const isVideo = m.content.toLowerCase().includes("video");

                  const CallIcon = isVideo
                    ? isMissed
                      ? VideoOff
                      : Video
                    : isMissed
                      ? PhoneMissed
                      : isAnswered
                        ? PhoneCall
                        : PhoneIncoming;

                  const iconColor = isMissed
                    ? "text-rose-500"
                    : isAnswered
                      ? "text-emerald-500"
                      : "text-amber-500";

                  return (
                    <div key={m.id} className="flex justify-center">
                      <div className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3.5 py-1.5 text-xs text-muted-foreground shadow-2xs">
                        <CallIcon className={cn("h-3.5 w-3.5", iconColor)} />
                        <span>{m.content}</span>
                        <span className="text-[10px] opacity-70">{formatTime(m.created_at)}</span>
                      </div>
                    </div>
                  );
                }

                const isCustomer = m.sender_type === "customer";
                const msgType = m.message_type ?? "text";
                return (
                  <div
                    key={m.id}
                    className={cn("flex", isCustomer ? "justify-start" : "justify-end")}
                  >
                    <div
                      className={cn(
                        "max-w-[75%] rounded-2xl px-3.5 py-2 text-sm shadow-2xs",
                        isCustomer
                          ? "rounded-tl-xs border border-border bg-card text-foreground"
                          : m.sender_type === "bot"
                            ? "rounded-tr-xs bg-primary text-primary-foreground"
                            : "rounded-tr-xs bg-zinc-800 text-white"
                      )}
                    >
                      <div className="mb-1 flex items-center justify-between gap-3 text-[10px] opacity-80">
                        <span className="flex items-center gap-1">
                          {m.sender_type === "bot" && <Bot className="h-3 w-3" />}
                          {m.sender_type === "admin" && <User className="h-3 w-3" />}
                          {SENDER_LABELS[m.sender_type]}
                        </span>
                        <span>{formatTime(m.created_at)}</span>
                      </div>

                      {(msgType === "image" ||
                        (msgType === "sticker" && !m.media_url?.endsWith(".was"))) &&
                        m.media_url && (
                        <button
                          type="button"
                          onClick={() => setPreviewImageUrl(m.media_url ?? null)}
                          className="mb-1.5 block overflow-hidden rounded-lg"
                        >
                          <img
                            src={m.media_url}
                            alt={m.content}
                            decoding="async"
                            className={cn(
                              "transform-gpu rounded-lg object-contain will-change-transform",
                              msgType === "sticker" ? "max-h-32 max-w-[160px]" : "max-h-52"
                            )}
                          />
                        </button>
                      )}

                      {msgType === "video" &&
                        m.media_url &&
                        (m.content === "🎞️ GIF" ? (
                          <video
                            autoPlay
                            loop
                            muted
                            playsInline
                            src={m.media_url}
                            className="mb-1.5 max-h-56 transform-gpu rounded-lg will-change-transform"
                          />
                        ) : (
                          <video
                            controls
                            src={m.media_url}
                            className="mb-1.5 max-h-64 rounded-lg"
                          />
                        ))}

                      {msgType === "audio" && m.media_url && (
                        <audio controls src={m.media_url} className="mb-1.5 max-w-full" />
                      )}

                      {msgType === "document" && m.media_url && (
                        <a
                          href={m.media_url}
                          download={m.media_name ?? true}
                          target="_blank"
                          rel="noreferrer"
                          className="mb-1.5 flex items-center gap-2 rounded-lg border border-border/50 bg-background/20 px-2.5 py-2 text-xs hover:bg-background/30"
                        >
                          <FileText className="h-4 w-4 shrink-0" />
                          <span className="truncate">{m.media_name || "Unduh Dokumen"}</span>
                          <Download className="ml-auto h-3.5 w-3.5 shrink-0" />
                        </a>
                      )}

                      {(!(msgType === "image" && m.content === "📷 Foto" && m.media_url) &&
                        !(msgType === "video" && m.content === "🎞️ GIF" && m.media_url) &&
                        !(
                          msgType === "sticker" &&
                          m.content === "🎭 Stiker" &&
                          m.media_url &&
                          !m.media_url.endsWith(".was")
                        )) && (
                        <p className="whitespace-pre-wrap break-words leading-relaxed">{m.content}</p>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={bottomRef} />
            </div>

            {selectedLead.is_paused ? (
              <div className="flex items-center justify-between border-t border-amber-500/30 bg-amber-500/10 px-4 py-2 text-xs text-amber-700 dark:text-amber-300">
                <span className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Mode Ambil Alih Admin aktif — AI sedang dijeda untuk nomor ini.
                </span>
                <button
                  type="button"
                  onClick={handleTogglePause}
                  className="font-semibold underline hover:no-underline"
                >
                  Aktifkan AI
                </button>
              </div>
            ) : null}

            {pendingImagePreview && (
              <form
                onSubmit={handleSendImage}
                className="flex flex-wrap items-center gap-3 border-t border-border bg-card/95 p-3"
              >
                <img
                  src={pendingImagePreview}
                  alt="Pratinjau kirim"
                  className="h-16 w-16 shrink-0 rounded-lg border border-border object-cover"
                />
                <Input
                  value={imageCaption}
                  onChange={(e) => setImageCaption(e.target.value)}
                  placeholder="Tambah keterangan gambar (opsional)..."
                  disabled={sending}
                  className="min-w-[180px] flex-1"
                  autoFocus
                />
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={clearPendingImage}
                    disabled={sending}
                  >
                    Batal
                  </Button>
                  <Button type="submit" size="sm" disabled={sending}>
                    <Send className="h-3.5 w-3.5" />
                    {sending ? "Mengirim..." : "Kirim Gambar"}
                  </Button>
                </div>
              </form>
            )}

            <form
              onSubmit={handleSendReply}
              className="flex items-center gap-2 border-t border-border bg-card p-3"
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  handleSelectImageFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon"
                title="Kirim gambar (atau seret & lepas ke chat)"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlus className="h-4 w-4" />
              </Button>
              <Input
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                onPaste={(e) => {
                  const items = e.clipboardData?.items;
                  if (!items) return;
                  for (const item of items) {
                    if (item.type.startsWith("image/")) {
                      const file = item.getAsFile();
                      if (file) {
                        e.preventDefault();
                        handleSelectImageFile(file);
                        break;
                      }
                    }
                  }
                }}
                placeholder="Ketik balasan manual admin atau seret/tempel gambar..."
                disabled={sending}
              />
              <Button type="submit" disabled={sending || !replyText.trim()}>
                <Send className="h-4 w-4" />
                Kirim
              </Button>
            </form>
          </>
        )}
      </div>
      <LabelsModal
        open={labelsModalOpen}
        onClose={() => setLabelsModalOpen(false)}
        labels={waLabels}
      />

      {previewImageUrl && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          onClick={() => setPreviewImageUrl(null)}
        >
          <button
            type="button"
            onClick={() => setPreviewImageUrl(null)}
            className="absolute right-4 top-4 rounded-full bg-black/60 p-2 text-white hover:bg-black"
          >
            <X className="h-5 w-5" />
          </button>
          <img
            src={previewImageUrl}
            alt="Pratinjau gambar"
            className="max-h-[90vh] max-w-[90vw] rounded-lg object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
}
