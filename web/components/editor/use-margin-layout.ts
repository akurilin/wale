"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

const CARD_GAP = 12;
const DEFAULT_CARD_HEIGHT = 120;

type MarginLayoutEntry = {
  id: string;
  idealY: number;
  height: number;
};

/**
 * 1D collision-free vertical layout with Google Docs-style active-card pinning.
 * Keeps bubbles in document order, pins the active bubble directly beside its
 * anchor, and glides neighboring bubbles out of the way cleanly.
 */
function resolveVerticalLayout(
  entries: MarginLayoutEntry[],
  activeId: string | null,
): Record<string, number> {
  if (entries.length === 0) return {};

  const sorted = [...entries].sort((a, b) => a.idealY - b.idealY);
  const positions = new Array<number>(sorted.length);
  const activeIdx = activeId
    ? sorted.findIndex((entry) => entry.id === activeId)
    : -1;

  if (activeIdx === -1) {
    let cursor = 0;
    for (let i = 0; i < sorted.length; i++) {
      const y = Math.max(sorted[i].idealY, cursor);
      positions[i] = y;
      cursor = y + sorted[i].height + CARD_GAP;
    }
  } else {
    positions[activeIdx] = Math.max(0, sorted[activeIdx].idealY);

    let lowerCursor =
      positions[activeIdx] + sorted[activeIdx].height + CARD_GAP;
    for (let i = activeIdx + 1; i < sorted.length; i++) {
      const y = Math.max(sorted[i].idealY, lowerCursor);
      positions[i] = y;
      lowerCursor = y + sorted[i].height + CARD_GAP;
    }

    let upperLimit = positions[activeIdx] - CARD_GAP;
    for (let i = activeIdx - 1; i >= 0; i--) {
      const y = Math.min(sorted[i].idealY, upperLimit - sorted[i].height);
      positions[i] = y;
      upperLimit = y - CARD_GAP;
    }

    if (positions[0] < 0) {
      let cursor = 0;
      for (let i = 0; i < sorted.length; i++) {
        const y = Math.max(positions[i], cursor);
        positions[i] = y;
        cursor = y + sorted[i].height + CARD_GAP;
      }
    }
  }

  const map: Record<string, number> = {};
  for (let i = 0; i < sorted.length; i++) {
    map[sorted[i].id] = Math.round(positions[i]);
  }
  return map;
}

/**
 * Measures DOM comment anchor positions inside `paperRef` and solves a
 * collision-free vertical margin layout for `visibleIds`.
 */
export function useMarginLayout({
  compact,
  paperRef,
  railRef,
  visibleIds,
  pinnedId,
  layoutVersion,
}: {
  compact: boolean;
  paperRef: RefObject<HTMLDivElement | null>;
  railRef: RefObject<HTMLDivElement | null>;
  visibleIds: readonly string[];
  pinnedId: string | null;
  layoutVersion: number;
}) {
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [animatedIds, setAnimatedIds] = useState<Set<string>>(() => new Set());
  const [positions, setPositions] = useState<Record<string, number>>({});
  const [minHeight, setMinHeight] = useState(200);

  const recomputePositions = useCallback(() => {
    if (compact) return;
    const paperEl = paperRef.current;
    const railEl = railRef.current;
    if (!paperEl || !railEl) return;

    const railRect = railEl.getBoundingClientRect();
    const entries: MarginLayoutEntry[] = [];

    for (const id of visibleIds) {
      const anchor =
        id === "draft"
          ? paperEl.querySelector<HTMLElement>('[data-comment-draft="true"]')
          : (paperEl.querySelector<HTMLElement>(
              `[data-comment-ids~="${id}"]`,
            ) ??
            paperEl.querySelector<HTMLElement>(`[data-comment-id="${id}"]`));

      if (!anchor) continue;

      const anchorRect = anchor.getBoundingClientRect();
      const cardEl = cardRefs.current.get(id);
      const height = cardEl?.offsetHeight || DEFAULT_CARD_HEIGHT;

      entries.push({
        id,
        idealY: Math.max(0, anchorRect.top - railRect.top),
        height,
      });
    }

    const next = resolveVerticalLayout(entries, pinnedId);

    let maxBottom = 200;
    for (const entry of entries) {
      const y = next[entry.id] ?? 0;
      maxBottom = Math.max(maxBottom, y + entry.height + 32);
    }
    setMinHeight(maxBottom);

    setPositions((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === next[k])
      ) {
        return prev;
      }
      return next;
    });
  }, [compact, paperRef, railRef, visibleIds, pinnedId]);

  useLayoutEffect(() => {
    recomputePositions();
    const raf = requestAnimationFrame(recomputePositions);
    return () => cancelAnimationFrame(raf);
  }, [recomputePositions, layoutVersion]);

  // Animate only after the first position paints so new cards never slide in from the top.
  useEffect(() => {
    const currentIds = new Set(Object.keys(positions));
    const hasStale = Array.from(animatedIds).some((id) => !currentIds.has(id));
    const newlyPositioned = Object.keys(positions).filter(
      (id) => !animatedIds.has(id),
    );
    if (!hasStale && newlyPositioned.length === 0) return;

    if (hasStale) {
      setAnimatedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (currentIds.has(id)) next.add(id);
        }
        return next;
      });
    }

    if (newlyPositioned.length === 0) return;

    const raf = requestAnimationFrame(() => {
      setAnimatedIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyPositioned) {
          if (currentIds.has(id)) next.add(id);
        }
        return next;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [positions, animatedIds]);

  useEffect(() => {
    if (compact) return;
    const paperEl = paperRef.current;
    const railEl = railRef.current;
    if (!paperEl || !railEl) return;

    const resizeObserver = new ResizeObserver(() => {
      recomputePositions();
    });

    resizeObserver.observe(paperEl);
    resizeObserver.observe(railEl);
    for (const card of cardRefs.current.values()) {
      resizeObserver.observe(card);
    }

    const mutationObserver = new MutationObserver(() => {
      recomputePositions();
    });
    mutationObserver.observe(paperEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-comment-id",
        "data-comment-ids",
        "data-comment-draft",
      ],
    });

    window.addEventListener("resize", recomputePositions);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", recomputePositions);
    };
  }, [compact, paperRef, railRef, recomputePositions, visibleIds]);

  const setCardRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) {
        cardRefs.current.set(id, el);
      } else {
        cardRefs.current.delete(id);
      }
    },
    [],
  );

  return {
    positions,
    minHeight,
    animatedIds,
    cardRefs,
    setCardRef,
  };
}
