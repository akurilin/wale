import type { PlateBlock } from "./plate-doc";
import type { TText } from "platejs";

export function isTextLeaf(node: unknown): node is TText {
  return typeof node === "object" && node !== null &&
    "text" in node && typeof node.text === "string";
}

/** Extracts plain text from a Plate node or block array. */
export function getNodeText(node: unknown): string {
  if (Array.isArray(node)) return node.map(getNodeText).join("");
  if (isTextLeaf(node)) return node.text;
  if (node && typeof node === "object" && "children" in node) {
    return Array.isArray(node.children) ? getNodeText(node.children) : "";
  }
  return "";
}

export const BLOCKQUOTE_PARAGRAPH_SEP = "\n\n";

export type BlockquoteParagraph = {
  type: string;
  children: PlateBlock["children"];
  [key: string]: unknown;
};

function isNestedBlockChild(node: unknown): node is BlockquoteParagraph {
  return (
    typeof node === "object" &&
    node !== null &&
    !isTextLeaf(node) &&
    "type" in node &&
    (node as { type?: unknown }).type !== "a" &&
    "children" in node &&
    Array.isArray((node as { children?: unknown }).children)
  );
}

export function isParagraphWrappedBlockquote(block: PlateBlock): boolean {
  return block.type === "blockquote" && block.children.some(isNestedBlockChild);
}

/**
 * Extracts normalized `<p>` containers from a paragraph-wrapped blockquote
 * (`blockquote > [p, ...]`). Any stray direct inline leaves alongside `<p>`
 * elements (e.g. from older edits) are grouped into `<p>` wrappers so reads
 * and writes always maintain valid Slate block structure.
 */
export function getBlockquoteParagraphs(block: PlateBlock): BlockquoteParagraph[] {
  const paragraphs: BlockquoteParagraph[] = [];
  let pendingInlines: PlateBlock["children"] = [];

  const flushPending = () => {
    if (pendingInlines.length === 0) return;
    if (pendingInlines.some((node) => getNodeText(node).length > 0)) {
      paragraphs.push({ type: "p", children: pendingInlines });
    }
    pendingInlines = [];
  };

  for (const child of block.children) {
    if (isNestedBlockChild(child)) {
      flushPending();
      paragraphs.push(child);
    } else {
      pendingInlines.push(child);
    }
  }
  flushPending();

  return paragraphs.length > 0
    ? paragraphs
    : [{ type: "p", children: [{ text: "" }] }];
}

export function getEditableBlockText(block: PlateBlock): string {
  if (isParagraphWrappedBlockquote(block)) {
    return getBlockquoteParagraphs(block)
      .map((para) => getNodeText(para))
      .join(BLOCKQUOTE_PARAGRAPH_SEP);
  }
  return getNodeText(block);
}
