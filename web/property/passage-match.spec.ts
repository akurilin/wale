import { expect, test } from "@playwright/test";
import fc from "fast-check";
import { getBlockPlainText } from "@/lib/document/agent-edit-diff";
import { normalizePassageText, resolvePassage } from "@/lib/document/passage-match";

/**
 * Invariants of linking assistant quotes back to document passages.
 *
 * The model rarely quotes byte-for-byte: it changes case, swaps curly for
 * straight quotes and dashes, reflows whitespace, wraps the quote in quotes,
 * and elides the middle with "…". Whatever it does, a quote of real document
 * text must resolve, and a resolved span must contain exactly that text.
 */

const NUM_RUNS = 300;
const ELLIPSIS = "…";
// Mirrors passage-match.ts: wrapping quotes are stripped from the citation
// and trailing punctuation may be dropped on a retry.
const WRAPPING_QUOTES_RE = /^[\s"'“”‘’«»]+|[\s"'“”‘’«»]+$/g;
const TRAILING_PUNCT_RE = /[.,;:!?]+$/;
const MIN_QUOTE_CHARS = 3;

// Small vocabulary so phrases repeat inside and across blocks
const VOCAB = [
  "nobody", "gets", "hired", "for", "keeping", "things", "boring",
  "it’s", "don’t", "“really”", "—", "well–known", "end.", "Why?", "A", "the",
];

type Leaf = { text: string; bold?: boolean };
type Block = { id: string; type: "p"; children: Leaf[] };

const blockWords = fc.array(fc.constantFrom(...VOCAB), { minLength: 3, maxLength: 14 });

/** Splits block text into 1–3 leaves so matches must cross leaf boundaries. */
function toLeaves(text: string, cuts: number[]): Leaf[] {
  const points = [...new Set(cuts.map((c) => c % (text.length + 1)))].sort((a, b) => a - b);
  const leaves: Leaf[] = [];
  let prev = 0;
  for (const p of [...points, text.length]) {
    if (p > prev) leaves.push({ text: text.slice(prev, p), bold: leaves.length % 2 === 1 });
    prev = Math.max(prev, p);
  }
  return leaves.length > 0 ? leaves : [{ text }];
}

const docArb = fc
  .array(fc.record({ words: blockWords, cuts: fc.array(fc.nat(), { maxLength: 2 }) }), {
    minLength: 1,
    maxLength: 4,
  })
  .map((rows) =>
    rows.map(
      (r, i): Block => ({
        id: `blk-${i}`,
        type: "p",
        children: toLeaves(r.words.join(" "), r.cuts),
      }),
    ),
  );

/** Rewrites a quote the way models do, without changing what it refers to. */
function mangle(quote: string, seed: number): string {
  let out = quote
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[—–]/g, "-");
  if (seed & 1) out = out.toUpperCase();
  if (seed & 2) out = out.replace(/ /g, "  ");
  if (seed & 4) out = out.replace(/ /, "\n");
  if (seed & 8) out = `“${out}”`;
  return out;
}

const blockText = (block: Block) => getBlockPlainText(block);

/** Normalized forms a correct match may have (trailing punct is optional). */
function acceptableMatches(quote: string): string[] {
  const core = normalizePassageText(quote.replace(WRAPPING_QUOTES_RE, ""));
  return [core, core.replace(TRAILING_PUNCT_RE, "").trim()];
}

/** Picks a word-aligned sub-range [from, to) of a block's words. */
const pickRange = (wordCount: number) =>
  fc
    .tuple(fc.nat({ max: wordCount - 1 }), fc.nat({ max: wordCount - 1 }))
    .map(([a, b]) => [Math.min(a, b), Math.max(a, b) + 1] as const);

const citedQuote = docArb.chain((doc) =>
  fc.nat({ max: doc.length - 1 }).chain((blockIndex) => {
    const words = blockText(doc[blockIndex]).split(" ");
    return fc.record({
      doc: fc.constant(doc),
      blockIndex: fc.constant(blockIndex),
      range: pickRange(words.length),
      seed: fc.nat({ max: 15 }),
    });
  }),
);

test.describe("Passage matching", () => {
  test("a cited quote of real text always resolves to that text, however it is reformatted", () => {
    fc.assert(
      fc.property(citedQuote, ({ doc, blockIndex, range, seed }) => {
        const block = doc[blockIndex];
        const original = blockText(block).split(" ").slice(...range).join(" ");
        const expected = acceptableMatches(original);
        fc.pre(expected[1].length >= MIN_QUOTE_CHARS);

        const target = resolvePassage(doc, mangle(original, seed), { blockId: block.id });

        expect(target).not.toBeNull();
        expect(target!.blockId).toBe(block.id);
        const matched = normalizePassageText(blockText(block).slice(target!.start, target!.end));
        expect(expected).toContain(matched);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("an elided quote (A … B) spans from A to B inside the cited block", () => {
    const elided = citedQuote.filter(({ range }) => range[1] - range[0] >= 3);
    fc.assert(
      fc.property(elided, ({ doc, blockIndex, range, seed }) => {
        const block = doc[blockIndex];
        const words = blockText(block).split(" ").slice(...range);
        const lead = words[0];
        const tail = words[words.length - 1];
        fc.pre(normalizePassageText(lead).length >= MIN_QUOTE_CHARS);
        fc.pre(normalizePassageText(tail).length >= MIN_QUOTE_CHARS);
        fc.pre(!/^[“”"'—–-]+$/.test(lead) && !/^[“”"'—–-]+$/.test(tail));

        const quote = mangle(`${lead} ${ELLIPSIS} ${tail}`, seed & ~8);
        const target = resolvePassage(doc, quote, { blockId: block.id });

        expect(target).not.toBeNull();
        const matched = normalizePassageText(blockText(block).slice(target!.start, target!.end));
        expect(matched.startsWith(acceptableMatches(lead)[0])).toBe(true);
        expect(acceptableMatches(tail).some((t) => matched.endsWith(t))).toBe(true);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  test("whatever the quote, a resolved span contains exactly the quoted text", () => {
    const anyQuote = fc
      .array(fc.constantFrom(...VOCAB), { minLength: 1, maxLength: 5 })
      .map((w) => w.join(" "));
    fc.assert(
      fc.property(docArb, anyQuote, fc.boolean(), (doc, quote, strict) => {
        const target = resolvePassage(doc, quote, { strict });
        if (target === null) return;
        const block = doc[target.blockIndex];
        expect(block.id).toBe(target.blockId);
        const matched = normalizePassageText(blockText(block).slice(target.start, target.end));
        expect(acceptableMatches(quote)).toContain(matched);
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
