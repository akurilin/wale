"use client";

import { useEffect, useSyncExternalStore, type RefObject } from "react";
import { ElementApi, PointApi, RangeApi, type TRange } from "platejs";
import { createPlatePlugin, type PlateEditor } from "platejs/react";

export const BLURRED_SELECTION_KEY = "blurredSelection";

export type BlurredSelectionRect = {
  top: number;
  left: number;
  width: number;
  height: number;
};

type BlurredSelectionState = {
  focused: boolean;
  suppressed: boolean;
  paperEl: HTMLElement | null;
  rects: readonly BlurredSelectionRect[];
  listeners: Set<() => void>;
};

const EMPTY_RECTS: readonly BlurredSelectionRect[] = [];
const selectionStates = new WeakMap<object, BlurredSelectionState>();

function getOrCreateState(editor: PlateEditor): BlurredSelectionState {
  let state = selectionStates.get(editor);
  if (!state) {
    let initiallyFocused = false;
    try {
      initiallyFocused = editor.api.isFocused();
    } catch {
      initiallyFocused = false;
    }
    state = {
      focused: initiallyFocused,
      suppressed: false,
      paperEl: null,
      rects: EMPTY_RECTS,
      listeners: new Set(),
    };
    selectionStates.set(editor, state);
  }
  return state;
}

function notifyListeners(state: BlurredSelectionState): void {
  for (const listener of state.listeners) {
    listener();
  }
}

function rectsEqual(
  a: readonly BlurredSelectionRect[],
  b: readonly BlurredSelectionRect[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      Math.abs(a[i].top - b[i].top) > 0.05 ||
      Math.abs(a[i].left - b[i].left) > 0.05 ||
      Math.abs(a[i].width - b[i].width) > 0.05 ||
      Math.abs(a[i].height - b[i].height) > 0.05
    ) {
      return false;
    }
  }
  return true;
}

function collectTextClientRects(domRange: Range): DOMRect[] {
  const rects: DOMRect[] = [];

  if (
    domRange.startContainer === domRange.endContainer &&
    domRange.startContainer.nodeType === Node.TEXT_NODE
  ) {
    for (const r of Array.from(domRange.getClientRects())) {
      if (r.width > 0.01 && r.height > 0.01) rects.push(r);
    }
    return rects;
  }

  const root = domRange.commonAncestorContainer;
  const ownerDoc = root.ownerDocument ?? document;
  const walker = ownerDoc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const subRange = ownerDoc.createRange();

  let node = walker.nextNode();
  while (node) {
    if (domRange.intersectsNode(node)) {
      const textNode = node as Text;
      const startOffset =
        textNode === domRange.startContainer ? domRange.startOffset : 0;
      const endOffset =
        textNode === domRange.endContainer
          ? domRange.endOffset
          : textNode.length;
      if (endOffset > startOffset) {
        subRange.setStart(textNode, startOffset);
        subRange.setEnd(textNode, endOffset);
        for (const r of Array.from(subRange.getClientRects())) {
          if (r.width > 0.01 && r.height > 0.01) rects.push(r);
        }
      }
    }
    node = walker.nextNode();
  }

  return rects;
}

type LineBox = {
  left: number;
  right: number;
  textTop: number;
  textBottom: number;
  top: number;
  bottom: number;
};

function groupRectsIntoLines(rects: DOMRect[]): LineBox[] {
  const lines: LineBox[] = [];

  for (const r of rects) {
    const rMid = (r.top + r.bottom) / 2;
    let matched: LineBox | null = null;

    for (const line of lines) {
      const lineMid = (line.textTop + line.textBottom) / 2;
      const overlap =
        Math.min(line.textBottom, r.bottom) - Math.max(line.textTop, r.top);
      const minHeight = Math.min(line.textBottom - line.textTop, r.height);
      if (
        overlap > minHeight * 0.4 ||
        Math.abs(rMid - lineMid) <= Math.max(minHeight * 0.5, 4)
      ) {
        matched = line;
        break;
      }
    }

    if (matched) {
      matched.left = Math.min(matched.left, r.left);
      matched.right = Math.max(matched.right, r.right);
      matched.textTop = Math.min(matched.textTop, r.top);
      matched.textBottom = Math.max(matched.textBottom, r.bottom);
    } else {
      lines.push({
        left: r.left,
        right: r.right,
        textTop: r.top,
        textBottom: r.bottom,
        top: r.top,
        bottom: r.bottom,
      });
    }
  }

  lines.sort((a, b) => a.textTop - b.textTop);
  return lines;
}

