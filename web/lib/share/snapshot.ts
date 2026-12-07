import { createHash } from "node:crypto";
import { isValidAssetId } from "@/lib/assets/types";
import { getBlockPlainText } from "@/lib/document/agent-edit-diff";
import { canonicalJsonString } from "@/lib/document/canonical-json";
import { normalizeLinkUrl } from "@/lib/document/link-utils";
import {
  createEmptyDocument,
  isTextLeaf,
  normalizeDocument,
  type PlateBlock,
  type PlateLeaf,
  type PlateNode,
  type PlateValue,
} from "@/lib/document/plate-doc";
import {
  type FeedbackAnchor,
  type FeedbackAnchorSegment,
  type FeedbackAnchorSegmentInput,
  MAX_ANCHOR_SEGMENTS,
  MAX_QUOTED_CHARS,
} from "./types";

const ALLOWED_BLOCK_TYPES = new Set([
  "p",
  "h1",
  "h2",
  "h3",
  "blockquote",
  "code_block",
  "code_line",
  "hr",
  "img",
]);

const ALLOWED_LEAF_MARKS = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "code",
  "highlight",
] as const;

const CONTEXT_CHARS = 32;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Returns true if `offset` falls strictly between a UTF-16 surrogate pair. */
function splitsSurrogatePair(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return false;
  return (
    isHighSurrogate(text.charCodeAt(offset - 1)) &&
    isLowSurrogate(text.charCodeAt(offset))
  );
}

/** Slices `[start, end)` snapping boundaries to whole Unicode code points so Postgres `jsonb` never sees unpaired surrogates. */
function sliceWholeCodePoints(text: string, start: number, end: number): string {
  let safeStart = Math.max(0, Math.min(start, text.length));
  let safeEnd = Math.max(safeStart, Math.min(end, text.length));
  if (splitsSurrogatePair(text, safeStart)) {
    safeStart += 1;
  }
  if (splitsSurrogatePair(text, safeEnd)) {
    safeEnd -= 1;
  }
  if (safeEnd <= safeStart) return "";
  return text.slice(safeStart, safeEnd);
}

function sanitizeLeaf(node: PlateLeaf): PlateLeaf {
  const clean: PlateLeaf = { text: node.text };
  for (const mark of ALLOWED_LEAF_MARKS) {
    if (node[mark] === true) {
      clean[mark] = true;
    }
  }
  return clean;
}

function sameCleanMarks(a: PlateLeaf, b: PlateLeaf): boolean {
  for (const mark of ALLOWED_LEAF_MARKS) {
    if (Boolean(a[mark]) !== Boolean(b[mark])) return false;
  }
  return true;
}

/** Merges adjacent leaves with identical marks after comment marks are stripped. */
function compactLeaves(nodes: PlateNode[]): PlateNode[] {
  const merged: PlateNode[] = [];
  for (const node of nodes) {
    if (isTextLeaf(node)) {
      const prev = merged.at(-1);
      if (prev && isTextLeaf(prev) && sameCleanMarks(prev, node)) {
        prev.text += node.text;
        continue;
      }
    }
    merged.push(node);
  }
  return merged.length > 0 ? merged : [{ text: "" }];
}

function sanitizeChildren(nodes: unknown[], depth = 0): PlateNode[] {
  if (depth > 12) return [{ text: "" }];

  const out: PlateNode[] = [];
  for (const raw of nodes) {
    if (!raw || typeof raw !== "object") continue;

    if (isTextLeaf(raw)) {
      out.push(sanitizeLeaf(raw));
      continue;
    }

    const elem = raw as Record<string, unknown>;
    const type = typeof elem.type === "string" ? elem.type : "";
    const rawChildren = Array.isArray(elem.children) ? elem.children : [];

    if (type === "a") {
      const safeUrl =
        typeof elem.url === "string" ? normalizeLinkUrl(elem.url) : null;
      const cleanChildren = sanitizeChildren(rawChildren, depth + 1);
      if (safeUrl) {
        out.push({
          type: "a",
          url: safeUrl,
          children: cleanChildren,
        });
      } else {
        out.push(...cleanChildren);
      }
      continue;
    }

    if (type === "p" || type === "code_line") {
      out.push({
        type,
        children: sanitizeChildren(rawChildren, depth + 1),
      });
      continue;
    }

    // Flatten unsupported inline/nested elements down to their sanitized text.
    if (rawChildren.length > 0) {
      out.push(...sanitizeChildren(rawChildren, depth + 1));
    }
  }

  return compactLeaves(out);
}

