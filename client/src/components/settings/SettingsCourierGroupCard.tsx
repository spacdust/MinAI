import { useEffect, useMemo, useState } from "react";
import { Check, Loader2, RefreshCw, Save, Search, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
import {
  parseCourierGroupsFromSettings,
  type CourierGroupTarget,
} from "@/lib/courierGroups";
import { api } from "@/services/api";

const DEFAULT_COURIER_TEMPLATE = [
  "📦 *ORDER BARU ({cs})*",
  "",
  "Nama Pemesan : {nama}",
  "Pembayaran : {pembayaran}",
  "Pesanan : {pesanan}",
  "No. Wa : {nomor}",
  "Alamat Lengkap : {alamat}",
].join("\n");

export function SettingsCourierGroupCard() {
  const { toast } = useToast();
  const [groups, setGroups] = useState<Array<{ id: string; subject: string; size: number }>>([]);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [selectedGroups, setSelectedGroups] = useState<CourierGroupTarget[]>([]);
  const [groupSearch, setGroupSearch] = useState("");
  const [autoForward, setAutoForward] = useState(false);
  const [template, setTemplate] = useState(DEFAULT_COURIER_TEMPLATE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => {
        setSelectedGroups(parseCourierGroupsFromSettings(res.settings));
        setAutoForward(res.settings?.courier_group_auto_forward === "true");
        const rawTpl = res.settings?.courier_group_template?.trim() || "";
        const cleanedTpl = rawTpl.replace(/\r?\nShareloc\s*:\s*\{shareloc\}\s*$/i, "").trim();
        setTemplate(cleanedTpl || DEFAULT_COURIER_TEMPLATE);
      })
      .catch(() => {});

    void api
      .getWaGroups()
      .then((res) => {
        setGroups(res.groups);
      })
      .catch(() => {});
  }, []);

  const handleLoadGroups = async () => {
    setLoadingGroups(true);
    try {
      const res = await api.getWaGroups();
      setGroups(res.groups);
      // Refresh saved group names from latest WhatsApp metadata
      setSelectedGroups((prev) =>
        prev.map((item) => {
          const fresh = res.groups.find((g) => g.id === item.jid);
          return fresh ? { jid: fresh.id, name: fresh.subject } : item;
        })
      );
      toast({
        type: "success",
        title: `${res.groups.length} grup WhatsApp dimuat`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal memuat grup WhatsApp",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setLoadingGroups(false);
    }
  };

  const toggleGroup = (jid: string, name: string) => {
    setSelectedGroups((prev) => {
      const exists = prev.some((g) => g.jid === jid);
      if (exists) {
        return prev.filter((g) => g.jid !== jid);
      }
      return [...prev, { jid, name: name || jid }];
    });
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const normalized = selectedGroups.map((item) => {
        const fresh = groups.find((g) => g.id === item.jid);
        return { jid: item.jid, name: fresh?.subject || item.name || item.jid };
      });
      await api.updateSettings({
        courier_groups: JSON.stringify(normalized),
        courier_group_jid: normalized[0]?.jid ?? "",
        courier_group_name: normalized[0]?.name ?? "",
        courier_group_auto_forward: String(autoForward),
        courier_group_template: template.trim() || DEFAULT_COURIER_TEMPLATE,
      });
      setSelectedGroups(normalized);
      toast({
        type: "success",
        title: "Pengaturan Grup Kurir disimpan",
        description: `${normalized.length} grup tujuan aktif`,
      });
    } catch (err) {
      toast({
        type: "error",
        title: "Gagal menyimpan pengaturan Grup Kurir",
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSaving(false);
    }
  };

  const mergedGroups = useMemo(() => {
    const byId = new Map<string, { id: string; subject: string; size?: number }>();
    for (const g of groups) {
      byId.set(g.id, { id: g.id, subject: g.subject, size: g.size });
    }
    for (const s of selectedGroups) {
      if (!byId.has(s.jid)) {
        byId.set(s.jid, { id: s.jid, subject: s.name || s.jid });
      }
    }
    const list = Array.from(byId.values());
    const q = groupSearch.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (g) => g.subject.toLowerCase().includes(q) || g.id.toLowerCase().includes(q)
    );
  }, [groups, selectedGroups, groupSearch]);

  const selectedSet = useMemo(
    () => new Set(selectedGroups.map((g) => g.jid)),
    [selectedGroups]
  );

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-2.5">
        <Users className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div>
          <CardTitle>Grup WA Kurir &amp; Teruskan Order</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Pilih satu atau lebih grup WhatsApp kurir/operasional. Saat meneruskan dari Kotak Masuk atau Profil Pelanggan, admin bisa memilih grup mana saja yang akan dikirimi.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <label className="text-xs font-medium">Grup WA Tujuan (Bisa Pilih Lebih dari 1)</label>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">
                {selectedGroups.length} dipilih
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={loadingGroups}
              onClick={() => void handleLoadGroups()}
              className="h-7 px-2.5 text-xs"
            >
              {loadingGroups ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              Muat Daftar Grup WA
            </Button>
          </div>

          {groups.length > 5 && (
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={groupSearch}
                onChange={(e) => setGroupSearch(e.target.value)}
                placeholder="Cari nama grup WhatsApp..."
                className="h-8 pl-8 text-xs"
              />
            </div>
          )}

          <div className="max-h-56 overflow-y-auto rounded-lg border border-border bg-background/50 p-1.5">
            {mergedGroups.length === 0 ? (
              <p className="px-2 py-4 text-center text-xs text-muted-foreground">
                {groupSearch.trim()
                  ? "Tidak ada grup yang cocok dengan pencarian."
                  : "Belum ada daftar grup WA. Klik 'Muat Daftar Grup WA' untuk mengambil daftar grup."}
              </p>
            ) : (
              <div className="space-y-1">
                {mergedGroups.map((g) => {
                  const checked = selectedSet.has(g.id);
                  const isPrimary = selectedGroups[0]?.jid === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => toggleGroup(g.id, g.subject)}
                      className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
                        checked
                          ? "bg-primary/10 text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                            checked
                              ? "border-primary bg-primary text-primary-foreground"
                              : "border-input bg-background"
                          }`}
                        >
                          {checked && <Check className="h-3 w-3" />}
                        </span>
                        <span className="truncate font-medium text-foreground">{g.subject}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                        {isPrimary && autoForward && (
                          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-600 dark:text-emerald-400">
                            Utama
                          </span>
                        )}
                        {g.size !== undefined ? `${g.size} anggota` : "Tersimpan"}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
          {selectedGroups.length > 0 && (
            <p className="text-[11px] text-muted-foreground">
              Grup terpilih: {selectedGroups.map((g) => g.name).join(", ")}
            </p>
          )}
        </div>

        <div className="flex items-center justify-between rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">Auto-Teruskan Order Baru ke Grup Kurir</p>
            <p className="text-xs text-muted-foreground">
              Setiap pesanan baru (dari AI maupun input manual) otomatis dikirim ke grup utama (grup pertama yang dipilih).
            </p>
          </div>
          <Switch compactOnMobile checked={autoForward} onCheckedChange={setAutoForward} />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium">Format Pesan Order ke Grup Kurir</label>
          <textarea
            rows={6}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-[13px] leading-snug outline-none focus:border-primary sm:text-xs"
          />
          <p className="text-[11px] text-muted-foreground">
            Placeholder: <code>{"{cs}"}</code>, <code>{"{nama}"}</code>, <code>{"{pembayaran}"}</code>,{" "}
            <code>{"{pesanan}"}</code>, <code>{"{nomor}"}</code>, <code>{"{alamat}"}</code>. Pin Sharelok (peta WA) dikirim otomatis terpisah setelah form order jika tersedia.
          </p>
        </div>

        <div className="flex justify-end">
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()} className="w-full sm:w-auto">
            <Save className="h-3.5 w-3.5" />
            {saving ? "Menyimpan..." : "Simpan Pengaturan Grup"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