/**
 * Measures the current Slate selection as full line-box rectangles relative to
 * `.paper`'s padding box so the blurred selection matches native `::selection`
 * geometry (full `line-height` with seamless line-to-line joins and no gaps).
 */
function computeSelectionRects(
  editor: PlateEditor,
  paperEl: HTMLElement | null,
): readonly BlurredSelectionRect[] {
  if (!paperEl) return EMPTY_RECTS;

  const selection = editor.selection;
  if (!selection || RangeApi.isCollapsed(selection)) return EMPTY_RECTS;

  try {
    if (
      !editor.api.hasPath(selection.anchor.path) ||
      !editor.api.hasPath(selection.focus.path)
    ) {
      return EMPTY_RECTS;
    }

    const paperRect = paperEl.getBoundingClientRect();
    if (paperRect.width === 0 || paperRect.height === 0) return EMPTY_RECTS;

    const originLeft = paperRect.left + paperEl.clientLeft;
    const originTop = paperRect.top + paperEl.clientTop;
    const [start, end] = RangeApi.edges(selection);
    const normalizedSelection: TRange = { anchor: start, focus: end };

    const blockEntries = Array.from(
      editor.api.nodes({
        at: normalizedSelection,
        mode: "lowest",
        match: (n) =>
          ElementApi.isElement(n) &&
          editor.api.isBlock(n) &&
          !editor.api.isVoid(n),
      }),
    );

    const results: BlurredSelectionRect[] = [];

    for (const [blockNode, blockPath] of blockEntries) {
      const blockEl = editor.api.toDOMNode(blockNode);
      if (!(blockEl instanceof HTMLElement)) continue;

      const blockRange = editor.api.range(blockPath);
      if (!blockRange) continue;

      const intersection = RangeApi.intersection(
        normalizedSelection,
        blockRange,
      );
      if (!intersection) continue;

      const continuesToNextBlock = PointApi.isBefore(blockRange.focus, end);

      const style = getComputedStyle(blockEl);
      const blockRect = blockEl.getBoundingClientRect();
      if (blockRect.width === 0 || blockRect.height === 0) continue;

      const padTop = parseFloat(style.paddingTop) || 0;
      const borderTop = parseFloat(style.borderTopWidth) || 0;
      const padBottom = parseFloat(style.paddingBottom) || 0;
      const borderBottom = parseFloat(style.borderBottomWidth) || 0;
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const borderLeft = parseFloat(style.borderLeftWidth) || 0;
      const contentTop = blockRect.top + borderTop + padTop;
      const contentBottom = blockRect.bottom - borderBottom - padBottom;
      const rawLineHeight = parseFloat(style.lineHeight);
      const lineHeight = Number.isFinite(rawLineHeight) ? rawLineHeight : null;
      const fontSize = parseFloat(style.fontSize) || 16;

      if (RangeApi.isCollapsed(intersection)) {
        // Empty paragraph spanned by a multi-block selection: match native
        // ::selection's narrow full-line-height newline bar.
        if (continuesToNextBlock) {
          const height = Math.max(
            0,
            lineHeight ?? contentBottom - contentTop,
          );
          if (height > 0) {
            results.push({
              top: contentTop - originTop,
              left: blockRect.left + borderLeft + padLeft - originLeft,
              width: Math.round(fontSize * 0.4),
              height,
            });
          }
        }
        continue;
      }

      const domRange = editor.api.toDOMRange(intersection);
      if (!domRange) continue;

      const textRects = collectTextClientRects(domRange);
      if (textRects.length === 0) continue;

      const lines = groupRectsIntoLines(textRects);
      if (lines.length === 0) continue;

      // Expand each visual line from its inline glyph box to the full line box
      // so consecutive lines match native ::selection height without gaps.
      const totalContentHeight = contentBottom - contentTop;
      const estimatedLineCount =
        lineHeight && lineHeight > 0
          ? Math.round(totalContentHeight / lineHeight)
          : 0;
      const hasUniformLineGrid =
        lineHeight !== null &&
        estimatedLineCount >= 1 &&
        Math.abs(totalContentHeight - estimatedLineCount * lineHeight) <= 2;

      for (const line of lines) {
        const textHeight = line.textBottom - line.textTop;
        let top: number;
        let bottom: number;

        if (hasUniformLineGrid && lineHeight !== null) {
          const mid = (line.textTop + line.textBottom) / 2;
          const lineIndex = Math.max(
            0,
            Math.min(
              estimatedLineCount - 1,
              Math.round((mid - contentTop - lineHeight / 2) / lineHeight),
            ),
          );
          const gridTop = contentTop + lineIndex * lineHeight;
          const gridBottom =
            lineIndex === estimatedLineCount - 1
              ? contentBottom
              : Math.min(contentBottom, gridTop + lineHeight);
          if (line.textTop >= gridTop - 2 && line.textBottom <= gridBottom + 2) {
            top = gridTop;
            bottom = gridBottom;
          } else {
            const targetHeight = Math.max(lineHeight, textHeight);
            const halfLeading = Math.max(0, (targetHeight - textHeight) / 2);
            top = Math.max(contentTop, line.textTop - halfLeading);
            bottom = Math.min(contentBottom, line.textBottom + halfLeading);
          }
        } else {
          const targetHeight =
            lineHeight !== null ? Math.max(lineHeight, textHeight) : textHeight;
          const halfLeading = Math.max(0, (targetHeight - textHeight) / 2);
          top = Math.max(contentTop, line.textTop - halfLeading);
          bottom = Math.min(contentBottom, line.textBottom + halfLeading);
        }

        if (top - contentTop < 2) top = contentTop;
        if (contentBottom - bottom < 2) bottom = contentBottom;

        line.top = top;
        line.bottom = bottom;
      }

      const contentRight =
        blockRect.right -
        (parseFloat(style.borderRightWidth) || 0) -
        (parseFloat(style.paddingRight) || 0);
      const lineBreakTrailWidth = fontSize * 0.25;

      // Snap consecutive lines in the same block flush (with a 0.5px overlap on
      // the narrower line so it stays hidden inside the wider neighbor, avoiding
      // both subpixel hairlines and 1px overhang artifacts; the overlay group is
      // composited as a single opaque layer so overlaps never double-tint). Also
      // include the collapsed trailing space width native ::selection paints at
      // soft-wrapped line ends.
      for (let i = 0; i < lines.length - 1; i++) {
        const curr = lines[i];
        const next = lines[i + 1];
        curr.right = Math.min(contentRight, curr.right + lineBreakTrailWidth);
        const seam = (curr.bottom + next.top) / 2;
        if (curr.right <= next.right) {
          curr.bottom = Math.max(curr.bottom, seam + 0.5);
          next.top = Math.min(next.top, seam);
        } else {
          curr.bottom = Math.max(curr.bottom, seam);
          next.top = Math.min(next.top, seam - 0.5);
        }
      }

      // Match native ::selection's trailing newline indicator on paragraph
      // breaks when the selection continues into a following block.
      if (continuesToNextBlock) {
        const lastLine = lines[lines.length - 1];
        lastLine.right = Math.min(
          contentRight,
          lastLine.right + lineBreakTrailWidth,
        );
      }

      for (const line of lines) {
        const width = line.right - line.left;
        const height = line.bottom - line.top;
        if (width > 0 && height > 0) {
          results.push({
            top: line.top - originTop,
            left: line.left - originLeft,
            width,
            height,
          });
        }
      }
    }

    return results.length > 0 ? results : EMPTY_RECTS;
  } catch {
    return EMPTY_RECTS;
  }
}

