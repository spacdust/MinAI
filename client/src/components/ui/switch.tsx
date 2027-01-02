import { cn } from "@/lib/utils";

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  compactOnMobile?: boolean;
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  label,
  compactOnMobile = false,
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
        compactOnMobile ? "h-[18px] w-8 sm:h-6 sm:w-11" : "h-6 w-11",
        checked ? "bg-primary" : "bg-muted-foreground/30"
      )}
    >
      <span
        className={cn(
          "pointer-events-none block rounded-full bg-white shadow-xs transition-transform",
          compactOnMobile
            ? cn(
                "h-3.5 w-3.5 sm:h-5 sm:w-5",
                checked ? "translate-x-3.5 sm:translate-x-5" : "translate-x-0"
              )
            : cn("h-5 w-5", checked ? "translate-x-5" : "translate-x-0")
        )}
      />
    </button>
  );
}
