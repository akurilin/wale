import type { TElement, TRange, TText, Value } from "platejs";
import {
  diffBlockTextSegments,
  diffFormattingRanges,
  getBlockPlainText,
} from "./agent-edit-diff";
import { canonicalJsonString } from "./canonical-json";

export type ReviewDecision = "pending" | "accepted" | "rejected";

// Only pending hunks are tagged; decided hunks render as plain prose.
export type ReviewBlockState = "modified" | "added" | "removed";

export const REVIEW_HUNK_TYPE = "review_hunk";
export const REVIEW_DECIDED_HUNK_PROP = "reviewDecidedHunkId";
export const REVIEW_SYNTHETIC_TRAILING_PROP = "reviewSyntheticTrailing";

const TRANSIENT_REVIEW_KEYS = new Set([
  "reviewHunkId",
  "reviewBlockState",
  "reviewDiff",
  REVIEW_DECIDED_HUNK_PROP,
  REVIEW_SYNTHETIC_TRAILING_PROP,
]);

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
    if (k === "id") continue;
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

function isNestedBlockElement(
  node: unknown,
): node is TElement & { children: unknown[] } {
  return (
    isRecord(node) &&
    !isTextLeaf(node) &&
    typeof node.type === "string" &&
    node.type !== "a" &&
    Array.isArray(node.children)
  );
}

function isParagraphWrappedBlockquote(block: TElement): boolean {
  const children = (block as { children?: unknown[] }).children;
  return (
    block.type === "blockquote" &&
    Array.isArray(children) &&
    children.some(isNestedBlockElement)
  );
}

function extractBlockquoteParagraphs(block: TElement): TElement[] {
  const children = (block as { children?: unknown[] }).children ?? [];
  if (!isParagraphWrappedBlockquote(block)) {
    return [
      {
        type: "p",
        children: structuredClone(children),
      } as TElement,
    ];
  }

  const paragraphs: TElement[] = [];
  let pendingInlines: unknown[] = [];

  const flushPending = () => {
    if (pendingInlines.length === 0) return;
    if (getBlockPlainText(pendingInlines).length > 0) {
      paragraphs.push({
        type: "p",
        children: structuredClone(pendingInlines),
      } as TElement);
    }
    pendingInlines = [];
  };

  for (const child of children) {
    if (isNestedBlockElement(child)) {
      flushPending();
      paragraphs.push(structuredClone(child) as TElement);
    } else {
      pendingInlines.push(child);
    }
  }
  flushPending();

  return paragraphs.length > 0
    ? paragraphs
    : ([{ type: "p", children: [{ text: "" }] }] as TElement[]);
}

function getEditableTarget(block: TElement): { children: unknown[] } {
  const children = (block as { children?: unknown[] }).children;
  if (
    block.type === "blockquote" &&
    Array.isArray(children) &&
    children.length === 1 &&
    isNestedBlockElement(children[0])
  ) {
    return children[0] as unknown as { children: unknown[] };
  }
  return block as unknown as { children: unknown[] };
}

