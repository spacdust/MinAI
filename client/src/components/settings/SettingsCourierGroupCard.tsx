import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Save, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { CustomSelect } from "@/components/ui/custom-select";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";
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
  const [groupJid, setGroupJid] = useState("");
  const [savedGroupName, setSavedGroupName] = useState("");
  const [autoForward, setAutoForward] = useState(false);
  const [template, setTemplate] = useState(DEFAULT_COURIER_TEMPLATE);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api
      .getSettings()
      .then((res) => {
        setGroupJid(res.settings?.courier_group_jid ?? "");
        setSavedGroupName(res.settings?.courier_group_name ?? "");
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

  const handleSave = async () => {
    setSaving(true);
    try {
      const selectedGroup = groups.find((g) => g.id === groupJid);
      const nextGroupName = selectedGroup?.subject || (groupJid ? savedGroupName : "");
      await api.updateSettings({
        courier_group_jid: groupJid,
        courier_group_name: nextGroupName,
        courier_group_auto_forward: String(autoForward),
        courier_group_template: template.trim() || DEFAULT_COURIER_TEMPLATE,
      });
      setSavedGroupName(nextGroupName);
      toast({ type: "success", title: "Pengaturan Grup Kurir disimpan" });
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

  const options = [
    { value: "", label: "-- Belum dipilih --" },
    ...groups.map((g) => ({ value: g.id, label: `${g.subject} (${g.size} anggota)` })),
    ...(groupJid && !groups.some((g) => g.id === groupJid)
      ? [
          {
            value: groupJid,
            label: savedGroupName
              ? `${savedGroupName} (${groupJid})`
              : `Grup tersimpan (${groupJid})`,
          },
        ]
      : []),
  ];

  return (
    <Card>
      <CardHeader className="flex flex-row items-start gap-2.5">
        <Users className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <div>
          <CardTitle>Grup WA Kurir &amp; Teruskan Order</CardTitle>
          <p className="mt-1 text-xs text-muted-foreground">
            Pilih grup WhatsApp kurir/operasional untuk menerima teruskan order otomatis atau manual dari Kotak Masuk.
          </p>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium">Grup WA Tujuan (Kurir)</label>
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
          <CustomSelect value={groupJid} onChange={setGroupJid} options={options} />
        </div>

        <div className="flex items-center justify-between rounded-md border border-border p-3">
          <div>
            <p className="text-sm font-medium">Auto-Teruskan Order Baru ke Grup Kurir</p>
            <p className="text-xs text-muted-foreground">
              Setiap pesanan baru (dari AI maupun input manual) otomatis dikirim ke grup kurir di atas.
            </p>
          </div>
          <Switch checked={autoForward} onCheckedChange={setAutoForward} />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium">Format Pesan Order ke Grup Kurir</label>
          <textarea
            rows={6}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs outline-none focus:border-primary"
          />
          <p className="text-[11px] text-muted-foreground">
            Placeholder: <code>{"{cs}"}</code>, <code>{"{nama}"}</code>, <code>{"{pembayaran}"}</code>,{" "}
            <code>{"{pesanan}"}</code>, <code>{"{nomor}"}</code>, <code>{"{alamat}"}</code>. Pin Sharelok (peta WA) dikirim otomatis terpisah setelah form order jika tersedia.
          </p>
        </div>

        <div className="flex justify-end">
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
            <Save className="h-3.5 w-3.5" />
            {saving ? "Menyimpan..." : "Simpan Pengaturan Grup"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
