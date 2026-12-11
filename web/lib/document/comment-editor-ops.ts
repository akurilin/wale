"use client";

import {
  getCommentCount,
  getCommentKey,
  getCommentKeyId,
  getCommentKeys,
  getDraftCommentKey,
  isCommentNodeById,
} from "@platejs/comment";
import {
  ElementApi,
  KEYS,
  RangeApi,
  TextApi,
  type RangeRef,
  type TElement,
  type TRange,
  type TText,
  type Value,
} from "platejs";
import type { PlateEditor } from "platejs/react";
import { isLinkElement } from "./link-utils";
import { parseMarkdownToPlate } from "./markdown-to-plate";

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
 * UI-only Slate decoration flag (intentionally outside the `comment_` mark
 * namespace) that tells `CommentLeaf` to paint the active draft highlight
 * without mutating `editor.children` or persisting anything to Postgres.
 */
export const DRAFT_COMMENT_DECORATION_KEY = "waleDraftCommentDecoration";

const draftRangeRefs = new WeakMap<object, RangeRef>();

function safeRedecorate(editor: PlateEditor): void {
  try {
    editor.api.redecorate();
  } catch {
    // Editor may not be mounted yet or already torn down
  }
}

function isPointValidInEditor(
  editor: PlateEditor,
  point: { path: number[]; offset: number },
): boolean {
  const entry = editor.api.node(point.path);
  if (!entry || !TextApi.isText(entry[0])) return false;
  return point.offset >= 0 && point.offset <= entry[0].text.length;
}

/**
 * Registers or clears the live `RangeRef` backing the transient draft comment
 * decoration and triggers a redecorate without touching document state.
 */
export function setDraftCommentRangeRef(
  editor: PlateEditor,
  rangeRef: RangeRef | null,
): void {
  if (rangeRef) {
    draftRangeRefs.set(editor, rangeRef);
  } else if (!draftRangeRefs.delete(editor)) {
    // Nothing was registered; avoid calling redecorate() on initial mount
    // before Plate's EditorMethodsEffect has wired it up.
    return;
  }
  safeRedecorate(editor);
}

/** Returns whether this editor currently tracks a live draft comment `RangeRef`. */
export function hasDraftCommentRangeRef(editor: object): boolean {
  return draftRangeRefs.has(editor);
}

/**
 * Returns the current forward, non-collapsed `TRange` for the active draft
 * comment (tracked via Slate's `RangeRef`), or `null` if none / collapsed /
 * invalidated by a whole-document replacement.
 */
export function getDraftCommentRange(editor: PlateEditor): TRange | null {
  const current = draftRangeRefs.get(editor)?.current ?? null;
  if (!current || RangeApi.isCollapsed(current)) return null;
  const [anchor, focus] = RangeApi.edges(current);
  if (
    !isPointValidInEditor(editor, anchor) ||
    !isPointValidInEditor(editor, focus)
  ) {
    return null;
  }
  return { anchor, focus };
}

/**
 * Applies a real, undoable `comment_<id>` mark in one atomic history batch.
 * Pressing Cmd+Z removes the mark cleanly.
 */
export function commitCommentMark(
  editor: PlateEditor,
  range: TRange,
  commentId: string,
): void {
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

type InlineReplacementNode = TText | TElement;

function applyMarksToInlineNodes(
  nodes: InlineReplacementNode[],
  baseMarks: Record<string, unknown>,
): InlineReplacementNode[] {
  return nodes.map((node) => {
    if (TextApi.isText(node)) {
      return { ...baseMarks, ...node } as TText;
    }
    if (ElementApi.isElement(node) && Array.isArray(node.children)) {
      return {
        ...node,
        children: applyMarksToInlineNodes(
          node.children as InlineReplacementNode[],
          baseMarks,
        ),
      } as TElement;
    }
    return node;
  });
}

function buildInlineReplacementNodes(
  newText: string,
  preservedMarks: Record<string, unknown>,
): { nodes: InlineReplacementNode[]; hasLink: boolean } {
  const parsed = parseMarkdownToPlate(newText);
  if (
    parsed.hasFormatting &&
    parsed.nodes.length === 1 &&
    parsed.nodes[0].type === KEYS.p &&
    Array.isArray(parsed.nodes[0].children) &&
    parsed.nodes[0].children.length > 0
  ) {
    const inlineChildren = parsed.nodes[0].children as InlineReplacementNode[];
    const hasLink = inlineChildren.some((node) => isLinkElement(node));
    return {
      nodes: applyMarksToInlineNodes(inlineChildren, preservedMarks),
      hasLink,
    };
  }

  return {
    nodes: [{ ...preservedMarks, text: newText } as TText],
    hasLink: false,
  };
}

/**
 * Replaces the text spanned by `comment_<id>` in ONE atomic, natively undoable
 * Slate transform (preserving `comment_<id>: true` and surrounding formatting).
 * Inline Markdown (such as `[label](https://...)`, `**bold**`, `*italic*`, and
 * `` `code` ``) is parsed into real Plate link/formatted nodes instead of raw
 * Markdown text.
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

  const { nodes: replacementNodes, hasLink } = buildInlineReplacementNodes(
    newText,
    preservedMarks,
  );

  const targetRange: TRange = {
    anchor: { path: firstPath, offset: 0 },
    focus: { path: lastPath, offset: (lastNode as TText).text.length },
  };

  editor.tf.withoutMerging(() => {
    editor.tf.withoutNormalizing(() => {
      editor.tf.select(targetRange);
      if (hasLink) {
        editor.tf.unwrapNodes({
          match: (n) => isLinkElement(n),
          split: true,
        });
      }
      editor.tf.delete();
      editor.tf.insertNodes(replacementNodes, { select: false });
    });
  });

  return true;
}
