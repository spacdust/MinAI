/// <reference types="vite/client" />
import { useState } from "react";
import { Construction, FlaskConical, Lock, ShieldCheck } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useToast } from "@/components/ui/toast";

const DEV_CS_MODE_CONFIG_KEY = "minai_dev_cs_mode_config_v1";

interface DevCsModeConfig {
  enabled: boolean;
  adminPin: string;
  hideGlobalAiSwitches: boolean;
  hideDangerousInboxActions: boolean;
  allowOverviewInCsMode: boolean;
}

function loadDevCsModeConfig(): DevCsModeConfig {
  if (typeof window === "undefined") {
    return {
      enabled: false,
      adminPin: "1234",
      hideGlobalAiSwitches: true,
      hideDangerousInboxActions: true,
      allowOverviewInCsMode: false,
    };
  }
  try {
    const raw = window.localStorage.getItem(DEV_CS_MODE_CONFIG_KEY);
    if (!raw) throw new Error("empty");
    const parsed = JSON.parse(raw) as Partial<DevCsModeConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      adminPin: typeof parsed.adminPin === "string" ? parsed.adminPin : "1234",
      hideGlobalAiSwitches: parsed.hideGlobalAiSwitches !== false,
      hideDangerousInboxActions: parsed.hideDangerousInboxActions !== false,
      allowOverviewInCsMode: Boolean(parsed.allowOverviewInCsMode),
    };
  } catch {
    return {
      enabled: false,
      adminPin: "1234",
      hideGlobalAiSwitches: true,
      hideDangerousInboxActions: true,
      allowOverviewInCsMode: false,
    };
  }
}

export function SettingsDevModeTab() {
  const isDev = import.meta.env.DEV;
  const { toast } = useToast();
  const [config, setConfig] = useState<DevCsModeConfig>(() => loadDevCsModeConfig());

  if (!isDev) {
    return (
      <Card className="max-w-2xl border-dashed">
        <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
            <Lock className="h-6 w-6" />
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-center gap-2">
              <Construction className="h-4 w-4 text-amber-500" />
              <h3 className="text-base font-semibold">Dalam Pengembangan</h3>
            </div>
            <p className="max-w-md text-xs text-muted-foreground">
              Fitur ini sedang dalam tahap pengembangan dan dikunci pada versi build produksi.
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  const handleSaveDevConfig = () => {
    const cleanPin = config.adminPin.replace(/\D/g, "").slice(0, 6);
    if (cleanPin.length < 4) {
      toast({
        type: "error",
        title: "PIN Admin minimal 4 digit angka",
      });
      return;
    }
    const next = { ...config, adminPin: cleanPin };
    setConfig(next);
    window.localStorage.setItem(DEV_CS_MODE_CONFIG_KEY, JSON.stringify(next));
    toast({
      type: "success",
      title: "Konfigurasi Mode CS (Dev) disimpan",
      description: next.enabled
        ? `Mode CS aktif dengan PIN Admin ${cleanPin}.`
        : "Konfigurasi tersimpan (Mode CS nonaktif).",
    });
  };

  return (
    <Card className="max-w-3xl border-amber-500/30">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="h-5 w-5 text-primary" />
          <div>
            <div className="flex items-center gap-2">
              <CardTitle>Mode CS &amp; Akses (Preview)</CardTitle>
              <Badge variant="secondary" className="gap-1 bg-amber-500/15 text-amber-500 text-[10px]">
                <FlaskConical className="h-3 w-3" />
                DEV ONLY
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Hanya terbuka saat <code>npm run dev</code>. Pada hasil <code>build</code> produksi, halaman ini otomatis terkunci dan menampilkan &ldquo;Dalam Pengembangan&rdquo;.
            </p>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div>
            <p className="text-sm font-medium">Aktifkan Mode CS Terbatas</p>
            <p className="text-xs text-muted-foreground">
              Menyederhanakan menu dan menyembunyikan pengaturan sensitif untuk CS awam.
            </p>
          </div>
          <Switch
            checked={config.enabled}
            onCheckedChange={(enabled) => setConfig((prev) => ({ ...prev, enabled }))}
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-sm font-medium">PIN Admin (4–6 digit)</label>
          <Input
            type="password"
            inputMode="numeric"
            maxLength={6}
            value={config.adminPin}
            onChange={(e) =>
              setConfig((prev) => ({ ...prev, adminPin: e.target.value.replace(/\D/g, "") }))
            }
            placeholder="Contoh: 1234"
            className="max-w-xs"
          />
          <p className="text-xs text-muted-foreground">
            Diperlukan saat berpindah dari Mode CS kembali ke Mode Admin.
          </p>
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div>
            <p className="text-sm font-medium">Sembunyikan Switch AI Global di TopBar</p>
            <p className="text-xs text-muted-foreground">
              Mencegah CS mematikan AI Akuisisi / AI CRM secara tidak sengaja.
            </p>
          </div>
          <Switch
            checked={config.hideGlobalAiSwitches}
            onCheckedChange={(hideGlobalAiSwitches) =>
              setConfig((prev) => ({ ...prev, hideGlobalAiSwitches }))
            }
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div>
            <p className="text-sm font-medium">Sembunyikan Aksi Berisiko di Kotak Masuk</p>
            <p className="text-xs text-muted-foreground">
              Menyembunyikan tombol hapus chat &amp; jeda Follow-Up/CRM pada Mode CS.
            </p>
          </div>
          <Switch
            checked={config.hideDangerousInboxActions}
            onCheckedChange={(hideDangerousInboxActions) =>
              setConfig((prev) => ({ ...prev, hideDangerousInboxActions }))
            }
          />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border p-3">
          <div>
            <p className="text-sm font-medium">Izinkan Menu Ringkasan di Mode CS</p>
            <p className="text-xs text-muted-foreground">
              Jika mati, Mode CS hanya menampilkan Kotak Masuk dan Data Pelanggan.
            </p>
          </div>
          <Switch
            checked={config.allowOverviewInCsMode}
            onCheckedChange={(allowOverviewInCsMode) =>
              setConfig((prev) => ({ ...prev, allowOverviewInCsMode }))
            }
          />
        </div>

        <div className="flex justify-end pt-2">
          <Button type="button" size="sm" onClick={handleSaveDevConfig}>
            Simpan Konfigurasi Dev
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
