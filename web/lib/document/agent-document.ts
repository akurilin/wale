import {
  BLOCKQUOTE_PARAGRAPH_SEP,
  type BlockquoteParagraph,
  getBlockquoteParagraphs,
  getEditableBlockText,
  isParagraphWrappedBlockquote,
} from "./plate-text";
import {
  appendCommentMessage,
  createComment,
  deleteComment,
  type DocumentComment,
  generateCommentId,
  insertClonedComments,
  listComments,
  listOpenCommentsByDocIds,
  readComment,
  updateCommentStatus,
} from "./comments";
import { getFootnotes } from "./footnotes";
import { normalizeLinkUrl } from "./link-utils";
import { parseMarkdownToPlate } from "./markdown-to-plate";
import {
  createEmptyDocument,
  generateBlockId,
  getNodeText,
  isTextLeaf,
  normalizeDocument,
  type PlateBlock,
  type PlateLeaf,
  type PlateValue,
} from "./plate-doc";
import {
  splitElementAtOffset,
  splitElementOnBlankLines,
} from "./split-blocks";
import {
  getDocumentRevision,
  isValidDocumentId,
  loadDocumentsForSearch,
  readDocumentTitleAndValue,
  readDocumentValue,
  withLockedDocument,
  withLockedDocuments,
} from "./storage";

export type EditableBlockType = "p" | "h1" | "h2" | "h3" | "blockquote";
export type InlineMarkType =
  | "bold"
  | "italic"
  | "underline"
  | "strikethrough"
  | "code"
  | "highlight";

const EDITABLE_TEXT_BLOCK_TYPES = new Set<string>([
  "p",
  "h1",
  "h2",
  "h3",
  "blockquote",
]);

const MARK_KEYS: InlineMarkType[] = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "code",
  "highlight",
];

export type AssistantDocumentLink = {
  text: string;
  url: string;
};

export type AssistantDocumentImage = {
  assetId: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
};

export type AssistantDocumentBlock = {
  id: string;
  index?: number;
  type: string;
  text: string;
  listType?: string;
  checked?: boolean;
  links?: AssistantDocumentLink[];
  image?: AssistantDocumentImage;
};

export type ReadDocumentForAssistantOptions = {
  includeDeleted?: boolean;
  blockIds?: readonly string[];
  startIndex?: number;
  limit?: number;
};

export type ReadDocumentForAssistantResult = {
  ok: true;
  documentId: string;
  title: string;
  revision: string;
  totalBlocks: number;
  blocks: AssistantDocumentBlock[];
  truncated?: true;
  range?: { startIndex: number; endIndex: number };
  missingBlockIds?: string[];
  deleted?: true;
  deletedAt?: string;
};

export type DocumentOperation =
  | {
      type: "replace_substring";
      blockId: string;
      target: string;
      replacement: string;
      occurrence?: number;
    }
  | {
      type: "replace_text";
      blockId: string;
      expectedText: string;
      newText: string;
    }
  | {
      type: "set_block_type";
      blockId: string;
      blockType: EditableBlockType;
    }
  | {
      type: "apply_mark";
      blockId: string;
      from: number;
      to: number;
      mark: InlineMarkType;
    }
  | {
      type: "set_link";
      blockId: string;
      text: string;
      url: string;
      occurrence?: number;
    }
  | {
      type: "remove_link";
      blockId: string;
      text: string;
      occurrence?: number;
    }
  | {
      type: "insert_block";
      index: number;
      blockType: EditableBlockType;
      text: string;
    }
  | {
      type: "insert_markdown";
      index: number;
      markdown: string;
    }
  | {
      type: "copy_blocks";
      index: number;
      sourceDocumentId: string;
      blockIds: string[];
    }
  | {
      type: "move_blocks";
      index: number;
      sourceDocumentId: string;
      blockIds: string[];
    }
  | {
      type: "delete_block";
      blockId: string;
    }
  | {
      type: "split_block";
      blockId: string;
      /** Character offset to split at; omit to split on all blank lines (`\n\n`). */
      at?: number;
    };

export type EditDocumentInput = {
  baseRevision: string;
  operations: DocumentOperation[];
};

export type EditDocumentResult =
  | {
      ok: true;
      documentId: string;
      title: string;
      revision: string;
      updatedBlocks: AssistantDocumentBlock[];
      affectedDocumentIds?: string[];
      migratedComments?: Array<{ sourceCommentId: string; commentId: string }>;
      unanchoredCommentIds?: string[];
      danglingFootnotes?: string[];
    }
  | {
      ok: false;
      documentId: string;
      revision: string;
      conflict: string;
    };

type OperationOutcome =
  | { ok: true; touchedIds: string[] }
  | { ok: false; conflict: string };

function getRevision(doc: PlateValue): string {
  return getDocumentRevision(doc);
}

type InlineLinkElement = {
  type: "a";
  url: string;
  children: PlateBlock["children"];
};

type InlineSegment = {
  text: string;
  marks: Record<string, true>;
  url?: string;
};

function isInlineLinkElement(node: unknown): node is InlineLinkElement {
  return (
    typeof node === "object" &&
    node !== null &&
    !isTextLeaf(node) &&
    "type" in node &&
    (node as { type?: unknown }).type === "a" &&
    typeof (node as { url?: unknown }).url === "string" &&
    Array.isArray((node as { children?: unknown }).children)
  );
}

function extractBlockLinks(nodes: unknown[]): AssistantDocumentLink[] {
  const links: AssistantDocumentLink[] = [];
  for (const node of nodes) {
    if (isInlineLinkElement(node)) {
      const text = getNodeText(node);
      if (text.length > 0) {
        links.push({ text, url: node.url });
      }
    } else if (
      typeof node === "object" &&
      node !== null &&
      "children" in node &&
      Array.isArray((node as { children?: unknown[] }).children)
    ) {
      links.push(
        ...extractBlockLinks((node as { children: unknown[] }).children),
      );
    }
  }
  return links;
}

function toAssistantBlock(
  block: PlateBlock,
  index?: number,
): AssistantDocumentBlock {
  if (block.type === "img" && typeof block.assetId === "string") {
    const details = [
      block.alt?.trim() ? `alt: "${block.alt.trim()}"` : null,
      block.caption?.trim() ? `caption: "${block.caption.trim()}"` : null,
    ].filter(Boolean);
    return {
      id: block.id,
      ...(typeof index === "number" ? { index } : {}),
      type: block.type,
      text:
        details.length > 0 ? `[Image (${details.join(", ")})]` : "[Image]",
      image: {
        assetId: block.assetId,
        ...(block.alt ? { alt: block.alt } : {}),
        ...(block.caption ? { caption: block.caption } : {}),
        ...(typeof block.width === "number" ? { width: block.width } : {}),
        ...(typeof block.height === "number" ? { height: block.height } : {}),
      },
    };
  }

  const summary: AssistantDocumentBlock = {
    id: block.id,
    ...(typeof index === "number" ? { index } : {}),
    type: block.type,
    text: getEditableBlockText(block),
  };

  if (block.listStyleType) {
    summary.listType = block.listStyleType;
  }
  if (typeof block.checked === "boolean") {
    summary.checked = block.checked;
  }

  const links = extractBlockLinks(block.children);
  if (links.length > 0) {
    summary.links = links;
  }

  return summary;
}

function getLeafFormatProps(leaf: PlateLeaf): Record<string, true> {
  const props: Record<string, true> = {};
  for (const key of MARK_KEYS) {
    if (leaf[key]) props[key] = true;
  }
  for (const [key, value] of Object.entries(leaf)) {
    if ((key === "comment" || key.startsWith("comment_")) && value === true) {
      props[key] = true;
    }
  }
  return props;
}

function sameMarks(a: PlateLeaf, b: PlateLeaf): boolean {
  const aProps = getLeafFormatProps(a);
  const bProps = getLeafFormatProps(b);
  const aKeys = Object.keys(aProps);
  const bKeys = Object.keys(bProps);
  return aKeys.length === bKeys.length && aKeys.every((k) => bProps[k]);
}

function makeLeaf(
  text: string,
  marks: Record<string, true> = {},
): PlateLeaf {
  return { text, ...marks };
}

/** Combines neighboring text leaves with identical marks and drops empties. */
function normalizeLeaves(nodes: PlateBlock["children"]): PlateBlock["children"] {
  const merged: PlateBlock["children"] = [];

  for (const node of nodes) {
    if (isTextLeaf(node) && node.text.length === 0) continue;

    const prev = merged.at(-1);
    if (prev && isTextLeaf(prev) && isTextLeaf(node) && sameMarks(prev, node)) {
      prev.text += node.text;
    } else {
      merged.push(node);
    }
  }

  return merged.length > 0 ? merged : [{ text: "" }];
}

/**
 * Flattens a block's inline children (text leaves and `a` link elements) into
 * contiguous segments carrying marks + optional link URL. Returns `null` if an
 * unrecognized inline element is present so callers can fall back safely.
 */
function flattenInlineSegments(
  nodes: PlateBlock["children"],
  inheritedUrl?: string,
): InlineSegment[] | null {
  const segments: InlineSegment[] = [];

  for (const node of nodes) {
    if (isTextLeaf(node)) {
      if (node.text.length > 0) {
        segments.push({
          text: node.text,
          marks: getLeafFormatProps(node),
          ...(inheritedUrl ? { url: inheritedUrl } : {}),
        });
      }
      continue;
    }

    if (isInlineLinkElement(node)) {
      const inner = flattenInlineSegments(node.children, node.url);
      if (!inner) return null;
      segments.push(...inner);
      continue;
    }

    return null;
  }

  return segments;
}

