import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveServerUrl } from "@/lib/serverConfig";
import { createPortal } from "react-dom";
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  Eye,
  Filter,
  Layers,
  Loader2,
  MapPin,
  MessageSquare,
  Package,
  RefreshCw,
  Save,
  Search,
  Tag,
  Trash2,
  Upload,
  UserMinus,
  UserPlus,
  X,
} from "lucide-react";
import { ChatQuickDrawer } from "@/components/ChatQuickDrawer";
import { LeadAvatar } from "@/components/LeadAvatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { DateRangeInlineInputs, defaultCustomDateRange } from "@/components/ui/date-range-control";
import { Input } from "@/components/ui/input";
import { ImportLeadsModal } from "@/components/leads/ImportLeadsModal";
import { LeadProfileModal } from "@/components/leads/LeadProfileModal";
import { TablePaginationBar } from "@/components/ui/pagination-bar";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useToast } from "@/components/ui/toast";
import { useAppRefresh, useBackHandler } from "@/lib/mobileBackNav";
import { createThrottledRefresh } from "@/lib/throttledRefresh";
import { readSavedPageSize, useIsDesktopMd } from "@/hooks/useViewport";
import { getSocket } from "@/lib/socket";
import { api, getActiveAccountId } from "@/services/api";
import {
  getLabelColorHex,
  LEAD_STATUS_DOT_COLORS,
  LEAD_STATUS_LABELS,
  ORDER_STATUS_LABELS,
} from "@/utils/labels";
import type { Lead, LeadStatus, Order, WaLabel } from "@/types";

interface LeadsOrdersPageProps {
  isActive?: boolean;
  onOrderUpdated: (order: Order) => void;
  onOpenInInbox?: (leadId: number) => void;
}

