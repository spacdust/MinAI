import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CustomSelect } from "@/components/ui/custom-select";
import { ALLOWED_PAGE_SIZES } from "@/hooks/useViewport";

interface TablePaginationBarProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  compact?: boolean;
  className?: string;
}

const PAGE_SIZE_OPTIONS = ALLOWED_PAGE_SIZES.map((n) => ({
  value: String(n),
  label: String(n),
}));

export function TablePaginationBar({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  compact = false,
  className = "",
}: TablePaginationBarProps) {
  if (totalItems <= 0) return null;

  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground ${
        compact ? "px-1" : "gap-3"
      } ${className}`.trim()}
    >
      <div className="flex flex-wrap items-center gap-2 sm:gap-3">
        <span className="tabular-nums">
          Halaman <strong className="text-foreground">{page}</strong> dari{" "}
          <strong className="text-foreground">{totalPages}</strong> &bull; Total{" "}
          <strong className="text-foreground">{totalItems.toLocaleString("id-ID")}</strong> data
        </span>
        <div className="inline-flex items-center gap-1.5">
          <span>Tampilkan:</span>
          <CustomSelect
            value={String(pageSize)}
            onChange={(val) => {
              const next = Number(val);
              onPageSizeChange(
                (ALLOWED_PAGE_SIZES as readonly number[]).includes(next) ? next : 25
              );
            }}
            className="h-7 px-2"
            options={PAGE_SIZE_OPTIONS}
          />
        </div>
      </div>
      <div className="flex items-center gap-1.5 sm:gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page <= 1}
          onClick={() => onPageChange(Math.max(1, page - 1))}
          className={compact ? "h-7 px-2 text-xs" : undefined}
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          <span className={compact ? "hidden sm:inline" : undefined}>Sebelumnya</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={page >= totalPages}
          onClick={() => onPageChange(Math.min(totalPages, page + 1))}
          className={compact ? "h-7 px-2 text-xs" : undefined}
        >
          <span className={compact ? "hidden sm:inline" : undefined}>Berikutnya</span>
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
