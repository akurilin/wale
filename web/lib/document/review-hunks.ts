import type { TElement, TText, Value } from "platejs";
import {
  diffBlockTextSegments,
  diffFormattingRanges,
  getBlockPlainText,
} from "./agent-edit-diff";
import { canonicalJsonString } from "./canonical-json";

export type ReviewDecision = "pending" | "accepted" | "rejected";

export type ReviewBlockState =
  | "modified"
  | "added"
  | "removed"
  | "accepted"
  | "rejected";

export type ReviewHunk = {
  id: string;
  baseBlocks: TElement[];
  proposedBlocks: TElement[];
};

export type ReviewSegment =
  | { kind: "unchanged"; blocks: TElement[] }
  | { kind: "hunk"; hunk: ReviewHunk };

export type ReviewSession = {
  segments: ReviewSegment[];
  hunks: ReviewHunk[];
};

const CONTENT_MARK_KEYS = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "code",
  "highlight",
] as const;

type FlatSegment = {
  text: string;
  marks: Record<string, unknown>;
  url?: string;
};

function isRecord(node: unknown): node is Record<string, unknown> {
  return typeof node === "object" && node !== null;
}

function isTextLeaf(node: unknown): node is TText & Record<string, unknown> {
  return isRecord(node) && typeof node.text === "string";
}

function isLinkNode(
  node: unknown,
): node is TElement & { type: "a"; url: string; children: unknown[] } {
  return (
    isRecord(node) &&
    !isTextLeaf(node) &&
    node.type === "a" &&
    typeof node.url === "string" &&
    Array.isArray(node.children)
  );
}

function getBlockId(block: TElement): string | null {
  const id = (block as { id?: unknown }).id;
  return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Strips inline comment marks (`comment`, `comment_*`) when comparing two
 * blocks so comment-only assistant turns never trigger text-edit review.
 */
function stripCommentMarks(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(stripCommentMarks);
  }
  if (!isRecord(node)) return node;

  if (isTextLeaf(node)) {
    const clean: Record<string, unknown> = { text: node.text };
    for (const [k, v] of Object.entries(node)) {
      if (k === "text" || k === "comment" || k.startsWith("comment_")) continue;
      if (v !== undefined) clean[k] = v;
    }
    return clean;
  }

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    out[k] = k === "children" ? stripCommentMarks(v) : v;
  }
  return out;
}

/**
 * Normalizes neighboring text leaves with identical non-comment marks before
 * equality checks so comment-mark splits don't cause false positives.
 */
function normalizeForComparison(node: unknown): unknown {
  const stripped = stripCommentMarks(node);
  const mergeChildren = (value: unknown): unknown => {
    if (!isRecord(value) || !Array.isArray(value.children)) return value;
    const merged: unknown[] = [];
    for (const rawChild of value.children) {
      const child = mergeChildren(rawChild);
      if (isTextLeaf(child) && child.text.length === 0) continue;
      const prev = merged.at(-1);
      if (prev && isTextLeaf(prev) && isTextLeaf(child)) {
        const prevMarks = { ...prev, text: "" };
        const childMarks = { ...child, text: "" };
        if (canonicalJsonString(prevMarks) === canonicalJsonString(childMarks)) {
          prev.text += child.text;
          continue;
        }
      }
      merged.push(child);
    }
    return {
      ...value,
      children: merged.length > 0 ? merged : [{ text: "" }],
    };
  };
  return mergeChildren(stripped);
}

function areBlocksContentEqual(a: TElement, b: TElement): boolean {
  return (
    canonicalJsonString(normalizeForComparison(a)) ===
    canonicalJsonString(normalizeForComparison(b))
  );
}

/**
 * Computes LCS of matching top-level block IDs between `baseDoc` and
 * `proposedDoc` so inserted, deleted, and reordered blocks align cleanly.
 */
