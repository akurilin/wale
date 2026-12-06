import type { Value } from "platejs";
import type { PlateEditor } from "platejs/react";

type CapturedPoint = {
  blockId: string;
  offset: number;
};

function getTextLength(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
    return (node as { text: string }).text.length;
  }
  if ("children" in node && Array.isArray((node as { children?: unknown[] }).children)) {
    let total = 0;
    for (const child of (node as { children: unknown[] }).children) {
      total += getTextLength(child);
    }
    return total;
  }
  return 0;
}

/** Computes a linear UTF-16 character offset within a top-level block for a Slate point. */
export function captureBlockPoint(
  children: Value,
  point: { path: number[]; offset: number },
): CapturedPoint | null {
  const blockIndex = point.path[0];
  const block = children[blockIndex] as
    | { id?: unknown; children?: unknown[] }
    | undefined;
  if (!block || typeof block.id !== "string") return null;

  let offset = 0;
  let current: unknown = block;
  for (let depth = 1; depth < point.path.length; depth++) {
    const idx = point.path[depth];
    if (
      !current ||
      typeof current !== "object" ||
      !("children" in current) ||
      !Array.isArray((current as { children?: unknown[] }).children)
    ) {
      return null;
    }
    const siblings = (current as { children: unknown[] }).children;
    for (let i = 0; i < idx && i < siblings.length; i++) {
      offset += getTextLength(siblings[i]);
    }
    current = siblings[idx];
  }

  return { blockId: block.id, offset: offset + point.offset };
}

/** Resolves a `{ blockId, offset }` back to a valid Slate point in `children`. */
function resolveBlockPoint(
  children: Value,
  captured: CapturedPoint,
): { path: number[]; offset: number } | null {
  const blockIndex = children.findIndex(
    (node) =>
      typeof node === "object" &&
      node !== null &&
      "id" in node &&
      (node as { id?: unknown }).id === captured.blockId,
  );
  if (blockIndex === -1) return null;

  let remaining = Math.max(0, captured.offset);
  let lastTextPoint: { path: number[]; offset: number } | null = null;

  const walk = (
    node: unknown,
    path: number[],
  ): { path: number[]; offset: number } | null => {
    if (!node || typeof node !== "object") return null;
    if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
      const len = (node as { text: string }).text.length;
      lastTextPoint = { path, offset: len };
      if (remaining <= len) {
        return { path, offset: remaining };
      }
      remaining -= len;
      return null;
    }
    if ("children" in node && Array.isArray((node as { children?: unknown[] }).children)) {
      const list = (node as { children: unknown[] }).children;
      for (let i = 0; i < list.length; i++) {
        const hit = walk(list[i], [...path, i]);
        if (hit) return hit;
      }
    }
    return null;
  };

  return walk(children[blockIndex], [blockIndex]) ?? lastTextPoint;
}

/**
 * Replaces the Plate document from an external source (another tab, assistant,
 * or revision restore) without polluting local undo history, clearing stale
 * undo/redo entries and restoring the user's selection when their block still
 * exists.
 */
export function replaceEditorDocument(editor: PlateEditor, nextDoc: Value): void {
  const prevSelection = editor.selection;
  const capturedAnchor = prevSelection
    ? captureBlockPoint(editor.children, prevSelection.anchor)
    : null;
  const capturedFocus = prevSelection
    ? captureBlockPoint(editor.children, prevSelection.focus)
    : null;

  editor.tf.withoutSaving(() => {
    editor.tf.setValue(nextDoc);
  });

  if (editor.history) {
    editor.history.undos = [];
    editor.history.redos = [];
  }

  if (capturedAnchor && capturedFocus) {
    const nextAnchor = resolveBlockPoint(editor.children, capturedAnchor);
    const nextFocus = resolveBlockPoint(editor.children, capturedFocus);
    if (nextAnchor && nextFocus) {
      try {
        editor.tf.withoutSaving(() => {
          editor.tf.select({ anchor: nextAnchor, focus: nextFocus });
        });
      } catch {
        // Ignore if selection cannot be restored cleanly
      }
    }
  }
}
