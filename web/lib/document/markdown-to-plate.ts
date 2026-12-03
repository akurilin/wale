import type {
  BlockContent,
  DefinitionContent,
  ListItem,
  PhrasingContent,
  Root,
  Table,
} from "mdast";
import { KEYS, type TElement, type TText } from "platejs";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

type LeafMarks = {
  bold?: true;
  italic?: true;
  underline?: true;
  strikethrough?: true;
  code?: true;
  highlight?: true;
};

type MarkdownLeaf = TText & LeafMarks;

export type MarkdownParseResult = {
  nodes: TElement[];
  /**
   * True when the input contained actual Markdown syntax (headings, lists,
   * blockquotes, rules, fenced code, tables, inline emphasis/bold/code/strike/
   * highlight/links), as opposed to plain prose or multi-paragraph text.
   */
  hasFormatting: boolean;
};

const markdownParser = unified().use(remarkParse).use(remarkGfm);

const HIGHLIGHT_RE = /==(?=\S)(.+?)(?<=\S)==/g;
const BR_TAG_RE = /^<br\s*\/?>$/i;
const FENCE_OPEN_RE = /^[ ]{0,3}(`{3,}|~{3,})/;

const RICH_HTML_SELECTOR =
  "h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, hr, table, strong, em, i, s, del, strike, u, mark, a";

/**
 * Returns true if clipboard HTML contains real semantic rich formatting
 * (headings, lists, blockquotes, emphasis, links, etc.), as opposed to plain
 * wrappers (`div`, `span`, `p`, `br`, `pre`, `code`) commonly placed on the
 * clipboard by code editors (VS Code, Cursor), terminals, raw Markdown views,
 * or Google Docs' `<b style="font-weight:normal">` wrapper.
 */
export function htmlHasRichFormatting(html: string): boolean {
  if (!html || typeof DOMParser === "undefined") return false;

  const doc = new DOMParser().parseFromString(html, "text/html");
  if (!doc.body) return false;

  if (doc.body.querySelector(RICH_HTML_SELECTOR)) {
    return true;
  }

  // `<b>` counts as rich formatting unless it is a non-bold wrapper such as
  // Google Docs' `<b style="font-weight:normal" id="docs-internal-guid-...">`.
  const boldElements = doc.body.querySelectorAll("b");
  for (const el of boldElements) {
    const weight = el.style?.fontWeight?.trim().toLowerCase();
    const isDocsWrapper = el.id?.startsWith("docs-internal-guid-");
    if (!isDocsWrapper && weight !== "normal" && weight !== "400") {
      return true;
    }
  }

  return false;
}

function sameMarks(a: MarkdownLeaf, b: MarkdownLeaf): boolean {
  return (
    Boolean(a.bold) === Boolean(b.bold) &&
    Boolean(a.italic) === Boolean(b.italic) &&
    Boolean(a.underline) === Boolean(b.underline) &&
    Boolean(a.strikethrough) === Boolean(b.strikethrough) &&
    Boolean(a.code) === Boolean(b.code) &&
    Boolean(a.highlight) === Boolean(b.highlight)
  );
}

function normalizeLeaves(leaves: MarkdownLeaf[]): MarkdownLeaf[] {
  const merged: MarkdownLeaf[] = [];
  for (const leaf of leaves) {
    if (leaf.text.length === 0) continue;
    const prev = merged.at(-1);
    if (prev && sameMarks(prev, leaf)) {
      prev.text += leaf.text;
    } else {
      merged.push({ ...leaf });
    }
  }
  return merged.length > 0 ? merged : [{ text: "" }];
}

function makeLeaf(text: string, marks: LeafMarks): MarkdownLeaf {
  const leaf: MarkdownLeaf = { text };
  if (marks.bold) leaf.bold = true;
  if (marks.italic) leaf.italic = true;
  if (marks.underline) leaf.underline = true;
  if (marks.strikethrough) leaf.strikethrough = true;
  if (marks.code) leaf.code = true;
  if (marks.highlight) leaf.highlight = true;
  return leaf;
}

function hasClosingInlineTag(
  nodes: PhrasingContent[],
  fromIndex: number,
  tagName: "u" | "mark",
): boolean {
  const closeRe = new RegExp(`^</${tagName}\\s*>$`, "i");
  for (let i = fromIndex + 1; i < nodes.length; i++) {
    const candidate = nodes[i];
    if (candidate.type === "html" && closeRe.test(candidate.value.trim())) {
      return true;
    }
  }
  return false;
}

function splitTextWithHighlights(
  text: string,
  marks: LeafMarks,
  markFormatted: () => void,
): MarkdownLeaf[] {
  if (marks.code || !text.includes("==")) {
    return [makeLeaf(text, marks)];
  }

  const leaves: MarkdownLeaf[] = [];
  let lastIndex = 0;
  HIGHLIGHT_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = HIGHLIGHT_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      leaves.push(makeLeaf(text.slice(lastIndex, match.index), marks));
    }
    markFormatted();
    leaves.push(makeLeaf(match[1], { ...marks, highlight: true }));
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex === 0) {
    return [makeLeaf(text, marks)];
  }

  if (lastIndex < text.length) {
    leaves.push(makeLeaf(text.slice(lastIndex), marks));
  }

  return leaves;
}

/**
 * Parses a Markdown string into Wale-compatible Plate v53 elements.
 *
 * Uses CommonMark + GFM (`remark-parse` + `remark-gfm`) plus Wale's `==highlight==`
 * syntax, and reports whether any actual Markdown formatting was detected so
 * plain-text pastes without Markdown syntax preserve native editor behavior.
 */
export function parseMarkdownToPlate(markdown: string): MarkdownParseResult {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (normalized.trim().length === 0) {
    return { nodes: [], hasFormatting: false };
  }

  const tree = markdownParser.parse(normalized) as Root;
  let hasFormatting = false;
  const markFormatted = () => {
    hasFormatting = true;
  };

  function convertPhrasing(
    nodes: PhrasingContent[],
    baseMarks: LeafMarks = {},
  ): MarkdownLeaf[] {
    const out: MarkdownLeaf[] = [];
    let underlineDepth = 0;
    let markDepth = 0;

    const currentMarks = (): LeafMarks => ({
      ...baseMarks,
      ...(underlineDepth > 0 ? { underline: true as const } : {}),
      ...(markDepth > 0 ? { highlight: true as const } : {}),
    });

    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const marks = currentMarks();

      switch (node.type) {
        case "text": {
          out.push(...splitTextWithHighlights(node.value, marks, markFormatted));
          break;
        }
        case "strong": {
          markFormatted();
          out.push(...convertPhrasing(node.children, { ...marks, bold: true }));
          break;
        }
        case "emphasis": {
          markFormatted();
          out.push(
            ...convertPhrasing(node.children, { ...marks, italic: true }),
          );
          break;
        }
        case "delete": {
          markFormatted();
          out.push(
            ...convertPhrasing(node.children, {
              ...marks,
              strikethrough: true,
            }),
          );
          break;
        }
        case "inlineCode": {
          markFormatted();
          out.push(makeLeaf(node.value, { ...marks, code: true }));
          break;
        }
        case "break": {
          out.push(makeLeaf("\n", marks));
          break;
        }
        case "link": {
          const start = node.position?.start?.offset;
          const end = node.position?.end?.offset;
          const raw =
            typeof start === "number" && typeof end === "number"
              ? normalized.slice(start, end)
              : "";
          // Bare GFM autolinks (`https://example.com`) aren't explicit Markdown
          // formatting; explicit `[label](url)` and `<url>` are.
          if (raw !== node.url) {
            markFormatted();
          }
          const children = convertPhrasing(node.children, marks);
          if (children.some((leaf) => leaf.text.length > 0)) {
            out.push(...children);
          } else {
            out.push(makeLeaf(node.url, marks));
          }
          break;
        }
        case "linkReference": {
          markFormatted();
          const children = convertPhrasing(node.children, marks);
          out.push(...children);
          break;
        }
        case "image": {
          markFormatted();
          out.push(makeLeaf(node.alt || node.url || "", marks));
          break;
        }
        case "imageReference": {
          markFormatted();
          out.push(makeLeaf(node.alt || node.label || "", marks));
          break;
        }
        case "html": {
          const trimmed = node.value.trim();
          if (BR_TAG_RE.test(trimmed)) {
            markFormatted();
            out.push(makeLeaf("\n", marks));
          } else if (
            /^<u\s*>$/i.test(trimmed) &&
            hasClosingInlineTag(nodes, i, "u")
          ) {
            markFormatted();
            underlineDepth++;
          } else if (/^<\/u\s*>$/i.test(trimmed) && underlineDepth > 0) {
            underlineDepth--;
          } else if (
            /^<mark\s*>$/i.test(trimmed) &&
            hasClosingInlineTag(nodes, i, "mark")
          ) {
            markFormatted();
            markDepth++;
          } else if (/^<\/mark\s*>$/i.test(trimmed) && markDepth > 0) {
            markDepth--;
          } else {
            out.push(makeLeaf(node.value, marks));
          }
          break;
        }
        default: {
          if ("value" in node && typeof node.value === "string") {
            out.push(makeLeaf(node.value, marks));
          } else if ("children" in node && Array.isArray(node.children)) {
            out.push(
              ...convertPhrasing(node.children as PhrasingContent[], marks),
            );
          }
          break;
        }
      }
    }

    return normalizeLeaves(out);
  }

  function convertBlockquoteParagraphs(
    nodes: Array<BlockContent | DefinitionContent>,
  ): TElement[] {
    const paragraphs: TElement[] = [];

    for (const child of nodes) {
      switch (child.type) {
        case "paragraph":
        case "heading": {
          paragraphs.push({
            type: KEYS.p,
            children: convertPhrasing(child.children),
          });
          break;
        }
        case "blockquote": {
          paragraphs.push(...convertBlockquoteParagraphs(child.children));
          break;
        }
        case "list": {
          const listBlocks = convertList(child.children, Boolean(child.ordered), child.start ?? 1, 1);
          for (const block of listBlocks) {
            paragraphs.push({
              type: KEYS.p,
              children: block.children,
            });
          }
          break;
        }
        case "code": {
          paragraphs.push({
            type: KEYS.p,
            children: [makeLeaf(child.value, { code: true })],
          });
          break;
        }
        case "thematicBreak": {
          paragraphs.push({
            type: KEYS.p,
            children: [{ text: "---" }],
          });
          break;
        }
        case "html": {
          paragraphs.push({
            type: KEYS.p,
            children: [{ text: child.value }],
          });
          break;
        }
        default:
          break;
      }
    }

    return paragraphs.length > 0
      ? paragraphs
      : [{ type: KEYS.p, children: [{ text: "" }] }];
  }

  function convertTable(table: Table): TElement[] {
    markFormatted();
    return table.children.map((row, rowIndex) => {
      const rowLeaves: MarkdownLeaf[] = [];
      const rowMarks: LeafMarks = rowIndex === 0 ? { bold: true } : {};

      row.children.forEach((cell, cellIndex) => {
        if (cellIndex > 0) {
          rowLeaves.push(makeLeaf(" | ", rowMarks));
        }
        rowLeaves.push(...convertPhrasing(cell.children, rowMarks));
      });

      return {
        type: KEYS.p,
        children: normalizeLeaves(rowLeaves),
      };
    });
  }

  function convertList(
    items: ListItem[],
    ordered: boolean,
    start: number,
    depth: number,
  ): TElement[] {
    markFormatted();
    const listStyleType = ordered ? "decimal" : "disc";
    const blocks: TElement[] = [];

    items.forEach((item, itemIndex) => {
      const taskPrefix =
        typeof item.checked === "boolean"
          ? item.checked
            ? "[x] "
            : "[ ] "
          : null;

      let emittedLeadItem = false;

      const makeListItemElement = (children: MarkdownLeaf[]): TElement => {
        const leaves =
          taskPrefix && !emittedLeadItem
            ? normalizeLeaves([{ text: taskPrefix }, ...children])
            : children;

        const el: TElement = {
          type: KEYS.p,
          indent: depth,
          listStyleType,
          children: leaves,
        };

        if (ordered && itemIndex === 0 && start > 1) {
          el.listStart = start;
          el.listRestart = start;
        }

        emittedLeadItem = true;
        return el;
      };

      for (const child of item.children) {
        if (child.type === "paragraph" || child.type === "heading") {
          const leaves = convertPhrasing(child.children);
          if (!emittedLeadItem) {
            blocks.push(makeListItemElement(leaves));
          } else {
            blocks.push({
              type: KEYS.p,
              indent: depth,
              children: leaves,
            });
          }
        } else if (child.type === "list") {
          if (!emittedLeadItem) {
            blocks.push(makeListItemElement([{ text: "" }]));
          }
          blocks.push(
            ...convertList(
              child.children,
              Boolean(child.ordered),
              child.start ?? 1,
              depth + 1,
            ),
          );
        } else if (child.type === "blockquote") {
          const quoted = convertBlockquoteParagraphs(child.children);
          for (const para of quoted) {
            if (!emittedLeadItem) {
              blocks.push(
                makeListItemElement(para.children as MarkdownLeaf[]),
              );
            } else {
              blocks.push({
                type: KEYS.p,
                indent: depth,
                children: para.children,
              });
            }
          }
        } else if (child.type === "code") {
          const codeLeaves = [makeLeaf(child.value, { code: true })];
          if (!emittedLeadItem) {
            blocks.push(makeListItemElement(codeLeaves));
          } else {
            blocks.push({
              type: KEYS.p,
              indent: depth,
              children: codeLeaves,
            });
          }
        }
      }

      if (!emittedLeadItem) {
        blocks.push(makeListItemElement([{ text: "" }]));
      }
    });

    return blocks;
  }

  function convertBlocks(
    nodes: Array<BlockContent | DefinitionContent>,
  ): TElement[] {
    const blocks: TElement[] = [];

    for (const node of nodes) {
      switch (node.type) {
        case "heading": {
          markFormatted();
          const type =
            node.depth === 1 ? KEYS.h1 : node.depth === 2 ? KEYS.h2 : KEYS.h3;
          blocks.push({
            type,
            children: convertPhrasing(node.children),
          });
          break;
        }
        case "paragraph": {
          blocks.push({
            type: KEYS.p,
            children: convertPhrasing(node.children),
          });
          break;
        }
        case "blockquote": {
          markFormatted();
          blocks.push({
            type: KEYS.blockquote,
            children: convertBlockquoteParagraphs(node.children),
          });
          break;
        }
        case "list": {
          blocks.push(
            ...convertList(
              node.children,
              Boolean(node.ordered),
              node.start ?? 1,
              1,
            ),
          );
          break;
        }
        case "thematicBreak": {
          markFormatted();
          blocks.push({
            type: KEYS.hr,
            children: [{ text: "" }],
          });
          break;
        }
        case "code": {
          const startOffset = node.position?.start?.offset;
          const endOffset = node.position?.end?.offset;
          const rawSlice =
            typeof startOffset === "number" && typeof endOffset === "number"
              ? normalized.slice(startOffset, endOffset)
              : "";
          const isFenced = FENCE_OPEN_RE.test(rawSlice);

          if (isFenced) {
            markFormatted();
            blocks.push({
              type: KEYS.p,
              children: [
                node.value.length > 0
                  ? makeLeaf(node.value, { code: true })
                  : { text: "" },
              ],
            });
          } else {
            // Preserve 4-space indented prose as a regular paragraph rather
            // than silently turning indented text/poetry into monospace code.
            blocks.push({
              type: KEYS.p,
              children: [{ text: rawSlice || node.value }],
            });
          }
          break;
        }
        case "table": {
          blocks.push(...convertTable(node));
          break;
        }
        case "html": {
          blocks.push({
            type: KEYS.p,
            children: [{ text: node.value }],
          });
          break;
        }
        case "definition":
          // Reference link definitions (`[id]: url`) are metadata, not prose.
          break;
        default:
          break;
      }
    }

    return blocks;
  }

  const nodes = convertBlocks(tree.children as Array<BlockContent | DefinitionContent>);
  return { nodes, hasFormatting };
}