function mergeSegmentLeaves(segments: InlineSegment[]): PlateLeaf[] {
  const leaves: PlateLeaf[] = [];
  for (const seg of segments) {
    if (seg.text.length === 0) continue;
    const leaf = makeLeaf(seg.text, seg.marks);
    const prev = leaves.at(-1);
    if (prev && sameMarks(prev, leaf)) {
      prev.text += leaf.text;
    } else {
      leaves.push(leaf);
    }
  }
  return leaves.length > 0 ? leaves : [{ text: "" }];
}

/**
 * Rebuilds Plate inline children from flattened segments, grouping consecutive
 * same-URL segments into `{ type: "a", url, children }` inline elements and
 * maintaining Slate's invariant that inline elements sit between text leaves.
 */
function rebuildInlineChildren(
  segments: InlineSegment[],
): PlateBlock["children"] {
  const nonEmpty = segments.filter((seg) => seg.text.length > 0);
  if (nonEmpty.length === 0) {
    return [{ text: "" }];
  }

  const hasAnyLink = nonEmpty.some((seg) => Boolean(seg.url));
  if (!hasAnyLink) {
    return mergeSegmentLeaves(nonEmpty);
  }

  const rawNodes: PlateBlock["children"] = [];
  let i = 0;
  while (i < nonEmpty.length) {
    const currentUrl = nonEmpty[i].url;
    const run: InlineSegment[] = [nonEmpty[i]];
    i += 1;
    while (i < nonEmpty.length && nonEmpty[i].url === currentUrl) {
      run.push(nonEmpty[i]);
      i += 1;
    }

    if (currentUrl) {
      rawNodes.push({
        type: "a",
        url: currentUrl,
        children: mergeSegmentLeaves(run),
      });
    } else {
      rawNodes.push(...mergeSegmentLeaves(run));
    }
  }

  // Ensure Slate's inline-element invariant: every inline element has a text
  // leaf before it and after it.
  const normalized: PlateBlock["children"] = [];
  for (const node of rawNodes) {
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

/**
 * Replaces `[editStart, editEndOld)` inside `children` with `replacement`,
 * preserving inline marks and hyperlinks on untouched spans while letting
 * replacement text inherit the formatting of the span it replaces.
 */
function replaceRangePreservingMarks(
  children: PlateBlock["children"],
  editStart: number,
  editEndOld: number,
  replacement: string,
): PlateBlock["children"] {
  const flattened = flattenInlineSegments(children);
  if (flattened) {
    const nextSegments: InlineSegment[] = [];
    let pos = 0;
    let emitted = false;

    for (const seg of flattened) {
      const start = pos;
      const end = pos + seg.text.length;
      pos = end;

      if (end <= editStart) {
        nextSegments.push(seg);
        continue;
      }

      if (start >= editEndOld) {
        if (!emitted) {
          if (replacement) {
            nextSegments.push({ text: replacement, marks: {} });
          }
          emitted = true;
        }
        nextSegments.push(seg);
        continue;
      }

      if (start < editStart) {
        nextSegments.push({
          ...seg,
          text: seg.text.slice(0, editStart - start),
        });
      }
      if (!emitted) {
        if (replacement) {
          nextSegments.push({
            text: replacement,
            marks: seg.marks,
            ...(seg.url ? { url: seg.url } : {}),
          });
        }
        emitted = true;
      }
      if (end > editEndOld) {
        nextSegments.push({
          ...seg,
          text: seg.text.slice(editEndOld - start),
        });
      }
    }

    if (!emitted && replacement) {
      nextSegments.push({ text: replacement, marks: {} });
    }

    return rebuildInlineChildren(nextSegments);
  }

  const result: PlateBlock["children"] = [];
  let pos = 0;
  let emitted = false;

  for (const node of children) {
    if (!isTextLeaf(node)) {
      result.push(node);
      continue;
    }

    const start = pos;
    const end = pos + node.text.length;
    pos = end;

    if (end <= editStart) {
      result.push(node);
      continue;
    }

    if (start >= editEndOld) {
      if (!emitted) {
        if (replacement) result.push(makeLeaf(replacement));
        emitted = true;
      }
      result.push(node);
      continue;
    }

    const marks = getLeafFormatProps(node);
    if (start < editStart) {
      result.push(makeLeaf(node.text.slice(0, editStart - start), marks));
    }
    if (!emitted) {
      if (replacement) result.push(makeLeaf(replacement, marks));
      emitted = true;
    }
    if (end > editEndOld) {
      result.push(makeLeaf(node.text.slice(editEndOld - start), marks));
    }
  }

  if (!emitted && replacement) {
    result.push(makeLeaf(replacement));
  }

  return normalizeLeaves(result);
}

/**
 * Replaces only the changed span between `oldText` and `newText` so inline
 * marks and hyperlinks on untouched spans stay intact and replacement text
 * inherits the surrounding span's formatting.
 */
function replaceTextPreservingMarks(
  children: PlateBlock["children"],
  oldText: string,
  newText: string,
): PlateBlock["children"] {
  if (newText.length === 0) return [{ text: "" }];
  if (oldText.length === 0) return [{ text: newText }];

  let prefixLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefixLen < minLen && oldText[prefixLen] === newText[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(
    oldText.length - prefixLen,
    newText.length - prefixLen,
  );
  while (
    suffixLen < maxSuffix &&
    oldText[oldText.length - 1 - suffixLen] ===
      newText[newText.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  return replaceRangePreservingMarks(
    children,
    prefixLen,
    oldText.length - suffixLen,
    newText.slice(prefixLen, newText.length - suffixLen),
  );
}

/** Applies one or more boolean marks to `[from, to)` within a block's leaves. */
function applyMarksToChildren(
  children: PlateBlock["children"],
  from: number,
  to: number,
  addedMarks: Record<string, true>,
): PlateBlock["children"] {
  const flattened = flattenInlineSegments(children);
  if (flattened) {
    const nextSegments: InlineSegment[] = [];
    let pos = 0;

    for (const seg of flattened) {
      const start = pos;
      const end = pos + seg.text.length;
      pos = end;

      if (end <= from || start >= to) {
        nextSegments.push(seg);
        continue;
      }

      if (start < from) {
        nextSegments.push({
          ...seg,
          text: seg.text.slice(0, from - start),
        });
      }

      const sliceStart = Math.max(from, start) - start;
      const sliceEnd = Math.min(to, end) - start;
      nextSegments.push({
        ...seg,
        text: seg.text.slice(sliceStart, sliceEnd),
        marks: { ...seg.marks, ...addedMarks },
      });

      if (end > to) {
        nextSegments.push({
          ...seg,
          text: seg.text.slice(to - start),
        });
      }
    }

    return rebuildInlineChildren(nextSegments);
  }

  const result: PlateBlock["children"] = [];
  let pos = 0;

  for (const node of children) {
    if (!isTextLeaf(node)) {
      result.push(node);
      continue;
    }

    const start = pos;
    const end = pos + node.text.length;
    pos = end;

    if (end <= from || start >= to) {
      result.push(node);
      continue;
    }

    const marks = getLeafFormatProps(node);
    if (start < from) {
      result.push(makeLeaf(node.text.slice(0, from - start), marks));
    }

    const sliceStart = Math.max(from, start) - start;
    const sliceEnd = Math.min(to, end) - start;
    result.push(
      makeLeaf(node.text.slice(sliceStart, sliceEnd), {
        ...marks,
        ...addedMarks,
      }),
    );

    if (end > to) {
      result.push(makeLeaf(node.text.slice(to - start), marks));
    }
  }

  return normalizeLeaves(result);
}

/** Sets or removes a hyperlink URL across `[from, to)` while preserving marks. */
function updateLinkInChildren(
  children: PlateBlock["children"],
  from: number,
  to: number,
  url: string | undefined,
): { children: PlateBlock["children"]; hadLinkInRange: boolean } | null {
  const flattened = flattenInlineSegments(children);
  if (!flattened) return null;

  const nextSegments: InlineSegment[] = [];
  let pos = 0;
  let hadLinkInRange = false;

  for (const seg of flattened) {
    const start = pos;
    const end = pos + seg.text.length;
    pos = end;

    if (end <= from || start >= to) {
      nextSegments.push(seg);
      continue;
    }

    if (seg.url) {
      hadLinkInRange = true;
    }

    if (start < from) {
      nextSegments.push({
        ...seg,
        text: seg.text.slice(0, from - start),
      });
    }

    const sliceStart = Math.max(from, start) - start;
    const sliceEnd = Math.min(to, end) - start;
    nextSegments.push({
      text: seg.text.slice(sliceStart, sliceEnd),
      marks: seg.marks,
      ...(url ? { url } : {}),
    });

    if (end > to) {
      nextSegments.push({
        ...seg,
        text: seg.text.slice(to - start),
      });
    }
  }

  return {
    children: rebuildInlineChildren(nextSegments),
    hadLinkInRange,
  };
}

type ParagraphRange = {
  para: BlockquoteParagraph;
  start: number;
  end: number;
  length: number;
};

function computeParagraphRanges(
  paragraphs: BlockquoteParagraph[],
): ParagraphRange[] {
  const ranges: ParagraphRange[] = [];
  let cursor = 0;
  for (const para of paragraphs) {
    const length = getNodeText(para).length;
    ranges.push({ para, start: cursor, end: cursor + length, length });
    cursor += length + BLOCKQUOTE_PARAGRAPH_SEP.length;
  }
  return ranges;
}

function locateParagraphOffset(
  ranges: ParagraphRange[],
  offset: number,
  side: "start" | "end",
): { paraIdx: number; localOffset: number; sepText: string } {
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i];
    if (offset <= range.end) {
      return {
        paraIdx: i,
        localOffset: Math.max(0, offset - range.start),
        sepText: "",
      };
    }
    if (i < ranges.length - 1 && offset < ranges[i + 1].start) {
      if (side === "start") {
        return {
          paraIdx: i,
          localOffset: range.length,
          sepText: BLOCKQUOTE_PARAGRAPH_SEP.slice(0, offset - range.end),
        };
      }
      return {
        paraIdx: i + 1,
        localOffset: 0,
        sepText: BLOCKQUOTE_PARAGRAPH_SEP.slice(offset - range.end),
      };
    }
  }

  const lastIdx = ranges.length - 1;
  return {
    paraIdx: lastIdx,
    localOffset: ranges[lastIdx].length,
    sepText: "",
  };
}

function combineInlineChildren(
  left: PlateBlock["children"],
  right: PlateBlock["children"],
): PlateBlock["children"] {
  const flatLeft = flattenInlineSegments(left);
  const flatRight = flattenInlineSegments(right);
  if (flatLeft && flatRight) {
    return rebuildInlineChildren([...flatLeft, ...flatRight]);
  }
  return normalizeLeaves([...left, ...right]);
}

function replaceRangeInBlock(
  block: PlateBlock,
  editStart: number,
  editEnd: number,
  replacement: string,
): void {
  if (!isParagraphWrappedBlockquote(block)) {
    block.children = replaceRangePreservingMarks(
      block.children,
      editStart,
      editEnd,
      replacement,
    );
    return;
  }

  const paragraphs = getBlockquoteParagraphs(block);
  const ranges = computeParagraphRanges(paragraphs);
  const startLoc = locateParagraphOffset(ranges, editStart, "start");
  const endLoc = locateParagraphOffset(ranges, editEnd, "end");
  const effectiveReplacement = `${startLoc.sepText}${replacement.replace(/\r\n/g, "\n")}${endLoc.sepText}`;
  const parts = effectiveReplacement.split(BLOCKQUOTE_PARAGRAPH_SEP);

  if (startLoc.paraIdx === endLoc.paraIdx && parts.length === 1) {
    const para = paragraphs[startLoc.paraIdx];
    para.children = replaceRangePreservingMarks(
      para.children,
      startLoc.localOffset,
      endLoc.localOffset,
      parts[0],
    );
    block.children = paragraphs as PlateBlock["children"];
    return;
  }

  const firstRange = ranges[startLoc.paraIdx];
  const lastRange = ranges[endLoc.paraIdx];
  const nextParagraphs: BlockquoteParagraph[] = [];

  if (parts.length === 1) {
    const leftChildren = replaceRangePreservingMarks(
      firstRange.para.children,
      startLoc.localOffset,
      firstRange.length,
      parts[0],
    );
    const rightChildren =
      endLoc.localOffset < lastRange.length
        ? replaceRangePreservingMarks(
            lastRange.para.children,
            0,
            endLoc.localOffset,
            "",
          )
        : [];
    nextParagraphs.push({
      ...firstRange.para,
      children: combineInlineChildren(leftChildren, rightChildren),
    });
  } else {
    nextParagraphs.push({
      ...firstRange.para,
      children: replaceRangePreservingMarks(
        firstRange.para.children,
        startLoc.localOffset,
        firstRange.length,
        parts[0],
      ),
    });

    for (let i = 1; i < parts.length - 1; i++) {
      nextParagraphs.push({
        type: "p",
        children: [{ text: parts[i] }],
      });
    }

    const lastPart = parts[parts.length - 1];
    const lastParaBase: BlockquoteParagraph =
      startLoc.paraIdx === endLoc.paraIdx
        ? (({ id: _dupId, ...rest }) => rest as BlockquoteParagraph)(
            lastRange.para,
          )
        : lastRange.para;
    nextParagraphs.push({
      ...lastParaBase,
      children: replaceRangePreservingMarks(
        lastRange.para.children,
        0,
        endLoc.localOffset,
        lastPart,
      ),
    });
  }

  paragraphs.splice(
    startLoc.paraIdx,
    endLoc.paraIdx - startLoc.paraIdx + 1,
    ...nextParagraphs,
  );
  block.children = paragraphs as PlateBlock["children"];
}

function replaceTextInBlock(
  block: PlateBlock,
  oldText: string,
  newText: string,
): void {
  if (!isParagraphWrappedBlockquote(block)) {
    block.children = replaceTextPreservingMarks(
      block.children,
      oldText,
      newText,
    );
    return;
  }

  if (newText.length === 0) {
    block.children = [
      { type: "p", children: [{ text: "" }] },
    ] as PlateBlock["children"];
    return;
  }

  if (oldText === newText) {
    block.children = getBlockquoteParagraphs(block) as PlateBlock["children"];
    return;
  }

  let prefixLen = 0;
  const minLen = Math.min(oldText.length, newText.length);
  while (prefixLen < minLen && oldText[prefixLen] === newText[prefixLen]) {
    prefixLen++;
  }

  let suffixLen = 0;
  const maxSuffix = Math.min(
    oldText.length - prefixLen,
    newText.length - prefixLen,
  );
  while (
    suffixLen < maxSuffix &&
    oldText[oldText.length - 1 - suffixLen] ===
      newText[newText.length - 1 - suffixLen]
  ) {
    suffixLen++;
  }

  replaceRangeInBlock(
    block,
    prefixLen,
    oldText.length - suffixLen,
    newText.slice(prefixLen, newText.length - suffixLen),
  );
}

function applyMarksToBlock(
  block: PlateBlock,
  from: number,
  to: number,
  addedMarks: Record<string, true>,
): void {
  if (!isParagraphWrappedBlockquote(block)) {
    block.children = applyMarksToChildren(block.children, from, to, addedMarks);
    return;
  }

  const paragraphs = getBlockquoteParagraphs(block);
  const ranges = computeParagraphRanges(paragraphs);
  for (const range of ranges) {
    if (range.end <= from || range.start >= to) continue;
    const localFrom = Math.max(from, range.start) - range.start;
    const localTo = Math.min(to, range.end) - range.start;
    if (localTo > localFrom) {
      range.para.children = applyMarksToChildren(
        range.para.children,
        localFrom,
        localTo,
        addedMarks,
      );
    }
  }
  block.children = paragraphs as PlateBlock["children"];
}

function updateLinkInBlock(
  block: PlateBlock,
  from: number,
  to: number,
  url: string | undefined,
): { hadLinkInRange: boolean } | null {
  if (!isParagraphWrappedBlockquote(block)) {
    const updated = updateLinkInChildren(block.children, from, to, url);
    if (!updated) return null;
    block.children = updated.children;
    return { hadLinkInRange: updated.hadLinkInRange };
  }

  const paragraphs = getBlockquoteParagraphs(block);
  const ranges = computeParagraphRanges(paragraphs);
  const pendingUpdates: Array<{
    para: BlockquoteParagraph;
    children: PlateBlock["children"];
  }> = [];
  let hadLinkInRange = false;

  for (const range of ranges) {
    if (range.end <= from || range.start >= to) continue;
    const localFrom = Math.max(from, range.start) - range.start;
    const localTo = Math.min(to, range.end) - range.start;
    if (localTo <= localFrom) continue;

    const updated = updateLinkInChildren(
      range.para.children,
      localFrom,
      localTo,
      url,
    );
    if (!updated) return null;
    hadLinkInRange = hadLinkInRange || updated.hadLinkInRange;
    pendingUpdates.push({ para: range.para, children: updated.children });
  }

  for (const update of pendingUpdates) {
    update.para.children = update.children;
  }
  block.children = paragraphs as PlateBlock["children"];
  return { hadLinkInRange };
}

function findBlock(doc: PlateValue, blockId: string): PlateBlock | undefined {
  return doc.find((block) => block.id === blockId);
}

const FOOTNOTE_REF_RE = /\[\^([^\]\s]+)\]/g;

function assignFreshElementIds(node: unknown): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) assignFreshElementIds(item);
    return;
  }
  const record = node as Record<string, unknown>;
  if ("id" in record && typeof record.id === "string") {
    record.id = generateBlockId();
  }
  if (Array.isArray(record.children)) {
    assignFreshElementIds(record.children);
  }
}