function alignBlocksById(
  baseDoc: Value,
  proposedDoc: Value,
): Array<{ baseIndex: number; proposedIndex: number }> {
  const baseIds = baseDoc.map(getBlockId);
  const propIds = proposedDoc.map(getBlockId);
  const m = baseIds.length;
  const n = propIds.length;

  // Fast check: only run DP over IDs that exist in both documents
  const propIdSet = new Set(propIds.filter((id): id is string => id !== null));
  const commonBaseIndices: number[] = [];
  for (let i = 0; i < m; i++) {
    const id = baseIds[i];
    if (id !== null && propIdSet.has(id)) {
      commonBaseIndices.push(i);
    }
  }

  const baseIdSet = new Set(
    commonBaseIndices.map((idx) => baseIds[idx] as string),
  );
  const commonPropIndices: number[] = [];
  for (let j = 0; j < n; j++) {
    const id = propIds[j];
    if (id !== null && baseIdSet.has(id)) {
      commonPropIndices.push(j);
    }
  }

  const cm = commonBaseIndices.length;
  const cn = commonPropIndices.length;
  if (cm === 0 || cn === 0) return [];

  const stride = cn + 1;
  const dp = new Uint16Array((cm + 1) * stride);

  for (let i = cm - 1; i >= 0; i--) {
    const bId = baseIds[commonBaseIndices[i]];
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = cn - 1; j >= 0; j--) {
      if (bId === propIds[commonPropIndices[j]]) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  const pairs: Array<{ baseIndex: number; proposedIndex: number }> = [];
  let i = 0;
  let j = 0;
  while (i < cm && j < cn) {
    if (baseIds[commonBaseIndices[i]] === propIds[commonPropIndices[j]]) {
      pairs.push({
        baseIndex: commonBaseIndices[i],
        proposedIndex: commonPropIndices[j],
      });
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      i++;
    } else {
      j++;
    }
  }

  return pairs;
}

/**
 * Diffs a pre-run snapshot (`baseDoc`) against the post-run document
 * (`proposedDoc`) into independent review hunks:
 * - Each modified in-place block is its own hunk so consecutive edited
 *   paragraphs can be accepted or rejected individually.
 * - Gaps (inserted, deleted, or delete+insert block runs) form atomic hunks.
 * - A `split_block` (modified block whose text shrank, immediately followed by
 *   newly inserted block(s)) is grouped into one atomic hunk so Reject cleanly
 *   un-splits the paragraph.
 */
export function buildReviewSession(
  baseDoc: Value,
  proposedDoc: Value,
): ReviewSession {
  const anchors = alignBlocksById(baseDoc, proposedDoc);
  const segments: ReviewSegment[] = [];
  const hunks: ReviewHunk[] = [];
  let hunkSeq = 0;

  const pushUnchanged = (block: TElement) => {
    const last = segments.at(-1);
    if (last && last.kind === "unchanged") {
      last.blocks.push(block);
    } else {
      segments.push({ kind: "unchanged", blocks: [block] });
    }
  };

  const pushHunk = (baseBlocks: TElement[], proposedBlocks: TElement[]) => {
    hunkSeq += 1;
    const hunk: ReviewHunk = {
      id: `hunk-${hunkSeq}`,
      baseBlocks: baseBlocks.map((b) => structuredClone(b)),
      proposedBlocks: proposedBlocks.map((b) => structuredClone(b)),
    };
    segments.push({ kind: "hunk", hunk });
    hunks.push(hunk);
  };

  let prevBase = 0;
  let prevProp = 0;

  const emitGap = (nextBase: number, nextProp: number) => {
    const gapBase = baseDoc.slice(prevBase, nextBase);
    const gapProp = proposedDoc.slice(prevProp, nextProp);
    if (gapBase.length === 0 && gapProp.length === 0) return;

    // Pair a `split_block` (preceding block shrank + immediate pure insertion)
    // into one atomic hunk so rejecting restores the unsplit paragraph cleanly.
    const lastSeg = segments.at(-1);
    if (
      gapBase.length === 0 &&
      gapProp.length > 0 &&
      lastSeg &&
      lastSeg.kind === "hunk" &&
      lastSeg.hunk.baseBlocks.length === 1 &&
      lastSeg.hunk.proposedBlocks.length === 1 &&
      getBlockId(lastSeg.hunk.baseBlocks[0]) ===
        getBlockId(lastSeg.hunk.proposedBlocks[0])
    ) {
      const oldLen = getBlockPlainText(lastSeg.hunk.baseBlocks[0]).length;
      const newLen = getBlockPlainText(lastSeg.hunk.proposedBlocks[0]).length;
      if (newLen < oldLen) {
        lastSeg.hunk.proposedBlocks.push(
          ...gapProp.map((b) => structuredClone(b)),
        );
        return;
      }
    }

    pushHunk(gapBase, gapProp);
  };

  for (const anchor of anchors) {
    emitGap(anchor.baseIndex, anchor.proposedIndex);

    const baseBlock = baseDoc[anchor.baseIndex];
    const propBlock = proposedDoc[anchor.proposedIndex];
    if (areBlocksContentEqual(baseBlock, propBlock)) {
      pushUnchanged(structuredClone(propBlock));
    } else {
      pushHunk([baseBlock], [propBlock]);
    }

    prevBase = anchor.baseIndex + 1;
    prevProp = anchor.proposedIndex + 1;
  }

  emitGap(baseDoc.length, proposedDoc.length);

  return { segments, hunks };
}

/**
 * Produces the clean canonical Plate document for a set of review decisions:
 * accepted or still-pending hunks keep `proposedBlocks`, rejected hunks restore
 * exact `baseBlocks` (preserving all marks, links, whitespace, and comments).
 */
export function materializeReviewedDoc(
  segments: readonly ReviewSegment[],
  decisions: ReadonlyMap<string, ReviewDecision>,
): Value {
  const blocks: TElement[] = [];
  for (const seg of segments) {
    if (seg.kind === "unchanged") {
      blocks.push(...seg.blocks.map((b) => structuredClone(b)));
    } else {
      const decision = decisions.get(seg.hunk.id) ?? "pending";
      const chosen =
        decision === "rejected" ? seg.hunk.baseBlocks : seg.hunk.proposedBlocks;
      blocks.push(...chosen.map((b) => structuredClone(b)));
    }
  }
  return blocks.length > 0
    ? blocks
    : ([{ id: "empty", type: "p", children: [{ text: "" }] }] as Value);
}

// ---------------------------------------------------------------------------
// Transient read-only merged diff document builder (for ProposalReviewPaper)
// ---------------------------------------------------------------------------

function extractDisplayMarks(leaf: Record<string, unknown>): Record<string, unknown> {
  const marks: Record<string, unknown> = {};
  for (const key of CONTENT_MARK_KEYS) {
    if (leaf[key]) marks[key] = true;
  }
  return marks;
}

function flattenBlockInlines(
  children: unknown[],
  inheritedUrl?: string,
): FlatSegment[] | null {
  const out: FlatSegment[] = [];
  for (const child of children) {
    if (isTextLeaf(child)) {
      if (child.text.length > 0) {
        out.push({
          text: child.text,
          marks: extractDisplayMarks(child),
          ...(inheritedUrl ? { url: inheritedUrl } : {}),
        });
      }
      continue;
    }
    if (isLinkNode(child)) {
      const inner = flattenBlockInlines(child.children, child.url);
      if (!inner) return null;
      out.push(...inner);
      continue;
    }
    return null;
  }
  return out;
}

function sliceFlatSegments(
  segments: FlatSegment[],
  from: number,
  to: number,
  extraMarks: Record<string, unknown>,
): FlatSegment[] {
  if (to <= from) return [];
  const out: FlatSegment[] = [];
  let cursor = 0;

  for (const seg of segments) {
    const start = cursor;
    const end = cursor + seg.text.length;
    cursor = end;

    if (end <= from || start >= to) continue;
    const sliceStart = Math.max(from, start) - start;
    const sliceEnd = Math.min(to, end) - start;
    const text = seg.text.slice(sliceStart, sliceEnd);
    if (text.length === 0) continue;

    out.push({
      text,
      marks: { ...seg.marks, ...extraMarks },
      ...(seg.url ? { url: seg.url } : {}),
    });
  }

  return out;
}

function rebuildDisplayChildren(segments: FlatSegment[]): unknown[] {
  const nonEmpty = segments.filter((s) => s.text.length > 0);
  if (nonEmpty.length === 0) return [{ text: "" }];

  const makeLeaves = (run: FlatSegment[]): TText[] =>
    run.map((s) => ({ text: s.text, ...s.marks }) as TText);

  const hasLinks = nonEmpty.some((s) => Boolean(s.url));
  if (!hasLinks) return makeLeaves(nonEmpty);

  const raw: unknown[] = [];
  let i = 0;
  while (i < nonEmpty.length) {
    const url = nonEmpty[i].url;
    const run: FlatSegment[] = [nonEmpty[i]];
    i += 1;
    while (i < nonEmpty.length && nonEmpty[i].url === url) {
      run.push(nonEmpty[i]);
      i += 1;
    }
    if (url) {
      raw.push({ type: "a", url, children: makeLeaves(run) });
    } else {
      raw.push(...makeLeaves(run));
    }
  }

  // Slate inline invariant: inline elements sit between text leaves.
  const normalized: unknown[] = [];
  for (const node of raw) {
    if (!isTextLeaf(node)) {
      const prev = normalized.at(-1);
      if (!prev || !isTextLeaf(prev)) {
        normalized.push({ text: "" });
      }
      normalized.push(node);
    } else {
      normalized.push(node);
    }
  }
  if (!isTextLeaf(normalized.at(-1))) {
    normalized.push({ text: "" });
  }
  return normalized;
}

function tagAllLeaves(
  nodes: unknown[],
  extraMarks: Record<string, unknown>,
): unknown[] {
  return nodes.map((node) => {
    if (isTextLeaf(node)) {
      return { ...node, ...extraMarks };
    }
    if (isRecord(node) && Array.isArray(node.children)) {
      return { ...node, children: tagAllLeaves(node.children, extraMarks) };
    }
    return node;
  });
}

function getEditableTarget(block: TElement): { children: unknown[] } {
  const children = (block as { children?: unknown[] }).children;
  if (
    block.type === "blockquote" &&
    Array.isArray(children) &&
    children.length === 1 &&
    isRecord(children[0]) &&
    !isTextLeaf(children[0]) &&
    children[0].type === "p" &&
    Array.isArray(children[0].children)
  ) {
    return children[0] as unknown as { children: unknown[] };
  }
  return block as unknown as { children: unknown[] };
}

function buildInlineDiffBlock(
  baseBlock: TElement,
  proposedBlock: TElement,
  hunkId: string,
): TElement {
  const displayBlock = structuredClone(proposedBlock) as TElement &
    Record<string, unknown>;
  displayBlock.reviewHunkId = hunkId;
  displayBlock.reviewBlockState = "modified";

  const oldText = getBlockPlainText(baseBlock);
  const newText = getBlockPlainText(proposedBlock);
  const propTarget = getEditableTarget(displayBlock);
  const baseTarget = getEditableTarget(baseBlock);

  // Formatting-only or block-type-only change: highlight affected spans in green
  if (oldText === newText) {
    const formatRanges = diffFormattingRanges(
      baseBlock,
      proposedBlock,
      newText.length,
    );
    const flatProp = flattenBlockInlines(propTarget.children);
    if (flatProp && formatRanges.length > 0) {
      const rebuilt: FlatSegment[] = [];
      let cursor = 0;
      for (const range of formatRanges) {
        if (range.start > cursor) {
          rebuilt.push(...sliceFlatSegments(flatProp, cursor, range.start, {}));
        }
        rebuilt.push(
          ...sliceFlatSegments(flatProp, range.start, range.end, {
            reviewDiff: "added",
            reviewHunkId: hunkId,
          }),
        );
        cursor = range.end;
      }
      if (cursor < newText.length) {
        rebuilt.push(...sliceFlatSegments(flatProp, cursor, newText.length, {}));
      }
      propTarget.children = rebuildDisplayChildren(rebuilt);
    }
    return displayBlock;
  }

  const diffSegments = diffBlockTextSegments(oldText, newText);
  const flatBase = flattenBlockInlines(baseTarget.children);
  const flatProp = flattenBlockInlines(propTarget.children);

  if (flatBase && flatProp) {
    const merged: FlatSegment[] = [];
    let oldPos = 0;
    let newPos = 0;

    for (const seg of diffSegments) {
      const len = seg.text.length;
      if (seg.kind === "equal") {
        merged.push(...sliceFlatSegments(flatProp, newPos, newPos + len, {}));
        oldPos += len;
        newPos += len;
      } else if (seg.kind === "removed") {
        merged.push(
          ...sliceFlatSegments(flatBase, oldPos, oldPos + len, {
            reviewDiff: "removed",
            reviewHunkId: hunkId,
          }),
        );
        oldPos += len;
      } else {
        merged.push(
          ...sliceFlatSegments(flatProp, newPos, newPos + len, {
            reviewDiff: "added",
            reviewHunkId: hunkId,
          }),
        );
        newPos += len;
      }
    }

    propTarget.children = rebuildDisplayChildren(merged);
  } else {
    propTarget.children = diffSegments.map((seg) =>
      seg.kind === "equal"
        ? { text: seg.text }
        : {
            text: seg.text,
            reviewDiff: seg.kind,
            reviewHunkId: hunkId,
          },
    );
  }

  return displayBlock;
}

/**
 * Builds the transient read-only Plate `Value` displayed during review mode.
 * - Unchanged blocks pass through cleanly.
 * - Pending single-block edits show inline red strikethrough + green additions.
 * - Pending structural edits show removed base blocks above added blocks.
 * - Accepted / rejected hunks resolve immediately to their chosen prose while
 *   remaining clickable in case the user wants to revisit a decision.
 */
export function buildReviewDisplayDoc(
  segments: readonly ReviewSegment[],
  decisions: ReadonlyMap<string, ReviewDecision>,
): Value {
  const blocks: TElement[] = [];

  for (const seg of segments) {
    if (seg.kind === "unchanged") {
      blocks.push(...seg.blocks.map((b) => structuredClone(b)));
      continue;
    }

    const { hunk } = seg;
    const decision = decisions.get(hunk.id) ?? "pending";

    if (decision === "accepted") {
      for (const block of hunk.proposedBlocks) {
        const clone = structuredClone(block) as TElement &
          Record<string, unknown>;
        clone.reviewHunkId = hunk.id;
        clone.reviewBlockState = "accepted";
        blocks.push(clone);
      }
      continue;
    }

    if (decision === "rejected") {
      for (const block of hunk.baseBlocks) {
        const clone = structuredClone(block) as TElement &
          Record<string, unknown>;
        clone.reviewHunkId = hunk.id;
        clone.reviewBlockState = "rejected";
        blocks.push(clone);
      }
      continue;
    }

    // Pending hunk: inline word-level diff for 1-to-1 same-ID block edits
    if (
      hunk.baseBlocks.length === 1 &&
      hunk.proposedBlocks.length === 1 &&
      getBlockId(hunk.baseBlocks[0]) !== null &&
      getBlockId(hunk.baseBlocks[0]) === getBlockId(hunk.proposedBlocks[0])
    ) {
      blocks.push(
        buildInlineDiffBlock(
          hunk.baseBlocks[0],
          hunk.proposedBlocks[0],
          hunk.id,
        ),
      );
      continue;
    }

    // Pending structural hunk (insert, delete, split, replace-blocks)
    hunk.baseBlocks.forEach((block, idx) => {
      const clone = structuredClone(block) as TElement &
        Record<string, unknown>;
      clone.id = `${hunk.id}__base_${idx}`;
      clone.reviewHunkId = hunk.id;
      clone.reviewBlockState = "removed";
      if (clone.type !== "hr" && Array.isArray(clone.children)) {
        clone.children = tagAllLeaves(clone.children, {
          reviewDiff: "removed",
          reviewHunkId: hunk.id,
        }) as TElement["children"];
      }
      blocks.push(clone);
    });

    hunk.proposedBlocks.forEach((block, idx) => {
      const clone = structuredClone(block) as TElement &
        Record<string, unknown>;
      clone.id = `${hunk.id}__prop_${idx}`;
      clone.reviewHunkId = hunk.id;
      clone.reviewBlockState = "added";
      if (clone.type !== "hr" && Array.isArray(clone.children)) {
        clone.children = tagAllLeaves(clone.children, {
          reviewDiff: "added",
          reviewHunkId: hunk.id,
        }) as TElement["children"];
      }
      blocks.push(clone);
    });
  }

  return blocks.length > 0
    ? blocks
    : ([{ id: "review-empty", type: "p", children: [{ text: "" }] }] as Value);
}
