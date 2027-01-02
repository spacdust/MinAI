import { useEffect, useState, type PointerEvent as ReactPointerEvent, type WheelEvent as ReactWheelEvent } from "react";
import { createPortal } from "react-dom";
import { Download, RotateCcw, X, ZoomIn, ZoomOut } from "lucide-react";
import { useBackHandler } from "@/lib/mobileBackNav";

interface ImageZoomModalProps {
  src: string | null;
  alt?: string;
  title?: string;
  onClose: () => void;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;

export function ImageZoomModal({ src, alt = "Preview gambar", title, onClose }: ImageZoomModalProps) {
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number; ox: number; oy: number } | null>(
    null
  );

  useBackHandler(Boolean(src), onClose);

  useEffect(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    setDragging(false);
    setDragOrigin(null);
  }, [src]);

  useEffect(() => {
    if (!src) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
      } else if (e.key === "+" || e.key === "=") {
        setZoom((z) => Math.min(MAX_ZOOM, Number((z + 0.4).toFixed(2))));
      } else if (e.key === "-") {
        setZoom((z) => {
          const next = Math.max(MIN_ZOOM, Number((z - 0.4).toFixed(2)));
          if (next === 1) setOffset({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === "0") {
        setZoom(1);
        setOffset({ x: 0, y: 0 });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [src, onClose]);

  if (!src || typeof document === "undefined") return null;

  const adjustZoom = (delta: number) => {
    setZoom((prev) => {
      const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number((prev + delta).toFixed(2))));
      if (next === 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const resetZoom = () => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  };

  const handleWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    adjustZoom(e.deltaY < 0 ? 0.25 : -0.25);
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (zoom <= 1) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
    setDragOrigin({ x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y });
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLImageElement>) => {
    if (!dragging || !dragOrigin) return;
    setOffset({
      x: dragOrigin.ox + (e.clientX - dragOrigin.x),
      y: dragOrigin.oy + (e.clientY - dragOrigin.y),
    });
  };

  const handlePointerUp = () => {
    setDragging(false);
    setDragOrigin(null);
  };

  return createPortal(
    <div
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label={title || alt}
      className="animate-backdrop-fade fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-xs"
    >
      {/* Top Toolbar */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-black/60 px-4 py-2.5 text-white"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold sm:text-sm">{title || alt}</p>
          <p className="text-[10px] text-white/60">
            Klik ganda / scroll untuk zoom &bull; Geser gambar saat diperbesar
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => adjustZoom(-0.4)}
            disabled={zoom <= MIN_ZOOM}
            aria-label="Perkecil gambar"
            title="Perkecil (-)"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-40"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-[48px] text-center text-xs font-semibold tabular-nums">
            {Math.round(zoom * 100)}%
          </span>
          <button
            type="button"
            onClick={() => adjustZoom(0.4)}
            disabled={zoom >= MAX_ZOOM}
            aria-label="Perbesar gambar"
            title="Perbesar (+)"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition-colors hover:bg-white/20 disabled:opacity-40"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={resetZoom}
            disabled={zoom === 1 && offset.x === 0 && offset.y === 0}
            aria-label="Reset ukuran gambar"
            title="Reset 100% (0)"
            className="flex h-8 items-center gap-1 rounded-lg border border-white/15 bg-white/10 px-2.5 text-xs font-medium text-white transition-colors hover:bg-white/20 disabled:opacity-40"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Reset</span>
          </button>
          <a
            href={src}
            download
            target="_blank"
            rel="noreferrer"
            title="Buka / unduh gambar asli"
            aria-label="Unduh gambar"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/15 bg-white/10 text-white transition-colors hover:bg-white/20"
          >
            <Download className="h-4 w-4" />
          </a>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup preview gambar"
            title="Tutup (Esc)"
            className="ml-1 flex h-8 w-8 items-center justify-center rounded-lg bg-white/15 text-white transition-colors hover:bg-rose-500/80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Interactive Zoom Viewport */}
      <div
        onWheel={handleWheel}
        className="flex flex-1 items-center justify-center overflow-hidden p-4"
      >
        <img
          src={src}
          alt={alt}
          onClick={(e) => e.stopPropagation()}
          onDoubleClick={(e) => {
            e.stopPropagation();
            if (zoom > 1) {
              resetZoom();
            } else {
              setZoom(2.2);
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          draggable={false}
          style={{
            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${zoom})`,
            transition: dragging ? "none" : "transform 160ms cubic-bezier(0.22, 1, 0.36, 1)",
          }}
          className={`max-h-[82vh] max-w-[92vw] select-none rounded-lg object-contain shadow-2xl ${
            zoom > 1
              ? dragging
                ? "cursor-grabbing"
                : "cursor-grab"
              : "cursor-zoom-in"
          }`}
        />
      </div>
    </div>,
    document.body
  );
}