function diffInlineElementChildren(
  baseEl: TElement,
  proposedEl: TElement,
  hunkId: string,
): unknown[] {
  const oldText = getBlockPlainText(baseEl);
  const newText = getBlockPlainText(proposedEl);
  const baseChildren = ((baseEl as { children?: unknown[] }).children ??
    []) as unknown[];
  const propChildren = ((proposedEl as { children?: unknown[] }).children ??
    []) as unknown[];

  // Formatting-only or block-type-only change: highlight affected spans in green
  if (oldText === newText) {
    const formatRanges = diffFormattingRanges(baseEl, proposedEl, newText.length);
    const flatProp = flattenBlockInlines(propChildren);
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
      return rebuildDisplayChildren(rebuilt);
    }
    return structuredClone(propChildren);
  }

  const diffSegments = diffBlockTextSegments(oldText, newText);
  const flatBase = flattenBlockInlines(baseChildren);
  const flatProp = flattenBlockInlines(propChildren);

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

    return rebuildDisplayChildren(merged);
  }

  return diffSegments.map((seg) =>
    seg.kind === "equal"
      ? { text: seg.text }
      : {
          text: seg.text,
          reviewDiff: seg.kind,
          reviewHunkId: hunkId,
        },
  );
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

  if (
    baseBlock.type === "blockquote" &&
    proposedBlock.type === "blockquote" &&
    (isParagraphWrappedBlockquote(baseBlock) ||
      isParagraphWrappedBlockquote(proposedBlock))
  ) {
    const baseParas = extractBlockquoteParagraphs(baseBlock);
    const propParas = extractBlockquoteParagraphs(proposedBlock);

    if (baseParas.length === propParas.length) {
      displayBlock.children = propParas.map((propPara, idx) => {
        const basePara = baseParas[idx];
        if (areBlocksContentEqual(basePara, propPara)) {
          return propPara;
        }
        return {
          ...propPara,
          children: diffInlineElementChildren(basePara, propPara, hunkId),
        };
      }) as TElement["children"];
      return displayBlock;
    }

    let prefix = 0;
    const minLen = Math.min(baseParas.length, propParas.length);
    while (
      prefix < minLen &&
      areBlocksContentEqual(baseParas[prefix], propParas[prefix])
    ) {
      prefix++;
    }

    let suffix = 0;
    const maxSuffix = minLen - prefix;
    while (
      suffix < maxSuffix &&
      areBlocksContentEqual(
        baseParas[baseParas.length - 1 - suffix],
        propParas[propParas.length - 1 - suffix],
      )
    ) {
      suffix++;
    }

    const midBase = baseParas.slice(prefix, baseParas.length - suffix);
    const midProp = propParas.slice(prefix, propParas.length - suffix);
    const diffedParas: TElement[] = [...propParas.slice(0, prefix)];

    if (midBase.length === 1 && midProp.length === 1) {
      diffedParas.push({
        ...midProp[0],
        children: diffInlineElementChildren(midBase[0], midProp[0], hunkId),
      } as TElement);
    } else {
      for (const basePara of midBase) {
        diffedParas.push({
          ...basePara,
          children: tagAllLeaves(
            (basePara.children as unknown[]) ?? [],
            { reviewDiff: "removed", reviewHunkId: hunkId },
          ),
        } as TElement);
      }
      for (const propPara of midProp) {
        diffedParas.push({
          ...propPara,
          children: tagAllLeaves(
            (propPara.children as unknown[]) ?? [],
            { reviewDiff: "added", reviewHunkId: hunkId },
          ),
        } as TElement);
      }
    }

    if (suffix > 0) {
      diffedParas.push(...propParas.slice(propParas.length - suffix));
    }

    displayBlock.children = diffedParas as TElement["children"];
    return displayBlock;
  }

  const propTarget = getEditableTarget(displayBlock);
  const baseTarget = getEditableTarget(baseBlock);
  const baseAsEl =
    baseTarget === (baseBlock as unknown as { children: unknown[] })
      ? baseBlock
      : ({ ...baseBlock, children: baseTarget.children } as TElement);
  const propAsEl =
    propTarget === (displayBlock as unknown as { children: unknown[] })
      ? proposedBlock
      : ({ ...proposedBlock, children: propTarget.children } as TElement);

  propTarget.children = diffInlineElementChildren(baseAsEl, propAsEl, hunkId);
  return displayBlock;
}

/**
 * Builds the transient read-only Plate `Value` displayed during review mode.
 * - Unchanged blocks pass through cleanly.
 * - Pending single-block edits show inline red strikethrough + green additions.
 * - Pending structural edits show removed base blocks above added blocks.
 * - Accepted / rejected hunks resolve immediately to their chosen prose as
 *   plain, untagged blocks, so a decided change leaves the review surface
 *   (Undo in the review bar brings it back).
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

    if (decision !== "pending") {
      const chosen =
        decision === "accepted" ? hunk.proposedBlocks : hunk.baseBlocks;
      blocks.push(...chosen.map((b) => structuredClone(b)));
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

export function isReviewHunkElement(
  node: unknown,
): node is TElement & { type: typeof REVIEW_HUNK_TYPE; reviewHunkId: string } {
  return (
    isRecord(node) &&
    !isTextLeaf(node) &&
    node.type === REVIEW_HUNK_TYPE &&
    typeof node.reviewHunkId === "string"
  );
}

/**
 * Returns true if any top-level block intersecting `range` is a pending review
 * hunk void. Used to gate editing transforms, link editing, and floating toolbar.
 */
export function rangeTouchesPendingHunk(
  editor: { children: unknown[] },
  range: TRange | null | undefined,
): boolean {
  if (!range) return false;
  const a = range.anchor.path[0] ?? 0;
  const b = range.focus.path[0] ?? 0;
  const startIdx = Math.max(0, Math.min(a, b));
  const endIdx = Math.min(editor.children.length - 1, Math.max(a, b));
  for (let i = startIdx; i <= endIdx; i++) {
    if (isReviewHunkElement(editor.children[i])) return true;
  }
  return false;
}

/**
 * Builds the display-only diff block(s) rendered inside a pending hunk void.
 */
