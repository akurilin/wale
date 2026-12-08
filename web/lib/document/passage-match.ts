import { getBlockPlainText } from "./agent-edit-diff";

/**
 * Locates passages the assistant quotes inside the live document so chat
 * references can link back to the exact text in the editor.
 *
 *   assistant reply                     document blocks
 *   ───────────────                     ───────────────
 *   "[Nobody gets hired…boring]  ──►    block "abc": "…Nobody gets hired for
 *    (#passage:abc)"                     keeping things boring…"
 *                                         start ▲               ▲ end
 *
 * Matching is forgiving about case, curly vs straight quotes, dashes, and
 * whitespace, and supports `…` elisions inside a quote. Results are reported
 * in original (un-normalized) plain-text offsets of a top-level block.
 */

export type PassageTarget = {
  blockId: string;
  blockIndex: number;
  start: number;
  end: number;
};

type IndexedBlock = {
  blockId: string;
  blockIndex: number;
  norm: string;
  // normToOrig[i] = original offset of normalized char i.
  normToOrig: number[];
};

/** Href fragment prefix the assistant uses for passage links. */
export const PASSAGE_HREF_PREFIX = "#passage";

// Auto-detected quotes (no block id) need to look like real passages, not a
// quoted single word like "UX", before they become links.
const MIN_AUTO_QUOTE_CHARS = 8;
const MIN_AUTO_QUOTE_WORDS = 2;
// When an elided citation can't be matched whole, its first segment alone is
// used (within the cited block) only if it is still this distinctive.
const MIN_FALLBACK_SEGMENT_CHARS = 12;
const MIN_QUOTE_CHARS = 3;

const ELLIPSIS_RE = /\.{3,}|…/;
const WRAPPING_QUOTES_RE = /^[\s"'“”‘’«»]+|[\s"'“”‘’«»]+$/g;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;

const indexCache = new WeakMap<object, IndexedBlock[]>();

/** Maps a single character to its normalized form (may be empty or multi-char). */
function normalizeChar(ch: string): string {
  switch (ch) {
    case "“":
    case "”":
    case "„":
    case "«":
    case "»":
      return '"';
    case "‘":
    case "’":
    case "‚":
      return "'";
    case "–":
    case "—":
    case "−":
      return "-";
    case "…":
      return "...";
    default:
      return ch.toLowerCase();
  }
}

/**
 * Normalizes text while recording, for each output char, the offset of the
 * input char it came from. Whitespace runs collapse to a single space.
 */
function normalizeWithMap(text: string): { norm: string; map: number[] } {
  let norm = "";
  const map: number[] = [];
  let prevSpace = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      if (prevSpace) continue;
      prevSpace = true;
      norm += " ";
      map.push(i);
      continue;
    }
    prevSpace = false;
    const out = normalizeChar(ch);
    for (const c of out) {
      norm += c;
      map.push(i);
    }
  }
  return { norm, map };
}

export function normalizePassageText(text: string): string {
  return normalizeWithMap(text).norm.trim();
}

/**
 * Builds (and caches per editor value) the normalized block index. Slate
 * replaces `editor.children` on every change, so its identity is a free
 * cache key that invalidates itself.
 */
function getIndex(children: readonly unknown[]): IndexedBlock[] {
  const cached = indexCache.get(children);
  if (cached) return cached;

  const blocks: IndexedBlock[] = [];
  children.forEach((block, blockIndex) => {
    const blockId = (block as { id?: unknown })?.id;
    if (typeof blockId !== "string" || !blockId) return;
    const text = getBlockPlainText(block);
    if (!text.trim()) return;
    const { norm, map } = normalizeWithMap(text);
    blocks.push({ blockId, blockIndex, norm, normToOrig: map });
  });
  indexCache.set(children, blocks);
  return blocks;
}

