import { useEffect, useRef } from "react";
import type { NavTab } from "@/types";

export const APP_REFRESH_EVENT = "minai:app-refresh";

interface BackHandlerEntry {
  id: number;
  handler: () => void;
}

interface MinaiHistoryState {
  minaiNav: "base" | "step";
  slot: number;
  gestured?: boolean;
  tab?: NavTab;
}

let nextHandlerId = 1;
const backHandlers: BackHandlerEntry[] = [];
let tabHistory: NavTab[] = [];
let lastKnownSlot = 0;
let initialized = false;
let enabled = false;
let hasUserGestured = false;
let lastPopStateAt = 0;
let lastRootRefreshAt = 0;

let onPopTabCallback: ((tab: NavTab) => void) | null = null;
let onRootRefreshCallback: ((tab: NavTab) => void) | null = null;
let getCurrentTabCallback: (() => NavTab) | null = null;

export function isMobileBackNavEligible(): boolean {
  if (typeof window === "undefined") return false;
  const isSmallOrTablet =
    window.matchMedia?.("(max-width: 1279px)")?.matches ?? window.innerWidth < 1280;
  const isStandalonePwa =
    window.matchMedia?.("(display-mode: standalone)")?.matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const isCoarsePointer = window.matchMedia?.("(pointer: coarse)")?.matches === true;
  return isSmallOrTablet || isStandalonePwa || isCoarsePointer;
}

export function isMobileBackHashSuppressed(): boolean {
  return enabled && Date.now() - lastPopStateAt < 150;
}

function readHistoryState(): MinaiHistoryState | null {
  if (typeof window === "undefined") return null;
  const raw = window.history.state as Partial<MinaiHistoryState> | null | undefined;
  if (!raw || (raw.minaiNav !== "base" && raw.minaiNav !== "step")) return null;
  return {
    minaiNav: raw.minaiNav,
    slot: typeof raw.slot === "number" && Number.isFinite(raw.slot) ? raw.slot : 0,
    gestured: Boolean(raw.gestured),
    tab: raw.tab,
  };
}

function getHashUrl(tab?: NavTab): string {
  if (typeof window === "undefined") return "";
  const resolvedTab = tab ?? getCurrentTabCallback?.() ?? "overview";
  return `${window.location.pathname}${window.location.search}#${resolvedTab}`;
}

function getDesiredSlots(): number {
  return 1 + backHandlers.length + Math.max(0, tabHistory.length - 1);
}

function hasTransientGesture(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = (navigator as Navigator & { userActivation?: { isActive?: boolean } }).userActivation;
  return Boolean(ua?.isActive);
}

function pushStepSlot(slot: number, tab?: NavTab, gestured = hasTransientGesture()): void {
  if (typeof window === "undefined") return;
  const nextState: MinaiHistoryState = {
    minaiNav: "step",
    slot,
    gestured,
    tab: tab ?? getCurrentTabCallback?.(),
  };
  window.history.pushState(nextState, "", getHashUrl(nextState.tab));
  lastKnownSlot = slot;
}

function ensureHistorySlots(): void {
  if (!enabled || typeof window === "undefined") return;
  const current = readHistoryState();
  if (!current) {
    const initialTab = getCurrentTabCallback?.() ?? "overview";
    window.history.replaceState(
      { minaiNav: "base", slot: 0, tab: initialTab } satisfies MinaiHistoryState,
      "",
      getHashUrl(initialTab)
    );
    lastKnownSlot = 0;
  } else {
    lastKnownSlot = current.minaiNav === "step" ? Math.max(1, current.slot) : 0;
  }

  let targetSlots = getDesiredSlots();
  // Ensure at least one gestured guard step exists after user's first interaction
  // so Chrome's history-manipulation intervention will not skip pre-gesture entries.
  const latest = readHistoryState();
  if (hasUserGestured && targetSlots === 1 && latest?.minaiNav === "step" && !latest.gestured) {
    targetSlots = 2;
  }

  const cappedTarget = Math.min(targetSlots, 24);
  while (lastKnownSlot < cappedTarget) {
    pushStepSlot(lastKnownSlot + 1, getCurrentTabCallback?.(), hasTransientGesture() || hasUserGestured);
  }
}

export function syncHistoryHashForTab(tab: NavTab): void {
  if (typeof window === "undefined") return;
  const state = readHistoryState();
  const targetUrl = getHashUrl(tab);
  if (window.location.hash !== `#${tab}` || state?.tab !== tab) {
    const nextState: MinaiHistoryState = state
      ? { ...state, tab }
      : { minaiNav: "base", slot: 0, tab };
    window.history.replaceState(nextState, "", targetUrl);
  }
}