function updateRects(editor: PlateEditor): void {
  const state = getOrCreateState(editor);
  const nextRects =
    state.focused || state.suppressed
      ? EMPTY_RECTS
      : computeSelectionRects(editor, state.paperEl);

  if (!rectsEqual(state.rects, nextRects)) {
    state.rects = nextRects;
    notifyListeners(state);
  }
}

/**
 * Suppresses the blurred selection highlight while another visual highlight
 * (such as a yellow draft comment mark) owns the exact same span.
 */
export function setBlurredSelectionSuppressed(
  editor: PlateEditor,
  suppressed: boolean,
): void {
  const state = getOrCreateState(editor);
  if (state.suppressed === suppressed) return;
  state.suppressed = suppressed;
  updateRects(editor);
}

/** Recomputes blurred selection geometry after external selection or layout updates. */
export function refreshBlurredSelection(editor: PlateEditor): void {
  updateRects(editor);
}

/**
 * Slate plugin that tracks editor focus/blur so `<BlurredSelectionOverlay />`
 * can preserve the visual selection highlight when focus leaves the editor
 * (e.g. clicking into the Assistant sidebar) without touching document marks,
 * Slate text nodes, undo history, autosave, or native copy behavior.
 */
export const BlurredSelectionPlugin = createPlatePlugin({
  key: BLURRED_SELECTION_KEY,
  handlers: {
    onFocus: ({ editor }) => {
      const state = getOrCreateState(editor);
      if (!state.focused) {
        state.focused = true;
        updateRects(editor);
      }
    },
    onBlur: ({ editor }) => {
      const state = getOrCreateState(editor);
      if (state.focused) {
        state.focused = false;
        updateRects(editor);
      }
    },
  },
});

