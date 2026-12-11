import { createHash, randomUUID } from "crypto";
import type { TElement, TText, Value } from "platejs";
import { isValidAssetId } from "@/lib/assets/types";
import { isTextLeaf } from "./plate-text";

export { getNodeText, isTextLeaf } from "./plate-text";

export type PlateLeaf = TText & {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  code?: boolean;
  highlight?: boolean;
};

export type PlateBlock = TElement & {
  id: string;
  type: string;
  listStyleType?: string;
  indent?: number;
  checked?: boolean;
  lang?: string;
  assetId?: string;
  alt?: string;
  caption?: string;
  width?: number;
  height?: number;
  children: Array<PlateLeaf | TElement>;
};

export type PlateImageBlock = PlateBlock & {
  type: "img";
  assetId: string;
};

/** Type guard for valid Plate image blocks backed by a persisted asset ID. */
export function isImageBlock(block: unknown): block is PlateImageBlock {
  if (typeof block !== "object" || block === null) return false;
  const candidate = block as { type?: unknown; assetId?: unknown };
  return candidate.type === "img" && isValidAssetId(candidate.assetId);
}

export type PlateValue = PlateBlock[];

export type PlateNode = PlateLeaf | TElement;

/** Generates a compact, stable block identifier for Plate elements. */
export function generateBlockId(): string {
  return randomUUID().slice(0, 10);
}

/**
 * Generates a deterministic fallback block ID for read-time normalization so
 * repeated reads of an older stored row without IDs always produce identical
 * JSON instead of triggering spurious client `setValue` reloads every poll.
 */
function deterministicBlockId(seed: string): string {
  return createHash("sha256").update(seed).digest("hex").slice(0, 10);
}

/** Creates a minimal valid Plate document containing one empty paragraph. */
export function createEmptyDocument(blockId = generateBlockId()): PlateValue {
  return [
    {
      id: blockId,
      type: "p",
      children: [{ text: "" }],
    },
  ];
}

function isValidPlateChild(node: unknown, depth = 0): boolean {
  if (depth > 20 || typeof node !== "object" || node === null) return false;
  if (isTextLeaf(node)) return true;
  const candidate = node as { type?: unknown; children?: unknown };
  return (
    typeof candidate.type === "string" &&
    candidate.type.trim().length > 0 &&
    Array.isArray(candidate.children) &&
    candidate.children.length > 0 &&
    candidate.children.every((child) => isValidPlateChild(child, depth + 1))
  );
}

function isValidImageBlockInput(block: Record<string, unknown>): boolean {
  if (!isValidAssetId(block.assetId)) return false;
  // Never allow client-submitted `url` (e.g. `blob:` or `data:`) on image blocks.
  if (block.url !== undefined) return false;
  if (
    block.alt !== undefined &&
    (typeof block.alt !== "string" || block.alt.length > 1000)
  ) {
    return false;
  }
  if (
    block.caption !== undefined &&
    (typeof block.caption !== "string" || block.caption.length > 2000)
  ) {
    return false;
  }
  if (
    block.width !== undefined &&
    (typeof block.width !== "number" ||
      !Number.isInteger(block.width) ||
      block.width <= 0 ||
      block.width > 50_000)
  ) {
    return false;
  }
  if (
    block.height !== undefined &&
    (typeof block.height !== "number" ||
      !Number.isInteger(block.height) ||
      block.height <= 0 ||
      block.height > 50_000)
  ) {
    return false;
  }
  return true;
}

/**
 * Strict structural validator for client-submitted Plate documents on write.
 * Allows valid blank documents (`[{ type: "p", children: [{ text: "" }] }]`),
 * while rejecting empty arrays, plain objects, malformed trees, and invalid
 * image blocks so a broken client payload can never silently overwrite a
 * document with blank or broken content.
 */
