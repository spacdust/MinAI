import { useCallback, useEffect, useState } from "react";
import { Check, ChevronLeft, ChevronRight, Download, Search, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { api } from "@/services/api";
import { LEAD_STATUS_LABELS, ORDER_STATUS_LABELS } from "@/utils/labels";
import type { Lead, LeadStatus, Order, OrderStatus } from "@/types";

interface LeadsOrdersPageProps {
  onOrderUpdated: (order: Order) => void;
}

export function LeadsOrdersPage({ onOrderUpdated }: LeadsOrdersPageProps) {
  const { toast } = useToast();
  const [tab, setTab] = useState<"leads" | "orders">("leads");
  const [savingLeadId, setSavingLeadId] = useState<number | null>(null);
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<"today" | "7d" | "all">("all");
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [page, setPage] = useState(1);

  const [leads, setLeads] = useState<Lead[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);

  const fetchData = useCallback(async () => {
    if (tab === "leads") {
      const res = await api.getLeads({
        search: search || undefined,
        status: statusFilter !== "ALL" ? statusFilter : undefined,
        dateRange,
        page,
        limit: 25,
      });
      setLeads(res.leads);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    } else {
      const res = await api.getOrders({
        search: search || undefined,
        status: statusFilter !== "ALL" ? statusFilter : undefined,
        dateRange,
        page,
        limit: 25,
      });
      setOrders(res.orders);
      setTotal(res.total);
      setTotalPages(res.totalPages);
    }
  }, [tab, search, statusFilter, dateRange, page]);

  useEffect(() => {
    const timer = setTimeout(() => {
      void fetchData();
    }, 200);
    return () => clearTimeout(timer);
  }, [fetchData]);

  const handleTabChange = (nextTab: "leads" | "orders") => {
    setTab(nextTab);
    setStatusFilter("ALL");
    setPage(1);
  };

  const handleStatusChange = async (orderId: number, status: OrderStatus) => {
    const res = await api.updateOrderStatus(orderId, status);
    onOrderUpdated(res.order);
    setOrders((prev) => prev.map((o) => (o.id === orderId ? res.order : o)));
  };

  const exportUrl = (() => {
    const qs = new URLSearchParams();
    if (search) qs.set("search", search);
    if (statusFilter !== "ALL") qs.set("status", statusFilter);
    qs.set("dateRange", dateRange);
    return tab === "leads"
      ? `/api/leads/export?${qs.toString()}`
      : `/api/orders/export?${qs.toString()}`;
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
        <SegmentedControl
          value={tab}
          onChange={handleTabChange}
          options={[
            { value: "leads", label: "Prospek Iklan FB" },
            { value: "orders", label: "Pesanan Masuk" },
          ]}
        />

        <div className="flex items-center gap-2">
          {tab === "leads" && (
            <a href={vcfExportUrl} download>
              <Button variant="outline" size="sm">
                <UserPlus className="h-4 w-4" />
                Unduh Kontak (.vcf)
              </Button>
            </a>
          )}
          <a href={exportUrl} download>
            <Button variant="outline" size="sm">
              <Download className="h-4 w-4" />
              Unduh CSV ({tab === "leads" ? "Prospek" : "Pesanan"})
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
              placeholder={
                tab === "leads"
                  ? "Cari nama, no. HP, kampanye FB..."
                  : "Cari penerima, no. HP, produk, alamat..."
              }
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
            {tab === "leads"
              ? (Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {LEAD_STATUS_LABELS[s]}
                  </option>
                ))
              : (Object.keys(ORDER_STATUS_LABELS) as OrderStatus[]).map((s) => (
                  <option key={s} value={s}>
                    {ORDER_STATUS_LABELS[s]}
                  </option>
                ))}
          </select>
        </CardContent>
      </Card>

      {tab === "leads" ? (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Daftar Prospek ({total})</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4">Pelanggan</th>
                  <th className="py-2 pr-4">No. WA</th>
                  <th className="py-2 pr-4">Sumber Iklan FB</th>
                  <th className="py-2 pr-4">Tahap</th>
                  <th className="py-2 pr-4">Mode</th>
                  <th className="py-2 text-right">Kontak WA</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {leads.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted-foreground">
                      Tidak ada data prospek sesuai filter.
                    </td>
                  </tr>
                ) : (
                  leads.map((l) => (
                    <tr key={l.id}>
                      <td className="py-2.5 pr-4 font-medium">
                        {l.custom_name || l.push_name || "-"}
                      </td>
                      <td className="py-2.5 pr-4 font-mono text-xs">{l.phone}</td>
                      <td className="py-2.5 pr-4 text-xs">{l.ad_title || l.ad_source || "Organik"}</td>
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
      ) : (
        <Card>
          <CardHeader className="flex flex-row items-center justify-between">
            <CardTitle>Daftar Pesanan ({total})</CardTitle>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4">Penerima</th>
                  <th className="py-2 pr-4">Pesanan</th>
                  <th className="py-2 pr-4">Alamat</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {orders.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-muted-foreground">
                      Tidak ada pesanan sesuai filter.
                    </td>
                  </tr>
                ) : (
                  orders.map((o) => (
                    <tr key={o.id}>
                      <td className="py-2.5 pr-4">
                        <div className="font-medium">{o.customer_name}</div>
                        <div className="font-mono text-xs text-muted-foreground">{o.phone}</div>
                      </td>
                      <td className="py-2.5 pr-4">{o.items_summary}</td>
                      <td className="py-2.5 pr-4 text-xs">{o.address}</td>
                      <td className="py-2.5 pr-4">
                        <Badge
                          variant={
                            o.status === "CONFIRMED"
                              ? "default"
                              : o.status === "CANCELLED"
                                ? "destructive"
                                : "secondary"
                          }
                        >
                          {ORDER_STATUS_LABELS[o.status]}
                        </Badge>
                      </td>
                      <td className="py-2.5">
                        <div className="flex gap-1.5">
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleStatusChange(o.id, "CONFIRMED")}
                          >
                            Konfirmasi
                          </Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => void handleStatusChange(o.id, "CANCELLED")}
                          >
                            Batalkan
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </CardContent>
        </Card>
      )}

      {/* Pagination */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>
          Halaman {page} dari {totalPages} &bull; Total {total} data
        </span>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={page <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-4 w-4" /> Sebelumnya
          </Button>
          <Button
            size="sm"
            variant="outline"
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
