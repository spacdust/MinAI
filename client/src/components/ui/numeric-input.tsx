import * as React from "react";
import { Input } from "@/components/ui/input";

export interface NumericInputProps
  extends Omit<
    React.InputHTMLAttributes<HTMLInputElement>,
    "type" | "value" | "defaultValue" | "onChange"
  > {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  fallbackValue?: number;
}

/**
 * Controlled integer input that never snaps back mid-typing when cleared to empty or "0",
 * and cleanly clamps to [min, max] when blurred.
 */
export function NumericInput({
  value,
  onValueChange,
  min = 0,
  max,
  fallbackValue,
  onFocus,
  onBlur,
  ...props
}: NumericInputProps) {
  const [draft, setDraft] = React.useState<string>(() =>
    Number.isFinite(value) ? String(value) : ""
  );
  const focusedRef = React.useRef(false);

  React.useEffect(() => {
    if (!focusedRef.current) {
      setDraft(Number.isFinite(value) ? String(value) : "");
    }
  }, [value]);

  const clampValue = React.useCallback(
    (num: number): number => {
      let next = Math.floor(num);
      if (Number.isFinite(min)) next = Math.max(min, next);
      if (max !== undefined && Number.isFinite(max)) next = Math.min(max, next);
      return next;
    },
    [min, max]
  );

  return (
    <Input
      {...props}
      type="text"
      inputMode="numeric"
      pattern="[0-9]*"
      value={draft}
      onFocus={(e) => {
        focusedRef.current = true;
        onFocus?.(e);
      }}
      onChange={(e) => {
        const digitsOnly = e.target.value.replace(/\D+/g, "");
        setDraft(digitsOnly);
        if (digitsOnly === "") return;
        const parsed = Number(digitsOnly);
        if (!Number.isFinite(parsed)) return;
        const floored = Math.floor(parsed);
        if (floored < min) return;
        if (max !== undefined && floored > max) return;
        onValueChange(floored);
      }}
      onBlur={(e) => {
        focusedRef.current = false;
        const parsed = draft === "" ? NaN : Number(draft);
        const fallback = fallbackValue !== undefined ? fallbackValue : min;
        const finalVal = Number.isFinite(parsed)
          ? clampValue(parsed)
          : clampValue(fallback);
        setDraft(String(finalVal));
        if (finalVal !== value) {
          onValueChange(finalVal);
        }
        onBlur?.(e);
      }}
    />
  );
}
