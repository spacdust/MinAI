import { cn } from "@/lib/utils";

interface AutomationChannelBadgeProps {
  channel?: "followup" | "crm" | "broadcast" | null;
  layer?: number | null;
}

export function AutomationChannelBadge({
  channel,
  layer,
}: AutomationChannelBadgeProps) {
  if (!channel) return null;
  if (channel !== "broadcast" && !layer) return null;

  const title =
    channel === "crm"
      ? `Pesan CRM Layer #${layer}`
      : channel === "broadcast"
        ? "Pesan dikirim dari Broadcast"
        : `Pesan Follow-Up Layer #${layer}`;

  const label =
    channel === "crm"
      ? `CRM #${layer}`
      : channel === "broadcast"
        ? "Broadcast"
        : `FU #${layer}`;

  return (
    <span
      title={title}
      className={cn(
        "inline-flex items-center rounded px-1.5 py-0.5 text-[9px] font-semibold leading-none shadow-2xs",
        channel === "crm"
          ? "bg-violet-600 text-white ring-1 ring-violet-200/45"
          : channel === "broadcast"
            ? "bg-amber-400 font-bold text-zinc-950 ring-1 ring-amber-200/70"
            : "bg-slate-900/90 text-sky-300 ring-1 ring-sky-300/50"
      )}
    >
      {label}
    </span>
  );
}