export function recordTabNavigation(nextTab: NavTab, currentTab: NavTab): void {
  if (nextTab === currentTab) return;
  if (tabHistory.length === 0) {
    tabHistory = [currentTab];
  }
  // Avoid consecutive duplicates and keep bounded history anchored to the root tab
  if (tabHistory[tabHistory.length - 1] !== nextTab) {
    tabHistory.push(nextTab);
    if (tabHistory.length > 12) {
      tabHistory = [tabHistory[0], ...tabHistory.slice(-11)];
    }
  }
  if (enabled) {
    ensureHistorySlots();
  }
}

export function resetTabHistoryRoot(tab: NavTab): void {
  tabHistory = [tab];
}

function handlePopState(event: PopStateEvent): void {
  if (!enabled || typeof window === "undefined") return;
  lastPopStateAt = Date.now();

  const incoming = (event.state as Partial<MinaiHistoryState> | null | undefined) ?? null;
  const incomingSlot =
    incoming?.minaiNav === "step" && typeof incoming.slot === "number" ? incoming.slot : 0;

  // Ignore forward navigation if user manually pressed Forward button
  if (incoming?.minaiNav === "step" && incomingSlot > lastKnownSlot) {
    lastKnownSlot = incomingSlot;
    return;
  }

  lastKnownSlot = incomingSlot;

  let activeTabAfterBack = getCurrentTabCallback?.() ?? "overview";

  if (backHandlers.length > 0) {
    const top = backHandlers[backHandlers.length - 1];
    try {
      top.handler();
    } catch {
      // Ignore handler errors so back navigation remains resilient
    }
  } else if (tabHistory.length > 1) {
    tabHistory.pop();
    const prevTab = tabHistory[tabHistory.length - 1];
    if (prevTab) {
      activeTabAfterBack = prevTab;
      onPopTabCallback?.(prevTab);
    }
  } else {
    // Mentok di menu root: jangan keluar browser, refresh konten halaman aktif
    const now = Date.now();
    if (now - lastRootRefreshAt >= 700) {
      lastRootRefreshAt = now;
      onRootRefreshCallback?.(activeTabAfterBack);
      window.dispatchEvent(
        new CustomEvent(APP_REFRESH_EVENT, { detail: { tab: activeTabAfterBack } })
      );
    }
  }

  // Keep hash synchronized with actual active tab
  syncHistoryHashForTab(activeTabAfterBack);

  // If back navigation reached the base sentinel (slot 0), immediately re-arm step 1
  // so subsequent device Back presses stay inside the app instead of exiting Chrome.
  if (incomingSlot <= 0) {
    pushStepSlot(1, activeTabAfterBack, hasTransientGesture());
  }
}

function handleUserActivation(): void {
  if (!enabled) return;
  if (!hasUserGestured) {
    hasUserGestured = true;
  }
  ensureHistorySlots();
}

export function configureMobileBackNav(options: {
  initialTab: NavTab;
  enabled: boolean;
  getCurrentTab: () => NavTab;
  onPopToTab: (tab: NavTab) => void;
  onRootRefresh: (tab: NavTab) => void;
}): () => void {
  onPopTabCallback = options.onPopToTab;
  onRootRefreshCallback = options.onRootRefresh;
  getCurrentTabCallback = options.getCurrentTab;

  if (tabHistory.length === 0) {
    tabHistory = [options.initialTab];
  }

  const updateEligibility = () => {
    enabled = options.enabled && isMobileBackNavEligible();
    if (enabled) {
      ensureHistorySlots();
    }
  };

  if (!initialized && typeof window !== "undefined") {
    initialized = true;
    window.addEventListener("popstate", handlePopState);
    window.addEventListener("pointerdown", handleUserActivation, { capture: true, passive: true });
    window.addEventListener("keydown", handleUserActivation, { capture: true, passive: true });
  }

  updateEligibility();
  const onResize = () => updateEligibility();
  window.addEventListener("resize", onResize);

  return () => {
    window.removeEventListener("resize", onResize);
  };
}

/**
 * Registers a LIFO back handler while `active` is true (modal, sheet, drawer, or chat screen).
 * Pressing the device Back button invokes the topmost active handler instead of leaving the app.
 */
export function useBackHandler(active: boolean, onBack: () => void): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    if (!active) return;
    const id = nextHandlerId++;
    backHandlers.push({
      id,
      handler: () => onBackRef.current(),
    });
    ensureHistorySlots();

    return () => {
      const idx = backHandlers.findIndex((item) => item.id === id);
      if (idx !== -1) {
        backHandlers.splice(idx, 1);
      }
    };
  }, [active]);
}

export function useAppRefresh(tab: NavTab | "all", onRefresh: () => void, isActive = true): void {
  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;

  useEffect(() => {
    if (!isActive || typeof window === "undefined") return;
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ tab?: NavTab }>).detail;
      if (tab === "all" || !detail?.tab || detail.tab === tab) {
        onRefreshRef.current();
      }
    };
    window.addEventListener(APP_REFRESH_EVENT, handler);
    return () => window.removeEventListener(APP_REFRESH_EVENT, handler);
  }, [tab, isActive]);
}
