import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Filter,
  Loader2,
  MapPin,
  Package,
  RefreshCw,
  Save,
  Search,
  UserPlus,
  X,
} from "lucide-react";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CustomSelect } from "@/components/ui/custom-select";
import { DateRangeInlineInputs, defaultCustomDateRange } from "@/components/ui/date-range-control";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import { getLabelColorHex, LEAD_STATUS_LABELS, ORDER_STATUS_LABELS } from "@/utils/labels";
import type { Lead, LeadStatus, Order, WaLabel } from "@/types";

interface LeadsOrdersPageProps {
  onOrderUpdated: (order: Order) => void;
}

export function LeadsOrdersPage(_props: LeadsOrdersPageProps) {
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [dateRange, setDateRange] = useState<"today" | "7d" | "30d" | "all" | "custom">("all");
  const [customStartDate, setCustomStartDate] = useState(() => defaultCustomDateRange().startDate);
  const [customEndDate, setCustomEndDate] = useState(() => defaultCustomDateRange().endDate);
  const [statusFilter, setStatusFilter] = useState("ALL");
  const [labelFilter, setLabelFilter] = useState("ALL");
  const [contactSavedFilter, setContactSavedFilter] = useState<"all" | "saved" | "unsaved">("all");
  const [sortBy, setSortBy] = useState<"newest" | "oldest" | "name_asc" | "most_orders">("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(() => {
    const saved = Number(localStorage.getItem("minai_contacts_page_size") ?? "15");
    return [15, 25, 50, 100, 5000].includes(saved) ? saved : 15;
  });

  const [leads, setLeads] = useState<Lead[]>([]);
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [savingLeadId, setSavingLeadId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [confirmBulkSaveOpen, setConfirmBulkSaveOpen] = useState(false);
  const [confirmSingleSaveLead, setConfirmSingleSaveLead] = useState<Lead | null>(null);
  const [syncingLabels, setSyncingLabels] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);

  // Customer Detail Modal state
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const selectedLeadIdRef = useRef<number | null>(null);
  selectedLeadIdRef.current = selectedLead?.id ?? null;

  useEffect(() => {
    if (!selectedLead) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelectedLead(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedLead]);
  const [detailOrders, setDetailOrders] = useState<Order[]>([]);
  const [detailMsgCount, setDetailMsgCount] = useState(0);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [formName, setFormName] = useState("");
  const [formPhone, setFormPhone] = useState("");
  const [formCity, setFormCity] = useState("");
  const [formEmail, setFormEmail] = useState("");
  const [formAddress, setFormAddress] = useState("");
  const [formNotes, setFormNotes] = useState("");
  const [formShareloc, setFormShareloc] = useState("");

  const fetchData = useCallback(async () => {
    const res = await api.getLeads({
      search: search || undefined,
      status: statusFilter !== "ALL" ? statusFilter : undefined,
      labelId: labelFilter !== "ALL" ? labelFilter : undefined,
      contactSaved: contactSavedFilter,
      sortBy,
      dateRange,
      startDate: dateRange === "custom" ? customStartDate : undefined,
      endDate: dateRange === "custom" ? customEndDate : undefined,
      page,
      limit: pageSize,
    });
    setLeads(res.leads);
    setTotal(res.total);
    setTotalPages(Math.max(1, res.totalPages));
  }, [
    search,
    statusFilter,
    labelFilter,
    contactSavedFilter,
    sortBy,
    dateRange,
    customStartDate,
    customEndDate,
    page,
    pageSize,
  ]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  useEffect(() => {
    void api.getLabels().then((r) => setWaLabels(r.labels)).catch(() => {});
  }, []);

  useEffect(() => {
    const socket = getSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchData();
        const openId = selectedLeadIdRef.current;
        if (openId) {
          void api
            .getLeadProfile(openId)
            .then((res) => {
              setSelectedLead(res.lead);
              setDetailOrders(res.orders);
              setDetailMsgCount(res.messageCount);
            })
            .catch(() => {});
        }
      }, 200);
    };
    const onLabelsUpdated = ({ labels }: { labels: WaLabel[] }) => {
      setWaLabels(labels);
      scheduleRefresh();
    };
    const onDataCleared = () => {
      setSelectedLead(null);
      setSelectedIds([]);
      scheduleRefresh();
    };

    socket.on("lead:updated", scheduleRefresh);
    socket.on("lead:deleted", scheduleRefresh);
    socket.on("order:created", scheduleRefresh);
    socket.on("order:updated", scheduleRefresh);
    socket.on("chat:message", scheduleRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("history:synced", scheduleRefresh);
    socket.on("data:cleared", onDataCleared);
    socket.on("connect", scheduleRefresh);

    return () => {
      if (timer) clearTimeout(timer);
      socket.off("lead:updated", scheduleRefresh);
      socket.off("lead:deleted", scheduleRefresh);
      socket.off("order:created", scheduleRefresh);
      socket.off("order:updated", scheduleRefresh);
      socket.off("chat:message", scheduleRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("history:synced", scheduleRefresh);
      socket.off("data:cleared", onDataCleared);
      socket.off("connect", scheduleRefresh);
    };
  }, [fetchData]);

  const exportQueryString = (() => {
    const qs = new URLSearchParams();
    qs.set("accountId", String(getActiveAccountId()));
    if (search) qs.set("search", search);
    if (statusFilter !== "ALL") qs.set("status", statusFilter);
    if (labelFilter !== "ALL") qs.set("labelId", labelFilter);
    if (contactSavedFilter !== "all") qs.set("contactSaved", contactSavedFilter);
    qs.set("sortBy", sortBy);
    qs.set("dateRange", dateRange);
    if (dateRange === "custom" && customStartDate) qs.set("startDate", customStartDate);
    if (dateRange === "custom" && customEndDate) qs.set("endDate", customEndDate);
    return qs.toString();
  })();

  const exportUrl = `/api/leads/export?${exportQueryString}`;
  const exportChatCsvUrl = `/api/leads/export-chat-csv?${exportQueryString}`;
  const exportFullJsonUrl = `/api/leads/export-full?${exportQueryString}`;
  const vcfExportUrl = `/api/leads/export-vcf?${exportQueryString}`;

  const handleSaveContact = async (leadId: number) => {
    setSavingLeadId(leadId);
    try {
      const res = await api.saveLeadContact(leadId);
      setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, ...res.lead } : l)));
      if (selectedLead?.id === leadId) {
        setSelectedLead((prev) => (prev ? { ...prev, ...res.lead } : prev));
      }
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

  const openCustomerDetail = async (lead: Lead) => {
    setSelectedLead(lead);
    setFormName(lead.custom_name ?? lead.push_name ?? "");
    setFormPhone(lead.phone ?? "");
    setFormCity(lead.city ?? "");
    setFormEmail(lead.email ?? "");
    setFormAddress(lead.address ?? "");
    setFormNotes(lead.notes ?? "");
    setFormShareloc(lead.shareloc_url ?? "");
    setDetailOrders([]);
    setDetailMsgCount(0);
    setLoadingDetail(true);
    try {
      const res = await api.getLeadProfile(lead.id);
      setSelectedLead(res.lead);
      setDetailOrders(res.orders);
      setDetailMsgCount(res.messageCount);
      setFormName(res.lead.custom_name ?? res.lead.push_name ?? "");
      setFormPhone(res.lead.phone ?? "");
      setFormCity(res.lead.city ?? "");
      setFormEmail(res.lead.email ?? "");
      setFormAddress(res.lead.address ?? "");
      setFormNotes(res.lead.notes ?? "");
      setFormShareloc(res.lead.shareloc_url ?? "");
    } catch {
      // keep fallback lead data
    } finally {
      setLoadingDetail(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead) return;
    setSavingProfile(true);
    try {
      const res = await api.updateLeadProfile(selectedLead.id, {
        custom_name: formName.trim() || null,
        phone: formPhone.trim(),
        city: formCity.trim() || null,
        email: formEmail.trim() || null,
        address: formAddress.trim() || null,
        notes: formNotes.trim() || null,
        shareloc_url: formShareloc.trim() || null,
      });
      setSelectedLead((prev) => (prev ? { ...prev, ...res.lead } : res.lead));
      setLeads((prev) => prev.map((l) => (l.id === res.lead.id ? { ...l, ...res.lead } : l)));
      toast({
        type: "success",
        title: "Profil customer disimpan",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan profil customer",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingProfile(false);
    }
  };

  const allPageSelected = leads.length > 0 && leads.every((l) => selectedIds.includes(l.id));

  const toggleSelectAllOnPage = () => {
    if (allPageSelected) {
      const pageIds = new Set(leads.map((l) => l.id));
      setSelectedIds((prev) => prev.filter((id) => !pageIds.has(id)));
    } else {
      setSelectedIds((prev) => Array.from(new Set([...prev, ...leads.map((l) => l.id)])));
    }
  };

  const toggleSelectOne = (leadId: number) => {
    setSelectedIds((prev) =>
      prev.includes(leadId) ? prev.filter((id) => id !== leadId) : [...prev, leadId]
    );
  };

  const handleBulkSaveContacts = async () => {
    if (selectedIds.length === 0) return;
    setBulkSaving(true);
    let savedCount = 0;
    let failedCount = 0;
    let lastError = "";

    for (const id of selectedIds) {
      try {
        const res = await api.saveLeadContact(id);
        setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, ...res.lead } : l)));
        savedCount += 1;
      } catch (err) {
        failedCount += 1;
        lastError = err instanceof Error ? err.message : "Gagal menyimpan";
      }
    }

    setBulkSaving(false);
    setSelectedIds([]);

    if (savedCount > 0) {
      toast({
        type: "success",
        title: `${savedCount} kontak disimpan ke WhatsApp`,
        description: failedCount > 0 ? `${failedCount} gagal: ${lastError}` : undefined,
      });
    } else {
      toast({
        type: "error",
        title: "Gagal menyimpan kontak terpilih",
        description: lastError || undefined,
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-sm font-medium text-muted-foreground">
          Total {total} pelanggan
          {selectedIds.length > 0 && (
            <span className="ml-2 font-semibold text-primary">
              &bull; {selectedIds.length} dipilih
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={selectedIds.length === 0 || bulkSaving}
            onClick={() => setConfirmBulkSaveOpen(true)}
          >
            {bulkSaving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <UserPlus className="h-4 w-4" />
            )}
            {bulkSaving
              ? "Menyimpan..."
              : selectedIds.length > 0
                ? `Simpan ke WA (${selectedIds.length})`
                : "Simpan ke WA"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={syncingLabels}
            onClick={async () => {
              setSyncingLabels(true);
              try {
                const res = await api.syncLabels();
                setWaLabels(res.labels);
                void fetchData();
                toast({
                  type: "success",
                  title: "Label WA disinkronkan",
                  description: `${res.labels.length} label WA aktif.`,
                });
              } catch (err) {
                toast({
                  type: "error",
                  title: "Gagal sinkron label WA",
                  description: err instanceof Error ? err.message : undefined,
                });
              } finally {
                setSyncingLabels(false);
              }
            }}
          >
            <RefreshCw className={`h-4 w-4 ${syncingLabels ? "animate-spin" : ""}`} />
            {syncingLabels ? "Menyinkronkan..." : "Sinkron Label WA"}
          </Button>
          <div className="relative">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setExportMenuOpen((v) => !v)}
            >
              <Download className="h-4 w-4" />
              Export
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${exportMenuOpen ? "rotate-180" : ""}`}
              />
            </Button>
            {exportMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setExportMenuOpen(false)}
                />
                <div className="absolute right-0 top-10 z-30 w-60 rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-xl">
                  <a
                    href={exportUrl}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="h-3.5 w-3.5 text-primary" />
                    <span>Data Pelanggan (.csv)</span>
                  </a>
                  <a
                    href={exportChatCsvUrl}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="h-3.5 w-3.5 text-sky-600" />
                    <span>Riwayat Chat Lengkap (.csv)</span>
                  </a>
                  <a
                    href={exportFullJsonUrl}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="h-3.5 w-3.5 text-violet-600" />
                    <span>Backup Lengkap + Chat (.json)</span>
                  </a>
                  <div className="my-1 border-t border-border/60" />
                  <a
                    href={vcfExportUrl}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-accent"
                  >
                    <UserPlus className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Kontak WhatsApp (.vcf)</span>
                  </a>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="space-y-3 rounded-2xl border border-border bg-card p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari nama, no. WA, alamat, kota, atau catatan..."
              className="w-full rounded-xl border border-input bg-muted/40 py-2 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <SegmentedControl
              value={dateRange}
              onChange={(val) => {
                setDateRange(val);
                setPage(1);
              }}
              options={[
                { value: "today", label: "Hari Ini" },
                { value: "7d", label: "7 Hari" },
                { value: "30d", label: "30 Hari" },
                { value: "all", label: "Semua" },
                { value: "custom", label: "Custom" },
              ]}
            />
            {dateRange === "custom" && (
              <DateRangeInlineInputs
                startDate={customStartDate}
                endDate={customEndDate}
                onChangeStart={(val) => {
                  setCustomStartDate(val);
                  setPage(1);
                }}
                onChangeEnd={(val) => {
                  setCustomEndDate(val);
                  setPage(1);
                }}
              />
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs">
          <div className="inline-flex items-center gap-1.5 text-muted-foreground">
            <ArrowUpDown className="h-3.5 w-3.5" />
            <span className="font-medium">Urut:</span>
            <CustomSelect
              value={sortBy}
              onChange={(val) => {
                setSortBy(val as "newest" | "oldest" | "name_asc" | "most_orders");
                setPage(1);
              }}
              className="bg-muted/40"
              options={[
                { value: "newest", label: "Terbaru" },
                { value: "oldest", label: "Terlama" },
                { value: "name_asc", label: "Nama A–Z" },
                { value: "most_orders", label: "Order Terbanyak" },
              ]}
            />
          </div>

          <div className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Filter className="h-3.5 w-3.5" />
            <CustomSelect
              value={statusFilter}
              onChange={(val) => {
                setStatusFilter(val);
                setPage(1);
              }}
              className="bg-muted/40"
              options={[
                { value: "ALL", label: "Semua Status" },
                ...(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((s) => ({
                  value: s,
                  label: LEAD_STATUS_LABELS[s],
                })),
              ]}
            />
          </div>

          <CustomSelect
            value={labelFilter}
            onChange={(val) => {
              setLabelFilter(val);
              setPage(1);
            }}
            className="bg-muted/40"
            options={[
              { value: "ALL", label: "Semua Label WA" },
              ...waLabels.map((lb) => ({
                value: lb.id,
                label: `Label: ${lb.name}`,
              })),
            ]}
          />

          <CustomSelect
            value={contactSavedFilter}
            onChange={(val) => {
              setContactSavedFilter(val as "all" | "saved" | "unsaved");
              setPage(1);
            }}
            className="bg-muted/40"
            options={[
              { value: "all", label: "Semua Status Simpan WA" },
              { value: "unsaved", label: "Belum Disimpan WA" },
              { value: "saved", label: "Sudah Tersimpan WA" },
            ]}
          />

          {(search ||
            dateRange !== "all" ||
            statusFilter !== "ALL" ||
            labelFilter !== "ALL" ||
            contactSavedFilter !== "all") && (
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setDateRange("all");
                setStatusFilter("ALL");
                setLabelFilter("ALL");
                setContactSavedFilter("all");
                setPage(1);
              }}
              className="rounded-lg px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
            >
              Reset Filter
            </button>
          )}
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-4 py-3">
          <h3 className="text-sm font-semibold">Data Pelanggan ({total})</h3>
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              Batalkan pilihan ({selectedIds.length})
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-border bg-muted/50 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                <th className="w-11 px-4 py-3 align-middle">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleSelectAllOnPage}
                    aria-label="Pilih semua pelanggan di halaman ini"
                    className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                  />
                </th>
                <th className="px-4 py-3">Kontak</th>
                <th className="px-4 py-3">Label WA</th>
                <th className="px-4 py-3">Tahap</th>
                <th className="px-4 py-3">Mode</th>
                <th className="whitespace-nowrap px-4 py-3">Status Simpan WA</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60 text-sm">
              {leads.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-xs text-muted-foreground">
                    Tidak ada data pelanggan sesuai filter.
                  </td>
                </tr>
              ) : (
                leads.map((l) => {
                  const isChecked = selectedIds.includes(l.id);
                  const displayName = l.custom_name || l.push_name || "Tanpa Nama";
                  return (
                    <tr
                      key={l.id}
                      onClick={() => void openCustomerDetail(l)}
                      className={`cursor-pointer transition-colors hover:bg-muted/30 ${
                        isChecked ? "bg-primary/5" : ""
                      }`}
                    >
                      <td
                        className="px-4 py-3 align-middle"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleSelectOne(l.id)}
                          aria-label={`Pilih ${displayName}`}
                          className="block h-4 w-4 cursor-pointer rounded border-input accent-primary"
                        />
                      </td>
                      <td className="px-4 py-3 align-middle">
                        <div className="flex items-center gap-2.5">
                          <LeadAvatar
                            name={displayName}
                            avatarUrl={l.avatar_url}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="max-w-48 truncate font-semibold text-foreground">
                              {displayName}
                            </div>
                            <div className="font-mono text-[11px] text-muted-foreground">
                              +{l.phone}
                            </div>
                            {(l.address || l.city || l.notes || l.shareloc_url) && (
                              <div className="mt-0.5 flex max-w-[260px] items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                                <MapPin className="h-3 w-3 shrink-0" />
                                <span className="truncate">
                                  {[l.city, l.address, l.notes].filter(Boolean).join(" • ") || "Sharelok tersimpan"}
                                </span>
                                {l.shareloc_url && (
                                  <a
                                    href={l.shareloc_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    className="shrink-0 font-medium text-primary hover:underline"
                                  >
                                    Maps
                                  </a>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                    <td className="px-4 py-3 align-middle">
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
                    <td className="px-4 py-3 align-middle whitespace-nowrap">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="whitespace-nowrap">{LEAD_STATUS_LABELS[l.status]}</Badge>
                        {(l.order_count ?? 0) > 0 && (
                          <Badge variant="secondary" className="text-[10px]">
                            {l.order_count} order
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 align-middle whitespace-nowrap">
                      <Badge variant={l.is_paused ? "destructive" : "secondary"} className="whitespace-nowrap">
                        {l.is_paused ? "Dijeda" : "AI Aktif"}
                      </Badge>
                    </td>
                    <td className="py-2.5 pr-4">
                      {l.contact_saved_at ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                          <Check className="h-3 w-3" />
                          Tersimpan
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">Belum</span>
                      )}
                    </td>
                    <td
                      className="px-4 py-3 text-right align-middle"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => void openCustomerDetail(l)}
                        className="h-7 px-2 text-xs"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        Detail
                      </Button>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Pagination */}
      <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span>
            Halaman {page} dari {totalPages} &bull; Total {total} data
          </span>
          <div className="inline-flex items-center gap-1.5">
            <span>Tampilkan:</span>
            <CustomSelect
              value={String(pageSize)}
              onChange={(val) => {
                const next = Number(val) || 15;
                setPageSize(next);
                setPage(1);
                localStorage.setItem("minai_contacts_page_size", String(next));
              }}
              className="h-7 px-2"
              options={[
                { value: "15", label: "15" },
                { value: "25", label: "25" },
                { value: "50", label: "50" },
                { value: "100", label: "100" },
                { value: "5000", label: "Semua" },
              ]}
            />
          </div>
        </div>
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

      {/* Modal Detail Profil Lengkap Customer */}
      {selectedLead &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => setSelectedLead(null)}
          >
            <div
              className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-border bg-background p-5 text-foreground shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
            <div className="flex items-start justify-between gap-3 border-b border-border pb-4">
              <div className="flex items-center gap-3">
                <LeadAvatar
                  name={selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  avatarUrl={selectedLead.avatar_url}
                  size="md"
                />
                <div>
                  <h3 className="text-base font-semibold">
                    {selectedLead.custom_name || selectedLead.push_name || selectedLead.phone}
                  </h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <span className="font-mono">{selectedLead.phone}</span>
                    <Badge variant="outline" className="text-[10px]">
                      {LEAD_STATUS_LABELS[selectedLead.status]}
                    </Badge>
                    <Badge
                      variant={selectedLead.is_paused ? "destructive" : "secondary"}
                      className="text-[10px]"
                    >
                      {selectedLead.is_paused ? "Dijeda" : "AI Aktif"}
                    </Badge>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant={selectedLead.contact_saved_at ? "secondary" : "outline"}
                  disabled={savingLeadId === selectedLead.id}
                  onClick={() => setConfirmSingleSaveLead(selectedLead)}
                  className="h-8 text-xs"
                >
                  {selectedLead.contact_saved_at ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      Tersimpan
                    </>
                  ) : (
                    <>
                      <UserPlus className="h-3.5 w-3.5" />
                      Simpan WA
                    </>
                  )}
                </Button>
                <button
                  type="button"
                  aria-label="Tutup modal"
                  onClick={() => setSelectedLead(null)}
                  className="rounded-md p-1.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <form onSubmit={handleSaveProfile} className="mt-4 space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Nama Lengkap Pelanggan</label>
                  <Input
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="Contoh: Budi Santoso"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">No. WhatsApp</label>
                  <Input
                    value={formPhone}
                    onChange={(e) => setFormPhone(e.target.value)}
                    placeholder="628123456789"
                    className="h-8 font-mono text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Kota / Area</label>
                  <Input
                    value={formCity}
                    onChange={(e) => setFormCity(e.target.value)}
                    placeholder="Contoh: Jakarta Pusat"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-xs font-medium">Email (Opsional)</label>
                  <Input
                    type="email"
                    value={formEmail}
                    onChange={(e) => setFormEmail(e.target.value)}
                    placeholder="customer@email.com"
                    className="h-8 text-xs"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Alamat Lengkap Pengiriman</label>
                <textarea
                  rows={2}
                  value={formAddress}
                  onChange={(e) => setFormAddress(e.target.value)}
                  placeholder="Jl. Contoh No. 123, Kecamatan, Kota, Kode Pos..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Link Sharelok / Google Maps</label>
                <div className="flex gap-2">
                  <Input
                    value={formShareloc}
                    onChange={(e) => setFormShareloc(e.target.value)}
                    placeholder="https://maps.google.com/?q=..."
                    className="h-8 flex-1 text-xs"
                  />
                  {formShareloc.trim() && (
                    <a
                      href={formShareloc.trim()}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-md border border-input bg-secondary/50 px-2.5 text-xs font-medium hover:bg-secondary"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      Buka Maps
                    </a>
                  )}
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">Catatan Admin / Preferensi Customer</label>
                <textarea
                  rows={2}
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Misal: Pelanggan langganan COD, suka varian manis, patokan rumah..."
                  className="flex w-full rounded-md border border-input bg-background px-3 py-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <div className="text-[11px] text-muted-foreground">
                  Sumber: <span className="font-medium text-foreground">{selectedLead.ad_title || selectedLead.ad_source || "Organik / Langsung"}</span>
                  {" "}&bull;{" "}
                  Total Chat: <span className="font-medium text-foreground">{detailMsgCount}</span> pesan
                </div>
                <Button type="submit" size="sm" disabled={savingProfile}>
                  {savingProfile ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  {savingProfile ? "Menyimpan..." : "Simpan Profil"}
                </Button>
              </div>
            </form>

            {/* Riwayat Pesanan Customer */}
            <div className="mt-5 border-t border-border pt-4">
              <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                <Package className="h-3.5 w-3.5 text-primary" />
                Riwayat Pesanan ({detailOrders.length})
              </div>
              {loadingDetail ? (
                <div className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Memuat riwayat pesanan...
                </div>
              ) : detailOrders.length === 0 ? (
                <p className="rounded-md border border-dashed border-border py-4 text-center text-xs text-muted-foreground">
                  Belum ada pesanan tercatat untuk customer ini.
                </p>
              ) : (
                <div className="space-y-2">
                  {detailOrders.map((ord) => (
                    <div
                      key={ord.id}
                      className="rounded-lg border border-border bg-secondary/20 p-2.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium">{ord.items_summary}</span>
                        <Badge
                          variant={ord.status === "CONFIRMED" ? "default" : "outline"}
                          className={
                            ord.status === "CONFIRMED"
                              ? "bg-emerald-600 text-[10px] text-white"
                              : ord.status === "CANCELLED"
                                ? "border-rose-300 bg-rose-50 text-[10px] text-rose-700 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                                : "border-amber-300 bg-amber-50 text-[10px] text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                          }
                        >
                          {ORDER_STATUS_LABELS[ord.status] ?? ord.status}
                        </Badge>
                      </div>
                      <p className="mt-1 text-[11px] text-muted-foreground">
                        {ord.address}
                      </p>
                      <p className="mt-0.5 text-[10px] text-muted-foreground">
                        {new Date(
                          ord.created_at.includes("T") ? ord.created_at : `${ord.created_at}Z`
                        ).toLocaleString("id-ID")}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>,
          document.body
        )}

      {/* Modal Konfirmasi Simpan Massal ke WA */}
      {confirmBulkSaveOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => !bulkSaving && setConfirmBulkSaveOpen(false)}
          >
            <div
              className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">Simpan {selectedIds.length} Kontak ke WhatsApp?</h4>
                  <p className="text-xs text-muted-foreground">
                    Sebanyak <span className="font-semibold text-foreground">{selectedIds.length} kontak</span>{" "}
                    yang dipilih akan disimpan ke buku kontak WhatsApp perangkat utama sesuai format penamaan di Pengaturan.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={bulkSaving}
                  onClick={() => setConfirmBulkSaveOpen(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkSaving}
                  onClick={async () => {
                    await handleBulkSaveContacts();
                    setConfirmBulkSaveOpen(false);
                  }}
                >
                  {bulkSaving ? "Menyimpan..." : "Ya, Simpan ke WA"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Modal Konfirmasi Simpan 1 Kontak dari Detail Profil */}
      {confirmSingleSaveLead &&
        createPortal(
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4 backdrop-blur-[2px]"
            onClick={() => savingLeadId === null && setConfirmSingleSaveLead(null)}
          >
            <div
              className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start gap-3">
                <div className="rounded-full bg-primary/10 p-2 text-primary">
                  <UserPlus className="h-5 w-5" />
                </div>
                <div className="space-y-1">
                  <h4 className="text-sm font-semibold">
                    {confirmSingleSaveLead.contact_saved_at
                      ? "Perbarui Kontak di WhatsApp?"
                      : "Simpan Kontak ke WhatsApp?"}
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    Kontak{" "}
                    <span className="font-semibold text-foreground">
                      {confirmSingleSaveLead.custom_name ||
                        confirmSingleSaveLead.push_name ||
                        confirmSingleSaveLead.phone}
                    </span>{" "}
                    (<span className="font-mono">{confirmSingleSaveLead.phone}</span>) akan disimpan ke buku kontak WhatsApp perangkat utama.
                  </p>
                </div>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={savingLeadId === confirmSingleSaveLead.id}
                  onClick={() => setConfirmSingleSaveLead(null)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingLeadId === confirmSingleSaveLead.id}
                  onClick={async () => {
                    await handleSaveContact(confirmSingleSaveLead.id);
                    setConfirmSingleSaveLead(null);
                  }}
                >
                  {savingLeadId === confirmSingleSaveLead.id ? "Menyimpan..." : "Ya, Simpan ke WA"}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
