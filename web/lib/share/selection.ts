"use client";

import { RangeApi, type TRange } from "platejs";
import type { PlateEditor } from "platejs/react";
import { getBlockPlainText } from "@/lib/document/agent-edit-diff";
import { captureBlockPoint } from "@/lib/document/replace-editor-document";
import {
  type FeedbackAnchorSegmentInput,
  MAX_ANCHOR_SEGMENTS,
  MAX_QUOTED_CHARS,
} from "./types";

export type CapturedFeedbackSelection = {
  kind: "ok";
  segments: FeedbackAnchorSegmentInput[];
  quotedText: string;
  rect: DOMRect;
};

export type OversizedFeedbackSelection = {
  kind: "too_long";
  reason: string;
  rect: DOMRect;
};

export type FeedbackSelectionCapture =
  | CapturedFeedbackSelection
  | OversizedFeedbackSelection;

function isNodeInside(root: Node, target: Node | null): boolean {
  if (!target) return false;
  return root === target || root.contains(target);
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function snapOffsetToCodePoint(
  text: string,
  offset: number,
  direction: "start" | "end",
): number {
  const clamped = Math.max(0, Math.min(offset, text.length));
  if (
    clamped > 0 &&
    clamped < text.length &&
    isHighSurrogate(text.charCodeAt(clamped - 1)) &&
    isLowSurrogate(text.charCodeAt(clamped))
  ) {
    return direction === "start" ? clamped - 1 : clamped + 1;
  }
  return clamped;
}

/**
 * Resolves the active non-collapsed selection inside a read-only Plate editor
 * into ordered top-level block UTF-16 anchor segments (handling backward
 * selections, nested links, blockquote paragraphs, surrogate pairs, and void
 * `<hr>` blocks) plus the DOM bounding rect for positioning a floating pill.
 * Explicitly reports oversized selections instead of truncating silently.
 */
export function captureReadOnlySelection(
  editor: PlateEditor,
): FeedbackSelectionCapture | null {
  let editorEl: HTMLElement | null = null;
  try {
    const domNode = editor.api.toDOMNode(editor);
    if (domNode instanceof HTMLElement) editorEl = domNode;
  } catch {
    return null;
  }
  if (!editorEl) return null;

  const domSel = window.getSelection();
  if (!domSel || domSel.isCollapsed || domSel.rangeCount === 0) {
    return null;
  }

  const domRange = domSel.getRangeAt(0);
  if (
    !isNodeInside(editorEl, domRange.startContainer) ||
    !isNodeInside(editorEl, domRange.endContainer)
  ) {
    return null;
  }

  const rect = domRange.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) {
    return null;
  }

  let slateRange: TRange | null = null;
  try {
    const converted = editor.api.toSlateRange(domRange, {
      exactMatch: false,
      suppressThrow: true,
    });
    if (converted && !RangeApi.isCollapsed(converted)) {
      slateRange = converted;
    }
  } catch {
    slateRange = null;
  }

  if (
    !slateRange &&
    editor.selection &&
    !RangeApi.isCollapsed(editor.selection)
  ) {
    slateRange = editor.selection;
  }
  if (!slateRange) return null;

  const [startPoint, endPoint] = RangeApi.edges(slateRange);
  const startCaptured = captureBlockPoint(editor.children, startPoint);
  const endCaptured = captureBlockPoint(editor.children, endPoint);
  if (!startCaptured || !endCaptured) return null;

  const startBlockIdx = startPoint.path[0];
  const endBlockIdx = endPoint.path[0];
  if (
    startBlockIdx < 0 ||
    endBlockIdx < startBlockIdx ||
    endBlockIdx >= editor.children.length
  ) {
    return null;
  }

  const segments: FeedbackAnchorSegmentInput[] = [];
  const quoteParts: string[] = [];
  let totalChars = 0;

  for (let idx = startBlockIdx; idx <= endBlockIdx; idx++) {
    const block = editor.children[idx] as {
      id?: unknown;
      type?: unknown;
    };
    if (!block || typeof block.id !== "string" || block.type === "hr") {
      continue;
    }

    const blockText = getBlockPlainText(block);
    if (blockText.length === 0) continue;

    const rawStart = idx === startBlockIdx ? startCaptured.offset : 0;
    const rawEnd = idx === endBlockIdx ? endCaptured.offset : blockText.length;

    const start = snapOffsetToCodePoint(blockText, rawStart, "start");
    const end = snapOffsetToCodePoint(blockText, rawEnd, "end");
    if (end <= start) continue;

    const slice = blockText.slice(start, end);
    totalChars += slice.length;
    if (totalChars > MAX_QUOTED_CHARS) {
      return {
        kind: "too_long",
        reason: `Select a shorter passage to comment (max ${MAX_QUOTED_CHARS.toLocaleString()} chars)`,
        rect,
      };
    }
    if (segments.length >= MAX_ANCHOR_SEGMENTS) {
      return {
        kind: "too_long",
        reason: `Select fewer paragraphs to comment (max ${MAX_ANCHOR_SEGMENTS})`,
        rect,
      };
    }

    segments.push({ blockId: block.id, start, end });
    quoteParts.push(slice);
  }

  const quotedText = quoteParts.join("\n\n").trim();
  if (segments.length === 0 || quotedText.length === 0) {
    return null;
  }

  return { kind: "ok", segments, quotedText, rect };
}
