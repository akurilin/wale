import { createHash } from "crypto";
import { canonicalJsonString } from "./canonical-json";
import {
  appendCommentMessage,
  createComment,
  deleteComment,
  type DocumentComment,
  generateCommentId,
  listComments,
  readComment,
  updateCommentStatus,
} from "./comments";
import {
  createEmptyDocument,
  generateBlockId,
  getNodeText,
  isTextLeaf,
  type PlateBlock,
  type PlateLeaf,
  type PlateValue,
} from "./plate-doc";
import {
  splitElementAtOffset,
  splitElementOnBlankLines,
} from "./split-blocks";
import {
  type DocumentStorageOptions,
  readDocumentValue,
  withLockedDocument,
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

export type AssistantDocumentBlock = {
  id: string;
  type: string;
  text: string;
  listType?: string;
  checked?: boolean;
};

export type ReadDocumentForAssistantResult = {
  revision: string;
  blocks: AssistantDocumentBlock[];
};

export type DocumentOperation =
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
      type: "insert_block";
      index: number;
      blockType: EditableBlockType;
      text: string;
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
      revision: string;
      updatedBlocks: AssistantDocumentBlock[];
    }
  | {
      ok: false;
      revision: string;
      conflict: string;
    };

type OperationOutcome =
  | { ok: true; touchedIds: string[] }
  | { ok: false; conflict: string };

/**
 * Optimistic concurrency token: SHA-256 of the key-sorted JSON value so
 * Postgres `jsonb` key reordering never causes false conflicts.
 */
function getRevision(doc: PlateValue): string {
  return createHash("sha256").update(canonicalJsonString(doc)).digest("hex");
}