/**
 * Rewrites comment anchor marks on a Plate subtree according to `commentRemap`
 * (`oldCommentId -> newCommentId`). Any comment mark not present in the map
 * (including all marks when the map is empty) is stripped cleanly.
 */
function remapCommentMarksInNodes(
  nodes: PlateBlock["children"],
  commentRemap?: ReadonlyMap<string, string>,
): PlateBlock["children"] {
  const cleaned: PlateBlock["children"] = [];
  for (const node of nodes) {
    if (isTextLeaf(node)) {
      const nextLeaf: Record<string, unknown> = {};
      let hasRemappedComment = false;
      for (const [key, value] of Object.entries(node)) {
        if (key === "comment") continue;
        if (key.startsWith("comment_")) {
          if (value === true && key !== "comment_draft" && commentRemap) {
            const oldId = key.slice("comment_".length);
            const newId = commentRemap.get(oldId);
            if (newId) {
              nextLeaf[`comment_${newId}`] = true;
              hasRemappedComment = true;
            }
          }
          continue;
        }
        nextLeaf[key] = value;
      }
      if (hasRemappedComment) {
        nextLeaf.comment = true;
      }
      cleaned.push(nextLeaf as PlateLeaf);
    } else if ("children" in node && Array.isArray(node.children)) {
      cleaned.push({
        ...node,
        children: remapCommentMarksInNodes(
          node.children as PlateBlock["children"],
          commentRemap,
        ),
      } as typeof node);
    } else {
      cleaned.push(node);
    }
  }
  return normalizeLeaves(cleaned);
}