function deterministicSnapshotBlockId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 10);
}

/**
 * Canonical revision hash of the reviewer-visible public view (`title` +
 * sanitized `doc`). Excludes private owner comment marks so owner triage never
 * triggers false refresh banners, while catching title-only edits.
 */
export function getShareSnapshotRevision(
  title: string,
  sanitizedDoc: PlateValue,
): string {
  return createHash("sha256")
    .update(canonicalJsonString({ title, doc: sanitizedDoc }))
    .digest("hex");
}

/**
 * Constructs a clean, public snapshot Plate document strictly from an allowlist
 * of supported block types, content formatting marks, list attributes, and
 * validated hyperlinks. Strips all `comment` / `comment_*` marks and arbitrary
 * extra properties, and guarantees deterministic, unique top-level block IDs.
 */
export function buildSanitizedSnapshotDoc(rawDoc: unknown): PlateValue {
  const normalized = normalizeDocument(rawDoc);
  const seenIds = new Set<string>();
  const blocks: PlateBlock[] = [];

  for (let index = 0; index < normalized.length; index++) {
    const block = normalized[index];
    const requestedType = ALLOWED_BLOCK_TYPES.has(block.type) ? block.type : "p";
    const isValidImage =
      requestedType === "img" && isValidAssetId(block.assetId);
    const type =
      requestedType === "img" && !isValidImage ? "p" : requestedType;
    const children =
      type === "hr" || type === "img"
        ? [{ text: "" }]
        : sanitizeChildren(block.children, 1);

    const cleanBlock: PlateBlock = {
      id: "",
      type,
      children,
    };

    if (type === "img" && isValidAssetId(block.assetId)) {
      cleanBlock.assetId = block.assetId;
      if (typeof block.alt === "string" && block.alt.length > 0) {
        cleanBlock.alt = block.alt.slice(0, 1000);
      }
      if (typeof block.caption === "string" && block.caption.length > 0) {
        cleanBlock.caption = block.caption.slice(0, 2000);
      }
      if (
        typeof block.width === "number" &&
        Number.isInteger(block.width) &&
        block.width > 0 &&
        block.width <= 50_000
      ) {
        cleanBlock.width = block.width;
      }
      if (
        typeof block.height === "number" &&
        Number.isInteger(block.height) &&
        block.height > 0 &&
        block.height <= 50_000
      ) {
        cleanBlock.height = block.height;
      }
    }

    if (
      typeof block.listStyleType === "string" &&
      block.listStyleType.trim().length > 0 &&
      block.listStyleType.length <= 32
    ) {
      cleanBlock.listStyleType = block.listStyleType;
    }
    if (
      typeof block.indent === "number" &&
      Number.isInteger(block.indent) &&
      block.indent >= 0 &&
      block.indent <= 10
    ) {
      cleanBlock.indent = block.indent;
    }
    if (typeof block.checked === "boolean") {
      cleanBlock.checked = block.checked;
    }
    if (typeof block.lang === "string" && block.lang.length <= 40) {
      cleanBlock.lang = block.lang;
    }
    const rawListStart = (block as Record<string, unknown>).listStart;
    if (
      typeof rawListStart === "number" &&
      Number.isInteger(rawListStart) &&
      rawListStart >= 1 &&
      rawListStart <= 10_000
    ) {
      (cleanBlock as Record<string, unknown>).listStart = rawListStart;
    }

    const rawId =
      typeof block.id === "string" ? block.id.trim() : "";
    let blockId =
      rawId.length > 0 && rawId.length <= 64 && !seenIds.has(rawId)
        ? rawId
        : "";
    if (!blockId) {
      const contentFingerprint = canonicalJsonString(cleanBlock);
      let attempt = 0;
      do {
        blockId = deterministicSnapshotBlockId(
          `snap:${index}:${attempt}:${contentFingerprint}`,
        );
        attempt += 1;
      } while (seenIds.has(blockId));
    }
    seenIds.add(blockId);
    cleanBlock.id = blockId;

    blocks.push(cleanBlock);
  }

  return blocks.length > 0
    ? blocks
    : createEmptyDocument(deterministicSnapshotBlockId("snap:empty"));
}

