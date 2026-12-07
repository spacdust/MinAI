import { cn } from "@/lib/utils";

interface Time24InputProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"));

function parseTime24(value: string): [string, string] {
  const match = value.trim().match(/^(\d{1,2}):(\d{1,2})$/);
  if (!match) return ["08", "00"];
  const h = Math.min(23, Math.max(0, Number(match[1]) || 0));
  const m = Math.min(59, Math.max(0, Number(match[2]) || 0));
  return [String(h).padStart(2, "0"), String(m).padStart(2, "0")];
}

export function Time24Input({ value, onChange, className }: Time24InputProps) {
  const [hour, minute] = parseTime24(value);

  return (
    <div
      className={cn(
        "flex h-8 w-full items-center gap-1 rounded-md border border-input bg-background px-2 text-xs tabular-nums focus-within:ring-1 focus-within:ring-ring",
        className
      )}
    >
      <select
        aria-label="Jam (24 jam)"
        value={hour}
        onChange={(e) => onChange(`${e.target.value}:${minute}`)}
        className="w-full cursor-pointer bg-transparent text-center font-medium outline-none"
      >
        {HOURS.map((h) => (
          <option key={h} value={h} className="bg-popover text-popover-foreground">
            {h}
          </option>
        ))}
      </select>
      <span className="text-muted-foreground">:</span>
      <select
        aria-label="Menit"
        value={minute}
        onChange={(e) => onChange(`${hour}:${e.target.value}`)}
        className="w-full cursor-pointer bg-transparent text-center font-medium outline-none"
      >
        {MINUTES.map((m) => (
          <option key={m} value={m} className="bg-popover text-popover-foreground">
            {m}
          </option>
        ))}
      </select>
    </div>
  );
}
