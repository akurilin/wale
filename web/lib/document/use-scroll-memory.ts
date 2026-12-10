"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type RefObject,
} from "react";

export const SCROLL_STORAGE_KEY = "wale:scrollPositions";
const MAX_SAVED_POSITIONS = 100;
const SAVE_DEBOUNCE_MS = 150;

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type SavedScrollPosition = {
  scrollTop: number;
  blockId?: string;
  blockOffset?: number;
  updatedAt: number;
};

type ScrollPositionMap = Record<string, SavedScrollPosition>;

export function getScrollStorageEntryKey(docId: string): string {
  return `prod:${docId}`;
}

function readScrollMap(): ScrollPositionMap {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(SCROLL_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as ScrollPositionMap;
  } catch {
    return {};
  }
}

function writeScrollMap(map: ScrollPositionMap): void {
  if (typeof window === "undefined") return;
  try {
    const entries = Object.entries(map);
    let nextMap = map;
    if (entries.length > MAX_SAVED_POSITIONS) {
      entries.sort((a, b) => (b[1]?.updatedAt ?? 0) - (a[1]?.updatedAt ?? 0));
      nextMap = Object.fromEntries(entries.slice(0, MAX_SAVED_POSITIONS));
    }
    if (Object.keys(nextMap).length === 0) {
      localStorage.removeItem(SCROLL_STORAGE_KEY);
    } else {
      localStorage.setItem(SCROLL_STORAGE_KEY, JSON.stringify(nextMap));
    }
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

export function readSavedScrollPosition(docId: string): SavedScrollPosition | null {
  const entry = readScrollMap()[getScrollStorageEntryKey(docId)];
  if (!entry || typeof entry.scrollTop !== "number" || !Number.isFinite(entry.scrollTop)) {
    return null;
  }
  if (entry.scrollTop <= 0) return null;
  return entry;
}

export function clearSavedScrollPosition(docId: string): void {
  const key = getScrollStorageEntryKey(docId);
  const map = readScrollMap();
  if (!(key in map)) return;
  delete map[key];
  writeScrollMap(map);
}

function saveScrollPosition(
  docId: string,
  position: SavedScrollPosition | null,
): void {
  const key = getScrollStorageEntryKey(docId);
  const map = readScrollMap();
  if (!position || position.scrollTop <= 0) {
    if (!(key in map)) return;
    delete map[key];
    writeScrollMap(map);
    return;
  }
  map[key] = position;
  writeScrollMap(map);
}

function findBlockById(container: HTMLElement, blockId: string): HTMLElement | null {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return container.querySelector<HTMLElement>(
      `[data-block-id="${CSS.escape(blockId)}"]`,
    );
  }
  const blocks = container.querySelectorAll<HTMLElement>("[data-block-id]");
  for (const el of blocks) {
    if (el.getAttribute("data-block-id") === blockId) return el;
  }
  return null;
}

function captureScrollPosition(container: HTMLElement): SavedScrollPosition {
  const scrollTop = Math.round(container.scrollTop);
  if (scrollTop <= 0) return { scrollTop: 0, updatedAt: Date.now() };

  const containerRect = container.getBoundingClientRect();
  const blocks = container.querySelectorAll<HTMLElement>("[data-block-id]");
  let blockId: string | undefined;
  let blockOffset: number | undefined;

  for (const el of blocks) {
    const rect = el.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    if (rect.bottom > containerRect.top) {
      const id = el.getAttribute("data-block-id");
      if (id) {
        blockId = id;
        blockOffset = Math.round((containerRect.top - rect.top) * 100) / 100;
      }
      break;
    }
  }

  return {
    scrollTop,
    ...(blockId !== undefined ? { blockId, blockOffset } : {}),
    updatedAt: Date.now(),
  };
}

function applySavedScrollPosition(
  container: HTMLElement,
  saved: SavedScrollPosition,
): void {
  if (saved.blockId && typeof saved.blockOffset === "number") {
    const blockEl = findBlockById(container, saved.blockId);
    if (blockEl) {
      const containerRect = container.getBoundingClientRect();
      const blockRect = blockEl.getBoundingClientRect();
      const target =
        container.scrollTop +
        (blockRect.top - containerRect.top) +
        saved.blockOffset;
      container.scrollTop = Math.max(0, target);
      return;
    }
  }

  container.scrollTop = Math.max(0, saved.scrollTop);
}

/**
 * Persists and restores the article canvas scroll position per document in
 * localStorage. Anchors to the topmost visible Plate block (`data-block-id`)
 * with a raw `scrollTop` fallback so restored views stay aligned even when
 * saved panel/page-width layouts or viewport widths change.
 */
export function useScrollMemory({
  containerRef,
  docId,
  layoutHydrated,
}: {
  containerRef: RefObject<HTMLDivElement | null>;
  docId: string;
  layoutHydrated: boolean;
}) {
  const pendingRestoreRef = useRef<SavedScrollPosition | null | undefined>(
    undefined,
  );
  const returnPositionRef = useRef<SavedScrollPosition | null>(null);
  const restoredRef = useRef(false);
  const dirtyRef = useRef(false);
  const clearedRef = useRef(false);
  const lastProgrammaticScrollTopRef = useRef<number | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(
    (force = false) => {
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
        debounceTimerRef.current = null;
      }
      if (!restoredRef.current || clearedRef.current || returnPositionRef.current) return;
      if (!force && !dirtyRef.current) return;
      const container = containerRef.current;
      // Detached elements report scrollTop === 0; never overwrite saved scroll
      // from a disconnected node during unmount cleanup.
      if (!container || !container.isConnected) return;
      dirtyRef.current = false;
      saveScrollPosition(docId, captureScrollPosition(container));
    },
    [containerRef, docId],
  );

  // A walkthrough borrows the canvas. Keep its jumps out of scroll memory,
  // including when the reader reloads or closes the tab during playback.
  const suspendScrollMemory = useCallback(() => {
    const container = containerRef.current;
    if (!container || returnPositionRef.current) return;
    const position = captureScrollPosition(container);
    returnPositionRef.current = position;
    saveScrollPosition(docId, position);
  }, [containerRef, docId]);

  const resumeScrollMemory = useCallback(() => {
    const position = returnPositionRef.current;
    const container = containerRef.current;
    if (!position || !container) return;
    returnPositionRef.current = null;
    applySavedScrollPosition(container, position);
    // Chromium can deliver one last smooth-scroll delta after the layout
    // changes. Re-anchor on that frame to keep the original offset.
    const frame = requestAnimationFrame(() => {
      applySavedScrollPosition(container, position);
    });
    return () => cancelAnimationFrame(frame);
  }, [containerRef]);

  const clear = useCallback(() => {
    clearedRef.current = true;
    dirtyRef.current = false;
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    clearSavedScrollPosition(docId);
  }, [docId]);

  // Restore saved scroll position pre-paint on mount and re-apply once saved
  // panel/width layout hydrates so block wrapping shifts stay anchored.
  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    if (pendingRestoreRef.current === undefined) {
      pendingRestoreRef.current = readSavedScrollPosition(docId);
    }

    const saved = pendingRestoreRef.current;
    if (saved) {
      applySavedScrollPosition(container, saved);
      lastProgrammaticScrollTopRef.current = Math.round(container.scrollTop);
    }

    if (layoutHydrated) {
      if (saved) {
        container.focus({ preventScroll: true });
      }
      pendingRestoreRef.current = null;
      restoredRef.current = true;
    }
  }, [containerRef, docId, layoutHydrated]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const onScroll = () => {
      if (!restoredRef.current || clearedRef.current || returnPositionRef.current) return;

      const currentTop = Math.round(container.scrollTop);
      if (
        lastProgrammaticScrollTopRef.current !== null &&
        Math.abs(currentTop - lastProgrammaticScrollTopRef.current) <= 1
      ) {
        lastProgrammaticScrollTopRef.current = null;
        return;
      }
      lastProgrammaticScrollTopRef.current = null;

      dirtyRef.current = true;
      if (debounceTimerRef.current !== null) {
        clearTimeout(debounceTimerRef.current);
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        flush();
      }, SAVE_DEBOUNCE_MS);
    };

    const flushNow = () => {
      flush(true);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flush(true);
      }
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushNow);
    window.addEventListener("beforeunload", flushNow);

    return () => {
      flush();
      container.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushNow);
      window.removeEventListener("beforeunload", flushNow);
    };
  }, [containerRef, flush]);

  const flushScrollMemory = useCallback(() => {
    flush(true);
  }, [flush]);

  return {
    clearScrollMemory: clear,
    flushScrollMemory,
    suspendScrollMemory,
    resumeScrollMemory,
  };
}