/**
 * Deep-clones a Plate block for cross-document copying or moving: assigns fresh
 * block IDs (including nested elements carrying IDs) and either strips comment
 * marks (`copy_blocks`) or remaps migrated open comments (`move_blocks`).
 */
function cloneBlockForCrossDocTransfer(
  block: PlateBlock,
  commentRemap?: ReadonlyMap<string, string>,
): PlateBlock {
  const cloned = structuredClone(block);
  assignFreshElementIds(cloned);
  cloned.id = generateBlockId();
  cloned.children = remapCommentMarksInNodes(cloned.children, commentRemap);
  return cloned;
}

/**
 * Parses Markdown into normalized Plate blocks with fresh random block IDs so
 * the revision computed before persistence matches Postgres byte-for-byte.
 */
export function materializeMarkdownBlocks(markdown: string): PlateValue {
  const { nodes } = parseMarkdownToPlate(markdown);
  if (nodes.length === 0) return [];
  const blocks: PlateBlock[] = nodes.map((node) => {
    const cloned = structuredClone(node) as PlateBlock;
    assignFreshElementIds(cloned);
    cloned.id = generateBlockId();
    if (!Array.isArray(cloned.children) || cloned.children.length === 0) {
      cloned.children = [{ text: "" }];
    }
    return cloned;
  });
  return normalizeDocument(blocks);
}

function collectCommentIdsInBlocks(blocks: readonly PlateBlock[]): Set<string> {
  const ids = new Set<string>();
  const walk = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (isTextLeaf(node)) {
        for (const [key, value] of Object.entries(node)) {
          if (
            key.startsWith("comment_") &&
            key !== "comment_draft" &&
            value === true
          ) {
            ids.add(key.slice("comment_".length));
          }
        }
      } else if ("children" in node && Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };
  for (const block of blocks) {
    walk(block.children);
  }
  return ids;
}

function collectFootnoteRefLabelsInBlocks(
  blocks: readonly PlateBlock[],
): Map<string, string> {
  const labels = new Map<string, string>();
  const walk = (nodes: unknown[]) => {
    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (isTextLeaf(node)) {
        if (node.code || !node.text.includes("[^")) continue;
        for (const match of node.text.matchAll(FOOTNOTE_REF_RE)) {
          const upper = match[1].toUpperCase();
          if (!labels.has(upper)) {
            labels.set(upper, match[1]);
          }
        }
      } else if ("children" in node && Array.isArray(node.children)) {
        walk(node.children);
      }
    }
  };
  for (const block of blocks) {
    if (block.type === "code_block") continue;
    walk(block.children);
  }
  return labels;
}

type EditExecutionContext = {
  targetDocId: string;
  workingDocs: Map<string, PlateValue>;
  mutatedDocIds: Set<string>;
  openCommentsBySource: Map<string, Map<string, DocumentComment>>;
  migratedCommentRemapBySource: Map<string, Map<string, string>>;
  pendingCommentClones: Array<{
    sourceDocumentId: string;
    sourceCommentId: string;
    commentId: string;
    source: DocumentComment;
  }>;
  removedCommentIdsBySource: Map<string, Set<string>>;
  transferredFootnoteLabels: Map<string, string>;
};

