import { randomUUID } from "crypto";
import type { TElement, TText, Value } from "platejs";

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
  children: Array<PlateLeaf | TElement>;
};

export type PlateValue = PlateBlock[];

export type PlateNode = PlateLeaf | TElement;

/** Generates a compact, stable block identifier for Plate elements. */
export function generateBlockId(): string {
  return randomUUID().slice(0, 10);
}

/** Creates a minimal valid Plate document containing one empty paragraph. */
export function createEmptyDocument(): PlateValue {
  return [
    {
      id: generateBlockId(),
      type: "p",
      children: [{ text: "" }],
    },
  ];
}

/** Type guard for Slate/Plate text leaves. */
export function isTextLeaf(node: unknown): node is PlateLeaf {
  return (
    typeof node === "object" &&
    node !== null &&
    "text" in node &&
    typeof (node as { text?: unknown }).text === "string"
  );
}

/** Recursively extracts plain text from any Plate node or block array. */
export function getNodeText(node: unknown): string {
  if (!node) return "";
  if (Array.isArray(node)) {
    return node.map(getNodeText).join("");
  }
  if (isTextLeaf(node)) {
    return node.text;
  }
  if (typeof node === "object" && "children" in node) {
    const children = (node as { children?: unknown[] }).children;
    if (Array.isArray(children)) {
      return children.map(getNodeText).join("");
    }
  }
  return "";
}

/**
 * Ensures every top-level block has a non-empty `id` and valid `children`.
 * Preserves existing IDs so references remain stable across saves.
 */
export function ensureBlockIds(value: Value): PlateValue {
  if (!Array.isArray(value) || value.length === 0) {
    return createEmptyDocument();
  }

  return value.map((block) => {
    const existingId =
      typeof block.id === "string" && block.id.trim().length > 0
        ? block.id
        : generateBlockId();

    const children =
      Array.isArray(block.children) && block.children.length > 0
        ? block.children
        : [{ text: "" }];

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

function convertTipTapBlock(node: LegacyTipTapNode): PlateBlock[] {
  switch (node.type) {
    case "heading": {
      const level = Number(node.attrs?.level ?? 1);
      const headingType = level === 2 ? "h2" : level === 3 ? "h3" : "h1";
      return [
        {
          id: generateBlockId(),
          type: headingType,
          children: convertTipTapInline(node.content),
        },
      ];
    }
    case "blockquote":
      return [
        {
          id: generateBlockId(),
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
          id: generateBlockId(),
          type: "code_block",
          children: lines.map((line) => ({
            type: "code_line",
            children: [{ text: line }],
          })),
        },
      ];
    }
    case "horizontalRule":
      return [{ id: generateBlockId(), type: "hr", children: [{ text: "" }] }];
    case "bulletList":
    case "orderedList": {
      const listStyleType = node.type === "orderedList" ? "decimal" : "disc";
      return (node.content ?? []).map((item) => ({
        id: generateBlockId(),
        type: "p",
        indent: 1,
        listStyleType,
        children: convertTipTapInline(item.content),
      }));
    }
    default:
      return [
        {
          id: generateBlockId(),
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
      convertTipTapBlock,
    );
    return blocks.length > 0 ? blocks : createEmptyDocument();
  }

  return createEmptyDocument();
}
