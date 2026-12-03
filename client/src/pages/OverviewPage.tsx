import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  CircleDashed,
  Megaphone,
  ShoppingBag,
  TrendingUp,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LeadAvatar } from "@/components/LeadAvatar";
import { LEAD_STATUS_LABELS } from "@/utils/labels";
import type { DashboardStats, Lead, Order, WaStatusSnapshot } from "@/types";

interface OverviewPageProps {
  waState: WaStatusSnapshot;
  leads: Lead[];
  orders: Order[];
  stats: DashboardStats | null;
  llmReady: boolean;
  onOpenSettings: () => void;
  onOpenKnowledge: () => void;
  onOpenInbox: () => void;
}

export function OverviewPage({
  waState,
  leads,
  orders,
  stats,
  llmReady,
  onOpenSettings,
  onOpenKnowledge,
  onOpenInbox,
}: OverviewPageProps) {
  const totalLeads = stats?.totalLeads ?? leads.length;
  const leadsToday = stats?.leadsToday ?? 0;
  const totalOrders = stats?.totalOrders ?? orders.length;
  const ordersToday = stats?.ordersToday ?? 0;
  const needHuman = stats?.needHumanCount ?? leads.filter((l) => l.status === "NEED_HUMAN").length;
  const pausedCount = stats?.pausedCount ?? leads.filter((l) => l.is_paused).length;
  const conversionRate =
    totalLeads > 0 ? ((totalOrders / totalLeads) * 100).toFixed(1) : "0.0";
  const recentLeads = leads.slice(0, 5);
  const campaigns = stats?.campaigns ?? [];

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Prospek Hari Ini</CardTitle>
            <div className="rounded-md bg-primary/10 p-2 text-primary">
              <Users className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{leadsToday}</div>
            <p className="mt-1 text-xs text-muted-foreground">Total tersimpan: {totalLeads} prospek</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Pesanan Hari Ini</CardTitle>
            <div className="rounded-md bg-primary/10 p-2 text-primary">
              <ShoppingBag className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{ordersToday}</div>
            <p className="mt-1 text-xs text-muted-foreground">Total pesanan: {totalOrders}</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">
              Tingkat Konversi
            </CardTitle>
            <div className="rounded-md bg-primary/10 p-2 text-primary">
              <TrendingUp className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{conversionRate}%</div>
            <p className="mt-1 text-xs text-muted-foreground">
              {stats?.confirmedOrders ?? 0} pesanan dikonfirmasi
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Butuh Admin</CardTitle>
            <div className="rounded-md bg-amber-500/10 p-2 text-amber-500">
              <AlertTriangle className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{needHuman}</div>
            <p className="mt-1 text-xs text-muted-foreground">{pausedCount} chat sedang dijeda</p>
          </CardContent>
        </Card>
      </div>

      {/* Checklist + Campaign Breakdown */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-5">
          <CardHeader>
            <CardTitle>Daftar Periksa Kesiapan Bot</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="flex items-center justify-between rounded-lg border border-border p-3">
              <div className="flex items-center gap-2.5">
                {waState.status === "connected" ? (
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-amber-500" />
                )}
                <div>
                  <p className="text-sm font-medium">Koneksi WhatsApp</p>
                  <p className="text-xs text-muted-foreground">
                    {waState.status === "connected"
                      ? `Aktif (${waState.phone ?? "-"})`
                      : "Perlu pindai kode QR di Pengaturan"}
                  </p>
                </div>
              </div>
              {waState.status !== "connected" && (
                <Button size="sm" variant="outline" onClick={onOpenSettings}>
                  Hubungkan
                </Button>
              )}
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border p-3">
              <div className="flex items-center gap-2.5">
                {llmReady ? (
                  <CheckCircle2 className="h-4 w-4 text-primary" />
                ) : (
                  <CircleDashed className="h-4 w-4 text-amber-500" />
                )}
                <div>
                  <p className="text-sm font-medium">Kunci API AI (DeepSeek)</p>
                  <p className="text-xs text-muted-foreground">
                    {llmReady ? "Terkonfigurasi & siap membalas" : "Kunci API belum diisi"}
                  </p>
                </div>
              </div>
              {!llmReady && (
                <Button size="sm" variant="outline" onClick={onOpenSettings}>
                  Atur Kunci
                </Button>
              )}
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border p-3">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="h-4 w-4 text-primary" />
                <div>
                  <p className="text-sm font-medium">Pengetahuan Produk &amp; Aturan</p>
                  <p className="text-xs text-muted-foreground">
                    Sesuaikan katalog, harga promo, dan tanya-jawab toko Anda
                  </p>
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={onOpenKnowledge}>
                Kelola
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="lg:col-span-7">
          <CardHeader className="flex flex-row items-center justify-between">
            <div className="flex items-center gap-2">
              <Megaphone className="h-4 w-4 text-primary" />
              <CardTitle>Performa Sumber / Kampanye Iklan FB</CardTitle>
            </div>
          </CardHeader>
          <CardContent>
            {campaigns.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
                <Megaphone className="h-7 w-7 text-muted-foreground/40" />
                <p className="text-xs text-muted-foreground">
                  Data performa per kampanye iklan Facebook akan muncul setelah prospek masuk.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-border text-sm">
                {campaigns.map((c) => (
                  <div key={c.ad_title} className="flex items-center justify-between py-2.5">
                    <span className="truncate pr-4 font-medium">{c.ad_title}</span>
                    <div className="flex shrink-0 items-center gap-2">
                      <Badge variant="secondary" className="tabular-nums">
                        {c.lead_count} prospek
                      </Badge>
                      <Badge variant="default" className="tabular-nums">
                        {c.ordered_count} pesanan
                      </Badge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Recent Leads */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Prospek Masuk Terbaru</CardTitle>
          <Button size="sm" variant="ghost" onClick={onOpenInbox}>
            Buka Kotak Masuk <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardHeader>
        <CardContent>
          {recentLeads.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
              <Users className="h-8 w-8 text-muted-foreground/40" />
              <p className="text-sm font-medium text-muted-foreground">Belum ada prospek masuk</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                Calon pembeli yang masuk dari WhatsApp atau klik iklan Facebook akan tampil otomatis di sini.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border">
              {recentLeads.map((lead) => (
                <div key={lead.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <LeadAvatar
                      name={lead.custom_name || lead.push_name || lead.phone}
                      avatarUrl={lead.avatar_url}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">
                        {lead.custom_name || lead.push_name || lead.phone}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {lead.ad_title ? `Iklan FB: ${lead.ad_title}` : lead.phone}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant="outline" className="text-[10px]">
                      {LEAD_STATUS_LABELS[lead.status]}
                    </Badge>
                    <Badge variant={lead.is_paused ? "destructive" : "secondary"} className="text-[10px]">
                      {lead.is_paused ? "Dijeda" : "AI"}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
