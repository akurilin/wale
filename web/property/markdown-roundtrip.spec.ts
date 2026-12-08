import { expect, test } from "@playwright/test";
import fc from "fast-check";
import { parseMarkdownToPlate } from "@/lib/document/markdown-to-plate";
import type { PlateValue } from "@/lib/document/plate-doc";
import { plateDocToMarkdown } from "@/lib/document/plate-to-markdown";

/**
 * Round-trip property: exporting a document to Markdown (backups, Hugo
 * publishing, AI context) and parsing that Markdown back must give the same
 * content.
 *
 *   random Plate doc ──plateDocToMarkdown──► md ──parseMarkdownToPlate──► doc'
 *          └──────────────── normalize(doc) == normalize(doc') ─────────────┘
 *
 * Known gaps are kept below as `test.fixme` with the shrunk counterexample
 * fast-check found, so fixing one is "flip fixme → test and make it pass".
 */

const NUM_RUNS = 300;
const MARKS = ["bold", "italic", "strikethrough", "code", "highlight"] as const;
type Mark = (typeof MARKS)[number];
type Leaf = { text: string } & Partial<Record<Mark, true>>;
type Inline = Leaf | { type: "a"; url: string; children: Leaf[] };

/**
 * Canonical form that ignores differences that don't change meaning: block
 * ids, how leaves are split, blockquote paragraph nesting, and leading or
 * trailing whitespace of a block.
 */
function pushLeaf(out: Inline[], leaf: Leaf) {
  if (!leaf.text) return;
  const prev = out.at(-1);
  if (prev && !("type" in prev) && MARKS.every((m) => !!prev[m] === !!leaf[m])) {
    prev.text += leaf.text;
  } else {
    out.push(leaf);
  }
}

function normalizeInline(nodes: readonly unknown[]): Inline[] {
  const out: Inline[] = [];
  for (const raw of nodes) {
    const node = raw as Record<string, unknown>;
    if (node.type === "a") {
      // A link's edge spaces render outside it: "[a ](u)" == "[a](u) "
      const children = normalizeInline(node.children as unknown[]) as Leaf[];
      const leading = children[0]?.text.match(/^\s*/)![0] ?? "";
      const trailing = children.at(-1)?.text.match(/\s*$/)![0] ?? "";
      if (children.length > 0) {
        children[0].text = children[0].text.slice(leading.length);
        const last = children[children.length - 1];
        last.text = last.text.slice(0, last.text.length - trailing.length);
      }
      const label = children.filter((c) => c.text);
      pushLeaf(out, { text: leading });
      if (label.length > 0) out.push({ type: "a", url: String(node.url), children: label });
      pushLeaf(out, { text: trailing });
      continue;
    }
    if (typeof node.type === "string") {
      for (const child of normalizeInline((node.children as unknown[]) ?? [])) {
        if ("type" in child) out.push(child);
        else pushLeaf(out, child);
      }
      continue;
    }
    if (!node.text) continue;
    // Marks on edge whitespace are invisible, so "**a **" == "**a** "
    const marked: Leaf = { text: "" };
    for (const mark of MARKS) if (node[mark]) marked[mark] = true;
    const [, leading, core, trailing] = String(node.text).match(/^(\s*)([\s\S]*?)(\s*)$/)!;
    if (!core) {
      pushLeaf(out, { text: String(node.text) });
      continue;
    }
    pushLeaf(out, { text: leading });
    pushLeaf(out, { ...marked, text: core });
    pushLeaf(out, { text: trailing });
  }
  return out;
}

function trimBlockEdges(nodes: Inline[]): Inline[] {
  const copy = structuredClone(nodes);
  const leafOf = (n: Inline) => ("type" in n ? n.children[0] : n);
  if (copy.length > 0) {
    leafOf(copy[0]).text = leafOf(copy[0]).text.replace(/^\s+/, "");
    const last = leafOf(copy[copy.length - 1]);
    last.text = last.text.replace(/\s+$/, "");
  }
  return normalizeInline(copy.filter((n) => "type" in n || n.text));
}

function normalizeDoc(doc: readonly unknown[]) {
  return doc.map((raw) => {
    const block = raw as Record<string, unknown>;
    const isList = typeof block.listStyleType === "string";
    return {
      type: block.type,
      listStyleType: block.listStyleType,
      indent: isList ? (block.indent ?? 1) : undefined,
      checked: block.listStyleType === "todo" ? !!block.checked : undefined,
      children: trimBlockEdges(normalizeInline(block.children as unknown[])),
    };
  });
}

function assertRoundTrips(docArb: fc.Arbitrary<PlateValue>) {
  fc.assert(
    fc.property(docArb, (doc) => {
      const markdown = plateDocToMarkdown(doc);
      const parsed = parseMarkdownToPlate(markdown).nodes;
      expect(normalizeDoc(parsed)).toEqual(normalizeDoc(doc));
    }),
    { numRuns: NUM_RUNS },
  );
}

