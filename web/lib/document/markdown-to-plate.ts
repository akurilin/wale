import type {
  BlockContent,
  DefinitionContent,
  FootnoteDefinition,
  ListItem,
  PhrasingContent,
  Root,
  Table,
} from "mdast";
import { ElementApi, KEYS, type TElement, type TText } from "platejs";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { normalizeLinkUrl } from "./link-utils";

type LeafMarks = {
  markdownItalic?: "_";
  escapedPunctuation?: true;
  bold?: true;
  italic?: true;
  underline?: true;
  strikethrough?: true;
  code?: true;
  highlight?: true;
};

type MarkdownLeaf = TText & LeafMarks;

type InlineLinkElement = TElement & {
  type: typeof KEYS.link;
  url: string;
  children: MarkdownLeaf[];
};

type InlineNode = MarkdownLeaf | InlineLinkElement;

export type MarkdownParseResult = {
  nodes: TElement[];
  /**
   * True when the input contained actual Markdown syntax (headings, lists,
   * blockquotes, rules, fenced code, tables, links/URLs, inline emphasis/bold/
   * code/strike/highlight), as opposed to plain prose or multi-paragraph text.
   */
  hasFormatting: boolean;
};

const markdownParser = unified().use(remarkParse).use(remarkGfm);

const HIGHLIGHT_RE = /==(?=\S)(.+?)(?<=\S)==/g;
// Stands in for a backslash-escaped `=` (`\=`) while highlights are matched,
// so exported literal text like "a\=\= b" never turns into ==highlight==.
const ESCAPED_EQUALS_SENTINEL = "\uE000";
const ESCAPED_EQUALS_SENTINEL_RE = /\uE000/g;
const ASCII_PUNCTUATION_RE = /[!-/:-@[-`{-~]/;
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

function isMarkdownLeaf(node: InlineNode): node is MarkdownLeaf {
  return !ElementApi.isElement(node);
}

function sameMarks(a: MarkdownLeaf, b: MarkdownLeaf): boolean {
  return (
    a.markdownItalic === b.markdownItalic &&
    a.escapedPunctuation === b.escapedPunctuation &&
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

function normalizeInlineNodes(nodes: InlineNode[]): InlineNode[] {
  const merged: InlineNode[] = [];
  for (const node of nodes) {
    if (isMarkdownLeaf(node)) {
      if (node.text.length === 0) continue;
      const prev = merged.at(-1);
      if (prev && isMarkdownLeaf(prev) && sameMarks(prev, node)) {
        prev.text += node.text;
      } else {
        merged.push({ ...node });
      }
    } else {
      merged.push(node);
    }
  }
  return merged.length > 0 ? merged : [{ text: "" }];
}

function extractLeaves(nodes: InlineNode[]): MarkdownLeaf[] {
  const leaves: MarkdownLeaf[] = [];
  for (const node of nodes) {
    if (isMarkdownLeaf(node)) {
      leaves.push(node);
    } else {
      leaves.push(...node.children);
    }
  }
  return normalizeLeaves(leaves);
}

function makeLeaf(text: string, marks: LeafMarks): MarkdownLeaf {
  return { text, ...marks };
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

/**
 * remark has already turned `\=` into `=` in a text node's value, so rebuild
 * the value from its raw source and mark escaped `=` with a sentinel. Falls
 * back to the plain value if the source holds other encodings (entities).
 */
function maskEscapedEquals(value: string, raw: string | undefined): string {
  if (!raw || !raw.includes("\\=")) return value;
  let masked = "";
  for (let i = 0; i < raw.length; i++) {
    const next = raw[i + 1];
    if (
      raw[i] === "\\" &&
      next !== undefined &&
      ASCII_PUNCTUATION_RE.test(next)
    ) {
      masked += next === "=" ? ESCAPED_EQUALS_SENTINEL : next;
      i++;
    } else {
      masked += raw[i];
    }
  }
  return masked.replace(ESCAPED_EQUALS_SENTINEL_RE, "=") === value
    ? masked
    : value;
}

function unmaskEscapedEquals(leaves: MarkdownLeaf[]): MarkdownLeaf[] {
  for (const leaf of leaves) {
    leaf.text = leaf.text.replace(ESCAPED_EQUALS_SENTINEL_RE, "=");
  }
  return leaves;
}

function splitTextWithHighlights(
  value: string,
  marks: LeafMarks,
  markFormatted: () => void,
  raw?: string,
): MarkdownLeaf[] {
  if (marks.code || !value.includes("==")) {
    return [makeLeaf(value, marks)];
  }
  return unmaskEscapedEquals(
    splitUnescapedHighlights(
      maskEscapedEquals(value, raw),
      marks,
      markFormatted,
    ),
  );
}

function splitUnescapedHighlights(
  text: string,
  marks: LeafMarks,
  markFormatted: () => void,
): MarkdownLeaf[] {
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

function collectDefinitions(
  nodes: Array<BlockContent | DefinitionContent>,
  out: Map<string, string>,
): void {
  for (const node of nodes) {
    if (node.type === "definition") {
      out.set(node.identifier.toLowerCase(), node.url);
    } else if ("children" in node && Array.isArray(node.children)) {
      collectDefinitions(
        node.children as Array<BlockContent | DefinitionContent>,
        out,
      );
    }
  }
}

/**
 * Parses a Markdown string into Wale-compatible Plate v53 elements.
 *
 * Uses CommonMark + GFM (`remark-parse` + `remark-gfm`) plus Wale's `==highlight==`
 * syntax, and reports whether any actual Markdown formatting was detected so
 * plain-text pastes without Markdown syntax preserve native editor behavior.
 */
export function parseMarkdownToPlate(
  markdown: string,
  bundle?: {
    imageIds: ReadonlyMap<string, string>;
    references: ReadonlyMap<string, { url: string; shortcode: string }>;
  },
): MarkdownParseResult {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (normalized.trim().length === 0) {
    return { nodes: [], hasFormatting: false };
  }

  const tree = markdownParser.parse(normalized) as Root;
  const definitions = new Map<string, string>();
  collectDefinitions(
    tree.children as Array<BlockContent | DefinitionContent>,
    definitions,
  );

  let hasFormatting = false;
  const markFormatted = () => {
    hasFormatting = true;
  };

  // Positions refer to the normalized input. Keep only formatting where the
  // editor has a native representation for the content.
  function sourceOf(node: { position?: Root["position"] }) {
    return node.position
      ? normalized.slice(node.position.start.offset, node.position.end.offset)
      : "";
  }

  function paragraphChildren(
    node: Extract<BlockContent, { type: "paragraph" | "heading" }>,
  ) {
    const children = convertPhrasing(node.children);
    const spaces = bundle && sourceOf(node).match(/[ \t]+$/)?.[0];
    if (spaces) children.push({ text: spaces });
    return children;
  }

  function buildLinkOrFallback(
    rawUrl: string | undefined,
    childrenNodes: PhrasingContent[],
    marks: LeafMarks,
    link?: Extract<PhrasingContent, { type: "link" }>,
  ): InlineNode[] {
    const childInline = convertPhrasing(childrenNodes, marks);
    const reference = rawUrl ? bundle?.references.get(rawUrl) : undefined;
    const safeUrl =
      reference?.url ?? (rawUrl ? normalizeLinkUrl(rawUrl) : null);

    if (!safeUrl) {
      return childInline;
    }

    markFormatted();
    const linkLeaves = extractLeaves(childInline);
    const hasLabel = linkLeaves.some((leaf) => leaf.text.length > 0);
    return [
      {
        type: KEYS.link,
        url: safeUrl,
        ...(link?.title && { title: link.title }),
        ...(bundle &&
          link &&
          sourceOf(link) === safeUrl && { markdownBare: true }),
        ...(reference && { hugoReference: reference }),
        children: hasLabel ? linkLeaves : [makeLeaf(safeUrl, marks)],
      },
    ];
  }

  function convertPhrasing(
    nodes: PhrasingContent[],
    baseMarks: LeafMarks = {},
  ): InlineNode[] {
    const out: InlineNode[] = [];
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
          const start = node.position?.start.offset;
          const end = node.position?.end.offset;
          const raw =
            start !== undefined && end !== undefined
              ? normalized.slice(start, end)
              : undefined;
          // Preserve intentional escapes such as 2025\. without exposing
          // backslashes in the editor. Entities still use remark's decoded text.
          if (bundle && raw?.includes("\\")) {
            const pieces = raw.split(/\\([!-/:-@[-`{-~])/);
            if (pieces.join("") === node.value) {
              pieces.forEach((part, index) => {
                if (index % 2)
                  out.push(
                    makeLeaf(part, { ...marks, escapedPunctuation: true }),
                  );
                else if (part)
                  out.push(
                    ...splitTextWithHighlights(part, marks, markFormatted),
                  );
              });
              break;
            }
          }
          out.push(
            ...splitTextWithHighlights(node.value, marks, markFormatted, raw),
          );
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
            ...convertPhrasing(node.children, {
              ...marks,
              italic: true,
              ...(bundle &&
                sourceOf(node).startsWith("_") && {
                  markdownItalic: "_" as const,
                }),
            }),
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
          out.push(makeLeaf(bundle ? "  \n" : "\n", marks));
          break;
        }
        case "link": {
          out.push(
            ...buildLinkOrFallback(node.url, node.children, marks, node),
          );
          break;
        }
        case "linkReference": {
          const resolvedUrl = definitions.get(node.identifier.toLowerCase());
          out.push(...buildLinkOrFallback(resolvedUrl, node.children, marks));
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
        case "footnoteReference": {
          const label = node.label || node.identifier;
          out.push(makeLeaf(`[^${label}]`, marks));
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
          const fallback = node as { value?: unknown; children?: unknown };
          if (typeof fallback.value === "string") {
            out.push(makeLeaf(fallback.value, marks));
          } else if (Array.isArray(fallback.children)) {
            out.push(
              ...convertPhrasing(fallback.children as PhrasingContent[], marks),
            );
          }
          break;
        }
      }
    }

    return normalizeInlineNodes(out);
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
          const listBlocks = convertList(
            child.children,
            Boolean(child.ordered),
            child.start ?? 1,
            1,
          );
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
      const rowNodes: InlineNode[] = [];
      const rowMarks: LeafMarks = rowIndex === 0 ? { bold: true } : {};

      row.children.forEach((cell, cellIndex) => {
        if (cellIndex > 0) {
          rowNodes.push(makeLeaf(" | ", rowMarks));
        }
        rowNodes.push(...convertPhrasing(cell.children, rowMarks));
      });

      return {
        type: KEYS.p,
        children: normalizeInlineNodes(rowNodes),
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

      const makeListItemElement = (children: InlineNode[]): TElement => {
        const inlineChildren =
          taskPrefix && !emittedLeadItem
            ? normalizeInlineNodes([{ text: taskPrefix }, ...children])
            : children;

        const el: TElement = {
          type: KEYS.p,
          indent: depth,
          listStyleType,
          children: inlineChildren,
        };

        if (bundle && depth === 1) {
          const offset = item.position?.start.offset ?? 0;
          const lineStart = normalized.lastIndexOf("\n", offset - 1) + 1;
          const marker = normalized
            .slice(lineStart, item.position?.end.offset)
            .match(/^ *(?:[-*+]|\d+[.)]) +/)?.[0];
          if (marker) el.markdownMarker = marker;
          // Keep the blank line between loose items or consecutive lists.
          if (normalized.slice(lineStart - 2, lineStart) === "\n\n") {
            el.markdownGap = "\n\n";
          }
        }
        if (ordered && itemIndex === 0 && start > 1) {
          el.listStart = start;
          el.listRestart = start;
        }

        emittedLeadItem = true;
        return el;
      };

      for (const child of item.children) {
        if (child.type === "paragraph" || child.type === "heading") {
          const inlineChildren = paragraphChildren(child);
          if (!emittedLeadItem) {
            blocks.push(makeListItemElement(inlineChildren));
          } else {
            blocks.push({
              type: KEYS.p,
              indent: depth,
              children: inlineChildren,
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
              blocks.push(makeListItemElement(para.children as InlineNode[]));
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

  function convertFootnoteDefinition(node: FootnoteDefinition): TElement[] {
    markFormatted();
    const label = node.label || node.identifier;
    const prefix = `[^${label}]: `;
    const innerBlocks = convertBlocks(
      node.children as Array<BlockContent | DefinitionContent>,
    );

    if (innerBlocks.length === 0) {
      return [{ type: KEYS.p, children: [{ text: `[^${label}]:` }] }];
    }

    const [first, ...rest] = innerBlocks;
    const result: TElement[] = [];

    if (first.type === KEYS.p && !first.listStyleType) {
      result.push({
        ...first,
        children: normalizeInlineNodes([
          { text: prefix },
          ...(first.children as InlineNode[]),
        ]),
      });
    } else {
      result.push({ type: KEYS.p, children: [{ text: `[^${label}]:` }] });
      const firstIndent =
        typeof first.indent === "number" ? first.indent + 1 : 1;
      result.push({ ...first, indent: firstIndent });
    }

    for (const block of rest) {
      if (block.type === KEYS.hr) {
        result.push(block);
      } else {
        const nextIndent =
          typeof block.indent === "number" ? block.indent + 1 : 1;
        result.push({ ...block, indent: nextIndent });
      }
    }

    return result;
  }

  function convertBlocks(
    nodes: Array<BlockContent | DefinitionContent>,
  ): TElement[] {
    const blocks: TElement[] = [];

    for (const [index, node] of nodes.entries()) {
      // Tables, indented code and HTML comment blocks have no equivalent
      // rich block in Wale. Edit their syntax directly in a single paragraph.
      if (
        bundle &&
        (node.type === "table" ||
          node.type === "html" ||
          (node.type === "code" && !FENCE_OPEN_RE.test(sourceOf(node))))
      ) {
        const gap = normalized.slice(
          nodes[index - 1]?.position?.end.offset ?? 0,
          node.position?.start.offset,
        );
        blocks.push({
          type: KEYS.p,
          markdownLiteral: true,
          ...(index &&
            gap !== "\n\n" &&
            /^\s+$/.test(gap) && { markdownGap: gap }),
          children: [{ text: sourceOf(node) }],
        });
        markFormatted();
        continue;
      }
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
          // Imported page bundles supply persisted images for standalone blocks.
          const first = node.children[0];
          if (
            first?.type === "image" &&
            node.children.length === 1 &&
            bundle?.imageIds.has(first.url)
          ) {
            blocks.push({
              type: "img",
              assetId: bundle.imageIds.get(first.url),
              alt: first.alt ?? "",
              caption: first.title ?? "",
              children: [{ text: "" }],
            });
            markFormatted();
            break;
          }
          blocks.push({
            type: KEYS.p,
            children: paragraphChildren(node),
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
        case "footnoteDefinition": {
          blocks.push(...convertFootnoteDefinition(node));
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

  const nodes = convertBlocks(
    tree.children as Array<BlockContent | DefinitionContent>,
  );
  return { nodes, hasFormatting };
}
