/// <reference types="vite/client" />
import { useMemo, useState } from "react";
import { Construction, FlaskConical, Lock, Megaphone, Send, Users } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";
import type { Lead, WaLabel } from "@/types";

interface BroadcastPageProps {
  leads: Lead[];
  waLabels: WaLabel[];
}

export function BroadcastPage({ leads, waLabels }: BroadcastPageProps) {
  const isDev = import.meta.env.DEV;
  const { toast } = useToast();
  const [targetType, setTargetType] = useState<"all" | "label" | "manual">("all");
  const [selectedLabelId, setSelectedLabelId] = useState<string>(waLabels[0]?.id ?? "");
  const [manualPhones, setManualPhones] = useState("");
  const [messageText, setMessageText] = useState(
    "Halo Kak {nama} 😊 Ada promo spesial hari ini, yuk cek katalog kami!"
  );
  const [delaySeconds, setDelaySeconds] = useState(8);

  const audienceCount = useMemo(() => {
    const validLeads = leads.filter(
      (l) => !l.jid.endsWith("@g.us") && l.status !== "WHITELIST" && l.status !== "HISTORY_CHAT"
    );
    if (targetType === "all") return validLeads.length;
    if (targetType === "label") {
      if (!selectedLabelId) return 0;
      return validLeads.filter((l) => (l.labels ?? []).some((lb) => lb.id === selectedLabelId)).length;
    }
    return manualPhones
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean).length;
  }, [leads, targetType, selectedLabelId, manualPhones]);

  if (!isDev) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center p-4">
        <Card className="w-full max-w-lg border-dashed">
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
                Fitur Broadcasting sedang dalam tahap pengembangan dan dikunci pada versi build produksi.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="max-w-3xl border-amber-500/30">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <Megaphone className="h-5 w-5 text-primary" />
            <div>
              <div className="flex items-center gap-2">
                <CardTitle>Broadcasting WhatsApp</CardTitle>
                <Badge variant="secondary" className="gap-1 bg-amber-500/15 text-amber-500 text-[10px]">
                  <FlaskConical className="h-3 w-3" />
                  DEV ONLY
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                Mode pengembangan (<code>npm run dev</code>). Di build produksi halaman ini terkunci sebagai &ldquo;Dalam Pengembangan&rdquo;.
              </p>
            </div>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Target Penerima</label>
              <select
                value={targetType}
                onChange={(e) => setTargetType(e.target.value as typeof targetType)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
              >
                <option value="all">Semua Pelanggan Aktif</option>
                <option value="label">Berdasarkan Label WA</option>
                <option value="manual">Daftar Nomor Manual</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium">Jeda Kirim Anti-Banned (detik)</label>
              <Input
                type="number"
                min={3}
                max={120}
                value={delaySeconds}
                onChange={(e) => setDelaySeconds(Math.max(3, Number(e.target.value) || 8))}
                className="h-9 text-xs"
              />
            </div>
          </div>

          {targetType === "label" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Pilih Label WA</label>
              <select
                value={selectedLabelId}
                onChange={(e) => setSelectedLabelId(e.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs"
              >
                {waLabels.length === 0 ? (
                  <option value="">Belum ada label</option>
                ) : (
                  waLabels.map((lb) => (
                    <option key={lb.id} value={lb.id}>
                      {lb.name}
                    </option>
                  ))
                )}
              </select>
            </div>
          )}

          {targetType === "manual" && (
            <div className="space-y-1.5">
              <label className="text-xs font-medium">Daftar Nomor WA (pisahkan baris/koma)</label>
              <Textarea
                rows={3}
                value={manualPhones}
                onChange={(e) => setManualPhones(e.target.value)}
                placeholder={"6281234567890\n6289876543210"}
                className="text-xs"
              />
            </div>
          )}

          <div className="space-y-1.5">
            <label className="text-xs font-medium">Isi Pesan Broadcast</label>
            <Textarea
              rows={4}
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              placeholder="Gunakan {nama} untuk memanggil nama pelanggan..."
              className="text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-secondary/20 px-3 py-2.5">
            <div className="flex items-center gap-2 text-xs">
              <Users className="h-4 w-4 text-primary" />
              <span>
                Estimasi penerima: <strong>{audienceCount}</strong> kontak &bull; Estimasi waktu:{" "}
                <strong>~{Math.ceil((audienceCount * delaySeconds) / 60)} menit</strong>
              </span>
            </div>
            <Button
              type="button"
              size="sm"
              disabled={audienceCount === 0 || !messageText.trim()}
              onClick={() =>
                toast({
                  type: "info",
                  title: "Simulasi Broadcast (Dev Mode)",
                  description: `Siap mengirim ke ${audienceCount} kontak dengan jeda ${delaySeconds} detik/pesan.`,
                })
              }
            >
              <Send className="h-3.5 w-3.5" />
              Uji Broadcast (Dev)
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