function applyOperation(
  doc: PlateValue,
  op: DocumentOperation,
  ctx: EditExecutionContext,
): OperationOutcome {
  switch (op.type) {
    case "replace_substring": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      if (!op.target) {
        return {
          ok: false,
          conflict: `replace_substring requires a non-empty target string for block "${op.blockId}".`,
        };
      }

      const currentText = getEditableBlockText(block);
      const occurrence = op.occurrence ?? 1;
      const match = findSubstringOccurrence(currentText, op.target, occurrence);
      if (!match) {
        return {
          ok: false,
          conflict: `Could not find occurrence #${occurrence} of "${op.target}" in block "${op.blockId}". Block text is: "${currentText}"`,
        };
      }

      if (op.occurrence === undefined && match.totalMatches > 1) {
        return {
          ok: false,
          conflict: `Found ${match.totalMatches} occurrences of "${op.target}" in block "${op.blockId}". Include more surrounding words in target to make it unique, or pass a 1-based occurrence.`,
        };
      }

      if (op.target === op.replacement) {
        return { ok: true, touchedIds: [block.id] };
      }

      // Narrow the splice strictly to the changed characters inside `target`
      // so marks, links, and comment anchors on context words stay untouched.
      let prefixLen = 0;
      const minLen = Math.min(op.target.length, op.replacement.length);
      while (
        prefixLen < minLen &&
        op.target[prefixLen] === op.replacement[prefixLen]
      ) {
        prefixLen++;
      }

      let suffixLen = 0;
      const maxSuffix = Math.min(
        op.target.length - prefixLen,
        op.replacement.length - prefixLen,
      );
      while (
        suffixLen < maxSuffix &&
        op.target[op.target.length - 1 - suffixLen] ===
          op.replacement[op.replacement.length - 1 - suffixLen]
      ) {
        suffixLen++;
      }

      const editStart = match.from + prefixLen;
      const editEnd = match.to - suffixLen;
      const innerReplacement = op.replacement.slice(
        prefixLen,
        op.replacement.length - suffixLen,
      );

      replaceRangeInBlock(block, editStart, editEnd, innerReplacement);
      return { ok: true, touchedIds: [block.id] };
    }

    case "replace_text": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      const currentText = getEditableBlockText(block);
      if (currentText !== op.expectedText) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" no longer matches the expected text. Expected "${op.expectedText}" but found "${currentText}".`,
        };
      }

      replaceTextInBlock(block, currentText, op.newText);
      return { ok: true, touchedIds: [block.id] };
    }

    case "set_block_type": {
      const idx = doc.findIndex((candidate) => candidate.id === op.blockId);
      const block = idx >= 0 ? doc[idx] : undefined;
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" cannot change block type.`,
        };
      }

      if (op.blockType !== "blockquote" && isParagraphWrappedBlockquote(block)) {
        const paragraphs = getBlockquoteParagraphs(block);
        if (paragraphs.length === 1) {
          block.children = paragraphs[0].children;
          block.type = op.blockType;
          return { ok: true, touchedIds: [block.id] };
        }

        const unwrapped: PlateBlock[] = paragraphs.map((para, paraIdx) => ({
          id: paraIdx === 0 ? block.id : generateBlockId(),
          type: op.blockType,
          children: para.children,
        }));
        doc.splice(idx, 1, ...unwrapped);
        return { ok: true, touchedIds: unwrapped.map((item) => item.id) };
      }

      block.type = op.blockType;
      return { ok: true, touchedIds: [block.id] };
    }

    case "apply_mark": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      const blockText = getEditableBlockText(block);
      if (
        !Number.isInteger(op.from) ||
        !Number.isInteger(op.to) ||
        op.from < 0 ||
        op.from >= op.to ||
        op.to > blockText.length
      ) {
        return {
          ok: false,
          conflict: `Mark range ${op.from}-${op.to} is out of bounds for block "${op.blockId}" text "${blockText}".`,
        };
      }

      applyMarksToBlock(block, op.from, op.to, { [op.mark]: true });
      return { ok: true, touchedIds: [block.id] };
    }

    case "set_link": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      const normalizedUrl = normalizeLinkUrl(op.url);
      if (!normalizedUrl) {
        return {
          ok: false,
          conflict: `Invalid or unsafe link URL "${op.url}".`,
        };
      }

      const blockText = getEditableBlockText(block);
      const occurrence = op.occurrence ?? 1;
      const match = findSubstringOccurrence(blockText, op.text, occurrence);
      if (!match) {
        return {
          ok: false,
          conflict: `Could not find occurrence #${occurrence} of "${op.text}" in block "${op.blockId}". Block text is: "${blockText}"`,
        };
      }

      const updated = updateLinkInBlock(
        block,
        match.from,
        match.to,
        normalizedUrl,
      );
      if (!updated) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" contains unsupported inline elements for set_link.`,
        };
      }

      return { ok: true, touchedIds: [block.id] };
    }

    case "remove_link": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      const blockText = getEditableBlockText(block);
      const occurrence = op.occurrence ?? 1;
      const match = findSubstringOccurrence(blockText, op.text, occurrence);
      if (!match) {
        return {
          ok: false,
          conflict: `Could not find occurrence #${occurrence} of "${op.text}" in block "${op.blockId}". Block text is: "${blockText}"`,
        };
      }

      const updated = updateLinkInBlock(
        block,
        match.from,
        match.to,
        undefined,
      );
      if (!updated) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" contains unsupported inline elements for remove_link.`,
        };
      }
      if (!updated.hadLinkInRange) {
        return {
          ok: false,
          conflict: `Text "${op.text}" in block "${op.blockId}" does not contain a link to remove.`,
        };
      }

      return { ok: true, touchedIds: [block.id] };
    }

    case "insert_block": {
      if (
        !Number.isInteger(op.index) ||
        op.index < 0 ||
        op.index > doc.length
      ) {
        return {
          ok: false,
          conflict: `Insert index ${op.index} is out of bounds.`,
        };
      }

      const newBlock: PlateBlock = {
        id: generateBlockId(),
        type: op.blockType,
        children: [{ text: op.text }],
      };
      doc.splice(op.index, 0, newBlock);
      return { ok: true, touchedIds: [newBlock.id] };
    }

    case "insert_markdown": {
      if (
        !Number.isInteger(op.index) ||
        op.index < 0 ||
        op.index > doc.length
      ) {
        return {
          ok: false,
          conflict: `Insert index ${op.index} is out of bounds.`,
        };
      }

      const blocks = materializeMarkdownBlocks(op.markdown);
      if (blocks.length === 0) {
        return {
          ok: false,
          conflict: "insert_markdown produced no blocks.",
        };
      }

      doc.splice(op.index, 0, ...blocks);
      return { ok: true, touchedIds: blocks.map((block) => block.id) };
    }

    case "copy_blocks":
    case "move_blocks": {
      if (
        !Number.isInteger(op.index) ||
        op.index < 0 ||
        op.index > doc.length
      ) {
        return {
          ok: false,
          conflict: `Insert index ${op.index} is out of bounds.`,
        };
      }

      if (op.blockIds.length === 0) {
        return {
          ok: false,
          conflict: `${op.type} requires at least one blockId.`,
        };
      }

      const seenIds = new Set<string>();
      for (const blockId of op.blockIds) {
        if (seenIds.has(blockId)) {
          return {
            ok: false,
            conflict: `Duplicate blockId "${blockId}" in ${op.type}.`,
          };
        }
        seenIds.add(blockId);
      }

      const sourceDoc = ctx.workingDocs.get(op.sourceDocumentId);
      if (!sourceDoc) {
        return {
          ok: false,
          conflict: `Source document "${op.sourceDocumentId}" was not found.`,
        };
      }

      const selectedBlocks: PlateBlock[] = [];
      const selectedIndices: number[] = [];
      for (const blockId of op.blockIds) {
        const sourceIdx = sourceDoc.findIndex((b) => b.id === blockId);
        if (sourceIdx === -1) {
          return {
            ok: false,
            conflict: `Block "${blockId}" does not exist in source document "${op.sourceDocumentId}".`,
          };
        }
        selectedBlocks.push(sourceDoc[sourceIdx]);
        selectedIndices.push(sourceIdx);
      }

      const isSameDoc = op.sourceDocumentId === ctx.targetDocId;

      if (op.type === "move_blocks" && isSameDoc) {
        // Reorder within the same document while preserving block IDs and comment marks.
        const removedSet = new Set(selectedIndices);
        const shiftBefore = selectedIndices.filter((idx) => idx < op.index).length;
        const remaining = doc.filter((_, idx) => !removedSet.has(idx));
        const adjustedIndex = Math.max(0, Math.min(op.index - shiftBefore, remaining.length));
        remaining.splice(adjustedIndex, 0, ...selectedBlocks);
        doc.splice(0, doc.length, ...remaining);
        return { ok: true, touchedIds: selectedBlocks.map((b) => b.id) };
      }

      let commentRemapForMove: Map<string, string> | undefined;
      if (op.type === "move_blocks") {
        const commentIds = collectCommentIdsInBlocks(selectedBlocks);
        if (commentIds.size > 0) {
          const openSourceComments = ctx.openCommentsBySource.get(
            op.sourceDocumentId,
          );
          let remap = ctx.migratedCommentRemapBySource.get(op.sourceDocumentId);
          if (!remap) {
            remap = new Map<string, string>();
            ctx.migratedCommentRemapBySource.set(op.sourceDocumentId, remap);
          }

          const unmigrated =
            ctx.removedCommentIdsBySource.get(op.sourceDocumentId) ??
            new Set<string>();
          for (const oldId of commentIds) {
            const sourceComment = openSourceComments?.get(oldId);
            if (sourceComment) {
              if (!remap.has(oldId)) {
                const newId = generateCommentId();
                remap.set(oldId, newId);
                ctx.pendingCommentClones.push({
                  sourceDocumentId: op.sourceDocumentId,
                  sourceCommentId: oldId,
                  commentId: newId,
                  source: sourceComment,
                });
              }
            } else {
              unmigrated.add(oldId);
            }
          }
          if (unmigrated.size > 0) {
            ctx.removedCommentIdsBySource.set(op.sourceDocumentId, unmigrated);
          }
          commentRemapForMove = remap;
        }

        const removedSet = new Set(selectedIndices);
        const remainingSource = sourceDoc.filter((_, idx) => !removedSet.has(idx));
        if (remainingSource.length === 0) {
          remainingSource.push(...createEmptyDocument());
        }
        sourceDoc.splice(0, sourceDoc.length, ...remainingSource);
        ctx.mutatedDocIds.add(op.sourceDocumentId);
      }

      const clonedBlocks = selectedBlocks.map((block) =>
        cloneBlockForCrossDocTransfer(block, commentRemapForMove),
      );
      for (const [upper, raw] of collectFootnoteRefLabelsInBlocks(selectedBlocks)) {
        if (!ctx.transferredFootnoteLabels.has(upper)) {
          ctx.transferredFootnoteLabels.set(upper, raw);
        }
      }

      doc.splice(op.index, 0, ...clonedBlocks);
      return { ok: true, touchedIds: clonedBlocks.map((b) => b.id) };
    }

    case "delete_block": {
      const idx = doc.findIndex((block) => block.id === op.blockId);
      if (idx === -1) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" does not exist.`,
        };
      }

      doc.splice(idx, 1);
      if (doc.length === 0) {
        doc.push(...createEmptyDocument());
      }
      return { ok: true, touchedIds: [] };
    }

    case "split_block": {
      const idx = doc.findIndex((block) => block.id === op.blockId);
      if (idx === -1) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" does not exist.`,
        };
      }

      const block = doc[idx];
      if (!EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" cannot be split.`,
        };
      }

      if (isParagraphWrappedBlockquote(block)) {
        if (typeof op.at === "number") {
          const fullText = getEditableBlockText(block);
          if (!Number.isInteger(op.at) || op.at <= 0 || op.at >= fullText.length) {
            return {
              ok: false,
              conflict: `Split offset ${op.at} is out of bounds for block "${op.blockId}".`,
            };
          }

          const first = structuredClone(block);
          const second = structuredClone(block);
          second.id = generateBlockId();
          replaceRangeInBlock(first, op.at, fullText.length, "");
          replaceRangeInBlock(second, 0, op.at, "");
          doc.splice(idx, 1, first, second);
          return { ok: true, touchedIds: [first.id, second.id] };
        }

        const paragraphs = getBlockquoteParagraphs(block);
        if (paragraphs.length > 1) {
          const splitBlocks: PlateBlock[] = paragraphs.map((para, paraIdx) => ({
            id: paraIdx === 0 ? block.id : generateBlockId(),
            type: "blockquote",
            children: [para] as PlateBlock["children"],
          }));
          doc.splice(idx, 1, ...splitBlocks);
          return {
            ok: true,
            touchedIds: splitBlocks.map((piece) => piece.id),
          };
        }

        const singleSplit = splitElementOnBlankLines(
          paragraphs[0] as unknown as PlateBlock,
        );
        if (singleSplit.length <= 1) {
          return {
            ok: false,
            conflict: `Block "${op.blockId}" has no blank lines to split on.`,
          };
        }
        const splitBlocks: PlateBlock[] = singleSplit.map((para, paraIdx) => ({
          id: paraIdx === 0 ? block.id : generateBlockId(),
          type: "blockquote",
          children: [para] as PlateBlock["children"],
        }));
        doc.splice(idx, 1, ...splitBlocks);
        return { ok: true, touchedIds: splitBlocks.map((piece) => piece.id) };
      }

      if (typeof op.at === "number") {
        const pair = splitElementAtOffset(block, op.at, generateBlockId);
        if (!pair) {
          return {
            ok: false,
            conflict: `Split offset ${op.at} is out of bounds for block "${op.blockId}".`,
          };
        }
        doc.splice(idx, 1, pair[0], pair[1]);
        return { ok: true, touchedIds: [pair[0].id, pair[1].id] };
      }

      const pieces = splitElementOnBlankLines(block, generateBlockId);
      if (pieces.length <= 1) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" has no blank lines to split on.`,
        };
      }

      doc.splice(idx, 1, ...pieces);
      return { ok: true, touchedIds: pieces.map((piece) => piece.id) };
    }
  }
}

export type ArticleSearchBlockMatch = {
  blockId: string;
  blockType: string;
  snippet: string;
};

export type ArticleSearchResultItem = {
  documentId: string;
  title: string;
  hugoSlug: string | null;
  modifiedAt: string;
  isCurrent?: boolean;
  deleted?: true;
  deletedAt?: string;
  titleMatch: boolean;
  matchCount: number;
  matches: ArticleSearchBlockMatch[];
};

export type SearchDocumentsForAssistantResult =
  | {
      ok: true;
      query: string;
      searchedArticleCount: number;
      totalMatchingArticles: number;
      truncated: boolean;
      missingDocumentIds?: string[];
      results: ArticleSearchResultItem[];
    }
  | {
      ok: false;
      error: string;
    };

