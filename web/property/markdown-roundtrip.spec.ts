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
function normalizeInline(nodes: readonly unknown[]): Inline[] {
  const out: Inline[] = [];
  for (const raw of nodes) {
    const node = raw as Record<string, unknown>;
    if (node.type === "a") {
      out.push({
        type: "a",
        url: String(node.url),
        children: normalizeInline(node.children as unknown[]) as Leaf[],
      });
      continue;
    }
    if (typeof node.type === "string") {
      out.push(...normalizeInline((node.children as unknown[]) ?? []));
      continue;
    }
    if (!node.text) continue;
    const leaf: Leaf = { text: String(node.text) };
    for (const mark of MARKS) if (node[mark]) leaf[mark] = true;
    const prev = out.at(-1);
    if (prev && !("type" in prev) && MARKS.every((m) => !!prev[m] === !!leaf[m])) {
      prev.text += leaf.text;
    } else {
      out.push(leaf);
    }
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

  // ── Known gaps found by this experiment (2026-12-08) ──────────────────────

  // `2024. What a year` → "2024. What a year" parses as an ordered list;
  // `- -` becomes a nested list. Block-leading markers aren't escaped.
  test.fixme("text that starts like Markdown block syntax stays text", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [NO_MARKS] }).map((doc) =>
        doc.map((b, i) => ({
          ...b,
          children: [{ text: ["- ", "# ", "> ", "2024. "][i % 4] }, ...b.children],
        })),
      ),
    );
  });

  // `*a #*` → italic "a #". Inline Markdown characters aren't escaped.
  test.fixme("literal * _ ` ~ = [ ] characters stay literal", () => {
    assertRoundTrips(docArbitrary({ wordTail: "a-z*_`~=\\[\\]", markSets: [NO_MARKS] }));
  });

  // Bold/italic whose selection includes a trailing space exports as `*a *`,
  // which is not emphasis, so the asterisks show up literally.
  test.fixme("marks with leading/trailing spaces stay marks", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [["bold"], ["italic"]], edgeSpaces: true }),
    );
  });

  // Code text "`a" exports as `\`a` but backslash escapes don't work inside
  // code spans; it needs a longer fence (``…``).
  test.fixme("code containing backticks", () => {
    assertRoundTrips(docArbitrary({ wordTail: "a-z`", markSets: [["code"]] }));
  });

  // Strikethrough (or bold/italic) on code is dropped: renderLeaf only emits
  // the code span.
  test.fixme("code combined with other marks", () => {
    assertRoundTrips(
      docArbitrary({ wordTail: "a-z", markSets: [["code", "strikethrough"], ["code", "bold"]] }),
    );
  });

  // The parser reads `==highlight==` but the serializer never writes it.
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