function toAssistantBlock(block: PlateBlock): AssistantDocumentBlock {
  const summary: AssistantDocumentBlock = {
    id: block.id,
    type: block.type,
    text: getNodeText(block),
  };

  if (block.listStyleType) {
    summary.listType = block.listStyleType;
  }
  if (typeof block.checked === "boolean") {
    summary.checked = block.checked;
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
 * Replaces only the changed span between `oldText` and `newText` so inline
 * marks on untouched spans stay intact and replacement text inherits the
 * surrounding span's formatting.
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

  const editStart = prefixLen;
  const editEndOld = oldText.length - suffixLen;
  const replacement = newText.slice(prefixLen, newText.length - suffixLen);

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

/** Applies one or more boolean marks to `[from, to)` within a block's leaves. */
function applyMarksToChildren(
  children: PlateBlock["children"],
  from: number,
  to: number,
  addedMarks: Record<string, true>,
): PlateBlock["children"] {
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

/**
 * Returns the leaf-bearing `children` container for a text block.
 * Handles both flat blocks (`blockquote > text`) and wrapped blocks
 * (`blockquote > p > text`) produced by Plate's `> ` markdown input rule.
 */
function getEditableContainer(block: PlateBlock): {
  children: PlateBlock["children"];
} {
  if (
    block.type === "blockquote" &&
    block.children.length === 1 &&
    !isTextLeaf(block.children[0]) &&
    block.children[0].type === "p"
  ) {
    return block.children[0] as unknown as { children: PlateBlock["children"] };
  }
  return block;
}

function findBlock(doc: PlateValue, blockId: string): PlateBlock | undefined {
  return doc.find((block) => block.id === blockId);
}

function applyOperation(
  doc: PlateValue,
  op: DocumentOperation,
): OperationOutcome {
  switch (op.type) {
    case "replace_text": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" is not an editable text block.`,
        };
      }

      const currentText = getNodeText(block);
      if (currentText !== op.expectedText) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" no longer matches the expected text. Expected "${op.expectedText}" but found "${currentText}".`,
        };
      }

      const container = getEditableContainer(block);
      container.children = replaceTextPreservingMarks(
        container.children,
        currentText,
        op.newText,
      );
      return { ok: true, touchedIds: [block.id] };
    }

    case "set_block_type": {
      const block = findBlock(doc, op.blockId);
      if (!block || !EDITABLE_TEXT_BLOCK_TYPES.has(block.type)) {
        return {
          ok: false,
          conflict: `Block "${op.blockId}" cannot change block type.`,
        };
      }

      if (op.blockType !== "blockquote") {
        const container = getEditableContainer(block);
        if (container !== block) {
          block.children = container.children;
        }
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

      const blockText = getNodeText(block);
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

      const container = getEditableContainer(block);
      container.children = applyMarksToChildren(
        container.children,
        op.from,
        op.to,
        { [op.mark]: true },
      );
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

/** Exposes a revision token and all top-level blocks with stable IDs. */
export async function readDocumentForAssistant(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<ReadDocumentForAssistantResult> {
  const doc = await readDocumentValue(filename, options);

  return {
    revision: getRevision(doc),
    blocks: doc.map(toAssistantBlock),
  };
}

/**
 * Applies semantic operations atomically against a specific base revision
 * inside a row-locked Postgres transaction so concurrent tool calls never
 * clobber each other. Any conflict aborts the whole batch before writing.
 */
export async function editDocument(
  filename: string,
  input: EditDocumentInput,
  options: DocumentStorageOptions = {},
): Promise<EditDocumentResult> {
  return withLockedDocument<EditDocumentResult>(
    filename,
    { ...options, revisionReason: "assistant" },
    async ({ doc }) => {
    const currentRevision = getRevision(doc);

    if (currentRevision !== input.baseRevision) {
      return {
        result: {
          ok: false,
          revision: currentRevision,
          conflict: "Document changed before the edit could be applied.",
        },
      };
    }

    const nextDoc = structuredClone(doc);
    const touchedIds = new Set<string>();

    for (const op of input.operations) {
      const outcome = applyOperation(nextDoc, op);
      if (!outcome.ok) {
        return {
          result: {
            ok: false,
            revision: currentRevision,
            conflict: outcome.conflict,
          },
        };
      }
      for (const id of outcome.touchedIds) {
        touchedIds.add(id);
      }
    }

    return {
      nextDoc,
      result: {
        ok: true,
        revision: getRevision(nextDoc),
        updatedBlocks: [...touchedIds].flatMap((id) => {
          const block = findBlock(nextDoc, id);
          return block ? [toAssistantBlock(block)] : [];
        }),
      },
    };
  });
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
    const walk = (nodes: unknown[]) => {
      for (const node of nodes) {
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
              }
              entry.textParts.push(node.text);
            }
          }
        } else if ("children" in node && Array.isArray(node.children)) {
          walk(node.children);
        }
      }
    };
    walk(block.children);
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
    temporary = false,
  }: DocumentStorageOptions & { includeResolved?: boolean } = {},
): Promise<ReadCommentsForAssistantResult> {
  const [doc, comments] = await Promise.all([
    readDocumentValue(docId, { temporary }),
    listComments(docId, { temporary, includeResolved }),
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
  options: DocumentStorageOptions = {},
): Promise<AddCommentResult> {
  const commentText = input.comment.trim();
  if (!commentText) {
    return { ok: false, error: "Comment text cannot be empty." };
  }

  return withLockedDocument<AddCommentResult>(
    docId,
    options,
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

    const blockText = getNodeText(block);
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
    const container = getEditableContainer(block);
    container.children = applyMarksToChildren(
      container.children,
      match.from,
      match.to,
      {
        comment: true,
        [`comment_${commentId}`]: true,
      },
    );

    const created = await createComment({
      id: commentId,
      docId,
      quotedText: input.quotedText,
      initialMessage: commentText,
      role: "assistant",
      temporary: options.temporary ?? false,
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
  options: DocumentStorageOptions = {},
): Promise<ReplyToCommentResult> {
  const trimmed = message.trim();
  if (!trimmed) {
    return { ok: false, error: "Reply text cannot be empty." };
  }

  const existing = await readComment(commentId, options);
  if (!existing || existing.documentId !== docId) {
    return {
      ok: false,
      error: `Comment "${commentId}" was not found on this document.`,
    };
  }

  const updated = await appendCommentMessage(
    commentId,
    { role: "assistant", content: trimmed },
    options,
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
  options: DocumentStorageOptions = {},
): Promise<ResolveCommentResult> {
  return withLockedDocument<ResolveCommentResult>(
    docId,
    options,
    async ({ doc, tx }) => {
    const updated = await updateCommentStatus(commentId, "resolved", {
      ...options,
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
  options: DocumentStorageOptions = {},
): Promise<DeleteCommentResult> {
  return withLockedDocument<DeleteCommentResult>(
    docId,
    options,
    async ({ doc, tx }) => {
    const deleted = await deleteComment(commentId, {
      ...options,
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