const MAX_SNIPPET_CHARS = 180;
const DEFAULT_SEARCH_ARTICLE_LIMIT = 20;
const MAX_SEARCH_ARTICLE_LIMIT = 50;
const DEFAULT_MATCHES_PER_ARTICLE = 5;
const MAX_MATCHES_PER_ARTICLE = 15;

function getBlockSearchText(block: PlateBlock): string {
  if (block.type === "img") {
    return [block.alt?.trim(), block.caption?.trim()]
      .filter((part): part is string => Boolean(part))
      .join(" — ");
  }
  return getEditableBlockText(block);
}

function buildMatchSnippet(text: string, matchStart: number, matchLen: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_SNIPPET_CHARS) return collapsed;

  // Locate the matched substring inside collapsed text so offset stays accurate.
  const rawMatch = text.slice(matchStart, matchStart + matchLen).replace(/\s+/g, " ");
  const pos = rawMatch
    ? collapsed.toLowerCase().indexOf(rawMatch.toLowerCase())
    : -1;
  const center = pos >= 0 ? pos + Math.floor(rawMatch.length / 2) : 0;
  const half = Math.floor(MAX_SNIPPET_CHARS / 2);
  let start = Math.max(0, center - half);
  let end = Math.min(collapsed.length, start + MAX_SNIPPET_CHARS);
  if (end - start < MAX_SNIPPET_CHARS) {
    start = Math.max(0, end - MAX_SNIPPET_CHARS);
  }

  // Snap to word boundaries when nearby so snippets read cleanly.
  if (start > 0) {
    const space = collapsed.indexOf(" ", start);
    if (space > start && space - start < 24) start = space + 1;
  }
  if (end < collapsed.length) {
    const space = collapsed.lastIndexOf(" ", end);
    if (space > start + 40 && end - space < 24) end = space;
  }

  const prefix = start > 0 ? "…" : "";
  const suffix = end < collapsed.length ? "…" : "";
  return `${prefix}${collapsed.slice(start, end).trim()}${suffix}`;
}

/**
 * Full-text searches across all active articles (or a caller-selected subset
 * of `documentIds`), matching across Plate inline formatting/link boundaries
 * as well as titles, slugs, and image alt/caption metadata.
 */
export async function searchDocumentsForAssistant({
  query,
  documentIds,
  includeDeleted = false,
  exactPhrase = false,
  limit = DEFAULT_SEARCH_ARTICLE_LIMIT,
  matchesPerArticle = DEFAULT_MATCHES_PER_ARTICLE,
  activeDocumentId,
}: {
  query: string;
  documentIds?: readonly string[];
  includeDeleted?: boolean;
  exactPhrase?: boolean;
  limit?: number;
  matchesPerArticle?: number;
  activeDocumentId?: string;
}): Promise<SearchDocumentsForAssistantResult> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ok: false, error: "Search query cannot be empty." };
  }

  let scopedIds: string[] | undefined;
  if (documentIds !== undefined) {
    if (documentIds.length === 0) {
      return {
        ok: false,
        error: "Pass at least one documentId, or omit documentIds to search all articles.",
      };
    }
    const invalid = documentIds.find((id) => !isValidDocumentId(id));
    if (invalid !== undefined) {
      return { ok: false, error: `Invalid documentId "${invalid}".` };
    }
    scopedIds = [...new Set(documentIds)];
  }

  const docs = await loadDocumentsForSearch({
    documentIds: scopedIds,
    includeDeleted,
  });

  const foundIds = new Set(docs.map((d) => d.id));
  const missingDocumentIds = scopedIds
    ? scopedIds.filter((id) => !foundIds.has(id))
    : [];

  const lowerQuery = trimmed.toLowerCase();
  const terms = [...new Set(lowerQuery.split(/\s+/).filter(Boolean))];
  const cappedArticles = Math.min(Math.max(limit, 1), MAX_SEARCH_ARTICLE_LIMIT);
  const cappedMatches = Math.min(
    Math.max(matchesPerArticle, 1),
    MAX_MATCHES_PER_ARTICLE,
  );

  type ScoredItem = { score: number; modifiedMs: number; item: ArticleSearchResultItem };
  const scored: ScoredItem[] = [];

  for (const record of docs) {
    const titleLower = record.title.toLowerCase();
    const slugLower = (record.hugoSlug ?? "").toLowerCase();
    const titleExact =
      titleLower.includes(lowerQuery) || slugLower.includes(lowerQuery);
    const titleAllTerms =
      !exactPhrase &&
      terms.length > 1 &&
      terms.every((t) => titleLower.includes(t) || slugLower.includes(t));

    const exactOrFullBlockMatches: Array<{
      score: number;
      match: ArticleSearchBlockMatch;
    }> = [];
    const partialTermBlockMatches: Array<{
      score: number;
      match: ArticleSearchBlockMatch;
    }> = [];
    const coveredTerms = new Set<string>();

    for (const term of terms) {
      if (titleLower.includes(term) || slugLower.includes(term)) {
        coveredTerms.add(term);
      }
    }

    for (const block of record.doc) {
      const text = getBlockSearchText(block);
      if (!text) continue;
      const lowerText = text.toLowerCase();

      const exactIdx = lowerText.indexOf(lowerQuery);
      if (exactIdx !== -1) {
        for (const term of terms) coveredTerms.add(term);
        exactOrFullBlockMatches.push({
          score: 20,
          match: {
            blockId: block.id,
            blockType: block.type,
            snippet: buildMatchSnippet(text, exactIdx, lowerQuery.length),
          },
        });
        continue;
      }

      if (exactPhrase || terms.length <= 1) continue;

      let matchedCount = 0;
      let firstIdx = -1;
      let firstLen = 0;
      for (const term of terms) {
        const idx = lowerText.indexOf(term);
        if (idx !== -1) {
          coveredTerms.add(term);
          matchedCount += 1;
          if (firstIdx === -1 || idx < firstIdx) {
            firstIdx = idx;
            firstLen = term.length;
          }
        }
      }

      if (matchedCount === terms.length) {
        exactOrFullBlockMatches.push({
          score: 10,
          match: {
            blockId: block.id,
            blockType: block.type,
            snippet: buildMatchSnippet(text, firstIdx, firstLen),
          },
        });
      } else if (matchedCount > 0) {
        partialTermBlockMatches.push({
          score: matchedCount,
          match: {
            blockId: block.id,
            blockType: block.type,
            snippet: buildMatchSnippet(text, firstIdx, firstLen),
          },
        });
      }
    }

    const articleAllTerms = !exactPhrase && coveredTerms.size === terms.length;
    const isMatch =
      titleExact ||
      titleAllTerms ||
      exactOrFullBlockMatches.length > 0 ||
      articleAllTerms;

    if (!isMatch) continue;

    const combinedMatches =
      exactOrFullBlockMatches.length > 0
        ? exactOrFullBlockMatches
        : partialTermBlockMatches.sort((a, b) => b.score - a.score);

    const score =
      (titleExact ? 50 : titleAllTerms ? 25 : 0) +
      exactOrFullBlockMatches.reduce((sum, entry) => sum + entry.score, 0) +
      (exactOrFullBlockMatches.length === 0 && articleAllTerms
        ? 5 + Math.min(partialTermBlockMatches.length, 5)
        : 0);

    scored.push({
      score,
      modifiedMs: Date.parse(record.modifiedAt) || 0,
      item: {
        documentId: record.id,
        title: record.title,
        hugoSlug: record.hugoSlug,
        modifiedAt: record.modifiedAt,
        ...(activeDocumentId && { isCurrent: record.id === activeDocumentId }),
        ...(record.deletedAt
          ? { deleted: true as const, deletedAt: record.deletedAt }
          : {}),
        titleMatch: titleExact || titleAllTerms,
        matchCount: combinedMatches.length,
        matches: combinedMatches.slice(0, cappedMatches).map((entry) => entry.match),
      },
    });
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.modifiedMs - a.modifiedMs ||
      a.item.documentId.localeCompare(b.item.documentId),
  );

  const truncated = scored.length > cappedArticles;
  return {
    ok: true,
    query: trimmed,
    searchedArticleCount: docs.length,
    totalMatchingArticles: scored.length,
    truncated,
    ...(missingDocumentIds.length > 0 ? { missingDocumentIds } : {}),
    results: scored.slice(0, cappedArticles).map((entry) => entry.item),
  };
}

/**
 * Exposes the full document revision, title, total block count, and either all
 * top-level blocks or a bounded slice (`blockIds` or `startIndex`/`limit`),
 * preserving each block's original 0-based `index` in the document.
 */
