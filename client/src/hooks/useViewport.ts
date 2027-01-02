import { useCallback, useEffect, useRef, useState } from "react";

export const ALLOWED_PAGE_SIZES = [15, 25, 50, 100] as const;

/**
 * Reads a persisted pagination page size and automatically resets stale/unbounded values
 * (such as legacy `5000` / "Semua") back to the paginated default.
 */
export function readSavedPageSize(storageKey: string, fallback = 25): number {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = window.localStorage.getItem(storageKey);
    const parsed = Number(raw);
    if ((ALLOWED_PAGE_SIZES as readonly number[]).includes(parsed)) {
      return parsed;
    }
    if (raw !== null) {
      window.localStorage.setItem(storageKey, String(fallback));
    }
  } catch {
    // ignore storage access issues
  }
  return fallback;
}

/**
 * Matches Tailwind `md:` (`min-width: 768px`) so desktop tables and mobile card lists
 * never mount simultaneously in the DOM.
 */
export function useIsDesktopMd(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === "undefined") return true;
    return window.matchMedia?.("(min-width: 768px)")?.matches ?? window.innerWidth >= 768;
  });

  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(min-width: 768px)");
    const onChange = () => setIsDesktop(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return isDesktop;
}

/**
 * Progressive row windowing for large page sizes (e.g. "Semua") so rendering
 * thousands of rows never locks Chrome's main thread or starves paint tiles.
 */
export function useProgressiveRenderLimit(
  totalCount: number,
  enabled: boolean,
  resetKey: string,
  initialLimit = 60,
  step = 60
): {
  limit: number;
  hasMore: boolean;
  sentinelRef: (el: HTMLDivElement | null) => void;
  showMore: () => void;
} {
  const [limit, setLimit] = useState(initialLimit);
  const observerRef = useRef<IntersectionObserver | null>(null);

  useEffect(() => {
    setLimit(initialLimit);
  }, [enabled, resetKey, initialLimit]);

  const showMore = useCallback(() => {
    setLimit((prev) => prev + step);
  }, [step]);

  const sentinelRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
      if (!el || !enabled || typeof IntersectionObserver === "undefined") return;
      const obs = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            setLimit((prev) => (prev < totalCount ? Math.min(totalCount, prev + step) : prev));
          }
        },
        { rootMargin: "240px 0px" }
      );
      obs.observe(el);
      observerRef.current = obs;
    },
    [enabled, totalCount, step]
  );

  useEffect(() => {
    return () => {
      if (observerRef.current) {
        observerRef.current.disconnect();
        observerRef.current = null;
      }
    };
  }, []);

  const effectiveLimit = enabled ? Math.min(limit, totalCount) : totalCount;
  return {
    limit: effectiveLimit,
    hasMore: enabled && effectiveLimit < totalCount,
    sentinelRef,
    showMore,
  };
}