type DocOptions = {
  /** Regex char class for words; the first char of each word is a letter. */
  wordTail: string;
  /** Mark combinations a leaf may carry (one is picked per leaf). */
  markSets: readonly (readonly Mark[])[];
  edgeSpaces?: boolean;
  listStyles?: readonly string[];
};

function docArbitrary({
  wordTail,
  markSets,
  edgeSpaces = false,
  listStyles = ["disc", "decimal"],
}: DocOptions): fc.Arbitrary<PlateValue> {
  const word = fc.stringMatching(new RegExp(`^[a-zA-Z][${wordTail}]{0,7}$`));
  const words = fc
    .array(word, { minLength: 1, maxLength: 4 })
    .map((w) => w.join(" "));
  const text = edgeSpaces
    ? fc
        .tuple(fc.constantFrom("", " "), words, fc.constantFrom("", " "))
        .map((parts) => parts.join(""))
    : words;
  const leaf: fc.Arbitrary<Leaf> = fc
    .record({ text, marks: fc.constantFrom(...markSets) })
    .map(({ text, marks }) => {
      const l: Leaf = { text };
      for (const m of marks) l[m] = true;
      return l;
    });
  const link = fc.record({
    type: fc.constant("a" as const),
    url: fc.constantFrom("https://example.com", "https://example.com/a_b?c=1"),
    children: fc.tuple(leaf).map((c) => [...c]),
  });
  // Runs are separated by a space so adjacent marks never touch
  const inline = fc
    .array(fc.oneof({ weight: 4, arbitrary: leaf }, { weight: 1, arbitrary: link }), {
      minLength: 1,
      maxLength: 4,
    })
    .map((nodes) => nodes.flatMap((n, i) => (i > 0 ? [{ text: " " }, n] : [n])));
  const textBlock = fc.record({
    type: fc.constantFrom("p", "h1", "h2", "h3", "blockquote"),
    children: inline,
  });
  const listBlock = fc.record({
    type: fc.constant("p"),
    listStyleType: fc.constantFrom(...listStyles),
    indent: fc.constant(1),
    checked: fc.boolean(),
    children: inline,
  });
  return fc
    .array(fc.oneof(textBlock, listBlock), { minLength: 1, maxLength: 6 })
    .map((blocks) => blocks.map((b, i) => ({ id: `b${i}`, ...b })) as PlateValue);
}

const NO_MARKS: readonly Mark[] = [];
const SUPPORTED_MARK_SETS: readonly (readonly Mark[])[] = [
  NO_MARKS,
  ["bold"],
  ["italic"],
  ["bold", "italic"],
  ["strikethrough"],
  ["bold", "strikethrough"],
  ["code"],
];

test.describe("Markdown export round-trip", () => {
  test("prose, headings, quotes, lists, links and marks survive export + import", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-zA-Z0-9.,!?'\"()", markSets: SUPPORTED_MARK_SETS }),
    );
  });

  // ── Regressions found by this experiment (2026-12-08), now fixed ─────────

  // Was: a paragraph "2024. What a year" exported as an ordered list, and
  // "- -" as a nested list. Leading block markers are now escaped.
  test("text that starts like Markdown block syntax stays text", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [NO_MARKS] }).map((doc) =>
        doc.map((b, i) => ({
          ...b,
          children: [{ text: ["- ", "# ", "> ", "2024. "][i % 4] }, ...b.children],
        })),
      ),
    );
  });

  // Was: literal "*a #*" re-read as italic "a #". Inline Markdown
  // characters (and literal `==`) are now escaped.
  test("literal * _ ` ~ = [ ] characters stay literal", () => {
    assertRoundTrips(docArbitrary({ wordTail: "a-z*_`~=\\[\\]", markSets: [NO_MARKS] }));
  });

  // Was: bold/italic whose selection included a trailing space exported as
  // `*a *` (not emphasis). Edge whitespace now goes outside the delimiters.
  test("marks with leading/trailing spaces stay marks", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [["bold"], ["italic"]], edgeSpaces: true }),
    );
  });

  // Was: code "`a" exported as `\`a`, but escapes don't work in code spans.
  // The fence is now longer than any backtick run inside (``…``).
  test("code containing backticks", () => {
    assertRoundTrips(docArbitrary({ wordTail: "a-z`", markSets: [["code"]] }));
  });

  // Was: strikethrough/bold/italic on code was dropped.
  test("code combined with other marks", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [["code", "strikethrough"], ["code", "bold"]] }),
    );
  });

  // ── Known gaps, not fixed yet ─────────────────────────────────────────────

  // The parser reads `==highlight==` but the serializer never writes it.
  // Hugo's Markdown renderer has no `==` syntax, so exporting it would show
  // literal equals signs on the published page.
  test.fixme("highlight", () => {
    assertRoundTrips(docArbitrary({ wordTail: "a-z", markSets: [["highlight"]] }));
  });

  // `- [ ] a` is written for todos but parsed back as a bullet "[ ] a".
  test.fixme("todo list items keep their checkbox", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [NO_MARKS], listStyles: ["todo"] }),
    );
  });
});
