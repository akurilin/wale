import type { TElement, TRange, Value } from "platejs";

export type TextRangeHighlight = {
  blockId: string;
  blockIndex: number;
  start: number;
  end: number;
};

export type RemovedSpanKind = "block" | "inline-delete" | "inline-replace";

export type RemovedBlockSpan = {
  blockId: string;
  blockIndex: number;
  start: number;
  end: number;
  text: string;
  kind: RemovedSpanKind;
};

export type DocumentEditDiff = {
  addedRanges: TextRangeHighlight[];
  removedSpans: RemovedBlockSpan[];
};

type Token = {
  text: string;
  start: number;
  end: number;
};

type TextLeafEntry = {
  path: number[];
  text: string;
};

const CONTENT_MARK_KEYS = [
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "code",
  "highlight",
] as const;

const MAX_LCS_CELLS = 40_000;
const TOKEN_RE = /\s+|[^\s\w]+|\w+/g;

function isRecord(node: unknown): node is Record<string, unknown> {
  return typeof node === "object" && node !== null;
}

function isTextNode(node: unknown): node is { text: string } & Record<string, unknown> {
  return isRecord(node) && typeof node.text === "string";
}

function getBlockId(block: unknown): string | null {
  if (!isRecord(block)) return null;
  return typeof block.id === "string" && block.id.length > 0 ? block.id : null;
}

export function getBlockPlainText(node: unknown): string {
  if (!node) return "";
  if (Array.isArray(node)) {
    return node.map(getBlockPlainText).join("");
  }
  if (isTextNode(node)) {
    return node.text;
  }
  if (isRecord(node) && Array.isArray(node.children)) {
    return node.children.map(getBlockPlainText).join("");
  }
  return "";
}

function collectTextLeaves(
  node: unknown,
  path: number[],
  out: TextLeafEntry[],
): void {
  if (!node) return;
  if (isTextNode(node)) {
    out.push({ path, text: node.text });
    return;
  }
  if (isRecord(node) && Array.isArray(node.children)) {
    for (let i = 0; i < node.children.length; i++) {
      collectTextLeaves(node.children[i], [...path, i], out);
    }
  }
}

/**
 * Maps a character range `[start, end)` within a top-level block's flattened
 * plain text into a valid Slate `TRange` spanning its descendant text leaves.
 */
export function resolveBlockCharRangeToSlateRange(
  block: TElement,
  blockIndex: number,
  start: number,
  end: number,
): TRange | null {
  if (start < 0 || end <= start) return null;

  const leaves: TextLeafEntry[] = [];
  collectTextLeaves(block, [blockIndex], leaves);
  if (leaves.length === 0) return null;

  let cursor = 0;
  let anchor: { path: number[]; offset: number } | null = null;
  let focus: { path: number[]; offset: number } | null = null;

  for (const leaf of leaves) {
    const len = leaf.text.length;
    const leafStart = cursor;
    const leafEnd = cursor + len;
    cursor = leafEnd;

    if (len === 0) continue;

    if (!anchor && start < leafEnd) {
      anchor = {
        path: leaf.path,
        offset: Math.max(0, start - leafStart),
      };
    }

    if (end <= leafEnd) {
      focus = {
        path: leaf.path,
        offset: Math.max(0, end - leafStart),
      };
      break;
    }
  }

  if (!anchor) return null;
  if (!focus) {
    const lastNonEmpty = [...leaves].reverse().find((l) => l.text.length > 0);
    if (!lastNonEmpty) return null;
    focus = { path: lastNonEmpty.path, offset: lastNonEmpty.text.length };
  }

  return { anchor, focus };
}

function tokenize(text: string, baseOffset: number): Token[] {
  const tokens: Token[] = [];
  TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(text)) !== null) {
    tokens.push({
      text: match[0],
      start: baseOffset + match.index,
      end: baseOffset + match.index + match[0].length,
    });
  }
  return tokens;
}

function trimSpanWhitespace(
  text: string,
  start: number,
  end: number,
): { start: number; end: number } | null {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s++;
  while (e > s && /\s/.test(text[e - 1])) e--;
  if (s >= e) return null;
  return { start: s, end: e };
}

type TextDiffResult = {
  added: Array<{ start: number; end: number }>;
  removed: Array<{ start: number; end: number; text: string; kind: "inline-delete" | "inline-replace" }>;
};

/**
 * Computes word/punctuation-level added and removed spans between `oldText` and
 * `newText`. Trims identical prefix/suffix first for O(n) fast paths, then runs
 * token LCS on the changed middle region with a size cap fallback.
 */