export const LeadsOrdersPage = memo(function LeadsOrdersPage({
  isActive = true,
  onOpenInInbox,
}: LeadsOrdersPageProps) {
  const isDesktopMd = useIsDesktopMd();
  const isActiveRef = useRef(isActive);
  const dirtyRef = useRef(false);
  useEffect(() => {
    isActiveRef.current = isActive;
  }, [isActive]);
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
  const [pageSize, setPageSize] = useState<number>(() =>
    readSavedPageSize("minai_contacts_page_size", 15)
  );

  const [leads, setLeads] = useState<Lead[]>([]);
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [savingLeadId, setSavingLeadId] = useState<number | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkSaving, setBulkSaving] = useState(false);
  const [confirmBulkSaveOpen, setConfirmBulkSaveOpen] = useState(false);
  const [confirmSingleSaveLead, setConfirmSingleSaveLead] = useState<Lead | null>(null);
  const [confirmBulkUnsaveOpen, setConfirmBulkUnsaveOpen] = useState(false);
  const [bulkUnsaving, setBulkUnsaving] = useState(false);
  const [confirmBulkDeleteOpen, setConfirmBulkDeleteOpen] = useState(false);
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const [bulkStatusOpen, setBulkStatusOpen] = useState(false);
  const [bulkStatusTarget, setBulkStatusTarget] = useState<LeadStatus>("HISTORY_CHAT");
  const [bulkUpdatingStatus, setBulkUpdatingStatus] = useState(false);
  const [bulkLabelOpen, setBulkLabelOpen] = useState(false);
  const [bulkLabelMode, setBulkLabelMode] = useState<"assign" | "remove">("assign");
  const [bulkLabelTargetId, setBulkLabelTargetId] = useState("");
  const [bulkUpdatingLabel, setBulkUpdatingLabel] = useState(false);
  const [inlineStatusLead, setInlineStatusLead] = useState<Lead | null>(null);
  const [updatingSingleStatus, setUpdatingSingleStatus] = useState(false);
  const [inlineLabelLead, setInlineLabelLead] = useState<Lead | null>(null);
  const [togglingLabelId, setTogglingLabelId] = useState<string | null>(null);
  const [drawerLeadId, setDrawerLeadId] = useState<number | null>(null);
  const [syncingLabels, setSyncingLabels] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [mobileFilterSheetOpen, setMobileFilterSheetOpen] = useState(false);

  // Customer Detail Modal state
  const [selectedLead, setSelectedLead] = useState<Lead | null>(null);
  const selectedLeadIdRef = useRef<number | null>(null);
  selectedLeadIdRef.current = selectedLead?.id ?? null;

  useBackHandler(mobileFilterSheetOpen, () => setMobileFilterSheetOpen(false));
  useBackHandler(bulkStatusOpen, () => {
    if (!bulkUpdatingStatus) setBulkStatusOpen(false);
  });
  useBackHandler(bulkLabelOpen, () => {
    if (!bulkUpdatingLabel) setBulkLabelOpen(false);
  });
  useBackHandler(Boolean(inlineStatusLead), () => {
    if (!updatingSingleStatus) setInlineStatusLead(null);
  });
  useBackHandler(Boolean(inlineLabelLead), () => {
    if (!togglingLabelId) setInlineLabelLead(null);
  });
  useBackHandler(exportMenuOpen, () => setExportMenuOpen(false));

  useAppRefresh(
    "leads",
    () => {
      void fetchData();
    },
    isActive
  );

  useEffect(() => {
    if (
      !selectedLead &&
      !bulkStatusOpen &&
      !bulkLabelOpen &&
      !inlineStatusLead &&
      !inlineLabelLead &&
      !mobileFilterSheetOpen
    ) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (inlineStatusLead && !updatingSingleStatus) setInlineStatusLead(null);
      else if (inlineLabelLead && !togglingLabelId) setInlineLabelLead(null);
      else if (bulkStatusOpen && !bulkUpdatingStatus) setBulkStatusOpen(false);
      else if (bulkLabelOpen && !bulkUpdatingLabel) setBulkLabelOpen(false);
      else if (mobileFilterSheetOpen) setMobileFilterSheetOpen(false);
      else if (selectedLead) setSelectedLead(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    selectedLead,
    bulkStatusOpen,
    bulkUpdatingStatus,
    bulkLabelOpen,
    bulkUpdatingLabel,
    inlineStatusLead,
    updatingSingleStatus,
    inlineLabelLead,
    togglingLabelId,
    mobileFilterSheetOpen,
  ]);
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

  const rawFetchData = useCallback(async () => {
    const res = await api.getLeads({
      search: search || undefined,
      status: statusFilter !== "ALL" ? statusFilter : undefined,
      labelId: labelFilter !== "ALL" ? labelFilter : undefined,
      contactSaved: contactSavedFilter,
      sortBy,
      dateRange,
      startDate: dateRange === "custom" ? customStartDate : undefined,
      endDate: dateRange === "custom" ? customEndDate : undefined,
      excludeGroups: true,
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

  const rawFetchDataRef = useRef(rawFetchData);
  rawFetchDataRef.current = rawFetchData;

  const leadsThrottle = useMemo(
    () =>
      createThrottledRefresh(
        () => rawFetchDataRef.current(),
        { debounceMs: 900, minIntervalMs: 4_000 }
      ),
    []
  );

  useEffect(() => {
    return () => leadsThrottle.dispose();
  }, [leadsThrottle]);

  const fetchData = useCallback(() => leadsThrottle.runImmediate(), [leadsThrottle]);

  useEffect(() => {
    void fetchData();
  }, [
    fetchData,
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
    void api.getLabels().then((r) => setWaLabels(r.labels)).catch(() => {});
  }, []);

  useEffect(() => {
    if (isActive && dirtyRef.current) {
      dirtyRef.current = false;
      void fetchData();
    }
  }, [isActive, fetchData]);

  useEffect(() => {
    const socket = getSocket();
    let profileTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleRefresh = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      if (!isActiveRef.current) {
        dirtyRef.current = true;
        return;
      }
      leadsThrottle.trigger();
      if (selectedLeadIdRef.current) {
        if (profileTimer) clearTimeout(profileTimer);
        profileTimer = setTimeout(() => {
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
        }, 900);
      }
    };
    const onLabelsUpdated = ({ accountId, labels }: { accountId?: number; labels: WaLabel[] }) => {
      if (accountId !== undefined && accountId !== getActiveAccountId()) return;
      setWaLabels(labels);
      scheduleRefresh({ accountId });
    };
    const onDataCleared = (payload?: { accountId?: number }) => {
      if (payload?.accountId !== undefined && payload.accountId !== getActiveAccountId()) return;
      setSelectedLead(null);
      setSelectedIds([]);
      scheduleRefresh(payload);
    };
    const onConnect = () => scheduleRefresh();

    socket.on("lead:updated", scheduleRefresh);
    socket.on("lead:deleted", scheduleRefresh);
    socket.on("order:created", scheduleRefresh);
    socket.on("order:updated", scheduleRefresh);
    socket.on("order:deleted", scheduleRefresh);
    socket.on("chat:message", scheduleRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("history:synced", scheduleRefresh);
    socket.on("data:cleared", onDataCleared);
    socket.on("connect", onConnect);

    return () => {
      leadsThrottle.cancel();
      if (profileTimer) clearTimeout(profileTimer);
      socket.off("lead:updated", scheduleRefresh);
      socket.off("lead:deleted", scheduleRefresh);
      socket.off("order:created", scheduleRefresh);
      socket.off("order:updated", scheduleRefresh);
      socket.off("order:deleted", scheduleRefresh);
      socket.off("chat:message", scheduleRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("history:synced", scheduleRefresh);
      socket.off("data:cleared", onDataCleared);
      socket.off("connect", onConnect);
    };
  }, [leadsThrottle]);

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

  const exportUrl = resolveServerUrl(`/api/leads/export?${exportQueryString}`, { withTokenQuery: true });
  const exportChatCsvUrl = resolveServerUrl(`/api/leads/export-chat-csv?${exportQueryString}`, { withTokenQuery: true });
  const exportFullJsonUrl = resolveServerUrl(`/api/leads/export-full?${exportQueryString}`, { withTokenQuery: true });
  const vcfExportUrl = resolveServerUrl(`/api/leads/export-vcf?${exportQueryString}`, { withTokenQuery: true });
  const txtExportUrl = resolveServerUrl(`/api/leads/export-txt?${exportQueryString}`, { withTokenQuery: true });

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

    for (let i = 0; i < selectedIds.length; i += 1) {
      const id = selectedIds[i];
      let done = false;
      for (let attempt = 0; attempt < 2 && !done; attempt += 1) {
        try {
          const res = await api.saveLeadContact(id);
          setLeads((prev) => prev.map((l) => (l.id === id ? { ...l, ...res.lead } : l)));
          savedCount += 1;
          done = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Gagal menyimpan";
          const isTransient = /failed to fetch|network|timeout|502|503|504/i.test(msg);
          if (attempt === 0 && isTransient) {
            await new Promise((r) => setTimeout(r, 450));
            continue;
          }
          failedCount += 1;
          lastError = msg;
        }
      }
      if (i < selectedIds.length - 1) {
        await new Promise((r) => setTimeout(r, 120));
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

  const bulkBusy = bulkSaving || bulkUnsaving || bulkDeleting || bulkUpdatingStatus || bulkUpdatingLabel;

  const handleBulkUpdateStatus = async () => {
    if (selectedIds.length === 0) return;
    setBulkUpdatingStatus(true);
    try {
      const res = await api.bulkUpdateLeadStatus(selectedIds, bulkStatusTarget);
      const updatedMap = new Map(res.leads.map((item) => [item.id, item]));
      setLeads((prev) =>
        prev.map((item) => (updatedMap.has(item.id) ? { ...item, ...updatedMap.get(item.id)! } : item))
      );
      setSelectedLead((prev) =>
        prev && updatedMap.has(prev.id) ? { ...prev, ...updatedMap.get(prev.id)! } : prev
      );
      setBulkStatusOpen(false);
      setSelectedIds([]);
      toast({
        type: "success",
        title: `${res.updated} kontak diubah ke ${LEAD_STATUS_LABELS[bulkStatusTarget]}`,
      });
      void fetchData();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah tahap massal",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBulkUpdatingStatus(false);
    }
  };

  const handleBulkUpdateLabel = async () => {
    if (selectedIds.length === 0 || !bulkLabelTargetId) return;
    const assign = bulkLabelMode === "assign";
    setBulkUpdatingLabel(true);
    try {
      const res = await api.bulkToggleLeadLabel(selectedIds, bulkLabelTargetId, assign);
      const updatedMap = new Map(res.leads.map((item) => [item.id, item]));
      setLeads((prev) =>
        prev.map((item) => (updatedMap.has(item.id) ? { ...item, ...updatedMap.get(item.id)! } : item))
      );
      setSelectedLead((prev) =>
        prev && updatedMap.has(prev.id) ? { ...prev, ...updatedMap.get(prev.id)! } : prev
      );
      setBulkLabelOpen(false);
      setSelectedIds([]);
      const labelName = waLabels.find((lb) => lb.id === bulkLabelTargetId)?.name || "Label";
      toast({
        type: res.failed > 0 ? "info" : "success",
        title: `${assign ? "Label dipasang" : "Label dilepas"} pada ${res.updated} kontak`,
        description:
          res.failed > 0
            ? `${labelName} (${res.failed} kontak gagal disinkronkan)`
            : `Label: ${labelName}`,
      });
      void fetchData();
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memperbarui label massal",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setBulkUpdatingLabel(false);
    }
  };

  const handleInlineStatusChange = async (lead: Lead, nextStatus: LeadStatus) => {
    setUpdatingSingleStatus(true);
    try {
      const res = await api.updateLeadStatus(lead.id, nextStatus);
      setLeads((prev) =>
        prev.map((item) => (item.id === lead.id ? { ...item, ...res.lead } : item))
      );
      setSelectedLead((prev) =>
        prev && prev.id === lead.id ? { ...prev, ...res.lead } : prev
      );
      setInlineStatusLead(null);
      toast({
        type: "success",
        title: `Status diubah ke ${LEAD_STATUS_LABELS[nextStatus]}`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal mengubah status kontak",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setUpdatingSingleStatus(false);
    }
  };

  const handleInlineToggleLabel = async (lead: Lead, labelId: string, assign: boolean) => {
    setTogglingLabelId(labelId);
    try {
      const res = await api.toggleLeadLabel(lead.id, labelId, assign);
      const updatedLead = { ...lead, labels: res.labels };
      setLeads((prev) =>
        prev.map((item) => (item.id === lead.id ? { ...item, labels: res.labels } : item))
      );
      setSelectedLead((prev) =>
        prev && prev.id === lead.id ? { ...prev, labels: res.labels } : prev
      );
      setInlineLabelLead(updatedLead);
      const labelName = waLabels.find((lb) => lb.id === labelId)?.name || "Label";
      toast({
        type: "success",
        title: assign ? `Label "${labelName}" dipasang` : `Label "${labelName}" dilepas`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memperbarui label WA",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setTogglingLabelId(null);
    }
  };

  const activeMobileFilterCount =
    (dateRange !== "all" ? 1 : 0) +
    (sortBy !== "newest" ? 1 : 0) +
    (statusFilter !== "ALL" ? 1 : 0) +
    (labelFilter !== "ALL" ? 1 : 0) +
    (contactSavedFilter !== "all" ? 1 : 0);

  const resetAllFilters = () => {
    setSearch("");
    setDateRange("all");
    setSortBy("newest");
    setStatusFilter("ALL");
    setLabelFilter("ALL");
    setContactSavedFilter("all");
    setPage(1);
  };

  return (
    <div className="min-w-0 space-y-3.5 sm:space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
        <div className="text-xs font-medium text-muted-foreground sm:text-sm">
          <span className="sm:hidden">{total} pelanggan</span>
          <span className="hidden sm:inline">Total {total} pelanggan</span>
          {selectedIds.length > 0 && (
            <span className="ml-1.5 font-semibold text-primary sm:ml-2">
              &bull; {selectedIds.length} dipilih
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1 sm:gap-2">
          <div className="hidden sm:contents">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={selectedIds.length === 0 || bulkBusy}
            onClick={() => {
              setBulkStatusTarget("HISTORY_CHAT");
              setBulkStatusOpen(true);
            }}
          >
            {bulkUpdatingStatus ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Layers className="h-4 w-4" />
            )}
            {selectedIds.length > 0 ? `Ubah Status (${selectedIds.length})` : "Ubah Status"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={selectedIds.length === 0 || bulkBusy || waLabels.length === 0}
            title={waLabels.length === 0 ? "Sinkronkan Label WA terlebih dahulu" : "Pasang atau lepas label WA massal"}
            onClick={() => {
              setBulkLabelMode("assign");
              setBulkLabelTargetId((prev) =>
                waLabels.some((lb) => lb.id === prev) ? prev : (waLabels[0]?.id ?? "")
              );
              setBulkLabelOpen(true);
            }}
          >
            {bulkUpdatingLabel ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Tag className="h-4 w-4" />
            )}
            {selectedIds.length > 0 ? `Label WA (${selectedIds.length})` : "Label WA"}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={selectedIds.length === 0 || bulkBusy}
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
            disabled={selectedIds.length === 0 || bulkBusy}
            onClick={() => setConfirmBulkUnsaveOpen(true)}
            className="border-amber-500/40 text-amber-700 hover:bg-amber-500/10 dark:text-amber-400"
          >
            {bulkUnsaving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <UserMinus className="h-4 w-4" />
            )}
            {bulkUnsaving
              ? "Meng-unsave..."
              : selectedIds.length > 0
                ? `Unsave WA (${selectedIds.length})`
                : "Unsave WA"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={selectedIds.length === 0 || bulkBusy}
            onClick={() => setConfirmBulkDeleteOpen(true)}
            className="border-destructive/40 text-destructive hover:bg-destructive/10"
          >
            {bulkDeleting ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Trash2 className="h-4 w-4" />
            )}
            {bulkDeleting
              ? "Menghapus..."
              : selectedIds.length > 0
                ? `Hapus (${selectedIds.length})`
                : "Hapus"}
          </Button>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 text-[11px] sm:h-9 sm:gap-2 sm:px-3 sm:text-xs"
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
            <RefreshCw className={`h-3 w-3 sm:h-4 sm:w-4 ${syncingLabels ? "animate-spin" : ""}`} />
            <span className="sm:hidden">{syncingLabels ? "..." : "Sinkron"}</span>
            <span className="hidden sm:inline">{syncingLabels ? "Menyinkronkan..." : "Sinkron Label WA"}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2 text-[11px] sm:h-9 sm:gap-2 sm:px-3 sm:text-xs"
            onClick={() => setImportModalOpen(true)}
          >
            <Upload className="h-3 w-3 sm:h-4 sm:w-4" />
            <span className="sm:hidden">Import</span>
            <span className="hidden sm:inline">Import Kontak</span>
          </Button>
          <div className="relative">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px] sm:h-9 sm:gap-2 sm:px-3 sm:text-xs"
              onClick={() => setExportMenuOpen((v) => !v)}
            >
              <Download className="h-3 w-3 sm:h-4 sm:w-4" />
              Export
              <ChevronDown
                className={`h-3 w-3 transition-transform sm:h-3.5 sm:w-3.5 ${exportMenuOpen ? "rotate-180" : ""}`}
              />
            </Button>
            {exportMenuOpen && (
              <>
                <div
                  className="fixed inset-0 z-20"
                  onClick={() => setExportMenuOpen(false)}
                />
                <div className="animate-popover-up absolute right-0 top-9 z-30 w-60 rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-xl sm:top-10">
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
                    href={txtExportUrl}
                    download
                    onClick={() => setExportMenuOpen(false)}
                    className="flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-medium hover:bg-accent"
                  >
                    <Download className="h-3.5 w-3.5 text-emerald-600" />
                    <span>Kontak Pelanggan (.txt)</span>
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
      <div className="min-w-0 space-y-2.5 rounded-2xl border border-border bg-card p-3 shadow-xs sm:space-y-3 sm:p-4">
        <div className="flex flex-col gap-2.5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-2 sm:flex-1 sm:max-w-sm">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-2.5 left-3 h-4 w-4 text-muted-foreground" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari nama, no. WA, kota..."
                className="h-9 w-full rounded-xl border border-input bg-muted/40 py-1.5 pr-3 pl-9 text-sm text-foreground placeholder:text-muted-foreground focus:border-emerald-600 focus:bg-background focus:outline-none sm:h-auto sm:py-2"
              />
            </div>
            <Button
              type="button"
              variant={activeMobileFilterCount > 0 ? "secondary" : "outline"}
              size="sm"
              onClick={() => setMobileFilterSheetOpen(true)}
              className={`h-9 shrink-0 gap-1.5 px-2.5 text-xs sm:hidden ${
                activeMobileFilterCount > 0 ? "border-primary/50 bg-primary/10 text-primary" : ""
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              <span>Filter</span>
              {activeMobileFilterCount > 0 && (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground tabular-nums">
                  {activeMobileFilterCount}
                </span>
              )}
            </Button>
          </div>

          <div className="hidden flex-wrap items-center gap-2 sm:flex">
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

        {(activeMobileFilterCount > 0 || search) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] sm:hidden">
            {dateRange !== "all" && (
              <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-medium">
                {dateRange === "today" ? "Hari Ini" : dateRange === "7d" ? "7 Hari" : dateRange === "30d" ? "30 Hari" : "Custom"}
              </span>
            )}
            {statusFilter !== "ALL" && (
              <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-medium">
                {LEAD_STATUS_LABELS[statusFilter as LeadStatus] ?? statusFilter}
              </span>
            )}
            {labelFilter !== "ALL" && (
              <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-medium">
                {labelFilter === "NONE"
                  ? "Tanpa Label"
                  : `Label: ${waLabels.find((lb) => lb.id === labelFilter)?.name ?? labelFilter}`}
              </span>
            )}
            {contactSavedFilter !== "all" && (
              <span className="rounded-full border border-border bg-secondary/60 px-2 py-0.5 font-medium">
                {contactSavedFilter === "saved" ? "Tersimpan WA" : "Belum Simpan WA"}
              </span>
            )}
            <button
              type="button"
              onClick={resetAllFilters}
              className="rounded-full px-2 py-0.5 font-semibold text-primary hover:bg-primary/10"
            >
              Reset
            </button>
          </div>
        )}

        <div className="hidden flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs sm:flex">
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
              { value: "NONE", label: "Tanpa Label" },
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
              onClick={resetAllFilters}
              className="rounded-lg px-2 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
            >
              Reset Filter
            </button>
          )}
        </div>
      </div>

      <TablePaginationBar
        compact
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
          localStorage.setItem("minai_contacts_page_size", String(next));
        }}
      />

      <div className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5 sm:px-4 sm:py-3">
          <h3 className="text-sm font-semibold">Data Pelanggan ({total})</h3>
          <div className="flex items-center gap-2">
            {leads.length > 0 && (
              <button
                type="button"
                onClick={toggleSelectAllOnPage}
                className="rounded-lg border border-border bg-secondary/40 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-accent md:hidden"
              >
                {allPageSelected ? "Batal Pilih Semua" : "Pilih Semua"}
              </button>
            )}
            {selectedIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedIds([])}
                className="hidden text-xs font-medium text-muted-foreground hover:text-foreground md:inline"
              >
                Batalkan pilihan ({selectedIds.length})
              </button>
            )}
          </div>
        </div>
        {isDesktopMd ? (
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
                <th className="px-4 py-3">Status</th>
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
                    <td
                      className="px-4 py-3 align-middle"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => setInlineLabelLead(l)}
                        title="Klik untuk pasang atau lepas Label WA"
                        className="group inline-flex max-w-[240px] flex-wrap items-center gap-1 rounded-lg p-1 text-left transition-colors hover:bg-muted/70"
                      >
                        {(l.labels ?? []).length === 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-border px-2 py-0.5 text-[10px] text-muted-foreground group-hover:border-primary/50 group-hover:text-foreground">
                            <Tag className="h-2.5 w-2.5" />
                            Atur Label
                          </span>
                        ) : (
                          <>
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
                            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full border border-border/70 text-[10px] text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100">
                              +
                            </span>
                          </>
                        )}
                      </button>
                    </td>
                    <td
                      className="px-4 py-3 align-middle whitespace-nowrap"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setInlineStatusLead(l)}
                          title="Klik untuk mengubah tahap kontak"
                          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-2.5 py-0.5 text-xs font-medium text-foreground transition-colors hover:border-primary/50 hover:bg-accent"
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${LEAD_STATUS_DOT_COLORS[l.status]}`}
                          />
                          <span className="whitespace-nowrap">{LEAD_STATUS_LABELS[l.status]}</span>
                          <ChevronDown className="h-3 w-3 text-muted-foreground" />
                        </button>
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
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          title="Preview & Balas Chat"
                          onClick={() => setDrawerLeadId(l.id)}
                          className="h-7 px-2 text-xs text-primary hover:text-primary"
                        >
                          <MessageSquare className="h-3.5 w-3.5" />
                          Chat
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          title="Lihat Detail Pelanggan"
                          onClick={() => void openCustomerDetail(l)}
                          className="h-7 px-2 text-xs"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          Detail
                        </Button>
                      </div>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        ) : (
        /* Mobile Native Contact Card List */
        <div className="divide-y divide-border/70">
          {leads.length === 0 ? (
            <div className="py-10 text-center text-xs text-muted-foreground">
              Tidak ada data pelanggan sesuai filter.
            </div>
          ) : (
            leads.map((l) => {
              const isChecked = selectedIds.includes(l.id);
              const displayName = l.custom_name || l.push_name || "Tanpa Nama";
              const labelsList = l.labels ?? [];
              const locationSummary =
                [l.city, l.address, l.notes].filter(Boolean).join(" • ") ||
                (l.shareloc_url ? "Sharelok tersimpan" : "");
              return (
                <div
                  key={`mobile-${l.id}`}
                  onClick={() => void openCustomerDetail(l)}
                  className={`flex items-start gap-2.5 px-3.5 py-3 transition-colors active:bg-muted/40 ${
                    isChecked ? "bg-primary/5" : ""
                  }`}
                >
                  <div
                    className="flex shrink-0 items-center gap-2 pt-0.5"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <label className="relative inline-flex h-5 w-5 cursor-pointer items-center justify-center">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() => toggleSelectOne(l.id)}
                        aria-label={`Pilih ${displayName}`}
                        className="sr-only"
                      />
                      <span
                        className={`flex h-4.5 w-4.5 items-center justify-center rounded-md border transition-colors ${
                          isChecked
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-muted-foreground/45 bg-background/60"
                        }`}
                      >
                        {isChecked && <Check className="h-3 w-3 stroke-[3]" />}
                      </span>
                    </label>
                    <LeadAvatar
                      name={displayName}
                      avatarUrl={l.avatar_url}
                      size="sm"
                    />
                  </div>

                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <span className="truncate text-[13px] font-semibold leading-tight text-foreground">
                          {displayName}
                        </span>
                        {l.contact_saved_at && (
                          <span
                            title="Tersimpan di kontak WA"
                            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500"
                          >
                            <Check className="h-2.5 w-2.5 stroke-[2.75]" />
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setInlineStatusLead(l);
                        }}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/80 bg-secondary/40 px-2 py-0.5 text-[10px] font-medium text-foreground active:scale-95"
                      >
                        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${LEAD_STATUS_DOT_COLORS[l.status]}`} />
                        <span className="max-w-[96px] truncate">{LEAD_STATUS_LABELS[l.status]}</span>
                        <ChevronDown className="h-2.5 w-2.5 shrink-0 text-muted-foreground" />
                      </button>
                    </div>

                    <div className="flex min-w-0 items-center gap-1.5 truncate text-[11px] text-muted-foreground">
                      <span className="truncate font-mono">+{l.phone}</span>
                      {(l.order_count ?? 0) > 0 && (
                        <>
                          <span className="text-border">&bull;</span>
                          <span className="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">
                            {l.order_count} order
                          </span>
                        </>
                      )}
                      <span className="text-border">&bull;</span>
                      <span
                        className={`shrink-0 font-medium ${
                          l.is_paused ? "text-rose-500" : "text-muted-foreground"
                        }`}
                      >
                        {l.is_paused ? "Dijeda" : "AI"}
                      </span>
                    </div>

                    {(locationSummary || l.shareloc_url) && (
                      <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground/90">
                        <MapPin className="h-3 w-3 shrink-0 opacity-75" />
                        <span className="min-w-0 flex-1 truncate">{locationSummary}</span>
                        {l.shareloc_url && (
                          <a
                            href={l.shareloc_url}
                            target="_blank"
                            rel="noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            className="inline-flex shrink-0 items-center gap-0.5 font-medium text-primary hover:underline"
                          >
                            Maps <ExternalLink className="h-2.5 w-2.5" />
                          </a>
                        )}
                      </div>
                    )}

                    <div
                      className="flex items-center justify-between gap-2 pt-1"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => setInlineLabelLead(l)}
                        className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-left"
                      >
                        {labelsList.length === 0 ? (
                          <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-border/80 px-2 py-0.5 text-[10px] text-muted-foreground">
                            <Tag className="h-2.5 w-2.5" /> Label
                          </span>
                        ) : (
                          <>
                            {labelsList.slice(0, 3).map((lb) => (
                              <span
                                key={lb.id}
                                className="inline-flex max-w-[106px] items-center gap-1 rounded-full border border-border/70 bg-secondary/50 px-1.5 py-0.5 text-[10px] text-foreground/90"
                              >
                                <span
                                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                                  style={{ backgroundColor: getLabelColorHex(lb.color) }}
                                />
                                <span className="truncate">{lb.name}</span>
                              </span>
                            ))}
                            {labelsList.length > 3 && (
                              <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                +{labelsList.length - 3}
                              </span>
                            )}
                          </>
                        )}
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setDrawerLeadId(l.id)}
                          className="h-6.5 gap-1 rounded-lg px-2 text-[11px] text-primary"
                        >
                          <MessageSquare className="h-3 w-3" />
                          Chat
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => void openCustomerDetail(l)}
                          className="h-6.5 gap-0.5 rounded-lg px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          Detail
                          <ChevronRight className="h-3 w-3" />
                        </Button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
        )}
      </div>

      {/* Mobile Floating Bulk Action Bar */}
      {selectedIds.length > 0 && (
        <div className="animate-sheet-up fixed inset-x-3 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-30 rounded-2xl border border-primary/30 bg-card/95 p-2.5 shadow-2xl backdrop-blur-md sm:hidden">
          <div className="mb-2 flex items-center justify-between gap-2 px-1">
            <span className="text-xs font-semibold text-primary">
              {selectedIds.length} pelanggan dipilih
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              className="text-xs font-medium text-muted-foreground hover:text-foreground"
            >
              Batal
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={bulkBusy}
              onClick={() => {
                setBulkStatusTarget("HISTORY_CHAT");
                setBulkStatusOpen(true);
              }}
              className="h-8 flex-1 gap-1 px-2 text-[11px]"
            >
              <Layers className="h-3.5 w-3.5" /> Status
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={bulkBusy || waLabels.length === 0}
              onClick={() => {
                setBulkLabelMode("assign");
                setBulkLabelTargetId((prev) =>
                  waLabels.some((lb) => lb.id === prev) ? prev : (waLabels[0]?.id ?? "")
                );
                setBulkLabelOpen(true);
              }}
              className="h-8 flex-1 gap-1 px-2 text-[11px]"
            >
              <Tag className="h-3.5 w-3.5" /> Label
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkSaveOpen(true)}
              className="h-8 flex-1 gap-1 px-2 text-[11px]"
            >
              <UserPlus className="h-3.5 w-3.5" /> Simpan
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkUnsaveOpen(true)}
              className="h-8 flex-1 gap-1 border-amber-500/40 px-2 text-[11px] text-amber-700 dark:text-amber-400"
            >
              <UserMinus className="h-3.5 w-3.5" /> Unsave
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={bulkBusy}
              onClick={() => setConfirmBulkDeleteOpen(true)}
              className="h-8 flex-1 gap-1 border-destructive/40 px-2 text-[11px] text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" /> Hapus
            </Button>
          </div>
        </div>
      )}

      {/* Pagination */}
      <TablePaginationBar
        page={page}
        totalPages={totalPages}
        totalItems={total}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={(next) => {
          setPageSize(next);
          setPage(1);
          localStorage.setItem("minai_contacts_page_size", String(next));
        }}
      />

      <LeadProfileModal
        selectedLead={selectedLead}
        setSelectedLead={setSelectedLead}
        confirmSingleSaveLead={confirmSingleSaveLead}
        setConfirmSingleSaveLead={setConfirmSingleSaveLead}
        detailOrders={detailOrders}
        detailMsgCount={detailMsgCount}
        loadingDetail={loadingDetail}
        savingProfile={savingProfile}
        savingLeadId={savingLeadId}
        formName={formName}
        setFormName={setFormName}
        formPhone={formPhone}
        setFormPhone={setFormPhone}
        formCity={formCity}
        setFormCity={setFormCity}
        formEmail={formEmail}
        setFormEmail={setFormEmail}
        formAddress={formAddress}
        setFormAddress={setFormAddress}
        formNotes={formNotes}
        setFormNotes={setFormNotes}
        formShareloc={formShareloc}
        setFormShareloc={setFormShareloc}
        handleSaveProfile={handleSaveProfile}
        handleSaveContact={handleSaveContact}
        confirmBulkSaveOpen={confirmBulkSaveOpen}
        setConfirmBulkSaveOpen={setConfirmBulkSaveOpen}
        bulkSaving={bulkSaving}
        selectedIds={selectedIds}
        handleBulkSaveContacts={handleBulkSaveContacts}
        onManualOrderCreated={(order, updatedLead) => {
          setDetailOrders((prev) => [order, ...prev]);
          setSelectedLead(updatedLead);
          setLeads((prev) =>
            prev.map((item) => (item.id === updatedLead.id ? { ...item, ...updatedLead } : item))
          );
          void fetchData();
        }}
        onOrderUpdated={(updatedOrder) => {
          setDetailOrders((prev) => prev.map((o) => (o.id === updatedOrder.id ? updatedOrder : o)));
          void fetchData();
        }}
        onOrderDeleted={(deletedOrderId) => {
          setDetailOrders((prev) => prev.filter((o) => o.id !== deletedOrderId));
          void fetchData();
        }}
      />

      <ChatQuickDrawer
        leadId={drawerLeadId}
        onClose={() => setDrawerLeadId(null)}
        onOpenInInbox={onOpenInInbox}
      />

      <ConfirmDialog
        open={confirmBulkUnsaveOpen}
        title={`Unsave ${selectedIds.length} Kontak WhatsApp?`}
        description="Kontak yang dipilih akan dihapus dari status tersimpan (dan buku alamat WA bila terhubung). Riwayat chat tetap aman."
        confirmLabel={`Ya, Unsave (${selectedIds.length})`}
        variant="default"
        loading={bulkUnsaving}
        onCancel={() => setConfirmBulkUnsaveOpen(false)}
        onConfirm={async () => {
          if (selectedIds.length === 0) return;
          setBulkUnsaving(true);
          let okCount = 0;
          let failCount = 0;
          try {
            for (const id of selectedIds) {
              try {
                const res = await api.unsaveLeadContact(id);
                okCount += 1;
                setLeads((prev) =>
                  prev.map((item) => (item.id === res.lead.id ? { ...item, ...res.lead } : item))
                );
                setSelectedLead((prev) =>
                  prev && prev.id === res.lead.id ? { ...prev, ...res.lead } : prev
                );
              } catch {
                failCount += 1;
              }
            }
            setConfirmBulkUnsaveOpen(false);
            setSelectedIds([]);
            toast({
              type: failCount > 0 ? "info" : "success",
              title: `${okCount} kontak di-unsave`,
              description: failCount > 0 ? `${failCount} kontak gagal di-unsave.` : undefined,
            });
          } finally {
            setBulkUnsaving(false);
          }
        }}
      />

      <ConfirmDialog
        open={confirmBulkDeleteOpen}
        title={`Hapus ${selectedIds.length} Data Kontak & Chat?`}
        description="Seluruh riwayat chat, label, dan data kontak yang dipilih akan dihapus permanen dari aplikasi."
        confirmLabel={`Ya, Hapus (${selectedIds.length})`}
        variant="danger"
        loading={bulkDeleting}
        onCancel={() => setConfirmBulkDeleteOpen(false)}
        onConfirm={async () => {
          if (selectedIds.length === 0) return;
          setBulkDeleting(true);
          let okCount = 0;
          let failCount = 0;
          const deletedSet = new Set<number>();
          try {
            for (const id of selectedIds) {
              try {
                await api.deleteLead(id);
                okCount += 1;
                deletedSet.add(id);
              } catch {
                failCount += 1;
              }
            }
            if (deletedSet.size > 0) {
              setLeads((prev) => prev.filter((item) => !deletedSet.has(item.id)));
              setSelectedLead((prev) => (prev && deletedSet.has(prev.id) ? null : prev));
              if (drawerLeadId && deletedSet.has(drawerLeadId)) setDrawerLeadId(null);
            }
            setConfirmBulkDeleteOpen(false);
            setSelectedIds([]);
            toast({
              type: failCount > 0 ? "info" : "success",
              title: `${okCount} data kontak dihapus`,
              description: failCount > 0 ? `${failCount} kontak gagal dihapus.` : undefined,
            });
            void fetchData();
          } finally {
            setBulkDeleting(false);
          }
        }}
      />

      {bulkStatusOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !bulkUpdatingStatus && setBulkStatusOpen(false)}
          >
            <div
              className="animate-sheet-up max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl pb-safe sm:rounded-2xl sm:p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold">
                    Ubah Status ({selectedIds.length} Kontak)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Pilih status baru untuk semua kontak yang dicentang.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkStatusOpen(false)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((st) => {
                  const active = bulkStatusTarget === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setBulkStatusTarget(st)}
                      className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs font-medium transition-colors ${
                        active
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background/60 text-foreground hover:bg-muted/60"
                      }`}
                    >
                      <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${LEAD_STATUS_DOT_COLORS[st]}`} />
                      <span className="truncate">{LEAD_STATUS_LABELS[st]}</span>
                    </button>
                  );
                })}
              </div>

              {bulkStatusTarget === "WHITELIST" && (
                <div className="mt-3 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-xs text-indigo-700 dark:text-indigo-300">
                  Mode Whitelist akan menonaktifkan AI, Follow-Up, dan CRM otomatis untuk kontak terpilih.
                </div>
              )}
              {bulkStatusTarget === "HISTORY_CHAT" && (
                <div className="mt-3 rounded-xl border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                  Status Arsip Chat mengecualikan kontak dari antrean Follow-Up &amp; statistik lead aktif sampai pelanggan mengirim chat baru lagi.
                </div>
              )}

              <div className="mt-4 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={bulkUpdatingStatus}
                  onClick={() => setBulkStatusOpen(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkUpdatingStatus}
                  onClick={() => void handleBulkUpdateStatus()}
                >
                  {bulkUpdatingStatus ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Check className="h-4 w-4" />
                  )}
                  Terapkan ke {selectedIds.length} Kontak
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {bulkLabelOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !bulkUpdatingLabel && setBulkLabelOpen(false)}
          >
            <div
              className="animate-sheet-up max-h-[85dvh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl pb-safe sm:rounded-2xl sm:p-5"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold">
                    Kelola Label WA ({selectedIds.length} Kontak)
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Sinkron 2 arah ke WhatsApp &amp; aturan pemicu CRM.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBulkLabelOpen(false)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-4">
                <SegmentedControl
                  value={bulkLabelMode}
                  onChange={(val) => setBulkLabelMode(val as "assign" | "remove")}
                  options={[
                    { value: "assign", label: "Pasang Label" },
                    { value: "remove", label: "Lepas Label" },
                  ]}
                />
              </div>

              <div className="mt-3 max-h-60 space-y-1.5 overflow-y-auto pr-1">
                {waLabels.map((lb) => {
                  const selected = bulkLabelTargetId === lb.id;
                  return (
                    <button
                      key={lb.id}
                      type="button"
                      onClick={() => setBulkLabelTargetId(lb.id)}
                      className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                        selected
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background/60 text-foreground hover:bg-muted/60"
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: getLabelColorHex(lb.color) }}
                        />
                        {lb.name}
                      </span>
                      {selected && <Check className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
              </div>

              <div className="mt-4 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={bulkUpdatingLabel}
                  onClick={() => setBulkLabelOpen(false)}
                >
                  Batal
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={bulkUpdatingLabel || !bulkLabelTargetId}
                  onClick={() => void handleBulkUpdateLabel()}
                >
                  {bulkUpdatingLabel ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Tag className="h-4 w-4" />
                  )}
                  {bulkLabelMode === "assign"
                    ? `Pasang ke ${selectedIds.length} Kontak`
                    : `Lepas dari ${selectedIds.length} Kontak`}
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {inlineStatusLead &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !updatingSingleStatus && setInlineStatusLead(null)}
          >
            <div
              className="animate-sheet-up max-h-[85dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl pb-safe sm:rounded-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
              <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">
                    Ubah Status: {inlineStatusLead.custom_name || inlineStatusLead.push_name || inlineStatusLead.phone}
                  </div>
                  <div className="text-[11px] text-muted-foreground">+{inlineStatusLead.phone}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setInlineStatusLead(null)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3 space-y-1">
                {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((st) => {
                  const isCurrent = inlineStatusLead.status === st;
                  return (
                    <button
                      key={st}
                      type="button"
                      disabled={updatingSingleStatus}
                      onClick={() => void handleInlineStatusChange(inlineStatusLead, st)}
                      className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                        isCurrent
                          ? "bg-primary/10 text-primary"
                          : "hover:bg-muted/70 text-foreground"
                      }`}
                    >
                      <span className="inline-flex items-center gap-2">
                        <span className={`h-2.5 w-2.5 rounded-full ${LEAD_STATUS_DOT_COLORS[st]}`} />
                        {LEAD_STATUS_LABELS[st]}
                      </span>
                      {isCurrent && <Check className="h-3.5 w-3.5" />}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>,
          document.body
        )}

      {inlineLabelLead &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => !togglingLabelId && setInlineLabelLead(null)}
          >
            <div
              className="animate-sheet-up max-h-[82dvh] w-full max-w-sm overflow-y-auto rounded-t-2xl border border-border bg-card p-4 text-card-foreground shadow-2xl pb-safe sm:rounded-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="mx-auto mb-2.5 h-1 w-10 rounded-full bg-muted-foreground/30 sm:hidden" />
              <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold">
                    Label WA: {inlineLabelLead.custom_name || inlineLabelLead.push_name || inlineLabelLead.phone}
                  </div>
                  <div className="text-[11px] text-muted-foreground">+{inlineLabelLead.phone}</div>
                </div>
                <button
                  type="button"
                  onClick={() => setInlineLabelLead(null)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="mt-3 max-h-64 space-y-1 overflow-y-auto">
                {waLabels.length === 0 ? (
                  <p className="py-4 text-center text-xs text-muted-foreground">
                    Belum ada label WA aktif. Klik "Sinkron Label WA" terlebih dahulu.
                  </p>
                ) : (
                  waLabels.map((lb) => {
                    const hasLabel = (inlineLabelLead.labels ?? []).some((x) => x.id === lb.id);
                    const loadingThis = togglingLabelId === lb.id;
                    return (
                      <button
                        key={lb.id}
                        type="button"
                        disabled={Boolean(togglingLabelId)}
                        onClick={() => void handleInlineToggleLabel(inlineLabelLead, lb.id, !hasLabel)}
                        className={`flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors ${
                          hasLabel
                            ? "bg-primary/10 text-primary"
                            : "hover:bg-muted/70 text-foreground"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          <span
                            className="h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: getLabelColorHex(lb.color) }}
                          />
                          {lb.name}
                        </span>
                        {loadingThis ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : hasLabel ? (
                          <Check className="h-3.5 w-3.5" />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body
        )}

      {mobileFilterSheetOpen &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end bg-black/55 sm:hidden"
            onClick={() => setMobileFilterSheetOpen(false)}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label="Filter Pelanggan"
              onClick={(e) => e.stopPropagation()}
              className="animate-sheet-up flex max-h-[85dvh] w-full flex-col rounded-t-2xl border-t border-border bg-card text-card-foreground shadow-2xl pb-safe"
            >
              <div className="mx-auto mt-2.5 h-1 w-10 rounded-full bg-muted-foreground/30" />
              <div className="flex items-center justify-between border-b border-border px-4 py-3">
                <h3 className="text-sm font-semibold">Filter &amp; Urutkan Pelanggan</h3>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs text-muted-foreground"
                    onClick={resetAllFilters}
                  >
                    Reset
                  </Button>
                  <button
                    type="button"
                    onClick={() => setMobileFilterSheetOpen(false)}
                    className="rounded-full p-1 text-muted-foreground hover:bg-accent"
                    aria-label="Tutup filter pelanggan"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>
              <div className="space-y-4 overflow-y-auto p-4 text-xs">
                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Rentang Tanggal
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { value: "today", label: "Hari Ini" },
                        { value: "7d", label: "7 Hari" },
                        { value: "30d", label: "30 Hari" },
                        { value: "all", label: "Semua" },
                        { value: "custom", label: "Custom" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setDateRange(opt.value);
                          setPage(1);
                        }}
                        className={`rounded-full border px-3 py-1.5 font-medium transition-colors ${
                          dateRange === opt.value
                            ? "border-primary bg-primary text-primary-foreground"
                            : "border-border bg-background text-muted-foreground"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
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

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Urutkan
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        { value: "newest", label: "Terbaru" },
                        { value: "oldest", label: "Terlama" },
                        { value: "name_asc", label: "Nama A–Z" },
                        { value: "most_orders", label: "Order Terbanyak" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setSortBy(opt.value);
                          setPage(1);
                        }}
                        className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                          sortBy === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {sortBy === opt.value && <Check className="h-3.5 w-3.5" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status Simpan WA
                  </p>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { value: "all", label: "Semua" },
                        { value: "unsaved", label: "Belum" },
                        { value: "saved", label: "Tersimpan" },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          setContactSavedFilter(opt.value);
                          setPage(1);
                        }}
                        className={`flex min-h-[38px] items-center justify-center rounded-xl border px-2 py-2 font-medium ${
                          contactSavedFilter === opt.value
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Status Prospek
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter("ALL");
                        setPage(1);
                      }}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        statusFilter === "ALL"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Semua Status</span>
                      {statusFilter === "ALL" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    {(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((st) => (
                      <button
                        key={st}
                        type="button"
                        onClick={() => {
                          setStatusFilter(st);
                          setPage(1);
                        }}
                        className={`flex min-h-[38px] items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-left font-medium ${
                          statusFilter === st
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span className={`h-2 w-2 shrink-0 rounded-full ${LEAD_STATUS_DOT_COLORS[st]}`} />
                          <span className="truncate">{LEAD_STATUS_LABELS[st]}</span>
                        </span>
                        {statusFilter === st && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Label WA
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setLabelFilter("ALL");
                        setPage(1);
                      }}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        labelFilter === "ALL"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Semua Label</span>
                      {labelFilter === "ALL" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setLabelFilter("NONE");
                        setPage(1);
                      }}
                      className={`flex min-h-[38px] items-center justify-between rounded-xl border px-3 py-2 font-medium ${
                        labelFilter === "NONE"
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border bg-background"
                      }`}
                    >
                      <span>Tanpa Label</span>
                      {labelFilter === "NONE" && <Check className="h-3.5 w-3.5" />}
                    </button>
                    {waLabels.map((lb) => (
                      <button
                        key={lb.id}
                        type="button"
                        onClick={() => {
                          setLabelFilter(lb.id);
                          setPage(1);
                        }}
                        className={`flex min-h-[38px] items-center justify-between gap-1.5 rounded-xl border px-3 py-2 text-left font-medium ${
                          labelFilter === lb.id
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-background"
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-1.5">
                          <span
                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                            style={{ backgroundColor: getLabelColorHex(lb.color) }}
                          />
                          <span className="truncate">{lb.name}</span>
                        </span>
                        {labelFilter === lb.id && <Check className="h-3.5 w-3.5 shrink-0" />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="border-t border-border p-3">
                <Button
                  type="button"
                  className="w-full"
                  onClick={() => setMobileFilterSheetOpen(false)}
                >
                  Terapkan Filter
                </Button>
              </div>
            </div>
          </div>,
          document.body
        )}

      <ImportLeadsModal
        open={importModalOpen}
        onClose={() => setImportModalOpen(false)}
        onImported={() => {
          void fetchData();
        }}
      />
    </div>
  );
});
