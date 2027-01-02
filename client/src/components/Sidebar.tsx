/// <reference types="vite/client" />
import { useState } from "react";
import { createPortal } from "react-dom";
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleDashed,
  Clock,
  Contact,
  Copy,
  LayoutDashboard,
  LogOut,
  Megaphone,
  MessageSquare,
  Moon,
  Pencil,
  Plus,
  Repeat,
  ScrollText,
  Settings,
  Sparkles,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { MinAiLogo } from "@/components/MinAiLogo";
import { Badge } from "@/components/ui/badge";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { CustomSelect } from "@/components/ui/custom-select";
import { Switch } from "@/components/ui/switch";
import { useBackHandler } from "@/lib/mobileBackNav";
import { cn } from "@/lib/utils";
import { WA_STATUS_LABELS } from "@/utils/labels";
import type { Account, NavTab, WaConnectionStatus } from "@/types";

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  accounts: Account[];
  activeAccountId: number;
  onSwitchAccount: (id: number) => void;
  onCreateAccount: (
    name: string,
    options?: { mode?: "fresh" | "copy"; copyFromAccountId?: number }
  ) => Promise<void>;
  onRenameAccount: (id: number, name: string) => Promise<void>;
  onDeleteAccount: (id: number) => Promise<void>;
  waStatus: WaConnectionStatus;
  waPhone?: string | null;
  llmReady?: boolean;
  llmBalanceText?: string | null;
  llmBalanceLow?: boolean;
  needHumanCount: number;
  crmNeedHumanCount?: number;
  unreadCount?: number;
  darkMode: boolean;
  onToggleDarkMode: (enabled: boolean) => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  authUsername?: string | null;
  onLogout?: () => void;
}

const NAV_SECTIONS: Array<{
  heading: string;
  items: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }>;
}> = [
  {
    heading: "Utama",
    items: [
      { id: "overview", label: "Ringkasan", icon: LayoutDashboard },
      { id: "inbox", label: "Kotak Masuk", icon: MessageSquare },
      { id: "leads", label: "Data Pelanggan", icon: Contact },
    ],
  },
  {
    heading: "Otomatisasi",
    items: [
      { id: "followup", label: "Follow-Up", icon: Clock },
      { id: "crm", label: "CRM", icon: Repeat },
      {
        id: "broadcast",
        label: "Broadcasting",
        icon: Megaphone,
      },
    ],
  },
  {
    heading: "Konfigurasi",
    items: [
      { id: "knowledge", label: "Produk & Aturan", icon: BookOpen },
      { id: "settings", label: "Pengaturan", icon: Settings },
      { id: "logs", label: "Log Aktivitas", icon: ScrollText },
    ],
  },
];

