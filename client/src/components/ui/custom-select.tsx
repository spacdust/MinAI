import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown } from "lucide-react";
import { useBackHandler } from "@/lib/mobileBackNav";
import { cn } from "@/lib/utils";

export interface CustomSelectOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface CustomSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  placeholder?: string;
  className?: string;
  menuClassName?: string;
  disabled?: boolean;
  ariaLabel?: string;
  allowReselect?: boolean;
}

export function CustomSelect({
  value,
  onChange,
  options,
  placeholder = "Pilih...",
  className,
  menuClassName,
  disabled = false,
  ariaLabel,
  allowReselect = false,
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  useBackHandler(open, () => setOpen(false));
  const [coords, setCoords] = useState<{
    top: number;
    left: number;
    minWidth: number;
    openUp: boolean;
  }>({
    top: 0,
    left: 0,
    minWidth: 140,
    openUp: false,
  });

  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const selectedOption = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (btnRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const handleResize = () => setOpen(false);
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKey);
    window.addEventListener("resize", handleResize);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKey);
      window.removeEventListener("resize", handleResize);
    };
  }, [open]);

  const toggleOpen = () => {
    if (disabled) return;
    if (!open && btnRef.current) {
      const rect = btnRef.current.getBoundingClientRect();
      const estimatedHeight = Math.min(260, options.length * 42 + 16);
      const openUp =
        window.innerHeight - rect.bottom < estimatedHeight && rect.top > estimatedHeight;
      const targetWidth = Math.min(window.innerWidth - 16, Math.max(rect.width, 160));
      const clampedLeft = Math.max(
        8,
        Math.min(rect.left, window.innerWidth - targetWidth - 8)
      );
      setCoords({
        top: openUp ? rect.top - 6 : rect.bottom + 6,
        left: clampedLeft,
        minWidth: targetWidth,
        openUp,
      });
    }
    setOpen((v) => !v);
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-expanded={open}
        onClick={toggleOpen}
        className={cn(
          "inline-flex h-8 cursor-pointer items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/40 focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
          className
        )}
      >
        <span className="truncate">{selectedOption?.label ?? placeholder}</span>
        <ChevronDown
          className={cn(
            "h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180"
          )}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              minWidth: coords.minWidth,
              maxWidth: "calc(100vw - 16px)",
              transform: coords.openUp ? "translateY(-100%)" : undefined,
            }}
            className={cn(
              "animate-popover-up z-50 max-h-64 overflow-y-auto rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-xl",
              menuClassName
            )}
          >
            {options.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  disabled={opt.disabled}
                  onClick={() => {
                    if (opt.disabled) return;
                    setOpen(false);
                    if (!selected || allowReselect) {
                      onChange(opt.value);
                    }
                  }}
                  className={cn(
                    "flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                    selected
                      ? "bg-primary/10 font-semibold text-primary"
                      : "text-foreground hover:bg-muted"
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <span className="block truncate">{opt.label}</span>
                    {opt.description && (
                      <span className="block truncate text-[10px] font-normal text-muted-foreground">
                        {opt.description}
                      </span>
                    )}
                  </div>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </>
  );
}