export function diffBlockText(oldText: string, newText: string): TextDiffResult {
  if (oldText === newText) {
    return { added: [], removed: [] };
  }

  if (oldText.length === 0) {
    const trimmed = trimSpanWhitespace(newText, 0, newText.length);
    return {
      added: trimmed ? [trimmed] : [],
      removed: [],
    };
  }

  if (newText.length === 0) {
    const trimmed = trimSpanWhitespace(oldText, 0, oldText.length);
    return {
      added: [],
      removed: trimmed
        ? [
            {
              start: trimmed.start,
              end: trimmed.end,
              text: oldText.slice(trimmed.start, trimmed.end),
              kind: "inline-delete",
            },
          ]
        : [],
    };
  }

  // Find longest common prefix and suffix at character level, then back off to
  // word boundaries so partial word edits (e.g. "run" -> "running" or
  // "walked" -> "walking") highlight the whole edited word cleanly.
  const minLen = Math.min(oldText.length, newText.length);
  let prefix = 0;
  while (prefix < minLen && oldText[prefix] === newText[prefix]) {
    prefix++;
  }
  while (prefix > 0 && /\w/.test(oldText[prefix - 1])) {
    prefix--;
  }

  let suffix = 0;
  const maxSuffix = Math.min(oldText.length - prefix, newText.length - prefix);
  while (
    suffix < maxSuffix &&
    oldText[oldText.length - 1 - suffix] === newText[newText.length - 1 - suffix]
  ) {
    suffix++;
  }
  while (
    suffix > 0 &&
    /\w/.test(oldText[oldText.length - suffix])
  ) {
    suffix--;
  }

  const oldMidStart = prefix;
  const oldMidEnd = oldText.length - suffix;
  const newMidStart = prefix;
  const newMidEnd = newText.length - suffix;

  const oldMid = oldText.slice(oldMidStart, oldMidEnd);
  const newMid = newText.slice(newMidStart, newMidEnd);

  const oldTokens = tokenize(oldMid, oldMidStart);
  const newTokens = tokenize(newMid, newMidStart);

  const added: Array<{ start: number; end: number }> = [];
  const removed: Array<{
    start: number;
    end: number;
    text: string;
    kind: "inline-delete" | "inline-replace";
  }> = [];

  const emitHunk = (remStart: number, remEnd: number, addStart: number, addEnd: number) => {
    const trimmedAdd =
      addEnd > addStart ? trimSpanWhitespace(newText, addStart, addEnd) : null;
    const trimmedRem =
      remEnd > remStart ? trimSpanWhitespace(oldText, remStart, remEnd) : null;

    if (trimmedAdd) {
      added.push(trimmedAdd);
    }
    if (trimmedRem) {
      removed.push({
        start: trimmedRem.start,
        end: trimmedRem.end,
        text: oldText.slice(trimmedRem.start, trimmedRem.end),
        kind: trimmedAdd ? "inline-replace" : "inline-delete",
      });
    }
  };

  if (oldTokens.length === 0 || newTokens.length === 0) {
    emitHunk(oldMidStart, oldMidEnd, newMidStart, newMidEnd);
    return { added, removed };
  }

  if (oldTokens.length * newTokens.length > MAX_LCS_CELLS) {
    emitHunk(oldMidStart, oldMidEnd, newMidStart, newMidEnd);
    return { added, removed };
  }

  // Standard LCS DP over the differing middle tokens.
  const m = oldTokens.length;
  const n = newTokens.length;
  const stride = n + 1;
  const dp = new Uint16Array((m + 1) * stride);

  for (let i = m - 1; i >= 0; i--) {
    const oldTok = oldTokens[i].text;
    const row = i * stride;
    const nextRow = (i + 1) * stride;
    for (let j = n - 1; j >= 0; j--) {
      if (oldTok === newTokens[j].text) {
        dp[row + j] = dp[nextRow + j + 1] + 1;
      } else {
        const down = dp[nextRow + j];
        const right = dp[row + j + 1];
        dp[row + j] = down >= right ? down : right;
      }
    }
  }

  // Walk LCS table collecting grouped edit hunks.
  let i = 0;
  let j = 0;
  let hunkRemStart = -1;
  let hunkRemEnd = -1;
  let hunkAddStart = -1;
  let hunkAddEnd = -1;

  const flushHunk = () => {
    if (hunkRemStart !== -1 || hunkAddStart !== -1) {
      emitHunk(
        hunkRemStart === -1 ? 0 : hunkRemStart,
        hunkRemEnd === -1 ? 0 : hunkRemEnd,
        hunkAddStart === -1 ? 0 : hunkAddStart,
        hunkAddEnd === -1 ? 0 : hunkAddEnd,
      );
      hunkRemStart = -1;
      hunkRemEnd = -1;
      hunkAddStart = -1;
      hunkAddEnd = -1;
    }
  };

  while (i < m && j < n) {
    if (oldTokens[i].text === newTokens[j].text) {
      // Keep single spaces bridged inside an active hunk if surrounded by edits
      // so consecutive edited words read as one smooth phrase instead of choppy
      // word-by-word islands.
      const isPureSpace = /^\s+$/.test(oldTokens[i].text);
      const hasOpenHunk = hunkRemStart !== -1 || hunkAddStart !== -1;
      const nextAlsoDiffers =
        i + 1 < m &&
        j + 1 < n &&
        oldTokens[i + 1].text !== newTokens[j + 1].text;

      if (isPureSpace && hasOpenHunk && nextAlsoDiffers) {
        if (hunkRemStart !== -1) hunkRemEnd = oldTokens[i].end;
        if (hunkAddStart !== -1) hunkAddEnd = newTokens[j].end;
      } else {
        flushHunk();
      }
      i++;
      j++;
    } else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)]) {
      if (hunkRemStart === -1) hunkRemStart = oldTokens[i].start;
      hunkRemEnd = oldTokens[i].end;
      i++;
    } else {
      if (hunkAddStart === -1) hunkAddStart = newTokens[j].start;
      hunkAddEnd = newTokens[j].end;
      j++;
    }
  }

  while (i < m) {
    if (hunkRemStart === -1) hunkRemStart = oldTokens[i].start;
    hunkRemEnd = oldTokens[i].end;
    i++;
  }
  while (j < n) {
    if (hunkAddStart === -1) hunkAddStart = newTokens[j].start;
    hunkAddEnd = newTokens[j].end;
    j++;
  }
  flushHunk();

  return { added, removed };
}

