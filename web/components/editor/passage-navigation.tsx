"use client";

import { uniqueQuoteOffset, type WalkthroughStep } from "@/lib/assistant/walkthrough";
import { createContext, useContext } from "react";
import type { TElement, TRange } from "platejs";
import {
  createPlatePlugin,
  PlateLeaf,
  type PlateEditor,
  type PlateLeafProps,
} from "platejs/react";
import {
  getBlockPlainText,
  resolveBlockCharRangeToSlateRange,
} from "@/lib/document/agent-edit-diff";
import type {
  PassageTarget,
  ResolvePassageOptions,
} from "@/lib/document/passage-match";

/**
 * "Teleport" support for passage links in the assistant sidebar: scrolls the
 * editor canvas to a resolved passage and pulses it with a transient Slate
 * decoration. Nothing here mutates `editor.children`, the selection (which
 * doubles as chat context), autosave state, or undo history.
 *
 *   click link ─► resolve quote ─► scroll canvas ─► pulse decoration ─► fade
 */

export const PASSAGE_PULSE_KEY = "passagePulse";

// Long enough for the smooth scroll to land and two pulses to play.
const PULSE_DURATION_MS = 2400;
// Where the passage lands in the canvas viewport, as a fraction from the top.
const SCROLL_TARGET_RATIO = 0.3;
// Passages already this far inside the viewport aren't scrolled at all.
const VISIBLE_MARGIN_PX = 48;

type ActivePulse = PassageTarget & {
  // Exact text the pulse covers; decoration is skipped if the block changed.
  text: string;
  nonce: number;
};

type PulseStore = {
  active: ActivePulse | null;
  timer: ReturnType<typeof setTimeout> | null;
};

const pulseStores = new WeakMap<object, PulseStore>();
let nextNonce = 1;

function getStore(editor: object): PulseStore {
  let store = pulseStores.get(editor);
  if (!store) {
    store = { active: null, timer: null };
    pulseStores.set(editor, store);
  }
  return store;
}

function safeRedecorate(editor: PlateEditor): void {
  try {
    editor.api.redecorate();
  } catch {
    // Editor not mounted (e.g. review mode replaced the content)
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true
  );
}

/**
 * Scrolls `canvas` so `rect` sits about a third of the way down, unless it is
 * already comfortably visible.
 */
function scrollRectIntoCanvas(canvas: HTMLElement, rect: DOMRect): void {
  const canvasRect = canvas.getBoundingClientRect();
  const isVisible =
    rect.top >= canvasRect.top + VISIBLE_MARGIN_PX &&
    rect.bottom <= canvasRect.bottom - VISIBLE_MARGIN_PX;
  if (isVisible) return;

  const top =
    canvas.scrollTop +
    (rect.top - canvasRect.top) -
    canvas.clientHeight * SCROLL_TARGET_RATIO;
  canvas.scrollTo({
    top: Math.max(0, top),
    behavior: prefersReducedMotion() ? "auto" : "smooth",
  });
}

/**
 * Scrolls to `target` in the live editor. Returns false if the span can't be
 * mapped to the live editor DOM.
 */
export function scrollToPassage(
  editor: PlateEditor,
  canvas: HTMLElement,
  target: PassageTarget,
): boolean {
  const block = editor.children[target.blockIndex] as
    | (TElement & { id?: unknown })
    | undefined;
  const range =
    block && block.id === target.blockId
      ? resolveBlockCharRangeToSlateRange(
          block,
          target.blockIndex,
          target.start,
          target.end,
        )
      : null;

  let domRange: Range | null = null;
  if (range) {
    try {
      domRange = editor.api.toDOMRange(range) ?? null;
    } catch {
      domRange = null;
    }
  }
  if (!block || !domRange || !canvas.contains(domRange.startContainer)) {
    return false;
  }

  scrollRectIntoCanvas(canvas, domRange.getBoundingClientRect());

  return true;
}

export function navigateToPassage(editor: PlateEditor, canvas: HTMLElement, target: PassageTarget) {
  if (!scrollToPassage(editor, canvas, target)) return false;
  const block = editor.children[target.blockIndex];
  const store = getStore(editor);
  if (store.timer !== null) clearTimeout(store.timer);
  store.active = {
    ...target,
    text: getBlockPlainText(block).slice(target.start, target.end),
    nonce: nextNonce++,
  };
  safeRedecorate(editor);
  store.timer = setTimeout(() => {
    store.timer = null;
    store.active = null;
    safeRedecorate(editor);
  }, PULSE_DURATION_MS);
  return true;
}