export function buildPendingHunkDisplayBlocks(hunk: ReviewHunk): TElement[] {
  if (
    hunk.baseBlocks.length === 1 &&
    hunk.proposedBlocks.length === 1 &&
    getBlockId(hunk.baseBlocks[0]) !== null &&
    getBlockId(hunk.baseBlocks[0]) === getBlockId(hunk.proposedBlocks[0])
  ) {
    return [
      buildInlineDiffBlock(
        hunk.baseBlocks[0],
        hunk.proposedBlocks[0],
        hunk.id,
      ),
    ];
  }

  const blocks: TElement[] = [];

  hunk.baseBlocks.forEach((block, idx) => {
    const clone = structuredClone(block) as TElement & Record<string, unknown>;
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
    const clone = structuredClone(block) as TElement & Record<string, unknown>;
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

  return blocks;
}

export function createReviewHunkVoid(hunkId: string): TElement {
  return {
    id: `review-void-${hunkId}`,
    type: REVIEW_HUNK_TYPE,
    reviewHunkId: hunkId,
    children: [{ text: "" }],
  } as unknown as TElement;
}

/**
 * Seeds the editable review Plate editor: unchanged segments pass through as
 * canonical editable blocks, and each pending hunk becomes a single atomic
 * void block. If the document ends with a pending hunk, appends a tagged
 * synthetic trailing empty paragraph so the browser caret is never trapped
 * after a trailing void (stripped on finish unless the user types into it).
 */
export function buildReviewVoidDoc(segments: readonly ReviewSegment[]): Value {
  const blocks: TElement[] = [];
  for (const seg of segments) {
    if (seg.kind === "unchanged") {
      blocks.push(...seg.blocks.map((b) => structuredClone(b)));
    } else {
      blocks.push(createReviewHunkVoid(seg.hunk.id));
    }
  }

  if (blocks.length === 0) {
    return [{ id: "review-empty", type: "p", children: [{ text: "" }] }] as Value;
  }

  if (isReviewHunkElement(blocks.at(-1))) {
    blocks.push({
      id: "review-trailing-p",
      type: "p",
      [REVIEW_SYNTHETIC_TRAILING_PROP]: true,
      children: [{ text: "" }],
    } as unknown as TElement);
  }

  return blocks;
}

/**
 * Clones canonical chosen blocks for a decided hunk and tags each top-level
 * block with `reviewDecidedHunkId` so Review Undo can splice them back to a
 * pending void without disturbing edits to other paragraphs.
 */
export function tagDecidedHunkBlocks(
  blocks: readonly TElement[],
  hunkId: string,
): TElement[] {
  return blocks.map((block) => {
    const clone = structuredClone(block) as TElement & Record<string, unknown>;
    clone[REVIEW_DECIDED_HUNK_PROP] = hunkId;
    return clone;
  });
}

/**
 * Recursively strips all transient review properties from a Slate node tree.
 * Used both when materializing the final document and when copying fragments
 * to the clipboard during review mode.
 */
export function stripReviewProps<T>(node: T): T {
  if (Array.isArray(node)) {
    return node.map((item) => stripReviewProps(item)) as unknown as T;
  }
  if (!isRecord(node)) return node;

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (TRANSIENT_REVIEW_KEYS.has(k)) continue;
    out[k] = k === "children" ? stripReviewProps(v) : v;
  }
  return out as T;
}

/**
 * Materializes the final canonical Plate document from the live editable review
 * editor's children, resolving any still-pending hunk voids using `decisions`
 * (or `defaultPendingResolution`), preserving all manual edits in unchanged and
 * decided blocks, and stripping all transient review metadata.
 */
export function materializeReviewEditorDoc(
  liveChildren: readonly TElement[],
  session: ReviewSession,
  decisions: ReadonlyMap<string, ReviewDecision>,
  defaultPendingResolution: "accepted" | "rejected" = "accepted",
): Value {
  const hunkById = new Map(session.hunks.map((h) => [h.id, h]));
  const result: TElement[] = [];

  for (const block of liveChildren) {
    if (isReviewHunkElement(block)) {
      const hunk = hunkById.get(block.reviewHunkId);
      if (!hunk) continue;
      const decision = decisions.get(hunk.id) ?? "pending";
      const useBase =
        decision === "rejected" ||
        (decision === "pending" && defaultPendingResolution === "rejected");
      const chosen = useBase ? hunk.baseBlocks : hunk.proposedBlocks;
      result.push(...chosen.map((b) => stripReviewProps(structuredClone(b))));
      continue;
    }

    // Drop the untouched synthetic trailing paragraph added after a trailing void
    if (
      (block as Record<string, unknown>)[REVIEW_SYNTHETIC_TRAILING_PROP] ===
        true &&
      getBlockPlainText(block).length === 0
    ) {
      continue;
    }

    result.push(stripReviewProps(structuredClone(block)));
  }

  return result.length > 0
    ? result
    : ([{ id: "empty", type: "p", children: [{ text: "" }] }] as Value);
}