export function isValidPlateDocumentInput(raw: unknown): raw is Value {
  if (!Array.isArray(raw) || raw.length === 0) return false;
  return raw.every((block) => {
    if (typeof block !== "object" || block === null) return false;
    const candidate = block as Record<string, unknown>;
    if (
      typeof candidate.type !== "string" ||
      candidate.type.trim().length === 0 ||
      !Array.isArray(candidate.children) ||
      candidate.children.length === 0 ||
      !candidate.children.every((child) => isValidPlateChild(child, 1))
    ) {
      return false;
    }
    if (candidate.type === "img") {
      return isValidImageBlockInput(candidate);
    }
    return true;
  });
}

const DRAFT_COMMENT_KEY = "comment_draft";

function hasRealCommentKey(leaf: Record<string, unknown>): boolean {
  return Object.entries(leaf).some(
    ([key, value]) =>
      key.startsWith("comment_") && key !== DRAFT_COMMENT_KEY && value === true,
  );
}

function haveIdenticalLeafMarks(
  a: Record<string, unknown>,
  b: Record<string, unknown>,
): boolean {
  const keysA = Object.keys(a).filter((k) => k !== "text" && a[k] !== undefined);
  const keysB = Object.keys(b).filter((k) => k !== "text" && b[k] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((k) => Object.is(a[k], b[k]));
}

function stripDraftCommentMarksInChildren(
  children: Array<PlateLeaf | TElement>,
): { children: Array<PlateLeaf | TElement>; changed: boolean } {
  let changed = false;
  let strippedHere = false;
  const cleaned: Array<PlateLeaf | TElement> = [];

  for (const child of children) {
    if (isTextLeaf(child)) {
      const record = child as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, DRAFT_COMMENT_KEY)) {
        changed = true;
        strippedHere = true;
        const nextLeaf: Record<string, unknown> = { ...record };
        delete nextLeaf[DRAFT_COMMENT_KEY];
        if (!hasRealCommentKey(nextLeaf)) {
          delete nextLeaf.comment;
        }
        cleaned.push(nextLeaf as PlateLeaf);
      } else {
        cleaned.push(child);
      }
    } else if (
      child &&
      typeof child === "object" &&
      "children" in child &&
      Array.isArray(child.children)
    ) {
      const inner = stripDraftCommentMarksInChildren(
        child.children as Array<PlateLeaf | TElement>,
      );
      if (inner.changed) {
        changed = true;
        cleaned.push({ ...child, children: inner.children } as TElement);
      } else {
        cleaned.push(child);
      }
    } else {
      cleaned.push(child);
    }
  }

  if (!changed) return { children, changed: false };
  if (!strippedHere) return { children: cleaned, changed: true };

  // Coalesce adjacent text siblings split by a removed draft mark only when
  // every remaining non-text property matches identically.
  const merged: Array<PlateLeaf | TElement> = [];
  for (const node of cleaned) {
    const prev = merged.at(-1);
    if (
      prev &&
      isTextLeaf(prev) &&
      isTextLeaf(node) &&
      haveIdenticalLeafMarks(
        prev as Record<string, unknown>,
        node as Record<string, unknown>,
      )
    ) {
      merged[merged.length - 1] = {
        ...prev,
        text: `${prev.text}${node.text}`,
      };
    } else {
      merged.push(node);
    }
  }

  return { children: merged, changed: true };
}

/**
 * Ensures every top-level block has a non-empty `id` and valid `children`.
 * Preserves existing IDs so references remain stable across saves, and derives
 * deterministic fallback IDs when missing so read-only normalization is
 * idempotent across polls. Also strips any transient `comment_draft` marks so
 * legacy affected rows heal on read and drafts can never be persisted.
 */
export function ensureBlockIds(value: Value): PlateValue {
  if (!Array.isArray(value) || value.length === 0) {
    return createEmptyDocument(deterministicBlockId("empty"));
  }

  return value.map((block, index) => {
    const existingId =
      typeof block.id === "string" && block.id.trim().length > 0
        ? block.id
        : deterministicBlockId(`block:${index}:${JSON.stringify(block)}`);

    const rawChildren =
      Array.isArray(block.children) && block.children.length > 0
        ? (block.children as Array<PlateLeaf | TElement>)
        : [{ text: "" }];

    const { children } = stripDraftCommentMarksInChildren(rawChildren);

    return {
      ...block,
      id: existingId,
      type: typeof block.type === "string" ? block.type : "p",
      children,
    } as PlateBlock;
  });
}

type LegacyTipTapNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Array<{ type?: string }>;
  content?: LegacyTipTapNode[];
};

function convertTipTapInline(nodes: LegacyTipTapNode[] | undefined): PlateLeaf[] {
  if (!nodes?.length) return [{ text: "" }];

  const leaves: PlateLeaf[] = [];
  for (const node of nodes) {
    if (node.type === "text") {
      const leaf: PlateLeaf = { text: node.text ?? "" };
      for (const mark of node.marks ?? []) {
        if (mark.type === "bold") leaf.bold = true;
        else if (mark.type === "italic") leaf.italic = true;
        else if (mark.type === "underline") leaf.underline = true;
        else if (mark.type === "strike") leaf.strikethrough = true;
        else if (mark.type === "code") leaf.code = true;
        else if (mark.type === "highlight") leaf.highlight = true;
      }
      leaves.push(leaf);
    } else if (node.content?.length) {
      leaves.push(...convertTipTapInline(node.content));
    }
  }

  return leaves.length > 0 ? leaves : [{ text: "" }];
}

function convertTipTapBlock(node: LegacyTipTapNode, index: number): PlateBlock[] {
  const seed = `tiptap:${index}:${JSON.stringify(node)}`;
  switch (node.type) {
    case "heading": {
      const level = Number(node.attrs?.level ?? 1);
      const headingType = level === 2 ? "h2" : level === 3 ? "h3" : "h1";
      return [
        {
          id: deterministicBlockId(seed),
          type: headingType,
          children: convertTipTapInline(node.content),
        },
      ];
    }
    case "blockquote":
      return [
        {
          id: deterministicBlockId(seed),
          type: "blockquote",
          children: convertTipTapInline(node.content),
        },
      ];
    case "codeBlock": {
      const rawText = convertTipTapInline(node.content)
        .map((leaf) => leaf.text)
        .join("");
      const lines = rawText.split("\n");
      return [
        {
          id: deterministicBlockId(seed),
          type: "code_block",
          children: lines.map((line) => ({
            type: "code_line",
            children: [{ text: line }],
          })),
        },
      ];
    }
    case "horizontalRule":
      return [{ id: deterministicBlockId(seed), type: "hr", children: [{ text: "" }] }];
    case "bulletList":
    case "orderedList": {
      const listStyleType = node.type === "orderedList" ? "decimal" : "disc";
      return (node.content ?? []).map((item, itemIdx) => ({
        id: deterministicBlockId(`${seed}:item:${itemIdx}`),
        type: "p",
        indent: 1,
        listStyleType,
        children: convertTipTapInline(item.content),
      }));
    }
    default:
      return [
        {
          id: deterministicBlockId(seed),
          type: "p",
          children: convertTipTapInline(node.content),
        },
      ];
  }
}

/**
 * Normalizes any stored JSON value into a valid Plate document with block IDs.
 * Automatically upgrades legacy TipTap `{ type: "doc", content: [...] }` trees
 * so existing rows in Postgres continue to open seamlessly.
 */
export function normalizeDocument(raw: unknown): PlateValue {
  if (Array.isArray(raw)) {
    return ensureBlockIds(raw as Value);
  }

  if (
    raw &&
    typeof raw === "object" &&
    (raw as LegacyTipTapNode).type === "doc" &&
    Array.isArray((raw as LegacyTipTapNode).content)
  ) {
    const blocks = ((raw as LegacyTipTapNode).content ?? []).flatMap(
      (node, index) => convertTipTapBlock(node, index),
    );
    return blocks.length > 0
      ? blocks
      : createEmptyDocument(deterministicBlockId("empty"));
  }

  return createEmptyDocument(deterministicBlockId("empty"));
}
