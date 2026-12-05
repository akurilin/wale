"use client";

import { RangeApi, type TRange } from "platejs";
import {
  createPlatePlugin,
  PlateLeaf,
  type PlateEditor,
  type PlateLeafProps,
} from "platejs/react";

export const BLURRED_SELECTION_KEY = "blurredSelection";

type BlurredSelectionState = {
  focused: boolean;
  suppressed: boolean;
  focusRedecorateRaf: number | null;
};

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
      focusRedecorateRaf: null,
    };
    selectionStates.set(editor, state);
  }
  return state;
}

function safeRedecorate(editor: PlateEditor): void {
  try {
    editor.api.redecorate();
  } catch {
    // Editor may not be mounted yet or already torn down
  }
}

/**
 * Suppresses the blurred selection tint while another visual highlight (such
 * as a yellow draft comment mark) owns the exact same span.
 */
export function setBlurredSelectionSuppressed(
  editor: PlateEditor,
  suppressed: boolean,
): void {
  const state = getOrCreateState(editor);
  if (state.suppressed === suppressed) return;
  state.suppressed = suppressed;
  safeRedecorate(editor);
}

/** Re-runs blurred selection decorations after external selection updates. */
export function refreshBlurredSelection(editor: PlateEditor): void {
  safeRedecorate(editor);
}

function BlurredSelectionLeaf(props: PlateLeafProps) {
  return (
    <PlateLeaf
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        "data-blurred-selection": "true",
      }}
    >
      {props.children}
    </PlateLeaf>
  );
}

/**
 * Slate decoration plugin that preserves the visual selection highlight when
 * focus leaves the editor (e.g. clicking into the Assistant sidebar). Because
 * it uses decorations rather than document marks, it never touches undo
 * history, autosave, or native copy behavior in other panes.
 */
export const BlurredSelectionPlugin = createPlatePlugin({
  key: BLURRED_SELECTION_KEY,
  node: {
    isLeaf: true,
    isDecoration: true,
  },
  handlers: {
    onFocus: ({ editor }) => {
      const state = getOrCreateState(editor);
      if (!state.focused) {
        state.focused = true;
        // Defer redecorate past the current mousedown/focus event so Slate
        // doesn't re-render mid-click and restore the previous selection over
        // the user's new caret position. CSS `:not(:focus-within)` hides the
        // blurred tint immediately on focus.
        if (state.focusRedecorateRaf !== null) {
          cancelAnimationFrame(state.focusRedecorateRaf);
        }
        state.focusRedecorateRaf = requestAnimationFrame(() => {
          state.focusRedecorateRaf = null;
          safeRedecorate(editor);
        });
      }
    },
    onBlur: ({ editor }) => {
      const state = getOrCreateState(editor);
      if (state.focusRedecorateRaf !== null) {
        cancelAnimationFrame(state.focusRedecorateRaf);
        state.focusRedecorateRaf = null;
      }
      if (state.focused) {
        state.focused = false;
        safeRedecorate(editor);
      }
    },
  },
  decorate: ({ editor, entry: [, path] }) => {
    if (path.length !== 1) return [];

    const state = getOrCreateState(editor);
    if (state.focused || state.suppressed) return [];

    const selection = editor.selection;
    if (!selection || RangeApi.isCollapsed(selection)) return [];

    try {
      if (
        !editor.api.hasPath(selection.anchor.path) ||
        !editor.api.hasPath(selection.focus.path)
      ) {
        return [];
      }

      const [start, end] = RangeApi.edges(selection);
      const blockIdx = path[0];
      const startBlock = start.path[0];
      const endBlock = end.path[0];

      if (blockIdx < startBlock || blockIdx > endBlock) {
        return [];
      }

      let range: TRange | null = null;
      if (blockIdx === startBlock && blockIdx === endBlock) {
        range = { anchor: start, focus: end };
      } else if (blockIdx === startBlock) {
        const blockEnd = editor.api.end(path);
        if (blockEnd) range = { anchor: start, focus: blockEnd };
      } else if (blockIdx === endBlock) {
        const blockStart = editor.api.start(path);
        if (blockStart) range = { anchor: blockStart, focus: end };
      } else {
        const blockStart = editor.api.start(path);
        const blockEnd = editor.api.end(path);
        if (blockStart && blockEnd) {
          range = { anchor: blockStart, focus: blockEnd };
        }
      }

      if (!range || RangeApi.isCollapsed(range)) return [];
      return [{ ...range, [BLURRED_SELECTION_KEY]: true }];
    } catch {
      return [];
    }
  },
}).withComponent(BlurredSelectionLeaf);
