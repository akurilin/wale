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