/**
 * Extracts a per-character formatting signature for a block, capturing content
 * marks (`bold`, `italic`, `underline`, `strikethrough`, `code`, `highlight`)
 * and hyperlink `url` while intentionally ignoring `comment` / `comment_*`
 * marks so margin comments do not trigger text-edit flashes.
 */
function buildCharFormatSignatures(
  node: unknown,
  inheritedUrl: string,
  out: string[],
): void {
  if (!node) return;
  if (isTextNode(node)) {
    if (node.text.length === 0) return;
    let sig = inheritedUrl ? `a:${inheritedUrl}` : "";
    for (const key of CONTENT_MARK_KEYS) {
      if (node[key]) {
        sig += sig ? `|${key}` : key;
      }
    }
    for (let i = 0; i < node.text.length; i++) {
      out.push(sig);
    }
    return;
  }
  if (isRecord(node) && Array.isArray(node.children)) {
    const nextUrl =
      node.type === "a" && typeof node.url === "string"
        ? node.url
        : inheritedUrl;
    for (const child of node.children) {
      buildCharFormatSignatures(child, nextUrl, out);
    }
  }
}

function getBlockStructureSignature(block: TElement): string {
  const rec = block as Record<string, unknown>;
  return [
    String(rec.type ?? "p"),
    String(rec.listStyleType ?? ""),
    String(rec.indent ?? ""),
    String(rec.checked ?? ""),
  ].join("|");
}

function diffFormattingRanges(
  prevBlock: TElement,
  nextBlock: TElement,
  textLength: number,
): Array<{ start: number; end: number }> {
  if (textLength === 0) return [];

  if (
    getBlockStructureSignature(prevBlock) !==
    getBlockStructureSignature(nextBlock)
  ) {
    return [{ start: 0, end: textLength }];
  }

  const prevSigs: string[] = [];
  const nextSigs: string[] = [];
  buildCharFormatSignatures(prevBlock, "", prevSigs);
  buildCharFormatSignatures(nextBlock, "", nextSigs);

  if (prevSigs.length !== nextSigs.length) {
    return [{ start: 0, end: textLength }];
  }

  const ranges: Array<{ start: number; end: number }> = [];
  let rangeStart = -1;
  for (let i = 0; i < nextSigs.length; i++) {
    if (prevSigs[i] !== nextSigs[i]) {
      if (rangeStart === -1) rangeStart = i;
    } else if (rangeStart !== -1) {
      ranges.push({ start: rangeStart, end: i });
      rangeStart = -1;
    }
  }
  if (rangeStart !== -1) {
    ranges.push({ start: rangeStart, end: nextSigs.length });
  }
  return ranges;
}