export async function readDocumentForAssistant(
  documentId: string,
  options?: ReadDocumentForAssistantOptions,
): Promise<ReadDocumentForAssistantResult> {
  const hasBlockIds = options?.blockIds !== undefined;
  const hasRange =
    options?.startIndex !== undefined || options?.limit !== undefined;
  if (hasBlockIds && hasRange) {
    throw new Error("Pass either blockIds or startIndex/limit, not both.");
  }

  const { id, title, doc, deletedAt } = await readDocumentTitleAndValue(
    documentId,
    options?.includeDeleted ? { includeDeleted: true } : undefined,
  );

  const revision = getRevision(doc);
  const totalBlocks = doc.length;

  let blocks: AssistantDocumentBlock[];
  let truncated = false;
  let range: { startIndex: number; endIndex: number } | undefined;
  let missingBlockIds: string[] | undefined;

  if (hasBlockIds) {
    const requestedIds = [
      ...new Set(
        options.blockIds!.map((blockId) => blockId.trim()).filter(Boolean),
      ),
    ];
    const requestedSet = new Set(requestedIds);
    const foundIds = new Set<string>();
    blocks = [];
    for (let index = 0; index < doc.length; index++) {
      const block = doc[index];
      if (requestedSet.has(block.id)) {
        foundIds.add(block.id);
        blocks.push(toAssistantBlock(block, index));
      }
    }
    const missing = requestedIds.filter((blockId) => !foundIds.has(blockId));
    if (missing.length > 0) {
      missingBlockIds = missing;
    }
    truncated = blocks.length < totalBlocks;
  } else if (hasRange) {
    const rawStart = Number.isFinite(options?.startIndex)
      ? options!.startIndex!
      : 0;
    const start = Math.min(Math.max(0, Math.trunc(rawStart)), totalBlocks);
    const end =
      options?.limit !== undefined && Number.isFinite(options.limit)
        ? Math.min(totalBlocks, start + Math.max(1, Math.trunc(options.limit)))
        : totalBlocks;
    blocks = [];
    for (let index = start; index < end; index++) {
      blocks.push(toAssistantBlock(doc[index], index));
    }
    range = { startIndex: start, endIndex: end };
    truncated = blocks.length < totalBlocks;
  } else {
    blocks = doc.map((block, index) => toAssistantBlock(block, index));
  }

  return {
    ok: true,
    documentId: id,
    title,
    revision,
    totalBlocks,
    blocks,
    ...(truncated ? { truncated: true as const } : {}),
    ...(range ? { range } : {}),
    ...(missingBlockIds ? { missingBlockIds } : {}),
    ...(deletedAt ? { deleted: true as const, deletedAt } : {}),
  };
}

/**
 * Applies semantic operations atomically against a specific base revision
 * inside a row-locked Postgres transaction so concurrent tool calls never
 * clobber each other. Cross-document `copy_blocks`/`move_blocks` lock all
 * involved rows in ascending ID order so moves are atomic and deadlock-free.
 */
export async function editDocument(
  documentId: string,
  input: EditDocumentInput,
  revisionReason: "assistant" | "external" = "assistant",
): Promise<EditDocumentResult> {
  const lockIds = new Set<string>([documentId]);
  const crossDocMoveSourceIds = new Set<string>();
  for (const op of input.operations) {
    if (op.type === "copy_blocks" || op.type === "move_blocks") {
      if (!isValidDocumentId(op.sourceDocumentId)) {
        return {
          ok: false,
          documentId,
          revision: "",
          conflict: `Invalid sourceDocumentId "${op.sourceDocumentId}".`,
        };
      }
      lockIds.add(op.sourceDocumentId);
      if (op.type === "move_blocks" && op.sourceDocumentId !== documentId) {
        crossDocMoveSourceIds.add(op.sourceDocumentId);
      }
    }
  }

  return withLockedDocuments<EditDocumentResult>(
    [...lockIds],
    { revisionReason },
    async ({ docs, tx }) => {
      const targetEntry = docs.get(documentId)!;
      const currentRevision = getRevision(targetEntry.doc);

      if (currentRevision !== input.baseRevision) {
        return {
          result: {
            ok: false,
            documentId,
            revision: currentRevision,
            conflict: "Document changed before the edit could be applied.",
          },
        };
      }

      const openCommentsBySource =
        crossDocMoveSourceIds.size > 0
          ? await listOpenCommentsByDocIds([...crossDocMoveSourceIds], tx)
          : new Map<string, Map<string, DocumentComment>>();

      const workingDocs = new Map<string, PlateValue>();
      for (const [id, entry] of docs) {
        workingDocs.set(id, structuredClone(entry.doc));
      }

      const ctx: EditExecutionContext = {
        targetDocId: documentId,
        workingDocs,
        mutatedDocIds: new Set<string>([documentId]),
        openCommentsBySource,
        migratedCommentRemapBySource: new Map(),
        pendingCommentClones: [],
        removedCommentIdsBySource: new Map(),
        transferredFootnoteLabels: new Map(),
      };

      const nextTargetDoc = workingDocs.get(documentId)!;
      const touchedIds = new Set<string>();

      for (const op of input.operations) {
        const outcome = applyOperation(nextTargetDoc, op, ctx);
        if (!outcome.ok) {
          return {
            result: {
              ok: false,
              documentId,
              revision: currentRevision,
              conflict: outcome.conflict,
            },
          };
        }
        for (const id of outcome.touchedIds) {
          touchedIds.add(id);
        }
      }

      // Normalize before computing the returned revision so it matches what
      // `withLockedDocuments` persists to Postgres byte-for-byte.
      const updates = new Map<string, PlateValue>();
      for (const mutatedId of ctx.mutatedDocIds) {
        const normalized = normalizeDocument(workingDocs.get(mutatedId)!);
        updates.set(mutatedId, normalized);
      }

      const normalizedTarget = updates.get(documentId)!;

      // Persist cloned open comment threads whose anchors survived in the target
      // document (inside the same transaction as the document updates).
      const migratedComments: Array<{
        sourceCommentId: string;
        commentId: string;
      }> = [];
      if (ctx.pendingCommentClones.length > 0) {
        const targetAnchoredIds = collectCommentIdsInBlocks(normalizedTarget);
        const survivingClones = ctx.pendingCommentClones.filter((entry) =>
          targetAnchoredIds.has(entry.commentId),
        );
        if (survivingClones.length > 0) {
          await insertClonedComments({
            targetDocId: documentId,
            clones: survivingClones.map((entry) => ({
              id: entry.commentId,
              source: entry.source,
            })),
            tx,
          });
          for (const entry of survivingClones) {
            migratedComments.push({
              sourceCommentId: entry.sourceCommentId,
              commentId: entry.commentId,
            });
          }
        }
      }

      // Report any non-migrated comments that lost all inline anchors on source.
      const unanchoredCommentIds: string[] = [];
      for (const [sourceId, removedIds] of ctx.removedCommentIdsBySource) {
        const remainingSourceDoc = updates.get(sourceId) ?? workingDocs.get(sourceId)!;
        const stillAnchored = collectCommentIdsInBlocks(remainingSourceDoc);
        for (const commentId of removedIds) {
          if (!stillAnchored.has(commentId)) {
            unanchoredCommentIds.push(commentId);
          }
        }
      }

      // Report any footnote references in copied/moved blocks missing definitions in target.
      const danglingFootnotes: string[] = [];
      if (ctx.transferredFootnoteLabels.size > 0) {
        const { definitions } = getFootnotes(normalizedTarget);
        for (const [upper, raw] of ctx.transferredFootnoteLabels) {
          if (!definitions.has(upper)) {
            danglingFootnotes.push(raw);
          }
        }
      }

      const affectedDocumentIds = [...ctx.mutatedDocIds];

      return {
        updates,
        result: {
          ok: true,
          documentId,
          title: targetEntry.title,
          revision: getRevision(normalizedTarget),
          updatedBlocks: [...touchedIds].flatMap((id) => {
            const index = normalizedTarget.findIndex((block) => block.id === id);
            return index >= 0
              ? [toAssistantBlock(normalizedTarget[index], index)]
              : [];
          }),
          ...(affectedDocumentIds.length > 1 ? { affectedDocumentIds } : {}),
          ...(migratedComments.length > 0 ? { migratedComments } : {}),
          ...(unanchoredCommentIds.length > 0 ? { unanchoredCommentIds } : {}),
          ...(danglingFootnotes.length > 0 ? { danglingFootnotes } : {}),
        },
      };
    },
  );
}

export type AssistantCommentView = DocumentComment & {
  /** Whether the comment's inline highlight mark is still anchored in the document. */
  anchored: boolean;
  /** Stable block IDs currently spanned by this comment's highlight. */
  blockIds: string[];
  /** Live highlighted text in the document (reflects any edits made after commenting). */
  currentText: string;
};

export type ReadCommentsForAssistantResult = {
  comments: AssistantCommentView[];
};

export type AddCommentInput = {
  blockId: string;
  quotedText: string;
  comment: string;
  occurrence?: number;
};

export type AddCommentResult =
  | {
      ok: true;
      revision: string;
      comment: AssistantCommentView;
    }
  | {
      ok: false;
      error: string;
    };

export type ReplyToCommentResult =
  | {
      ok: true;
      comment: DocumentComment;
    }
  | {
      ok: false;
      error: string;
    };

export type ResolveCommentResult =
  | {
      ok: true;
      revision: string;
      comment: DocumentComment;
    }
  | {
      ok: false;
      error: string;
    };

