"use client";

import {
  getCommentCount,
  getCommentKey,
  getCommentKeyId,
  getCommentKeys,
  getDraftCommentKey,
  isCommentNodeById,
} from "@platejs/comment";
import { KEYS, TextApi, type TRange, type TText, type Value } from "platejs";
import type { PlateEditor } from "platejs/react";

/**
 * Scans a Plate value and returns the set of all active (non-draft) comment
 * IDs currently anchored to at least one non-empty text leaf.
 *
 * Used by the margin rail so deleting all text inside a comment hides its
 * bubble immediately while pressing Cmd+Z restores both text and bubble.
 */
export function getActiveCommentIds(value: Value): Set<string> {
  const ids = new Set<string>();
  const draftKey = getDraftCommentKey();

  const walk = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (TextApi.isText(node)) {
        if (node.text.length === 0) continue;
        for (const key of getCommentKeys(node)) {
          if (key === draftKey) continue;
          if ((node as Record<string, unknown>)[key] === true) {
            ids.add(getCommentKeyId(key));
          }
        }
      } else if ("children" in node && Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };

  walk(value);
  return ids;
}

/**
 * Extracts the current plain text across all leaves carrying `comment_<id>`.
 * Always reflects edits the user made inside the commented range.
 */
export function getCommentText(editor: PlateEditor, commentId: string): string {
  const entries = [
    ...editor.api.nodes({
      at: [],
      match: (n) => TextApi.isText(n) && isCommentNodeById(n, commentId),
    }),
  ];

  if (entries.length === 0) return "";

  const parts: string[] = [];
  let lastBlockPath: number | null = null;

  for (const [node, path] of entries) {
    const topBlockIdx = path[0];
    if (lastBlockPath !== null && topBlockIdx !== lastBlockPath) {
      parts.push("\n\n");
    }
    parts.push((node as TText).text);
    lastBlockPath = topBlockIdx;
  }

  return parts.join("");
}

/**
 * Applies a transient draft comment highlight WITHOUT recording an undo step,
 * so canceling a draft leaves the editor's Cmd+Z stack completely untouched.
 */
export function applyDraftCommentMark(
  editor: PlateEditor,
  range: TRange,
): void {
  const draftKey = getDraftCommentKey();
  editor.tf.withoutSaving(() => {
    editor.tf.setNodes(
      { [KEYS.comment]: true, [draftKey]: true },
      { at: range, match: TextApi.isText, split: true },
    );
  });
}

/** Removes any transient `comment_draft` highlight without recording history. */
export function clearDraftCommentMark(editor: PlateEditor): void {
  const draftKey = getDraftCommentKey();
  const draftNodes = [
    ...editor.api.nodes({
      at: [],
      match: (n) =>
        TextApi.isText(n) &&
        Boolean((n as Record<string, unknown>)[draftKey]),
    }),
  ];

  if (draftNodes.length === 0) return;

  editor.tf.withoutSaving(() => {
    editor.tf.withoutNormalizing(() => {
      for (const [node, path] of draftNodes) {
        const hasRealComments = getCommentCount(node as TText) > 0;
        const keysToUnset = hasRealComments
          ? [draftKey]
          : [KEYS.comment, draftKey];
        editor.tf.unsetNodes(keysToUnset, { at: path });
      }
    });
  });
}

/**
 * Converts the transient draft highlight into a real, undoable `comment_<id>`
 * mark in one atomic history batch. Pressing Cmd+Z removes the mark cleanly.
 */
export function commitCommentMark(
  editor: PlateEditor,
  range: TRange,
  commentId: string,
): void {
  clearDraftCommentMark(editor);

  const commentKey = getCommentKey(commentId);
  editor.tf.withoutMerging(() => {
    editor.tf.setNodes(
      { [KEYS.comment]: true, [commentKey]: true },
      { at: range, match: TextApi.isText, split: true },
    );
  });
}

/**
 * Strips `comment_<id>` from all leaves in one atomic undoable batch while
 * preserving any other overlapping comments on the same text.
 */
export function removeCommentMark(
  editor: PlateEditor,
  commentId: string,
): void {
  const commentKey = getCommentKey(commentId);
  const matching = [
    ...editor.api.nodes({
      at: [],
      match: (n) => TextApi.isText(n) && isCommentNodeById(n, commentId),
    }),
  ];

  if (matching.length === 0) return;

  editor.tf.withoutMerging(() => {
    editor.tf.withoutNormalizing(() => {
      for (const [node, path] of matching) {
        const remainingCount = getCommentCount(node as TText) - 1;
        const keysToUnset =
          remainingCount > 0 ? [commentKey] : [KEYS.comment, commentKey];
        editor.tf.unsetNodes(keysToUnset, { at: path });
      }
    });
  });
}

/**
 * Replaces the text spanned by `comment_<id>` in ONE atomic, natively undoable
 * Slate transform (preserving `comment_<id>: true` and surrounding formatting).
 *
 * Returns `true` if the comment span was found and updated.
 */
export function replaceCommentedRange(
  editor: PlateEditor,
  commentId: string,
  newText: string,
): boolean {
  const entries = [
    ...editor.api.nodes({
      at: [],
      match: (n) => TextApi.isText(n) && isCommentNodeById(n, commentId),
    }),
  ];

  if (entries.length === 0) return false;

  const [firstNode, firstPath] = entries[0];
  const [lastNode, lastPath] = entries[entries.length - 1];

  const preservedMarks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(firstNode as Record<string, unknown>)) {
    if (key !== "text" && value !== undefined) {
      preservedMarks[key] = value;
    }
  }
  preservedMarks[KEYS.comment] = true;
  preservedMarks[getCommentKey(commentId)] = true;

  const targetRange: TRange = {
    anchor: { path: firstPath, offset: 0 },
    focus: { path: lastPath, offset: (lastNode as TText).text.length },
  };

  editor.tf.withoutMerging(() => {
    editor.tf.withoutNormalizing(() => {
      editor.tf.select(targetRange);
      editor.tf.delete();
      editor.tf.insertNodes(
        { ...preservedMarks, text: newText } as TText,
        { select: false },
      );
    });
  });

  return true;
}