/**
 * Diffs two Plate documents (before and after an agent edit) to identify exact
 * newly added/changed/formatted character spans in `nextDoc` and removed spans
 * in `prevDoc`.
 */
export function computeDocumentEditDiff(
  prevDoc: Value,
  nextDoc: Value,
): DocumentEditDiff {
  const addedRanges: TextRangeHighlight[] = [];
  const removedSpans: RemovedBlockSpan[] = [];

  const prevById = new Map<string, { block: TElement; index: number }>();
  for (let i = 0; i < prevDoc.length; i++) {
    const block = prevDoc[i];
    const id = getBlockId(block);
    if (id) prevById.set(id, { block, index: i });
  }

  const nextById = new Map<string, { block: TElement; index: number }>();
  const insertedBlockTexts: string[] = [];
  for (let i = 0; i < nextDoc.length; i++) {
    const block = nextDoc[i];
    const id = getBlockId(block);
    if (id) {
      nextById.set(id, { block, index: i });
      if (!prevById.has(id)) {
        const text = getBlockPlainText(block).trim();
        if (text.length > 0) insertedBlockTexts.push(text);
      }
    }
  }

  // 1. Deleted blocks (present in prevDoc, missing from nextDoc)
  for (let i = 0; i < prevDoc.length; i++) {
    const prevBlock = prevDoc[i];
    const id = getBlockId(prevBlock);
    if (!id || nextById.has(id)) continue;

    const text = getBlockPlainText(prevBlock);
    const trimmed = trimSpanWhitespace(text, 0, text.length);
    if (trimmed) {
      removedSpans.push({
        blockId: id,
        blockIndex: i,
        start: trimmed.start,
        end: trimmed.end,
        text: text.slice(trimmed.start, trimmed.end),
        kind: "block",
      });
    }
  }

  // 2. Added & modified blocks in nextDoc
  for (let i = 0; i < nextDoc.length; i++) {
    const nextBlock = nextDoc[i];
    const id = getBlockId(nextBlock);
    if (!id) continue;

    const nextText = getBlockPlainText(nextBlock);
    const prevEntry = prevById.get(id);

    if (!prevEntry) {
      const trimmed = trimSpanWhitespace(nextText, 0, nextText.length);
      if (trimmed) {
        addedRanges.push({
          blockId: id,
          blockIndex: i,
          start: trimmed.start,
          end: trimmed.end,
        });
      }
      continue;
    }

    const prevText = getBlockPlainText(prevEntry.block);
    if (prevText === nextText) {
      const formatRanges = diffFormattingRanges(
        prevEntry.block,
        nextBlock,
        nextText.length,
      );
      for (const range of formatRanges) {
        addedRanges.push({
          blockId: id,
          blockIndex: i,
          start: range.start,
          end: range.end,
        });
      }
      continue;
    }

    const textDiff = diffBlockText(prevText, nextText);
    for (const range of textDiff.added) {
      addedRanges.push({
        blockId: id,
        blockIndex: i,
        start: range.start,
        end: range.end,
      });
    }

    // If the block's structure also changed alongside text edits, ensure the
    // whole block flashes if no added range already covers it.
    if (
      textDiff.added.length === 0 &&
      getBlockStructureSignature(prevEntry.block) !==
        getBlockStructureSignature(nextBlock)
    ) {
      const trimmed = trimSpanWhitespace(nextText, 0, nextText.length);
      if (trimmed) {
        addedRanges.push({
          blockId: id,
          blockIndex: i,
          start: trimmed.start,
          end: trimmed.end,
        });
      }
    }

    for (const rem of textDiff.removed) {
      // Suppress false deletion ghosts when a `split_block` operation simply
      // moved the tail of this block into newly inserted blocks.
      const movedToInsertedBlock =
        rem.kind === "inline-delete" &&
        insertedBlockTexts.some(
          (inserted) =>
            inserted.includes(rem.text) || rem.text.includes(inserted),
        );
      if (movedToInsertedBlock) continue;

      removedSpans.push({
        blockId: id,
        blockIndex: prevEntry.index,
        start: rem.start,
        end: rem.end,
        text: rem.text,
        kind: rem.kind,
      });
    }
  }

  return { addedRanges, removedSpans };
}