/** Splits a cleaned, normalized quote on elisions into non-empty segments. */
function toSegments(normQuote: string): string[] {
  return normQuote
    .split(ELLIPSIS_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

type NormSpan = { start: number; end: number };

/**
 * Finds all in-order segment matches inside one normalized block. For elided
 * quotes ("A … B"), each match starts at the *last* occurrence of A before B
 * so the highlight is as tight as possible.
 */
function findSegmentSpans(norm: string, segments: string[]): NormSpan[] {
  const [lead, ...rest] = segments;
  const spans: NormSpan[] = [];
  let from = 0;
  while (from <= norm.length) {
    let start = norm.indexOf(lead, from);
    if (start === -1) break;
    let cursor = start + lead.length;
    let secondStart = -1;
    for (const segment of rest) {
      const next = norm.indexOf(segment, cursor);
      if (next === -1) return spans;
      if (secondStart === -1) secondStart = next;
      cursor = next + segment.length;
    }
    if (secondStart !== -1) {
      let later = norm.indexOf(lead, start + 1);
      while (later !== -1 && later + lead.length <= secondStart) {
        start = later;
        later = norm.indexOf(lead, start + 1);
      }
    }
    spans.push({ start, end: cursor });
    // Elided matches can't overlap, so resume right at the end; single
    // segments resume one char in so overlapping repeats are still counted.
    from = secondStart === -1 ? start + 1 : cursor;
  }
  return spans;
}

function toTarget(block: IndexedBlock, span: NormSpan): PassageTarget {
  // Map back via the first char and the char just before the end, so a span
  // that ends inside a multi-char expansion (e.g. "…") still covers it.
  const start = block.normToOrig[span.start];
  const end = block.normToOrig[span.end - 1] + 1;
  return { blockId: block.blockId, blockIndex: block.blockIndex, start, end };
}

function collectMatches(
  blocks: IndexedBlock[],
  segments: string[],
): PassageTarget[] {
  const results: PassageTarget[] = [];
  for (const block of blocks) {
    for (const span of findSegmentSpans(block.norm, segments)) {
      results.push(toTarget(block, span));
    }
  }
  return results;
}

/** True for quotes long enough to be a real passage rather than one word. */
function looksLikePassage(normQuote: string): boolean {
  const plain = normQuote.replace(/\.{3,}/g, " ").trim();
  const words = plain.split(/\s+/).filter(Boolean);
  return (
    plain.length >= MIN_AUTO_QUOTE_CHARS && words.length >= MIN_AUTO_QUOTE_WORDS
  );
}

export type ResolvePassageOptions = {
  /** Block id the assistant cited, if any; searched first. */
  blockId?: string;
  /**
   * Auto-detected quotes (no explicit citation) must look like a real
   * passage before they are linked.
   */
  strict?: boolean;
};

/**
 * Resolves quoted text to a passage in the document, or `null` when the text
 * isn't there (e.g. the assistant quoted its own suggested rewrite).
 */
export function resolvePassage(
  children: readonly unknown[],
  quote: string,
  { blockId, strict = false }: ResolvePassageOptions = {},
): PassageTarget | null {
  const cleaned = normalizePassageText(quote.replace(WRAPPING_QUOTES_RE, ""));
  if (cleaned.length < MIN_QUOTE_CHARS) return null;

  if (strict && !looksLikePassage(cleaned)) return null;

  const index = getIndex(children);
  const segments = toSegments(cleaned);
  if (segments.length === 0) return null;

  // Try the full quote, then without trailing punctuation the assistant may
  // have pulled inside the quotes.
  const attempts: string[][] = [segments];
  const last = segments[segments.length - 1];
  const trimmedLast = last.replace(TRAILING_PUNCT_RE, "").trim();
  if (trimmedLast !== last && trimmedLast.length > 0) {
    attempts.push([...segments.slice(0, -1), trimmedLast]);
  }

  // 1) Explicit citation: search the cited block; first hit wins (the model
  //    is told to quote enough words to be unique within the block).
  const cited = blockId ? index.filter((b) => b.blockId === blockId) : [];
  if (cited.length > 0) {
    for (const attempt of attempts) {
      const hit = collectMatches(cited, attempt)[0];
      if (hit) return hit;
    }
    // Elided quote whose tail was paraphrased: fall back to its distinctive
    // lead segment, but only inside the block the model pointed at.
    if (
      segments.length > 1 &&
      segments[0].length >= MIN_FALLBACK_SEGMENT_CHARS
    ) {
      const hit = collectMatches(cited, [segments[0]])[0];
      if (hit) return hit;
    }
  }

  // 2) Auto-detected quote, or a citation whose block id is stale/wrong:
  //    whole-document search that only links an unambiguous match, so a
  //    phrase repeated in several places never jumps to the wrong one.
  if (blockId && !strict && !looksLikePassage(cleaned)) return null;
  for (const attempt of attempts) {
    const matches = collectMatches(index, attempt);
    if (matches.length === 1) return matches[0];
    if (matches.length > 1) return null;
  }
  return null;
}

/**
 * Parses a passage href: `#passage` (auto-detected quote) or
 * `#passage:<blockId>` (assistant citation). Returns null for other hrefs.
 */
export function parsePassageHref(
  href: string | undefined,
): { blockId?: string } | null {
  if (!href || !href.startsWith(PASSAGE_HREF_PREFIX)) return null;
  const rest = href.slice(PASSAGE_HREF_PREFIX.length);
  if (rest === "") return {};
  if (!rest.startsWith(":")) return null;
  let blockId = rest.slice(1);
  try {
    blockId = decodeURIComponent(blockId);
  } catch {
    // Malformed escape (e.g. "%FF") from the model: use the raw id rather
    // than throwing mid-render.
  }
  blockId = blockId.trim();
  return blockId ? { blockId } : {};
}