export function Sidebar({
  activeTab,
  onSelectTab,
  accounts,
  activeAccountId,
  onSwitchAccount,
  onCreateAccount,
  onRenameAccount,
  onDeleteAccount,
  waStatus,
  waPhone,
  llmReady = false,
  llmBalanceText = null,
  llmBalanceLow = false,
  needHumanCount,
  crmNeedHumanCount = 0,
  unreadCount = 0,
  darkMode,
  onToggleDarkMode,
  mobileOpen = false,
  onCloseMobile,
  authUsername,
  onLogout,
}: SidebarProps) {
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [addingAccount, setAddingAccount] = useState(false);
  const [newAccountName, setNewAccountName] = useState("");
  const [newAccountMode, setNewAccountMode] = useState<"fresh" | "copy">("fresh");
  const [copyFromId, setCopyFromId] = useState<number>(activeAccountId);
  const [editingAccountId, setEditingAccountId] = useState<number | null>(null);
  const [editingName, setEditingName] = useState("");
  const [submittingAccount, setSubmittingAccount] = useState(false);
  const [deleteTargetAcc, setDeleteTargetAcc] = useState<Account | null>(null);
  const [deletingAccount, setDeletingAccount] = useState(false);

  useBackHandler(addingAccount, () => {
    if (!submittingAccount) setAddingAccount(false);
  });

  const activeAccount =
    accounts.find((a) => a.id === activeAccountId) ?? accounts[0] ?? null;

  return (
    <>
      <div
        onClick={onCloseMobile}
        aria-hidden={!mobileOpen}
        className={cn(
          "fixed inset-0 z-40 bg-black/55 transition-opacity duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] xl:hidden",
          mobileOpen ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0"
        )}
      />
      <aside
        className={cn(
          "fixed inset-y-0 left-0 z-50 flex w-64 shrink-0 flex-col border-r border-border bg-card transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform xl:static xl:translate-x-0",
          mobileOpen ? "translate-x-0 shadow-2xl" : "-translate-x-full"
        )}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-3">
            <MinAiLogo className="h-9 w-9 shrink-0 shadow-xs" />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold">MinAI</h1>
              <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  className={cn(
                    "h-2 w-2 rounded-full",
                    waStatus === "connected"
                      ? "bg-emerald-500"
                      : waStatus === "qr" || waStatus === "connecting"
                        ? "bg-amber-500"
                        : "bg-rose-500"
                  )}
                />
                <span>{WA_STATUS_LABELS[waStatus]}</span>
              </div>
            </div>
          </div>
          {onCloseMobile && (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Tutup menu navigasi"
              className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground xl:hidden"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

      {/* Multi-Account WhatsApp Switcher */}
      <div className="border-b border-border px-3 py-2.5">
        <button
          type="button"
          onClick={() => setAccountMenuOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-secondary/30 px-2.5 py-2 text-left transition-colors hover:bg-secondary/60"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span
                className={cn(
                  "h-2 w-2 shrink-0 rounded-full",
                  waStatus === "connected"
                    ? "bg-emerald-500"
                    : waStatus === "qr" || waStatus === "connecting"
                      ? "bg-amber-500"
                      : "bg-rose-500"
                )}
              />
              <span className="truncate text-xs font-semibold text-foreground">
                {activeAccount?.name ?? "Akun Utama"}
              </span>
            </div>
            <p className="truncate pl-3.5 text-[10px] text-muted-foreground">
              {waPhone ? `+${waPhone}` : "Belum terhubung"}
            </p>
          </div>
          <ChevronDown
            className={cn(
              "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
              accountMenuOpen && "rotate-180"
            )}
          />
        </button>

        {accountMenuOpen && (
          <div className="mt-2 space-y-1.5 rounded-lg border border-border bg-background p-2 shadow-xs">
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {accounts.map((acc) => {
                const accStatus =
                  acc.id === activeAccountId
                    ? waStatus
                    : (acc.waState?.status ?? "disconnected");
                const accPhone =
                  acc.id === activeAccountId ? waPhone : acc.waState?.phone;
                const isActive = acc.id === activeAccountId;

                if (editingAccountId === acc.id) {
                  return (
                    <form
                      key={acc.id}
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!editingName.trim()) return;
                        setSubmittingAccount(true);
                        try {
                          await onRenameAccount(acc.id, editingName.trim());
                          setEditingAccountId(null);
                        } finally {
                          setSubmittingAccount(false);
                        }
                      }}
                      className="flex items-center gap-1"
                    >
                      <input
                        type="text"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs"
                        autoFocus
                      />
                      <button
                        type="submit"
                        disabled={submittingAccount}
                        className="rounded p-1 text-primary hover:bg-accent"
                        title="Simpan"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingAccountId(null)}
                        className="rounded p-1 text-muted-foreground hover:bg-accent"
                        title="Batal"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  );
                }

                return (
                  <div
                    key={acc.id}
                    className={cn(
                      "group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs transition-colors",
                      isActive
                        ? "bg-primary/10 text-primary"
                        : "hover:bg-accent text-foreground"
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onSwitchAccount(acc.id);
                        setAccountMenuOpen(false);
                      }}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <span
                        className={cn(
                          "h-2 w-2 shrink-0 rounded-full",
                          accStatus === "connected"
                            ? "bg-emerald-500"
                            : accStatus === "qr" || accStatus === "connecting"
                              ? "bg-amber-500"
                              : "bg-rose-500"
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-medium">{acc.name}</div>
                        {accPhone && (
                          <div className="truncate text-[10px] text-muted-foreground">
                            +{accPhone}
                          </div>
                        )}
                      </div>
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5 opacity-70 group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAccountId(acc.id);
                          setEditingName(acc.name);
                        }}
                        className="rounded p-1 text-muted-foreground hover:bg-background hover:text-foreground"
                        title="Ubah nama akun"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      {accounts.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setDeleteTargetAcc(acc)}
                          className="rounded p-1 text-muted-foreground hover:bg-background hover:text-destructive"
                          title="Hapus akun"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => {
                setCopyFromId(activeAccountId);
                setNewAccountMode("fresh");
                setNewAccountName("");
                setAccountMenuOpen(false);
                setAddingAccount(true);
              }}
              className="flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-border py-1.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
            >
              <Plus className="h-3.5 w-3.5" />
              Tambah Nomor WA
            </button>
          </div>
        )}
      </div>

      {addingAccount &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="animate-backdrop-fade fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4"
            onClick={() => {
              if (!submittingAccount) setAddingAccount(false);
            }}
          >
            <form
              onClick={(e) => e.stopPropagation()}
              onSubmit={async (e) => {
                e.preventDefault();
                if (!newAccountName.trim()) return;
                setSubmittingAccount(true);
                try {
                  await onCreateAccount(newAccountName.trim(), {
                    mode: newAccountMode,
                    copyFromAccountId: newAccountMode === "copy" ? copyFromId : undefined,
                  });
                  setNewAccountName("");
                  setNewAccountMode("fresh");
                  setAddingAccount(false);
                } finally {
                  setSubmittingAccount(false);
                }
              }}
              className="animate-sheet-up sm:animate-popover-up w-full max-w-md rounded-t-2xl border border-border bg-card pb-[max(0.5rem,env(safe-area-inset-bottom))] shadow-xl sm:rounded-xl sm:pb-0"
            >
              <div className="flex items-start justify-between border-b border-border px-5 py-4">
                <div>
                  <h3 className="text-base font-semibold text-foreground">
                    Tambah Nomor WhatsApp
                  </h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Setiap nomor memiliki chat, data pelanggan, dan sesi WA terpisah.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={submittingAccount}
                  onClick={() => setAddingAccount(false)}
                  className="rounded-md p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-4 p-5">
                <div className="space-y-1.5">
                  <label className="text-xs font-medium text-foreground">
                    Nama / Label Nomor
                  </label>
                  <input
                    type="text"
                    placeholder="Contoh: CS 2 - Admin Promo"
                    value={newAccountName}
                    onChange={(e) => setNewAccountName(e.target.value)}
                    className="h-8 w-full rounded-lg border border-input bg-background px-3 text-[13px] outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 sm:h-9 sm:text-sm"
                    autoFocus
                    required
                  />
                </div>

                <div className="space-y-2">
                  <label className="text-xs font-medium text-foreground">
                    Pengaturan Awal
                  </label>
                  <div className="grid gap-2.5 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setNewAccountMode("fresh")}
                      className={cn(
                        "flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-all",
                        newAccountMode === "fresh"
                          ? "border-primary bg-primary/8 ring-2 ring-primary/20"
                          : "border-border bg-background hover:bg-accent/50"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Sparkles
                          className={cn(
                            "h-3.5 w-3.5",
                            newAccountMode === "fresh" ? "text-primary" : "text-muted-foreground"
                          )}
                        />
                        Mulai Fresh
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        Setelan awal bersih. Follow-Up, CRM, &amp; Auto-Label kosong/nonaktif.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setNewAccountMode("copy");
                        if (!accounts.some((a) => a.id === copyFromId) && accounts[0]) {
                          setCopyFromId(accounts[0].id);
                        }
                      }}
                      className={cn(
                        "flex flex-col items-start gap-1.5 rounded-lg border p-3 text-left transition-all",
                        newAccountMode === "copy"
                          ? "border-primary bg-primary/8 ring-2 ring-primary/20"
                          : "border-border bg-background hover:bg-accent/50"
                      )}
                    >
                      <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                        <Copy
                          className={cn(
                            "h-3.5 w-3.5",
                            newAccountMode === "copy" ? "text-primary" : "text-muted-foreground"
                          )}
                        />
                        Salin Pengaturan
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        Duplikat aturan Follow-Up, CRM, Label, &amp; kontrol bot dari akun lain.
                      </p>
                    </button>
                  </div>
                </div>

                {newAccountMode === "copy" && accounts.length > 0 && (
                  <div className="space-y-1.5">
                    <label className="text-xs font-medium text-foreground">
                      Salin Pengaturan Dari
                    </label>
                    <CustomSelect
                      value={String(copyFromId)}
                      onChange={(val) => setCopyFromId(Number(val))}
                      className="h-9 w-full px-3 text-sm"
                      options={accounts.map((a) => ({
                        value: String(a.id),
                        label: `${a.name}${a.waState?.phone ? ` (+${a.waState.phone})` : ""}`,
                      }))}
                    />
                  </div>
                )}

                <p className="rounded-lg bg-muted/60 px-3 py-2 text-[11px] text-muted-foreground">
                  API Key &amp; Model AI tetap dipakai bersama oleh semua nomor agar hemat konfigurasi.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3.5">
                <button
                  type="button"
                  disabled={submittingAccount}
                  onClick={() => setAddingAccount(false)}
                  className="rounded-lg border border-border px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-accent"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={submittingAccount || !newAccountName.trim()}
                  className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:opacity-50"
                >
                  {submittingAccount ? "Membuat..." : "Buat & Hubungkan"}
                </button>
              </div>
            </form>
          </div>,
          document.body
        )}

      <nav className="min-h-0 flex-1 space-y-3 overflow-y-auto p-2.5 sm:space-y-4 sm:p-3">
        {NAV_SECTIONS.map((section) => (
          <div key={section.heading} className="space-y-1">
            <div className="px-3 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/70">
              {section.heading}
            </div>
            {section.items.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectTab(item.id);
                    onCloseMobile?.();
                  }}
                  className={cn(
                    "flex w-full items-center justify-between rounded-md px-3 py-2 text-sm font-medium transition-colors",
                    active
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="h-4 w-4" />
                    {item.label}
                  </span>
                  {item.id === "inbox" && (unreadCount > 0 || needHumanCount > 0 || crmNeedHumanCount > 0) && (
                    <span className="flex items-center gap-1">
                      {unreadCount > 0 && (
                        <Badge
                          className="h-5 border-transparent bg-emerald-600 px-1.5 text-[10px] text-white tabular-nums hover:bg-emerald-600/90"
                          title={`Chat Belum Dibaca: ${unreadCount}`}
                        >
                          {unreadCount}
                        </Badge>
                      )}
                      {needHumanCount > 0 && (
                        <Badge
                          variant="destructive"
                          className="h-5 px-1.5 text-[10px] tabular-nums"
                          title={`Butuh Admin (Lead): ${needHumanCount}`}
                        >
                          {needHumanCount}
                        </Badge>
                      )}
                      {crmNeedHumanCount > 0 && (
                        <Badge
                          className="h-5 border-transparent bg-orange-500 px-1.5 text-[10px] text-white tabular-nums hover:bg-orange-500/90"
                          title={`CRM Butuh Admin: ${crmNeedHumanCount}`}
                        >
                          {crmNeedHumanCount}
                        </Badge>
                      )}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-border p-2.5 sm:space-y-3 sm:p-3.5">
        <div className="space-y-1.5 rounded-lg border border-border bg-secondary/20 p-2.5 text-[11px]">
          <div className="font-semibold text-foreground">Kesiapan Bot</div>
          <button
            type="button"
            onClick={() => onSelectTab("settings")}
            className="flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
          >
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {waStatus === "connected" ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <CircleDashed className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              )}
              WhatsApp
            </span>
            <span className={waStatus === "connected" ? "font-medium text-primary" : "text-amber-600"}>
              {waStatus === "connected" ? waPhone || "Aktif" : "Hubungkan"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("settings")}
            className="flex w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-accent"
          >
            <span className="flex items-center gap-1.5 text-muted-foreground">
              {llmReady ? (
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
              ) : (
                <CircleDashed className="h-3.5 w-3.5 shrink-0 text-amber-500" />
              )}
              API AI
            </span>
            <span
              className={
                !llmReady
                  ? "text-amber-600"
                  : llmBalanceLow
                    ? "font-semibold text-amber-600 dark:text-amber-400"
                    : "font-medium text-primary"
              }
              title={llmBalanceText ? `Sisa saldo AI: ${llmBalanceText}` : undefined}
            >
              {!llmReady ? "Atur" : llmBalanceText || "Siap"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => onSelectTab("knowledge")}
            className="hidden w-full items-center justify-between gap-2 rounded px-1 py-0.5 text-left hover:bg-accent sm:flex"
          >
            <span className="flex items-center gap-1.5 text-muted-foreground">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-primary" />
              Produk &amp; Aturan
            </span>
            <span className="font-medium text-muted-foreground">Kelola</span>
          </button>
        </div>

        <div className="flex items-center justify-between px-0.5">
          <span className="flex items-center gap-2 text-xs font-medium text-foreground">
            {darkMode ? <Moon className="h-3.5 w-3.5" /> : <Sun className="h-3.5 w-3.5" />}
            Mode Gelap
          </span>
          <Switch
            checked={darkMode}
            onCheckedChange={onToggleDarkMode}
            label="Aktifkan mode gelap"
          />
        </div>
        {onLogout && (
          <button
            type="button"
            onClick={onLogout}
            className="flex w-full items-center justify-between rounded-md border border-border/70 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive"
          >
            <span className="flex items-center gap-2 truncate">
              <LogOut className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Keluar{authUsername ? ` (${authUsername})` : ""}</span>
            </span>
          </button>
        )}
      </div>
      </aside>
      <ConfirmDialog
        open={Boolean(deleteTargetAcc)}
        title={`Hapus Akun "${deleteTargetAcc?.name ?? ""}"?`}
        description="Seluruh chat, data pelanggan, log aktivitas, dan pengaturan akun WhatsApp ini akan dihapus permanen."
        confirmLabel="Ya, Hapus Akun"
        variant="danger"
        loading={deletingAccount}
        onCancel={() => setDeleteTargetAcc(null)}
        onConfirm={async () => {
          if (!deleteTargetAcc) return;
          setDeletingAccount(true);
          try {
            await onDeleteAccount(deleteTargetAcc.id);
            setDeleteTargetAcc(null);
          } finally {
            setDeletingAccount(false);
          }
        }}
      />
    </>
  );
}
