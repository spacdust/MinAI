import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bot,
  Cpu,
  Download,
  RefreshCw,
  ScrollText,
  Search,
  Smartphone,
  Trash2,
  UserCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh } from "@/lib/mobileBackNav";
import { api, getActiveAccountId } from "@/services/api";
import { getSocket } from "@/lib/socket";
import type { ActivityActor, ActivityCategory, ActivityLogEntry } from "@/types";

const ACTOR_META: Record<
  ActivityActor,
  { label: string; className: string; icon: typeof UserCheck }
> = {
  admin: {
    label: "Admin App",
    className: "bg-sky-500/15 text-sky-700 border-sky-500/30 dark:text-sky-300",
    icon: UserCheck,
  },
  device: {
    label: "HP Utama",
    className: "bg-violet-500/15 text-violet-700 border-violet-500/30 dark:text-violet-300",
    icon: Smartphone,
  },
  bot: {
    label: "Bot AI",
    className: "bg-emerald-500/15 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
    icon: Bot,
  },
  system: {
    label: "Sistem",
    className: "bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-300",
    icon: Cpu,
  },
};

const CATEGORY_LABELS: Record<ActivityCategory, string> = {
  chat: "Chat & CS",
  order: "Order",
  label: "Label WA",
  followup: "Follow-Up",
  crm: "CRM",
  knowledge: "Knowledge",
  settings: "Pengaturan",
  wa: "WhatsApp",
  data: "Data & Backup",
};

function formatLogTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("id-ID", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function LogsPage() {
  const { toast } = useToast();
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [availableDates, setAvailableDates] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const [dateFilter, setDateFilter] = useState<string>("today");
  const [actorFilter, setActorFilter] = useState<ActivityActor | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<ActivityCategory | "all">("all");
  const [search, setSearch] = useState("");
  const seenIdsRef = useRef<Set<string>>(new Set());

  const fetchLogs = useCallback(async () => {
    try {
      const res = await api.getActivityLogs({
        date: dateFilter,
        actor: actorFilter,
        category: categoryFilter,
        search: search.trim() || undefined,
        limit: 500,
      });
      seenIdsRef.current = new Set(res.logs.map((l) => l.id));
      setLogs(res.logs);
      setTotal(res.total);
      setAvailableDates(res.availableDates);
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memuat log aktivitas",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoading(false);
    }
  }, [dateFilter, actorFilter, categoryFilter, search, toast]);

  useEffect(() => {
    void fetchLogs();
  }, [fetchLogs]);

  useAppRefresh("logs", () => {
    void fetchLogs();
  });

  useEffect(() => {
    const socket = getSocket();
    const onNewLog = (payload: { accountId?: number; entry?: ActivityLogEntry }) => {
      if ((payload.accountId ?? 1) !== getActiveAccountId()) return;
      if (!payload.entry) return;
      const entry = payload.entry;
      if (actorFilter !== "all" && entry.actor !== actorFilter) return;
      if (categoryFilter !== "all" && entry.category !== categoryFilter) return;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const hay = `${entry.action} ${entry.summary} ${entry.target ?? ""} ${entry.detail ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return;
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
        const now = new Date();
        const todayLocal = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
        if (dateFilter !== todayLocal) return;
      }
      if (seenIdsRef.current.has(entry.id)) return;
      seenIdsRef.current.add(entry.id);
      setLogs((prev) => [entry, ...prev].slice(0, 500));
      setTotal((prev) => prev + 1);
    };
    const onCleared = (payload?: { accountId?: number }) => {
      if ((payload?.accountId ?? getActiveAccountId()) !== getActiveAccountId()) return;
      void fetchLogs();
    };

    socket.on("activity:log", onNewLog);
    socket.on("activity:cleared", onCleared);
    return () => {
      socket.off("activity:log", onNewLog);
      socket.off("activity:cleared", onCleared);
    };
  }, [actorFilter, categoryFilter, dateFilter, search, fetchLogs]);

  const handleExport = (format: "csv" | "json") => {
    const url = api.getActivityLogsExportUrl(
      {
        date: dateFilter,
        actor: actorFilter,
        category: categoryFilter,
        search: search.trim() || undefined,
      },
      format
    );
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleClearConfirmed = async () => {
    setClearing(true);
    try {
      const res = await api.clearActivityLogs();
      setConfirmClearOpen(false);
      toast({
        type: "success",
        title: "Log aktivitas dibersihkan",
        description: `${res.removedFiles} file log harian telah dihapus.`,
      });
      await fetchLogs();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal membersihkan log",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setClearing(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <ScrollText className="h-5 w-5 shrink-0 text-primary" />
            <h2 className="text-base font-bold tracking-tight sm:text-lg">Log Aktivitas Nomor WA</h2>
            <Badge variant="outline" className="border-emerald-500/30 bg-emerald-500/10 text-[10px] text-emerald-700 dark:text-emerald-300 sm:text-[11px]">
              Live &bull; File JSONL
            </Badge>
          </div>
          <p className="mt-0.5 text-[11px] text-muted-foreground sm:text-xs">
            Mencatat semua aktivitas Admin, Bot AI, dan Sistem khusus untuk akun WhatsApp aktif ini (retensi otomatis 30 hari, tanpa membebani database utama).
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
          <Button variant="outline" size="sm" onClick={() => void fetchLogs()} className="justify-center">
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            Muat Ulang
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleExport("csv")} className="justify-center">
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Ekspor CSV
          </Button>
          <Button variant="outline" size="sm" onClick={() => handleExport("json")} className="justify-center">
            <Download className="mr-1.5 h-3.5 w-3.5" />
            Ekspor JSON
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={clearing || logs.length === 0}
            onClick={() => setConfirmClearOpen(true)}
            className="justify-center text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400"
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" />
            Bersihkan
          </Button>
        </div>
      </div>

      <Card className="rounded-2xl sm:rounded-xl">
        <CardHeader className="space-y-3 p-3.5 pb-3 sm:p-6 sm:pb-3">
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <SegmentedControl
              value={actorFilter}
              onChange={(v) => setActorFilter(v)}
              options={[
                { value: "all", label: "Semua" },
                { value: "admin", label: "Admin" },
                { value: "device", label: "HP" },
                { value: "bot", label: "Bot AI" },
                { value: "system", label: "Sistem" },
              ]}
            />
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <CustomSelect
                value={dateFilter}
                onChange={setDateFilter}
                className="w-full sm:w-auto"
                options={[
                  { value: "today", label: "Hari Ini" },
                  { value: "7d", label: "7 Hari Terakhir" },
                  { value: "30d", label: "30 Hari Terakhir" },
                  { value: "all", label: "Semua Log Tersimpan" },
                  ...availableDates.map((d) => ({ value: d, label: `Tanggal ${d}` })),
                ]}
              />
              <CustomSelect
                value={categoryFilter}
                onChange={(v) => setCategoryFilter(v as ActivityCategory | "all")}
                className="w-full sm:w-auto"
                options={[
                  { value: "all", label: "Semua Kategori" },
                  ...(Object.keys(CATEGORY_LABELS) as ActivityCategory[]).map((cat) => ({
                    value: cat,
                    label: CATEGORY_LABELS[cat],
                  })),
                ]}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="relative w-full sm:max-w-md">
              <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari aktivitas, nomor HP, label, atau detail..."
                className="pl-8"
              />
            </div>
            <CardTitle className="text-[11px] font-medium text-muted-foreground tabular-nums sm:text-xs">
              Menampilkan {logs.length} dari {total} aktivitas
            </CardTitle>
          </div>
        </CardHeader>

        <CardContent className="p-0">
          {loading ? (
            <p className="py-12 text-center text-xs text-muted-foreground">Memuat log aktivitas...</p>
          ) : logs.length === 0 ? (
            <p className="py-12 text-center text-xs text-muted-foreground">
              Belum ada aktivitas tercatat pada filter ini.
            </p>
          ) : (
            <div className="divide-y divide-border/60">
              {logs.map((item) => {
                const actorMeta = ACTOR_META[item.actor] ?? ACTOR_META.system;
                const ActorIcon = actorMeta.icon;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col gap-1 px-4 py-3 text-xs transition-colors hover:bg-muted/25 sm:flex-row sm:items-start sm:justify-between sm:gap-4"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className={`gap-1 text-[10px] ${actorMeta.className}`}>
                          <ActorIcon className="h-3 w-3" />
                          {actorMeta.label}
                        </Badge>
                        <Badge variant="secondary" className="text-[10px]">
                          {CATEGORY_LABELS[item.category] ?? item.category}
                        </Badge>
                        {item.target && (
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {item.target}
                          </span>
                        )}
                        <span className="font-mono text-[10px] text-muted-foreground/80">
                          {item.action}
                        </span>
                      </div>
                      <p className="font-medium text-foreground">{item.summary}</p>
                      {item.detail && (
                        <p className="break-words text-[11px] text-muted-foreground">
                          {item.detail}
                        </p>
                      )}
                    </div>
                    <div className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                      {formatLogTime(item.ts)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={confirmClearOpen}
        title="Bersihkan Log Aktivitas?"
        description="Semua file log aktivitas untuk nomor WhatsApp aktif ini akan dihapus permanen. Data pelanggan, chat, dan pesanan tetap aman."
        confirmLabel="Ya, Bersihkan Log"
        variant="danger"
        loading={clearing}
        onConfirm={() => void handleClearConfirmed()}
        onCancel={() => setConfirmClearOpen(false)}
      />
    </div>
  );
}
