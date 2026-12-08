import { PASSAGE_HREF_PREFIX } from "@/lib/document/passage-match";

/**
 * Remark plugin that turns quoted spans in assistant replies into candidate
 * passage links, as a fallback for replies where the model didn't emit an
 * explicit `[quote](#passage:<blockId>)` citation (or older chat history).
 *
 *   text: He wrote “Nobody gets hired for keeping things boring”.
 *   ──►   text: He wrote “
 *         link(#passage): Nobody gets hired for keeping things boring
 *         text: ”.
 *
 * Quote marks stay outside the link. Whether a candidate actually renders as
 * a link is decided at render time against the live document, so quoted
 * suggestions that aren't in the doc stay plain text.
 */

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
};

// Curly pairs, or straight double quotes; no newlines inside a quote.
const QUOTE_RE = /“([^“”\n]+)”|"([^"\n]+)"/g;

// Nodes whose text must never be rewritten into passage links.
const SKIP_PARENTS = new Set(["link", "linkReference", "definition"]);

function splitTextNode(value: string): MdNode[] | null {
  const out: MdNode[] = [];
  let last = 0;
  let matched = false;
  for (const match of value.matchAll(QUOTE_RE)) {
    const inner = match[1] ?? match[2] ?? "";
    if (!inner.trim()) continue;
    const open = match.index;
    const innerStart = open + 1;
    const innerEnd = innerStart + inner.length;
    matched = true;
    if (innerStart > last) {
      out.push({ type: "text", value: value.slice(last, innerStart) });
    }
    out.push({
      type: "link",
      url: PASSAGE_HREF_PREFIX,
      children: [{ type: "text", value: inner }],
    });
    last = innerEnd;
  }
  if (!matched) return null;
  if (last < value.length) {
    out.push({ type: "text", value: value.slice(last) });
  }
  return out;
}

function walk(node: MdNode): void {
  if (!node.children || SKIP_PARENTS.has(node.type)) return;
  const next: MdNode[] = [];
  let changed = false;
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const replaced = splitTextNode(child.value);
      if (replaced) {
        next.push(...replaced);
        changed = true;
        continue;
      }
    } else {
      walk(child);
    }
    next.push(child);
  }
  if (changed) node.children = next;
}

export function remarkQuotedPassages() {
  return (tree: MdNode) => {
    walk(tree);
  };
}