export type ValidateAnchorResult =
  | { ok: true; anchor: FeedbackAnchor }
  | { ok: false; error: string };

/**
 * Validates client-submitted UTF-16 anchor segments directly against the
 * immutable `snapshotDoc` and derives `text`, `prefix`, and `suffix`
 * authoritatively on the server so quoted text can never be spoofed.
 */
export function validateAndBuildAnchor(
  snapshotDoc: PlateValue,
  rawSegments: FeedbackAnchorSegmentInput[],
): ValidateAnchorResult {
  if (!Array.isArray(rawSegments) || rawSegments.length === 0) {
    return { ok: false, error: "Select some text to comment on." };
  }
  if (rawSegments.length > MAX_ANCHOR_SEGMENTS) {
    return {
      ok: false,
      error: `Selection spans too many blocks (max ${MAX_ANCHOR_SEGMENTS}).`,
    };
  }

  const blockIndexById = new Map<string, number>();
  for (let i = 0; i < snapshotDoc.length; i++) {
    blockIndexById.set(snapshotDoc[i].id, i);
  }

  const segments: FeedbackAnchorSegment[] = [];
  let lastBlockIndex = -1;
  let totalQuotedChars = 0;
  let firstBlockText = "";
  let lastBlockText = "";

  for (const raw of rawSegments) {
    const blockIndex = blockIndexById.get(raw.blockId);
    if (blockIndex === undefined) {
      return { ok: false, error: "Selected block was not found in snapshot." };
    }
    if (blockIndex <= lastBlockIndex) {
      return {
        ok: false,
        error: "Selection segments must be strictly ordered by block.",
      };
    }

    const block = snapshotDoc[blockIndex];
    if (block.type === "hr") {
      return { ok: false, error: "Horizontal rules cannot be commented on." };
    }
    if (block.type === "img") {
      return { ok: false, error: "Images cannot be commented on." };
    }

    const blockText = getBlockPlainText(block);
    if (
      !Number.isInteger(raw.start) ||
      !Number.isInteger(raw.end) ||
      raw.start < 0 ||
      raw.end <= raw.start ||
      raw.end > blockText.length
    ) {
      return {
        ok: false,
        error: "Selection range is out of bounds for the snapshot block.",
      };
    }

    if (
      splitsSurrogatePair(blockText, raw.start) ||
      splitsSurrogatePair(blockText, raw.end)
    ) {
      return {
        ok: false,
        error: "Selection boundary splits a Unicode character.",
      };
    }

    const text = blockText.slice(raw.start, raw.end);
    totalQuotedChars += text.length;
    if (totalQuotedChars > MAX_QUOTED_CHARS) {
      return {
        ok: false,
        error: `Selected text is too long (max ${MAX_QUOTED_CHARS} characters).`,
      };
    }

    if (segments.length === 0) {
      firstBlockText = blockText;
    }
    lastBlockText = blockText;
    lastBlockIndex = blockIndex;

    segments.push({
      blockId: block.id,
      blockIndex,
      start: raw.start,
      end: raw.end,
      text,
    });
  }

  const combinedTrimmed = segments
    .map((s) => s.text)
    .join("")
    .trim();
  if (combinedTrimmed.length === 0) {
    return { ok: false, error: "Select non-whitespace text to comment on." };
  }

  const first = segments[0];
  const last = segments[segments.length - 1];
  const prefix = sliceWholeCodePoints(
    firstBlockText,
    Math.max(0, first.start - CONTEXT_CHARS),
    first.start,
  );
  const suffix = sliceWholeCodePoints(
    lastBlockText,
    last.end,
    Math.min(lastBlockText.length, last.end + CONTEXT_CHARS),
  );

  return {
    ok: true,
    anchor: { segments, prefix, suffix },
  };
}
