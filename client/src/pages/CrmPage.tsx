import { useCallback, useEffect, useState } from "react";
import {
  CalendarClock,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Trash2,
  Upload,
  UserPlus,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import { getSocket } from "@/lib/socket";
import { api } from "@/services/api";
import type { CrmContact, WaLabel } from "@/types";

interface CrmLayer {
  id: string;
  delayDays: number;
  mode: "manual" | "ai";
  message: string;
}

const DEFAULT_CRM_LAYERS: CrmLayer[] = [
  {
    id: "crm-1",
    delayDays: 1,
    mode: "manual",
    message: "Halo Kak {nama} 😊 Paket duriannya sudah sampai dengan baik? Semoga suka ya Kak! 🙏🏻",
  },
  {
    id: "crm-2",
    delayDays: 5,
    mode: "manual",
    message:
      "Halo Kak {nama}, stok durian kupas hari ini lagi bagus banget loh 🍈 Kalau mau repeat order kabari aja ya Kak!",
  },
  {
    id: "crm-3",
    delayDays: 15,
    mode: "manual",
    message:
      "Halo Kak {nama} 😊 Sudah 2 mingguan nih sejak order terakhir, ada rencana mau order durian lagi untuk keluarga?",
  },
  {
    id: "crm-4",
    delayDays: 30,
    mode: "manual",
    message:
      "Halo Kak {nama}, kangen durian kupas Super Montong? Hari ini ready kirim Same Day & masih free ongkir Jabodetabek ya Kak 🚚✨",
  },
];

function parseImportedFileText(filename: string, text: string): Array<{ phone: string; name?: string }> {
  const lower = filename.toLowerCase();
  const items: Array<{ phone: string; name?: string }> = [];

  if (lower.endsWith(".vcf")) {
    const cards = text.split(/END:VCARD/i);
    for (const card of cards) {
      const fnMatch = card.match(/^FN(?:;[^:]*)?:(.+)$/im);
      const telMatch = card.match(/^TEL(?:;[^:]*)?:(.+)$/im);
      const phone = telMatch?.[1]?.trim() ?? "";
      const name = fnMatch?.[1]?.trim() ?? "";
      if (phone) items.push({ phone, name });
    }
    return items;
  }

  // CSV or plain lines (supports "name,phone" or "phone,name" or "phone")
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (i === 0 && /phone|nomor|nama|hp/i.test(line)) continue; // skip header
    const parts = line.split(/[;,\t]/).map((p) => p.replace(/^["']|["']$/g, "").trim());
    if (parts.length === 1) {
      if (/\d{8,}/.test(parts[0])) items.push({ phone: parts[0] });
    } else if (parts.length >= 2) {
      const firstIsPhone = /^\+?\d[\d\s\-()]{7,}$/.test(parts[0]);
      if (firstIsPhone) {
        items.push({ phone: parts[0], name: parts[1] });
      } else {
        items.push({ name: parts[0], phone: parts[1] });
      }
    }
  }
  return items;
}

function formatDateShort(iso: string): string {
  const d = new Date(iso.includes("T") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("id-ID", { day: "2-digit", month: "short", year: "numeric" });
}

export function CrmPage() {
  const { toast } = useToast();
  const [subTab, setSubTab] = useState<"contacts" | "schedule">("contacts");

  // Contacts state
  const [contacts, setContacts] = useState<CrmContact[]>([]);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "paused">("all");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [adding, setAdding] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [sendingId, setSendingId] = useState<number | null>(null);

  // Schedule state
  const [autoCrmEnabled, setAutoCrmEnabled] = useState(false);
  const [crmCooldownSec, setCrmCooldownSec] = useState("12");
  const [autoCrmHoursEnabled, setAutoCrmHoursEnabled] = useState(true);
  const [crmStartTime, setCrmStartTime] = useState("08:00");
  const [crmEndTime, setCrmEndTime] = useState("21:00");
  const [waLabels, setWaLabels] = useState<WaLabel[]>([]);
  const [autoOrderLabel, setAutoOrderLabel] = useState("");
  const [crmRequireLabel, setCrmRequireLabel] = useState("");
  const [crmApplyLabel, setCrmApplyLabel] = useState("");
  const [crmLayers, setCrmLayers] = useState<CrmLayer[]>(DEFAULT_CRM_LAYERS);
  const [savingRules, setSavingRules] = useState(false);

  const fetchContacts = useCallback(async () => {
    try {
      const res = await api.getCrmContacts({ search: search || undefined, filter });
      setContacts(res.contacts);
    } catch {
      // ignore
    }
  }, [search, filter]);

  useEffect(() => {
    void fetchContacts();
  }, [fetchContacts]);

  useEffect(() => {
    const applySettings = (settings: Record<string, string>) => {
      setAutoCrmEnabled(settings.auto_crm_enabled === "true");
      if (settings.auto_crm_cooldown_seconds) {
        setCrmCooldownSec(settings.auto_crm_cooldown_seconds);
      }
      setAutoCrmHoursEnabled(settings.auto_crm_hours_enabled !== "false");
      if (settings.auto_crm_start_time) {
        setCrmStartTime(settings.auto_crm_start_time);
      }
      if (settings.auto_crm_end_time) {
        setCrmEndTime(settings.auto_crm_end_time);
      }
      setAutoOrderLabel(settings.auto_label_on_order_name ?? "");
      setCrmRequireLabel(settings.auto_crm_require_label ?? "");
      setCrmApplyLabel(settings.auto_crm_apply_label_name ?? "");
      if (settings.auto_crm_rules) {
        try {
          const parsed = JSON.parse(settings.auto_crm_rules) as Array<Partial<CrmLayer>>;
          if (Array.isArray(parsed) && parsed.length > 0) {
            setCrmLayers(
              parsed.map((item, idx) => ({
                id: String(item.id ?? `crm-${idx + 1}`),
                delayDays: Math.min(30, Math.max(1, Number(item.delayDays ?? 1) || 1)),
                mode: item.mode === "ai" ? "ai" : "manual",
                message: String(item.message ?? ""),
              }))
            );
          }
        } catch {
          // keep defaults
        }
      }
    };

    const syncMeta = () => {
      void api.getSettings().then(({ settings }) => applySettings(settings)).catch(() => {});
      void api.getLabels().then((res) => setWaLabels(res.labels)).catch(() => {});
    };

    syncMeta();

    const socket = getSocket();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const scheduleContactsRefresh = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        void fetchContacts();
      }, 200);
    };

    const onLabelsUpdated = ({ labels }: { labels: WaLabel[] }) => {
      setWaLabels(labels);
    };
    const onSettingsUpdated = ({ settings }: { settings: Record<string, string> }) => {
      applySettings(settings);
    };
    const onConnect = () => {
      scheduleContactsRefresh();
      syncMeta();
    };

    socket.on("crm:updated", scheduleContactsRefresh);
    socket.on("order:created", scheduleContactsRefresh);
    socket.on("labels:updated", onLabelsUpdated);
    socket.on("settings:updated", onSettingsUpdated);
    socket.on("connect", onConnect);

    return () => {
      if (timer) clearTimeout(timer);
      socket.off("crm:updated", scheduleContactsRefresh);
      socket.off("order:created", scheduleContactsRefresh);
      socket.off("labels:updated", onLabelsUpdated);
      socket.off("settings:updated", onSettingsUpdated);
      socket.off("connect", onConnect);
    };
  }, [fetchContacts]);

  const handleAddContact = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newPhone.trim()) return;
    setAdding(true);
    try {
      await api.createCrmContact(newName.trim(), newPhone.trim());
      setNewName("");
      setNewPhone("");
      await fetchContacts();
      toast({ type: "success", title: "Kontak CRM ditambahkan" });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menambah kontak",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setAdding(false);
    }
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseImportedFileText(file.name, text);
      if (parsed.length === 0) {
        toast({
          type: "error",
          title: "Tidak ada kontak terbaca",
          description: "Pastikan format file .vcf atau .csv berisi nomor telepon yang valid.",
        });
        return;
      }
      const res = await api.importCrmContacts(parsed);
      await fetchContacts();
      toast({
        type: "success",
        title: "Import kontak selesai",
        description: `${res.added} kontak baru ditambahkan, ${res.updated} diperbarui.`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal import kontak",
        description: err instanceof Error ? err.message : undefined,
      });
    }
  };

  const handleSyncOrders = async () => {
    setSyncing(true);
    try {
      const res = await api.syncCrmFromOrders();
      await fetchContacts();
      toast({
        type: "success",
        title: "Sinkronisasi pesanan selesai",
        description:
          res.synced > 0
            ? `${res.synced} pelanggan dari Pesanan Masuk ditambahkan ke CRM.`
            : "Semua pelanggan dari Pesanan Masuk sudah ada di CRM.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal sinkronisasi",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSyncing(false);
    }
  };

  const handleSaveRules = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingRules(true);
    try {
      const cleanLayers = crmLayers
        .map((l) => ({
          id: l.id,
          delayDays: Math.min(30, Math.max(1, Number(l.delayDays) || 1)),
          mode: l.mode,
          message: l.message.trim(),
        }))
        .filter((l) => l.mode === "ai" || l.message.length > 0)
        .sort((a, b) => a.delayDays - b.delayDays);

      await api.updateSettings({
        auto_crm_enabled: String(autoCrmEnabled),
        auto_crm_cooldown_seconds: String(
          Math.min(120, Math.max(5, Number(crmCooldownSec) || 12))
        ),
        auto_crm_hours_enabled: String(autoCrmHoursEnabled),
        auto_crm_start_time: crmStartTime || "08:00",
        auto_crm_end_time: crmEndTime || "21:00",
        auto_label_on_order_name: autoOrderLabel,
        auto_crm_require_label: crmRequireLabel,
        auto_crm_apply_label_name: crmApplyLabel,
        auto_crm_rules: JSON.stringify(cleanLayers),
      });
      setCrmLayers(cleanLayers);
      toast({
        type: "success",
        title: "Pengaturan CRM disimpan",
        description: "Jadwal & pesan CRM 1–30 hari langsung aktif.",
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan CRM",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSavingRules(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          value={subTab}
          onChange={setSubTab}
          options={[
            { value: "contacts", label: "Daftar Pelanggan CRM" },
            { value: "schedule", label: "Jadwal & Pesan (1–30 Hari)" },
          ]}
        />

        <div className="flex items-center gap-2">
          <Badge variant={autoCrmEnabled ? "default" : "secondary"}>
            {autoCrmEnabled ? "CRM Otomatis: AKTIF" : "CRM Otomatis: NONAKTIF"}
          </Badge>
        </div>
      </div>

      {subTab === "contacts" ? (
        <div className="space-y-4">
          <Card>
            <CardContent className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-[220px]">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Cari nama atau nomor WA..."
                    className="pl-8"
                  />
                </div>
                <SegmentedControl
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "all", label: "Semua" },
                    { value: "active", label: "Aktif" },
                    { value: "paused", label: "Nonaktif" },
                  ]}
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={syncing}
                  onClick={() => void handleSyncOrders()}
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${syncing ? "animate-spin" : ""}`} />
                  Sinkron dari Pesanan
                </Button>

                <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input bg-background px-3 text-xs font-medium hover:bg-accent">
                  <Upload className="h-3.5 w-3.5 text-muted-foreground" />
                  <span>Import (.vcf / .csv)</span>
                  <input
                    type="file"
                    accept=".vcf,.csv,.txt"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void handleImportFile(f);
                    }}
                  />
                </label>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="py-3">
              <form onSubmit={handleAddContact} className="flex flex-wrap items-end gap-2">
                <div className="min-w-[180px] flex-1 space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Nama Pelanggan</label>
                  <Input
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    placeholder="Contoh: Kak Rina"
                    className="h-8 text-xs"
                  />
                </div>
                <div className="min-w-[180px] flex-1 space-y-1">
                  <label className="text-xs font-medium text-muted-foreground">Nomor WhatsApp</label>
                  <Input
                    value={newPhone}
                    onChange={(e) => setNewPhone(e.target.value)}
                    placeholder="Contoh: 081234567890"
                    className="h-8 text-xs"
                  />
                </div>
                <Button type="submit" size="sm" disabled={adding || !newPhone.trim()}>
                  <UserPlus className="h-3.5 w-3.5" />
                  {adding ? "Menambah..." : "Tambah Kontak"}
                </Button>
              </form>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="h-4 w-4 text-primary" />
                <CardTitle>Daftar Pelanggan CRM ({contacts.length})</CardTitle>
              </div>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs text-muted-foreground">
                  <tr>
                    <th className="py-2 pr-4">Pelanggan</th>
                    <th className="py-2 pr-4">No. WA</th>
                    <th className="py-2 pr-4">Sumber</th>
                    <th className="py-2 pr-4">Order / Masuk</th>
                    <th className="py-2 pr-4">Tahap CRM</th>
                    <th className="py-2 pr-4">Aktif</th>
                    <th className="py-2 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {contacts.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-muted-foreground">
                        Belum ada kontak CRM. Klik &ldquo;Sinkron dari Pesanan&rdquo; atau &ldquo;Import (.vcf / .csv)&rdquo;.
                      </td>
                    </tr>
                  ) : (
                    contacts.map((c) => (
                      <tr key={c.id}>
                        <td className="py-2.5 pr-4 font-medium">{c.name || "-"}</td>
                        <td className="py-2.5 pr-4 font-mono text-xs">{c.phone}</td>
                        <td className="py-2.5 pr-4">
                          <Badge variant="outline" className="text-[10px]">
                            {c.source === "order"
                              ? "Order"
                              : c.source === "import"
                                ? "Import"
                                : "Manual"}
                          </Badge>
                        </td>
                        <td className="py-2.5 pr-4 text-xs text-muted-foreground">
                          {formatDateShort(c.last_order_at)}
                        </td>
                        <td className="py-2.5 pr-4">
                          <span className="text-xs font-medium text-sky-600 dark:text-sky-400">
                            {c.crm_step > 0 ? `Layer #${c.crm_step}` : "Menunggu Layer #1"}
                          </span>
                        </td>
                        <td className="py-2.5 pr-4">
                          <Switch
                            checked={Boolean(c.crm_enabled)}
                            onCheckedChange={async (val) => {
                              const res = await api.updateCrmContact(c.id, { crm_enabled: val });
                              setContacts((prev) =>
                                prev.map((item) => (item.id === c.id ? res.contact : item))
                              );
                            }}
                          />
                        </td>
                        <td className="py-2.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={sendingId === c.id}
                              onClick={async () => {
                                setSendingId(c.id);
                                try {
                                  const res = await api.sendCrmContactNow(c.id);
                                  setContacts((prev) =>
                                    prev.map((item) => (item.id === c.id ? res.contact : item))
                                  );
                                  toast({
                                    type: "success",
                                    title: "Pesan CRM terkirim",
                                    description: `Dikirim ke ${c.name || c.phone}.`,
                                  });
                                } catch (err) {
                                  toast({
                                    type: "error",
                                    title: "Gagal mengirim CRM",
                                    description: err instanceof Error ? err.message : undefined,
                                  });
                                } finally {
                                  setSendingId(null);
                                }
                              }}
                              className="h-7 px-2 text-xs"
                              title="Kirim layer CRM berikutnya sekarang"
                            >
                              <Send className="h-3 w-3" />
                              {sendingId === c.id ? "..." : "Kirim"}
                            </Button>
                            <button
                              type="button"
                              title="Hapus kontak CRM"
                              onClick={async () => {
                                await api.deleteCrmContact(c.id);
                                setContacts((prev) => prev.filter((item) => item.id !== c.id));
                              }}
                              className="rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </div>
      ) : (
        <form onSubmit={handleSaveRules} className="max-w-3xl space-y-4">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <CalendarClock className="h-4 w-4 text-primary" />
                <div>
                  <CardTitle>CRM Repeat Order Terjadwal (1–30 Hari)</CardTitle>
                  <p className="text-xs text-muted-foreground">
                    Kirim pesan berkala otomatis ke pelanggan yang sudah pernah order atau diimpor ke CRM.
                  </p>
                </div>
              </div>
              <Switch checked={autoCrmEnabled} onCheckedChange={setAutoCrmEnabled} />
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <label className="text-xs font-medium">Jeda Aman Antar Pesan CRM (detik)</label>
                  <Input
                    type="number"
                    min={5}
                    max={120}
                    value={crmCooldownSec}
                    onChange={(e) => setCrmCooldownSec(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <p className="text-[11px] text-muted-foreground">
                    Rekomendasi: 10–20 detik. Tetap mendahulukan balasan chat aktif CS.
                  </p>
                </div>

                <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-medium">Jam Kirim CRM (WIB)</p>
                      <p className="text-[11px] text-muted-foreground">
                        Batasi pengiriman pesan CRM otomatis agar hanya berjalan di jam aktif WIB.
                      </p>
                    </div>
                    <Switch
                      checked={autoCrmHoursEnabled}
                      onCheckedChange={setAutoCrmHoursEnabled}
                    />
                  </div>
                  {autoCrmHoursEnabled && (
                    <div className="grid grid-cols-2 gap-2 pt-1">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium">Mulai (WIB)</label>
                        <Input
                          type="time"
                          value={crmStartTime}
                          onChange={(e) => setCrmStartTime(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium">Selesai (WIB)</label>
                        <Input
                          type="time"
                          value={crmEndTime}
                          onChange={(e) => setCrmEndTime(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-3 rounded-lg border border-border bg-secondary/15 p-3.5">
                <div>
                  <p className="text-xs font-semibold">Auto-Labeling &amp; Trigger Daftar WA</p>
                  <p className="text-[11px] text-muted-foreground">
                    Hubungkan alur Order &amp; CRM dengan Daftar/Label WhatsApp Business Anda.
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      1. Label Saat Order Masuk
                    </label>
                    <select
                      value={autoOrderLabel}
                      onChange={(e) => setAutoOrderLabel(e.target.value)}
                      className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="">Tidak otomatis</option>
                      {waLabels.map((lb) => (
                        <option key={lb.id} value={lb.name}>
                          {lb.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      2. Syarat Label Mulai CRM (Order)
                    </label>
                    <select
                      value={crmRequireLabel}
                      onChange={(e) => setCrmRequireLabel(e.target.value)}
                      className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="">Semua order (tanpa syarat label)</option>
                      {waLabels.map((lb) => (
                        <option key={lb.id} value={lb.name}>
                          Wajib label: {lb.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      3. Label Saat CRM Layer #1 Terkirim
                    </label>
                    <select
                      value={crmApplyLabel}
                      onChange={(e) => setCrmApplyLabel(e.target.value)}
                      className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs"
                    >
                      <option value="">Tidak otomatis</option>
                      {waLabels.map((lb) => (
                        <option key={lb.id} value={lb.name}>
                          {lb.name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between border-t border-border pt-3">
                <span className="text-xs font-medium text-muted-foreground">
                  Total {crmLayers.length} layer CRM (urut otomatis berdasarkan hari)
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setCrmLayers((prev) => [
                      ...prev,
                      {
                        id: `crm-${Date.now().toString(36)}`,
                        delayDays: Math.min(30, (prev[prev.length - 1]?.delayDays ?? 0) + 5),
                        mode: "manual",
                        message:
                          "Halo Kak {nama} 😊 Stok durian kami lagi ready hari ini, mau repeat order lagi Kak?",
                      },
                    ])
                  }
                >
                  <Plus className="h-3.5 w-3.5" /> Tambah Layer CRM
                </Button>
              </div>

              <div className="space-y-3">
                {crmLayers.map((layer, idx) => (
                  <div
                    key={layer.id}
                    className="space-y-2.5 rounded-lg border border-border bg-secondary/20 p-3.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold">
                        Layer #{idx + 1} — Hari ke-{layer.delayDays}
                      </span>
                      {crmLayers.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setCrmLayers((prev) => prev.filter((item) => item.id !== layer.id))
                          }
                          className="inline-flex items-center gap-1 text-xs text-destructive hover:underline"
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Hapus
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-end gap-4">
                      <div className="w-36 space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Kirim di Hari ke- (1–30)
                        </label>
                        <Input
                          type="number"
                          min={1}
                          max={30}
                          value={layer.delayDays}
                          onChange={(e) => {
                            const val = Math.min(30, Math.max(1, Number(e.target.value) || 1));
                            setCrmLayers((prev) =>
                              prev.map((item) =>
                                item.id === layer.id ? { ...item, delayDays: val } : item
                              )
                            );
                          }}
                          className="h-8 text-xs"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-muted-foreground">
                          Mode Pesan
                        </label>
                        <div>
                          <SegmentedControl
                            value={layer.mode}
                            onChange={(val) =>
                              setCrmLayers((prev) =>
                                prev.map((item) =>
                                  item.id === layer.id ? { ...item, mode: val } : item
                                )
                              )
                            }
                            options={[
                              { value: "manual", label: "Manual (Template)" },
                              { value: "ai", label: "AI (Sesuai Konteks)" },
                            ]}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-muted-foreground">
                        {layer.mode === "ai" ? (
                          "Arahan / Fokus Pesan AI (opsional)"
                        ) : (
                          <>
                            Pesan Custom (gunakan <code>{"{nama}"}</code> untuk nama pelanggan)
                          </>
                        )}
                      </label>
                      <Textarea
                        value={layer.message}
                        onChange={(e) =>
                          setCrmLayers((prev) =>
                            prev.map((item) =>
                              item.id === layer.id ? { ...item, message: e.target.value } : item
                            )
                          )
                        }
                        className="min-h-[68px] text-xs"
                        placeholder={
                          layer.mode === "ai"
                            ? "Contoh: Sapa hangat dan tanyakan apakah ingin repeat order minggu ini..."
                            : "Halo Kak {nama}, ..."
                        }
                      />
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <Button type="submit" disabled={savingRules}>
            <Save className="h-4 w-4" />
            {savingRules ? "Menyimpan..." : "Simpan Pengaturan CRM"}
          </Button>
        </form>
      )}
    </div>
  );
}
