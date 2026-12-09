import { CustomSelect } from "@/components/ui/custom-select";
import { cn } from "@/lib/utils";

interface Time24InputProps {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => {
  const val = String(i).padStart(2, "0");
  return { value: val, label: val };
});

const MINUTE_OPTIONS = Array.from({ length: 60 }, (_, i) => {
  const val = String(i).padStart(2, "0");
  return { value: val, label: val };
});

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
    <div className={cn("flex items-center gap-1.5 tabular-nums", className)}>
      <CustomSelect
        ariaLabel="Jam (24 jam)"
        value={hour}
        onChange={(h) => onChange(`${h}:${minute}`)}
        options={HOUR_OPTIONS}
        className="w-16 justify-center font-medium tabular-nums"
        menuClassName="min-w-[72px]"
      />
      <span className="text-xs font-semibold text-muted-foreground">:</span>
      <CustomSelect
        ariaLabel="Menit"
        value={minute}
        onChange={(m) => onChange(`${hour}:${m}`)}
        options={MINUTE_OPTIONS}
        className="w-16 justify-center font-medium tabular-nums"
        menuClassName="min-w-[72px]"
      />
    </div>
  );
}
