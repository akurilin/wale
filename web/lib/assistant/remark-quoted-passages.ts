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

const CURLY_QUOTE_RE = /“([^“”\n]+)”/g;
const STRAIGHT_QUOTE = '"';

// Nodes whose text must never be rewritten into passage links.
const SKIP_PARENTS = new Set(["link", "linkReference", "definition"]);

type Span = { start: number; end: number }; // inner text, quotes excluded

/**
 * Finds quoted spans inside one text node. Straight quotes are ambiguous
 * (same char opens and closes), so their open/closed state is carried across
 * sibling nodes: in `"[cited](#passage:x)" and then "plain"` the `"` right
 * after the link closes the earlier quote instead of pairing with the next
 * opener (which would wrongly quote ` and then `).
 */
function findQuotedSpans(
  value: string,
  carryOpen: boolean,
): { spans: Span[]; carryOpen: boolean } {
  const spans: Span[] = [];
  for (const match of value.matchAll(CURLY_QUOTE_RE)) {
    spans.push({ start: match.index + 1, end: match.index + match[0].length - 1 });
  }

  let openAt = -1;
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== STRAIGHT_QUOTE) continue;
    if (carryOpen) {
      // Closes a quote that opened in an earlier sibling; never linked.
      carryOpen = false;
    } else if (openAt === -1) {
      openAt = i;
    } else {
      // Real quotes hug their text; `5" screen and a 7"` (inch marks) doesn't.
      const inner = value.slice(openAt + 1, i);
      if (!inner.includes("\n") && inner.trim() === inner) {
        spans.push({ start: openAt + 1, end: i });
      }
      openAt = -1;
    }
  }

  // Keep non-empty, non-overlapping spans in document order.
  spans.sort((a, b) => a.start - b.start);
  const kept: Span[] = [];
  for (const span of spans) {
    if (!value.slice(span.start, span.end).trim()) continue;
    const prev = kept.at(-1);
    if (prev && span.start < prev.end + 1) continue;
    kept.push(span);
  }
  return { spans: kept, carryOpen: openAt !== -1 };
}

function splitTextNode(value: string, spans: Span[]): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const { start, end } of spans) {
    if (start > last) out.push({ type: "text", value: value.slice(last, start) });
    out.push({
      type: "link",
      url: PASSAGE_HREF_PREFIX,
      children: [{ type: "text", value: value.slice(start, end) }],
    });
    last = end;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/** Counts straight quotes inside an inline node (e.g. bold) for carry state. */
function countStraightQuotes(node: MdNode): number {
  if (typeof node.value === "string") {
    return node.value.split(STRAIGHT_QUOTE).length - 1;
  }
  return (node.children ?? []).reduce((n, c) => n + countStraightQuotes(c), 0);
}

function walk(node: MdNode): void {
  if (!node.children || SKIP_PARENTS.has(node.type)) return;
  const next: MdNode[] = [];
  let changed = false;
  // Straight-quote state flows across this parent's inline children.
  let carryOpen = false;
  for (const child of node.children) {
    if (child.type === "text" && typeof child.value === "string") {
      const result = findQuotedSpans(child.value, carryOpen);
      carryOpen = result.carryOpen;
      if (result.spans.length > 0) {
        next.push(...splitTextNode(child.value, result.spans));
        changed = true;
        continue;
      }
    } else {
      // Quotes inside inline children (bold, links…) flip the state.
      if (countStraightQuotes(child) % 2 === 1) carryOpen = !carryOpen;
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