// Store only the current step. Recompute offsets from the live text on replay.
const walkthroughs = new WeakMap<PlateEditor, PassageTarget[]>();

export function resolveStep(editor: PlateEditor, step: WalkthroughStep) {
  return step.passages.map(({ blockId, quotedText }) => {
    const blockIndex = editor.children.findIndex(block => block.id === blockId);
    if (blockIndex < 0) return null;
    const start = uniqueQuoteOffset(getBlockPlainText(editor.children[blockIndex]), quotedText);
    return start < 0 ? null : { blockId, blockIndex, start, end: start + quotedText.length };
  });
}

export function showStep(editor: PlateEditor, targets: PassageTarget[]) {
  walkthroughs.set(editor, targets);
  safeRedecorate(editor);
  return () => {
    walkthroughs.delete(editor);
    safeRedecorate(editor);
  };
}

export function PassagePulseLeaf(props: PlateLeafProps) {
  if (props.leaf.walkthrough) {
    return (
      <PlateLeaf {...props} as="span" attributes={{ ...props.attributes, "data-walkthrough": true }}
        className="rounded-xs bg-amber-200/80 dark:bg-amber-400/30">
        {props.children}
      </PlateLeaf>
    );
  }
  const nonce = (props.leaf as Record<string, unknown>).passagePulseNonce;
  return (
    <PlateLeaf
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        "data-passage-pulse": String(nonce ?? ""),
      }}
      // Alternate the animation name per click so re-clicking restarts it.
      className={
        typeof nonce === "number" && nonce % 2 === 0
          ? "wale-passage-pulse wale-passage-pulse-a"
          : "wale-passage-pulse wale-passage-pulse-b"
      }
    >
      {props.children}
    </PlateLeaf>
  );
}

/** Transient decoration that highlights the passage a chat link jumped to. */
export const PassagePulsePlugin = createPlatePlugin({
  key: PASSAGE_PULSE_KEY,
  node: { isLeaf: true, isDecoration: true },
  decorate: ({ editor, entry: [node, path] }) => {
    if (path.length !== 1) return [];
    const targets = walkthroughs.get(editor);
    if (targets) {
      return targets.flatMap(target => {
        if (target.blockId !== node.id || target.blockIndex !== path[0]) return [];
        const range = resolveBlockCharRangeToSlateRange(node as TElement, path[0], target.start, target.end);
        return range ? [{ ...range, [PASSAGE_PULSE_KEY]: true, walkthrough: true }] : [];
      });
    }
    const active = pulseStores.get(editor)?.active;
    if (!active || (node as { id?: unknown }).id !== active.blockId) return [];
    // Skip if the user edited the block since the jump (offsets would drift).
    const current = getBlockPlainText(node).slice(active.start, active.end);
    if (current !== active.text) return [];
    const range = resolveBlockCharRangeToSlateRange(
      node as TElement,
      path[0],
      active.start,
      active.end,
    );
    if (!range) return [];
    return [
      {
        ...range,
        [PASSAGE_PULSE_KEY]: true,
        passagePulseNonce: active.nonce,
      } as TRange & Record<string, unknown>,
    ];
  },
}).withComponent(PassagePulseLeaf);

export type PassageNavigation = {
  /**
   * Bumps (debounced) when the document changes, so a new context value
   * re-renders passage links and they re-check whether their text still
   * exists, without re-rendering chat history on every keystroke.
   */
  docVersion: number;
  /** Resolves a quote against the live document, or null if it isn't there. */
  resolve: (quote: string, options?: ResolvePassageOptions) => PassageTarget | null;
  /** Re-resolves at click time and jumps there; false if it's gone. */
  navigate: (quote: string, options?: ResolvePassageOptions) => boolean;
  /** Navigates to another article in Wale through the editor's save/review guard. */
  navigateToDoc?: (docId: string) => void;
};

const PassageNavigationContext = createContext<PassageNavigation | null>(null);

export const PassageNavigationProvider = PassageNavigationContext.Provider;

export function usePassageNavigation(): PassageNavigation | null {
  return useContext(PassageNavigationContext);
}
