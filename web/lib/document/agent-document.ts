import { createHash } from "crypto";
import { canonicalJsonString } from "./canonical-json";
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
  writeDocument,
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

/** Applies a single boolean mark to `[from, to)` within a block's leaves. */
function applyMarkToChildren(
  children: PlateBlock["children"],
  from: number,
  to: number,
  mark: InlineMarkType,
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
        [mark]: true,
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
      container.children = applyMarkToChildren(
        container.children,
        op.from,
        op.to,
        op.mark,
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
 * Applies semantic operations atomically against a specific base revision.
 * Any conflict aborts the whole batch before Postgres is written.
 */
export async function editDocument(
  filename: string,
  input: EditDocumentInput,
  options: DocumentStorageOptions = {},
): Promise<EditDocumentResult> {
  const doc = await readDocumentValue(filename, options);
  const currentRevision = getRevision(doc);

  if (currentRevision !== input.baseRevision) {
    return {
      ok: false,
      revision: currentRevision,
      conflict: "Document changed before the edit could be applied.",
    };
  }

  const nextDoc = structuredClone(doc);
  const touchedIds = new Set<string>();

  for (const op of input.operations) {
    const outcome = applyOperation(nextDoc, op);
    if (!outcome.ok) {
      return {
        ok: false,
        revision: currentRevision,
        conflict: outcome.conflict,
      };
    }
    for (const id of outcome.touchedIds) {
      touchedIds.add(id);
    }
  }

  await writeDocument(filename, nextDoc, options);

  return {
    ok: true,
    revision: getRevision(nextDoc),
    updatedBlocks: [...touchedIds].flatMap((id) => {
      const block = findBlock(nextDoc, id);
      return block ? [toAssistantBlock(block)] : [];
    }),
  };
}
