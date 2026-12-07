import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Clock,
  Megaphone,
  Repeat,
  ShoppingBag,
  TrendingUp,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { LeadAvatar } from "@/components/LeadAvatar";
import { LEAD_STATUS_DOT_COLORS, LEAD_STATUS_LABELS } from "@/utils/labels";
import type { DashboardStats, Lead, Order } from "@/types";

interface OverviewPageProps {
  leads: Lead[];
  orders: Order[];
  stats: DashboardStats | null;
  onOpenInbox: () => void;
  onOpenFollowUp?: () => void;
  onOpenCrm?: () => void;
}

export function OverviewPage({
  leads,
  orders,
  stats,
  onOpenInbox,
  onOpenFollowUp,
  onOpenCrm,
}: OverviewPageProps) {
  const totalLeads = stats?.totalLeads ?? leads.length;
  const prospectsCount =
    stats?.prospectsCount ??
    leads.filter((l) => ["ASKING", "INTERESTED", "CLOSING", "ORDERED"].includes(l.status)).length;
  const leadsToday = stats?.leadsToday ?? 0;
  const totalOrders = stats?.totalOrders ?? orders.length;
  const ordersToday = stats?.ordersToday ?? 0;
  const needHuman =
    (stats?.needHumanCount ?? leads.filter((l) => l.status === "NEED_HUMAN").length) +
    (stats?.crmNeedHumanCount ?? leads.filter((l) => l.status === "CRM_NEED_HUMAN").length);
  const pausedCount = stats?.pausedCount ?? leads.filter((l) => l.is_paused).length;
  const conversionRate =
    totalLeads > 0 ? ((totalOrders / totalLeads) * 100).toFixed(1) : "0.0";
  const recentLeads = leads
    .filter((l) => l.status !== "HISTORY_CHAT" && Boolean(l.last_message_preview))
    .slice(0, 5);
  const campaigns = stats?.campaigns ?? [];

  return (
    <div className="space-y-6">
      {/* KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <CardTitle className="text-sm font-medium text-muted-foreground">Chat Masuk Hari Ini</CardTitle>
            <div className="rounded-md bg-primary/10 p-2 text-primary">
              <Users className="h-4 w-4" />
            </div>
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-bold tabular-nums">{leadsToday}</div>
            <p className="mt-1 text-xs text-muted-foreground">
              Total chat: {totalLeads} &bull; Prospek: {prospectsCount}
            </p>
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
              {stats?.confirmedOrders ?? 0} pesanan selesai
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

      {/* Ringkasan Pilar Otomatisasi (Follow-Up & CRM) */}
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <div className="flex items-center gap-2">
              <div className="rounded-md bg-sky-500/10 p-2 text-sky-600 dark:text-sky-400">
                <Clock className="h-4 w-4" />
              </div>
              <div>
                <CardTitle className="text-sm">Follow-Up Prospek</CardTitle>
                <p className="text-[11px] text-muted-foreground">
                  Kejar prospek belum closing (30 hari terakhir)
                </p>
              </div>
            </div>
            <Badge variant={stats?.pillars?.followUpEnabled ? "default" : "secondary"}>
              {stats?.pillars?.followUpEnabled ? "AKTIF" : "NONAKTIF"}
            </Badge>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4 pt-2">
            <div className="grid flex-1 grid-cols-3 gap-2 text-center">
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums">
                  {stats?.pillars?.followUpQueue ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Antrean</div>
              </div>
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums">
                  {stats?.pillars?.followUpSent30d ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Terkirim</div>
              </div>
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {stats?.pillars?.followUpConverted30d ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Jadi Order</div>
              </div>
            </div>
            {onOpenFollowUp && (
              <Button size="sm" variant="outline" onClick={onOpenFollowUp}>
                Buka <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-2">
            <div className="flex items-center gap-2">
              <div className="rounded-md bg-emerald-500/10 p-2 text-emerald-600 dark:text-emerald-400">
                <Repeat className="h-4 w-4" />
              </div>
              <div>
                <CardTitle className="text-sm">CRM Repeat Order</CardTitle>
                <p className="text-[11px] text-muted-foreground">
                  Perawatan pelanggan 1–30 hari (30 hari terakhir)
                </p>
              </div>
            </div>
            <Badge variant={stats?.pillars?.crmEnabled ? "default" : "secondary"}>
              {stats?.pillars?.crmEnabled ? "AKTIF" : "NONAKTIF"}
            </Badge>
          </CardHeader>
          <CardContent className="flex items-center justify-between gap-4 pt-2">
            <div className="grid flex-1 grid-cols-3 gap-2 text-center">
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums">
                  {stats?.pillars?.crmActive ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Pelanggan</div>
              </div>
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums">
                  {stats?.pillars?.crmSent30d ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Terkirim</div>
              </div>
              <div className="rounded-md border border-border bg-secondary/15 p-2">
                <div className="text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                  {stats?.pillars?.crmConverted30d ?? 0}
                </div>
                <div className="text-[10px] text-muted-foreground">Repeat Order</div>
              </div>
            </div>
            {onOpenCrm && (
              <Button size="sm" variant="outline" onClick={onOpenCrm}>
                Buka <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Campaign Breakdown */}
      <Card>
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
                Data performa per kampanye iklan Facebook akan muncul setelah chat masuk.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-border text-sm">
              {campaigns.map((c) => (
                <div key={c.ad_title} className="flex items-center justify-between py-2.5">
                  <span className="truncate pr-4 font-medium">{c.ad_title}</span>
                  <div className="flex shrink-0 items-center gap-2">
                    <Badge variant="secondary" className="tabular-nums">
                      {c.lead_count} chat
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

      {/* Funnel Percakapan CS */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-primary" />
            <div>
              <CardTitle>Funnel Tahap Percakapan CS</CardTitle>
              <p className="text-xs text-muted-foreground">
                Sebaran posisi obrolan chat masuk aktif saat ini (di luar Riwayat Lama)
              </p>
            </div>
          </div>
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {totalLeads} chat aktif &bull; {prospectsCount} prospek
          </span>
        </CardHeader>
        <CardContent>
          {(() => {
            const f = stats?.funnel ?? {
              newLead: 0,
              asking: 0,
              interested: 0,
              closing: 0,
              ordered: 0,
              needHuman: 0,
            };
            const stages = [
              { key: "NEW_LEAD" as const, label: LEAD_STATUS_LABELS.NEW_LEAD, count: f.newLead },
              { key: "ASKING" as const, label: LEAD_STATUS_LABELS.ASKING, count: f.asking },
              { key: "INTERESTED" as const, label: LEAD_STATUS_LABELS.INTERESTED, count: f.interested },
              { key: "CLOSING" as const, label: LEAD_STATUS_LABELS.CLOSING, count: f.closing },
              { key: "ORDERED" as const, label: LEAD_STATUS_LABELS.ORDERED, count: f.ordered },
              { key: "NEED_HUMAN" as const, label: LEAD_STATUS_LABELS.NEED_HUMAN, count: f.needHuman },
            ];
            const denom = Math.max(1, totalLeads);
            return (
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {stages.map((st) => {
                  const pct = Math.round((st.count / denom) * 100);
                  return (
                    <div
                      key={st.key}
                      className="space-y-1.5 rounded-lg border border-border bg-secondary/15 p-3"
                    >
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="flex items-center gap-2 font-medium">
                          <span
                            className={`h-2.5 w-2.5 rounded-full ${LEAD_STATUS_DOT_COLORS[st.key]}`}
                          />
                          {st.label}
                        </span>
                        <span className="font-semibold tabular-nums">
                          {st.count}{" "}
                          <span className="font-normal text-muted-foreground">({pct}%)</span>
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full transition-all ${LEAD_STATUS_DOT_COLORS[st.key]}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </CardContent>
      </Card>

      {/* Recent Leads */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle>Chat Masuk Terbaru</CardTitle>
          <Button size="sm" variant="ghost" onClick={onOpenInbox}>
            Buka Kotak Masuk <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </CardHeader>
        <CardContent>
          {recentLeads.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-8 text-center">
              <Users className="h-8 w-8 text-muted-foreground/40" />
              <p className="text-sm font-medium text-muted-foreground">Belum ada chat masuk</p>
              <p className="max-w-xs text-xs text-muted-foreground">
                Chat baru yang masuk dari WhatsApp atau klik iklan Facebook akan tampil otomatis di sini.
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