export type DeleteCommentResult =
  | {
      ok: true;
      revision: string;
      deletedId: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Strips `comment_<id>` from every leaf in `nodes` while keeping any other
 * overlapping comment marks intact, removing `comment: true` only when no
 * other comment remains on a leaf.
 */
function stripCommentMarkFromNodes(
  nodes: PlateBlock["children"],
  commentId: string,
): { children: PlateBlock["children"]; changed: boolean } {
  const targetKey = `comment_${commentId}`;
  let changed = false;
  const updated: PlateBlock["children"] = [];

  for (const node of nodes) {
    if (isTextLeaf(node)) {
      if (node[targetKey] === true) {
        changed = true;
        const nextLeaf: Record<string, unknown> = { ...node };
        delete nextLeaf[targetKey];
        const hasOtherComments = Object.entries(nextLeaf).some(
          ([k, v]) =>
            k.startsWith("comment_") && k !== "comment_draft" && v === true,
        );
        if (!hasOtherComments) {
          delete nextLeaf.comment;
        }
        updated.push(nextLeaf as PlateLeaf);
      } else {
        updated.push(node);
      }
    } else if ("children" in node && Array.isArray(node.children)) {
      const inner = stripCommentMarkFromNodes(
        node.children as PlateBlock["children"],
        commentId,
      );
      if (inner.changed) changed = true;
      updated.push({ ...node, children: inner.children } as typeof node);
    } else {
      updated.push(node);
    }
  }

  return {
    children: changed ? normalizeLeaves(updated) : nodes,
    changed,
  };
}

function stripCommentMarkFromDoc(doc: PlateValue, commentId: string): boolean {
  let changed = false;
  for (const block of doc) {
    const res = stripCommentMarkFromNodes(block.children, commentId);
    if (res.changed) {
      block.children = res.children;
      changed = true;
    }
  }
  return changed;
}

/** Scans a Plate document to find every anchored comment's block IDs and live text. */
function extractCommentAnchors(
  doc: PlateValue,
): Map<string, { blockIds: string[]; textParts: string[] }> {
  const anchors = new Map<
    string,
    { blockIds: string[]; textParts: string[] }
  >();

  for (const block of doc) {
    const seenInBlock = new Set<string>();
    const walkSegment = (nodes: unknown[], isSubsequentParagraph: boolean) => {
      const seenInSegment = new Set<string>();
      const walk = (items: unknown[]) => {
        for (const node of items) {
          if (!node || typeof node !== "object") continue;
          if (isTextLeaf(node)) {
            if (node.text.length === 0) continue;
            for (const [key, value] of Object.entries(node)) {
              if (
                key.startsWith("comment_") &&
                key !== "comment_draft" &&
                value === true
              ) {
                const commentId = key.slice("comment_".length);
                let entry = anchors.get(commentId);
                if (!entry) {
                  entry = { blockIds: [], textParts: [] };
                  anchors.set(commentId, entry);
                }
                if (!seenInBlock.has(commentId)) {
                  if (entry.blockIds.length > 0) {
                    entry.textParts.push("\n\n");
                  }
                  entry.blockIds.push(block.id);
                  seenInBlock.add(commentId);
                } else if (
                  isSubsequentParagraph &&
                  !seenInSegment.has(commentId)
                ) {
                  entry.textParts.push("\n\n");
                }
                seenInSegment.add(commentId);
                entry.textParts.push(node.text);
              }
            }
          } else if ("children" in node && Array.isArray(node.children)) {
            walk(node.children);
          }
        }
      };
      walk(nodes);
    };

    if (isParagraphWrappedBlockquote(block)) {
      const paragraphs = getBlockquoteParagraphs(block);
      paragraphs.forEach((para, paraIdx) => {
        walkSegment(para.children, paraIdx > 0);
      });
    } else {
      walkSegment(block.children, false);
    }
  }

  return anchors;
}

/** Finds the character range `[from, to)` of the 1-based `occurrence`-th match. */
function findSubstringOccurrence(
  haystack: string,
  needle: string,
  occurrence: number,
): { from: number; to: number; totalMatches: number } | null {
  if (!needle) return null;

  let searchFrom = 0;
  let matchCount = 0;
  let targetStart = -1;

  while (searchFrom <= haystack.length) {
    const idx = haystack.indexOf(needle, searchFrom);
    if (idx === -1) break;
    matchCount += 1;
    if (matchCount === occurrence) {
      targetStart = idx;
    }
    searchFrom = idx + 1;
  }

  if (targetStart === -1) {
    return null;
  }

  return {
    from: targetStart,
    to: targetStart + needle.length,
    totalMatches: matchCount,
  };
}

/**
 * Reads all inline comments for a document, enriched with their live anchor
 * locations and current highlighted text from the Plate document.
 */
export async function readCommentsForAssistant(
  docId: string,
  {
    includeResolved = false,
  }: { includeResolved?: boolean } = {},
): Promise<ReadCommentsForAssistantResult> {
  const [doc, comments] = await Promise.all([
    readDocumentValue(docId),
    listComments(docId, { includeResolved }),
  ]);

  const anchors = extractCommentAnchors(doc);

  return {
    comments: comments.map((comment) => {
      const anchor = anchors.get(comment.id);
      return {
        ...comment,
        anchored: Boolean(anchor),
        blockIds: anchor?.blockIds ?? [],
        currentText: anchor ? anchor.textParts.join("") : "",
      };
    }),
  };
}

/**
 * Anchors a new inline margin comment on an exact substring inside a block,
 * writing both the `document_comments` row and the Plate `comment_<id>` inline
 * highlight mark inside one row-locked transaction so parallel `add_comment`
 * calls never clobber each other's anchors.
 */
export async function addCommentForAssistant(
  docId: string,
  input: AddCommentInput,
): Promise<AddCommentResult> {
  const commentText = input.comment.trim();
  if (!commentText) {
    return { ok: false, error: "Comment text cannot be empty." };
  }

  return withLockedDocument<AddCommentResult>(
    docId,
    {},
    async ({ doc, tx }) => {
    const nextDoc = structuredClone(doc);
    const block = findBlock(nextDoc, input.blockId);

    if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
      return {
        result: {
          ok: false,
          error: `Block "${input.blockId}" does not exist or cannot be commented on.`,
        },
      };
    }

    const blockText = getEditableBlockText(block);
    const occurrence = input.occurrence ?? 1;
    const match = findSubstringOccurrence(
      blockText,
      input.quotedText,
      occurrence,
    );

    if (!match) {
      return {
        result: {
          ok: false,
          error: `Could not find occurrence #${occurrence} of "${input.quotedText}" in block "${input.blockId}". Block text is: "${blockText}"`,
        },
      };
    }

    const commentId = generateCommentId();
    applyMarksToBlock(block, match.from, match.to, {
      comment: true,
      [`comment_${commentId}`]: true,
    });

    const created = await createComment({
      id: commentId,
      docId,
      quotedText: input.quotedText,
      initialMessage: commentText,
      role: "assistant",
      tx,
    });

    return {
      nextDoc,
      result: {
        ok: true,
        revision: getRevision(nextDoc),
        comment: {
          ...created,
          anchored: true,
          blockIds: [block.id],
          currentText: input.quotedText,
        },
      },
    };
  });
}

/**
 * Appends an assistant reply to an existing inline comment thread on the
 * current document.
 */
export async function replyToCommentForAssistant(
  docId: string,
  commentId: string,
  message: string,
): Promise<ReplyToCommentResult> {
  if (commentId.startsWith("rc_")) {
    return {
      ok: false,
      error:
        "External reviewer feedback threads are read-only to the assistant. Only the author can reply to reviewers.",
    };
  }
  const trimmed = message.trim();
  if (!trimmed) {
    return { ok: false, error: "Reply text cannot be empty." };
  }

  const existing = await readComment(commentId);
  if (!existing || existing.documentId !== docId) {
    return {
      ok: false,
      error: `Comment "${commentId}" was not found on this document.`,
    };
  }

  const updated = await appendCommentMessage(
    commentId,
    { role: "assistant", content: trimmed },
  );
  if (!updated) {
    return {
      ok: false,
      error: `Failed to append reply to comment "${commentId}".`,
    };
  }

  return { ok: true, comment: updated };
}

/**
 * Resolves an inline comment thread and removes its highlight mark from the
 * document (if still anchored) inside one row-locked transaction.
 */
export async function resolveCommentForAssistant(
  docId: string,
  commentId: string,
): Promise<ResolveCommentResult> {
  if (commentId.startsWith("rc_")) {
    return {
      ok: false,
      error:
        "External reviewer feedback threads are read-only to the assistant. Only the author can resolve them.",
    };
  }
  return withLockedDocument<ResolveCommentResult>(
    docId,
    {},
    async ({ doc, tx }) => {
    const updated = await updateCommentStatus(commentId, "resolved", {
      docId,
      tx,
    });
    if (!updated) {
      return {
        result: {
          ok: false,
          error: `Comment "${commentId}" was not found on this document.`,
        },
      };
    }

    const nextDoc = structuredClone(doc);
    const changed = stripCommentMarkFromDoc(nextDoc, commentId);

    return {
      ...(changed ? { nextDoc } : {}),
      result: {
        ok: true,
        revision: getRevision(changed ? nextDoc : doc),
        comment: updated,
      },
    };
  });
}

/**
 * Permanently deletes an inline comment thread (anchored or unanchored) and
 * strips its highlight mark from the document inside one row-locked transaction.
 */
export async function deleteCommentForAssistant(
  docId: string,
  commentId: string,
): Promise<DeleteCommentResult> {
  if (commentId.startsWith("rc_")) {
    return {
      ok: false,
      error:
        "External reviewer feedback threads are read-only to the assistant. Only the author can delete them.",
    };
  }
  return withLockedDocument<DeleteCommentResult>(
    docId,
    {},
    async ({ doc, tx }) => {
    const deleted = await deleteComment(commentId, {
      docId,
      tx,
    });
    if (!deleted) {
      return {
        result: {
          ok: false,
          error: `Comment "${commentId}" was not found on this document.`,
        },
      };
    }

    const nextDoc = structuredClone(doc);
    const changed = stripCommentMarkFromDoc(nextDoc, commentId);

    return {
      ...(changed ? { nextDoc } : {}),
      result: {
        ok: true,
        revision: getRevision(changed ? nextDoc : doc),
        deletedId: commentId,
      },
    };
  });
}
