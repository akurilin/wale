import type { TElement, TText } from "platejs";

type TextLeaf = TText & Record<string, unknown>;

function isTextLeaf(node: unknown): node is TextLeaf {
  return (
    typeof node === "object" &&
    node !== null &&
    "text" in node &&
    typeof (node as { text?: unknown }).text === "string"
  );
}

function cloneMarks(leaf: TextLeaf): Record<string, unknown> {
  const marks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(leaf)) {
    if (key !== "text" && value !== undefined) {
      marks[key] = value;
    }
  }
  return marks;
}

function sameMarks(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  return aKeys.length === bKeys.length && aKeys.every((k) => a[k] === b[k]);
}

function normalizeLeaves(leaves: TextLeaf[]): TextLeaf[] {
  const merged: TextLeaf[] = [];
  for (const leaf of leaves) {
    if (leaf.text.length === 0) continue;
    const prev = merged.at(-1);
    if (prev && sameMarks(cloneMarks(prev), cloneMarks(leaf))) {
      prev.text += leaf.text;
    } else {
      merged.push({ ...leaf });
    }
  }
  return merged.length > 0 ? merged : [{ text: "" }];
}

function sliceLeaves(leaves: TextLeaf[], from: number, to: number): TextLeaf[] {
  const result: TextLeaf[] = [];
  let pos = 0;

  for (const leaf of leaves) {
    const start = pos;
    const end = pos + leaf.text.length;
    pos = end;

    if (end <= from || start >= to) continue;

    const sliceStart = Math.max(from, start) - start;
    const sliceEnd = Math.min(to, end) - start;
    if (sliceEnd > sliceStart) {
      result.push({
        ...cloneMarks(leaf),
        text: leaf.text.slice(sliceStart, sliceEnd),
      } as TextLeaf);
    }
  }

  return normalizeLeaves(result);
}

/**
 * Splits a text-bearing element (e.g. a paragraph pasted with `<br><br>` or
 * `\n\n` blank lines) into separate sibling blocks while preserving single
 * line breaks inside each stanza/paragraph and all inline formatting marks.
 */
export function splitElementOnBlankLines<T extends TElement>(
  element: T,
  makeId?: () => string,
): T[] {
  if (
    !Array.isArray(element.children) ||
    element.children.length === 0 ||
    !element.children.every(isTextLeaf)
  ) {
    return [element];
  }

  // Normalize Windows line endings first so offsets match cleanly
  const leaves: TextLeaf[] = element.children.map((leaf) => ({
    ...leaf,
    text: leaf.text.replace(/\r\n/g, "\n"),
  }));
  const fullText = leaves.map((l) => l.text).join("");

  const blankLineRe = /\n[ \t]*\n+/g;
  const spans: Array<[number, number]> = [];
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = blankLineRe.exec(fullText)) !== null) {
    spans.push([cursor, match.index]);
    cursor = match.index + match[0].length;
  }

  // No blank lines found — keep the original element untouched
  if (spans.length === 0) {
    return [element];
  }

  spans.push([cursor, fullText.length]);

  const nonEmptySpans = spans.filter(([start, end]) => {
    const segment = fullText.slice(start, end);
    return segment.trim().length > 0;
  });

  if (nonEmptySpans.length === 0) {
    return [element];
  }

  return nonEmptySpans.map(([start, end], index) => {
    const base = { ...element };
    if (index > 0 && makeId) {
      (base as Record<string, unknown>).id = makeId();
    } else if (index > 0) {
      delete (base as Record<string, unknown>).id;
    }

    return {
      ...base,
      children: sliceLeaves(leaves, start, end),
    };
  });
}

/**
 * Splits a text-bearing element into two blocks at a specific character offset,
 * preserving inline marks on both halves.
 */
export function splitElementAtOffset<T extends TElement>(
  element: T,
  offset: number,
  makeId?: () => string,
): [T, T] | null {
  if (
    !Array.isArray(element.children) ||
    element.children.length === 0 ||
    !element.children.every(isTextLeaf)
  ) {
    return null;
  }

  const leaves = element.children;
  const fullText = leaves.map((l) => l.text).join("");
  if (!Number.isInteger(offset) || offset <= 0 || offset >= fullText.length) {
    return null;
  }

  const first: T = {
    ...element,
    children: sliceLeaves(leaves, 0, offset),
  };

  const secondBase = { ...element };
  if (makeId) {
    (secondBase as Record<string, unknown>).id = makeId();
  } else {
    delete (secondBase as Record<string, unknown>).id;
  }

  const second: T = {
    ...secondBase,
    children: sliceLeaves(leaves, offset, fullText.length),
  };

  return [first, second];
}