/**
 * Non-interactive selection highlight overlay anchored inside `.paper`.
 * Renders full line-box rectangles composited in a single `mix-blend-mode:
 * multiply` layer so blurred selections look identical to native `::selection`
 * with zero shrinking, zero inter-line gaps, and zero double-tint seams.
 */
export function BlurredSelectionOverlay({
  editor,
  paperRef,
  layoutVersion,
}: {
  editor: PlateEditor;
  paperRef: RefObject<HTMLDivElement | null>;
  layoutVersion?: number;
}) {
  const rects = useSyncExternalStore(
    (onStoreChange) => {
      const state = getOrCreateState(editor);
      state.listeners.add(onStoreChange);
      return () => {
        state.listeners.delete(onStoreChange);
      };
    },
    () => selectionStates.get(editor)?.rects ?? EMPTY_RECTS,
    () => EMPTY_RECTS,
  );

  useEffect(() => {
    updateRects(editor);
  }, [editor, layoutVersion]);

  useEffect(() => {
    const paperEl = paperRef.current;
    const state = getOrCreateState(editor);
    state.paperEl = paperEl;
    updateRects(editor);

    if (!paperEl || typeof ResizeObserver === "undefined") {
      return () => {
        if (state.paperEl === paperEl) {
          state.paperEl = null;
        }
      };
    }

    const observer = new ResizeObserver(() => {
      updateRects(editor);
    });
    observer.observe(paperEl);

    let editorEl: HTMLElement | null = null;
    try {
      const node = editor.api.toDOMNode(editor);
      if (node instanceof HTMLElement && node !== paperEl) {
        editorEl = node;
        observer.observe(editorEl);
      }
    } catch {
      // Editor DOM may not be mounted yet
    }

    const handleWindowResize = () => updateRects(editor);
    window.addEventListener("resize", handleWindowResize);

    let cancelled = false;
    document.fonts?.ready
      .then(() => {
        if (!cancelled) updateRects(editor);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      observer.disconnect();
      window.removeEventListener("resize", handleWindowResize);
      if (state.paperEl === paperEl) {
        state.paperEl = null;
      }
    };
  }, [editor, paperRef]);

  if (rects.length === 0) return null;

  return (
    <div
      data-blurred-selection-overlay="true"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-[5] overflow-hidden select-none mix-blend-multiply"
    >
      {rects.map((rect, index) => (
        <div
          key={index}
          data-blurred-selection-rect="true"
          className="absolute bg-[#fce2e8]"
          style={{
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
        />
      ))}
    </div>
  );
}
