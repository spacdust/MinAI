import { useCallback, useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Search, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { api } from "@/services/api";
import { getLabelColorHex, LEAD_STATUS_LABELS } from "@/utils/labels";
import type { Lead, LeadStatus, Order } from "@/types";

interface LeadsOrdersPageProps {
  onOrderUpdated: (order: Order) => void;
}

export function LeadsOrdersPage(_props: LeadsOrdersPageProps) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<"today" | "7d" | "all">("all");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [page, setPage] = useState(1);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [savingLeadId, setSavingLeadId] = useState<number | null>(null);

  const fetchData = useCallback(async () => {
    const res = await api.getLeads({
      search: search || undefined,
      status: statusFilter !== "ALL" ? statusFilter : undefined,
      dateRange,
      page,
      limit: 15,
    });
    setLeads(res.leads);
    setTotal(res.total);
    setTotalPages(Math.max(1, res.totalPages));
  }, [search, statusFilter, dateRange, page]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useEffect(() => {
    const socket = getSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchData();
      }, 200);
    };

    socket.on("lead:updated", scheduleRefresh);
    socket.on("lead:deleted", scheduleRefresh);
    socket.on("labels:updated", scheduleRefresh);
    socket.on("history:synced", scheduleRefresh);
    socket.on("data:cleared", scheduleRefresh);
    socket.on("connect", scheduleRefresh);

    return () => {
      if (timer) clearTimeout(timer);
      socket.off("lead:updated", scheduleRefresh);
      socket.off("lead:deleted", scheduleRefresh);
      socket.off("labels:updated", scheduleRefresh);
      socket.off("history:synced", scheduleRefresh);
      socket.off("data:cleared", scheduleRefresh);
      socket.off("connect", scheduleRefresh);
    };
  }, [fetchData]);

  const exportUrl = (() => {
    const qs = new URLSearchParams();
    if (search) qs.set("search", search);
    if (statusFilter !== "ALL") qs.set("status", statusFilter);
    qs.set("dateRange", dateRange);
    return `/api/leads/export?${qs.toString()}`;
  })();

  const vcfExportUrl = (() => {
    const qs = new URLSearchParams();
    if (search) qs.set("search", search);
    if (statusFilter !== "ALL") qs.set("status", statusFilter);
    qs.set("dateRange", dateRange);
    return `/api/leads/export-vcf?${qs.toString()}`;
  })();

  const handleSaveContact = async (leadId: number) => {
    setSavingLeadId(leadId);
    try {
      const res = await api.saveLeadContact(leadId);
      setLeads((prev) => prev.map((l) => (l.id === leadId ? res.lead : l)));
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
    } finally {
      setSavingLeadId(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm font-medium text-muted-foreground">
          Total {total} kontak tersimpan
        </div>

        <div className="flex items-center gap-2">
          <a href={vcfExportUrl} download>
            <Button variant="outline" size="sm">
              <UserPlus className="h-4 w-4" />
              Unduh Kontak (.vcf)
            </Button>
          </a>
          <a href={exportUrl} download>
            <Button variant="outline" size="sm">
              <Download className="h-4 w-4" />
              Unduh CSV
            </Button>
          </a>
        </div>
      </div>

      {/* Filter Bar */}
      <Card>
        <CardContent className="flex flex-wrap items-center gap-3 py-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari nama atau no. WhatsApp..."
              className="pl-8"
            />
          </div>

          <SegmentedControl
            value={dateRange}
            onChange={(val) => {
              setDateRange(val);
              setPage(1);
            }}
            options={[
              { value: "today", label: "Hari Ini" },
              { value: "7d", label: "7 Hari" },
              { value: "all", label: "Semua" },
            ]}
          />

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="h-9 rounded-md border border-input bg-background px-3 text-xs font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="ALL">Semua Status</option>
            {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => (
              <option key={s} value={s}>
                {LEAD_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>List Kontak ({total})</CardTitle>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-xs text-muted-foreground">
              <tr>
                <th className="py-2 pr-4">Pelanggan</th>
                <th className="py-2 pr-4">No. WA</th>
                <th className="py-2 pr-4">Daftar / Label WA</th>
                <th className="py-2 pr-4">Tahap</th>
                <th className="py-2 pr-4">Mode</th>
                <th className="py-2 text-right">Kontak WA</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {leads.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-8 text-center text-muted-foreground">
                    Tidak ada data kontak sesuai filter.
                  </td>
                </tr>
              ) : (
                leads.map((l) => (
                  <tr key={l.id}>
                    <td className="py-2.5 pr-4 font-medium">
                      {l.custom_name || l.push_name || "-"}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs">{l.phone}</td>
                    <td className="py-2.5 pr-4">
                      {(l.labels ?? []).length === 0 ? (
                        <span className="text-xs text-muted-foreground">-</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {(l.labels ?? []).map((lb) => (
                            <span
                              key={lb.id}
                              className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary/70 px-2 py-0.5 text-[10px]"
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
                    </td>
                    <td className="py-2.5 pr-4">
                      <Badge variant="outline">{LEAD_STATUS_LABELS[l.status]}</Badge>
                    </td>
                    <td className="py-2.5 pr-4">
                      <Badge variant={l.is_paused ? "destructive" : "secondary"}>
                        {l.is_paused ? "Dijeda" : "AI Aktif"}
                      </Badge>
                    </td>
                    <td className="py-2.5 text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant={l.contact_saved_at ? "secondary" : "outline"}
                        disabled={savingLeadId === l.id}
                        onClick={() => void handleSaveContact(l.id)}
                        className="h-7 px-2.5 text-xs"
                      >
                        {l.contact_saved_at ? (
                          <>
                            <Check className="h-3.5 w-3.5 text-emerald-600" />
                            Tersimpan
                          </>
                        ) : (
                          <>
                            <UserPlus className="h-3.5 w-3.5" />
                            {savingLeadId === l.id ? "Menyimpan..." : "Simpan WA"}
                          </>
                        )}
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      {/* Pagination */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Halaman {page} dari {totalPages} &bull; Total {total} data
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-4 w-4" /> Sebelumnya
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Berikutnya <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  );
}
