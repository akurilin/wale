import { getHugoReference } from "./hugo-reference";
import { isValidAssetId } from "@/lib/assets/types";
import type { PlateBlock, PlateLeaf, PlateNode, PlateValue } from "./plate-doc";
import { getNodeText, isTextLeaf } from "./plate-text";

export type ImageBlockContext = {
  assetId: string;
  alt: string;
  caption: string;
  width?: number;
  height?: number;
};

export type ResolvedMarkdownImage =
  | string
  | {
      src: string;
      alt?: string;
      title?: string;
    }
  | null;

export type PlateToMarkdownOptions = {
  /** Optional document title prepended as `# title` if doc doesn't start with an H1. */
  title?: string;
  /**
   * Resolves a Plate `img` block to Markdown or plain text. When omitted, a
   * concise text placeholder (`[Image: ...]`) is emitted so AI assistants and
   * version history previews understand the image without raw paths.
   */
  resolveImage?: (img: ImageBlockContext) => ResolvedMarkdownImage;
};

function escapeMarkdownAlt(alt: string): string {
  return alt
    .replace(/\r?\n+/g, " ")
    .replace(/([\\[\]])/g, "\\$1")
    .trim();
}

function escapeMarkdownTitle(title: string): string {
  return title
    .replace(/\r?\n+/g, " ")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .trim();
}

function formatMarkdownDestination(src: string): string {
  if (/[\s()<>]/.test(src)) {
    return `<${src}>`;
  }
  return src;
}

/** Formats a standard Markdown image (`![alt](src)` or `![alt](src "title")`). */
export function formatMarkdownImage({
  src,
  alt = "",
  title,
}: {
  src: string;
  alt?: string;
  title?: string;
}): string {
  const safeAlt = escapeMarkdownAlt(alt);
  const safeSrc = formatMarkdownDestination(src);
  const safeTitle = title ? escapeMarkdownTitle(title) : "";
  if (safeTitle.length > 0) {
    return `![${safeAlt}](${safeSrc} "${safeTitle}")`;
  }
  return `![${safeAlt}](${safeSrc})`;
}

function defaultResolveImage(img: ImageBlockContext): string {
  const parts: string[] = [];
  if (img.alt.trim().length > 0) parts.push(img.alt.trim());
  if (img.caption.trim().length > 0 && img.caption.trim() !== img.alt.trim()) {
    parts.push(img.caption.trim());
  }
  return parts.length > 0 ? `[Image: ${parts.join(" — ")}]` : "[Image]";
}

// Literal text must not be re-read as Markdown when the export is rendered
// (Hugo) or parsed back. Footnote markers (`[^1]`, `[^1]:`) are the one
// deliberate passthrough: writers type them as text and expect real footnotes.
const FOOTNOTE_MARKER_RE = /(\[\^[^\]\s]+\])/;
// Always-special inline characters: escapes, emphasis, code, links, strike.
const ALWAYS_ESCAPED_RE = /[\\*`[\]~]/g;
// `_` only opens/closes emphasis at a word boundary (`snake_case` is safe).
const BOUNDARY_UNDERSCORE_RE = /(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu;
// `==` is Wale's highlight syntax; a lone `=` is plain text.
const HIGHLIGHT_RUN_RE = /={2,}/g;

/** Backslash-escapes characters that would otherwise become inline Markdown. */
function escapeInlineText(text: string): string {
  return text
    .split(FOOTNOTE_MARKER_RE)
    .map((part, i) =>
      // Odd indexes are the captured footnote markers: keep them verbatim
      i % 2 === 1
        ? part
        : part
            .replace(ALWAYS_ESCAPED_RE, (ch) => `\\${ch}`)
            .replace(BOUNDARY_UNDERSCORE_RE, "\\_")
            .replace(HIGHLIGHT_RUN_RE, (run) => "\\=".repeat(run.length)),
    )
    .join("");
}

// Line starts that CommonMark reads as block syntax: bullets (`- `), ATX
// headings (`# `), blockquotes (`>`), ordered items (`2024. `), and thematic
// breaks (`***`). E.g. a paragraph "2024. What a year" must not become a list.
const BLOCK_MARKER_LINE_RE =
  /^(\s*)(?:([-+*])(?=\s|$)|(#{1,6})(?=\s|$)|(>)|(\d{1,9})([.)])(?=\s|$)|([-_*])(?=(?:\s*[-_*]){2,}\s*$))/;

/** Escapes a leading block marker on every line of a block's inline text. */
function escapeBlockMarkers(inline: string): string {
  return inline
    .split("\n")
    .map((line) =>
      line.replace(
        BLOCK_MARKER_LINE_RE,
        (_m, indent: string, bullet, hashes, quote, digits, delim, rule) => {
          if (bullet) return `${indent}\\${bullet}`;
          if (hashes) return `${indent}\\${hashes}`;
          if (quote) return `${indent}\\>`;
          if (digits) return `${indent}${digits}\\${delim}`;
          return `${indent}\\${rule}`;
        },
      ),
    )
    .join("\n");
}

/**
 * Wraps text in a code span whose fence is longer than any backtick run
 * inside it (CommonMark has no escapes inside code spans), e.g. a`b → ``a`b``.
 */
function renderCodeSpan(text: string): string {
  const longestRun = Math.max(
    0,
    ...(text.match(/`+/g) ?? []).map((r) => r.length),
  );
  const fence = "`".repeat(longestRun + 1);
  // A space keeps a leading/trailing backtick from merging into the fence
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return `${fence}${pad}${text}${pad}${fence}`;
}

function renderLeaf(leaf: PlateLeaf): string {
  if (!leaf.text) return "";
  // Delimiters must hug non-space text (`**a** `, not `**a **`) or CommonMark
  // won't treat them as emphasis, so edge whitespace goes outside the marks.
  const [, leading, core, trailing] = leaf.text.match(
    /^(\s*)([\s\S]*?)(\s*)$/,
  )!;
  if (!core) return leaf.text;

  let out = leaf.code
    ? renderCodeSpan(core)
    : leaf.markdownLiteral
      ? core
      : escapeInlineText(core);
  if (leaf.escapedPunctuation) out = core.replace(/[!-/:-@[-`{-~]/g, "\\$&");
  if (leaf.bold && leaf.italic) {
    out = `***${out}***`;
  } else if (leaf.bold) {
    out = `**${out}**`;
  } else if (leaf.italic) {
    const marker = leaf.markdownItalic === "_" ? "_" : "*";
    out = marker + out + marker;
  }
  if (leaf.strikethrough) {
    out = `~~${out}~~`;
  }
  return `${leading}${out}${trailing}`;
}

function renderInline(nodes: PlateNode[] | undefined): string {
  if (!Array.isArray(nodes)) return "";
  // A single emphasis span can cross links and nested marks. Peel off
  // the common mark first so spaces inside that span stay inside it.
  const visible = nodes.filter((node) => !isTextLeaf(node) || node.text);
  const parts: string[] = [];
  for (let i = 0; i < visible.length; ) {
    const first = visible[i];
    let end = i + 1;
    for (const mark of ["italic", "bold"] as const) {
      const marked = (node: PlateNode) =>
        isTextLeaf(node)
          ? node[mark]
          : node.type === "a" &&
            node.children.length > 0 &&
            node.children.every((child) => child[mark]);
      if (!marked(first)) continue;
      while (end < visible.length && marked(visible[end])) end++;
      if (end === i + 1) continue;
      const inner = visible
        .slice(i, end)
        .map((node) =>
          isTextLeaf(node)
            ? { ...node, [mark]: false }
            : {
                ...node,
                children: node.children.map((child) => ({
                  ...child,
                  [mark]: false,
                })),
              },
        );
      const marker =
        mark === "bold" ? "**" : first.markdownItalic === "_" ? "_" : "*";
      const text = renderInline(inner);
      parts.push(
        text.replace(
          /^(\s*)([\s\S]*?)(\s*)$/,
          (_, before, core, after) => before + marker + core + marker + after,
        ),
      );
      break;
    }
    if (end === i + 1) parts.push(renderInlineNode(first));
    i = end;
  }
  return parts.join("");
}

function renderInlineNode(node: PlateNode): string {
  if (isTextLeaf(node)) return renderLeaf(node);
  if (
    "type" in node &&
    node.type === "a" &&
    "children" in node &&
    Array.isArray(node.children)
  ) {
    const rawUrl = (node as Record<string, unknown>).url;
    if (typeof rawUrl === "string") {
      const label = renderInline(node.children as PlateNode[]);
      const leading = label.match(/^\s+/)?.[0] ?? "";
      const trailing = label.match(/\s+$/)?.[0] ?? "";
      const trimmed = label.slice(
        leading.length,
        label.length - trailing.length,
      );
      if (!trimmed) return label;
      if (node.markdownBare && label === rawUrl && !node.title) return rawUrl;
      const title =
        typeof node.title === "string"
          ? ' "' + escapeMarkdownTitle(node.title) + '"'
          : "";
      const destination = getHugoReference(node)?.shortcode ?? rawUrl;
      return `${leading}[${trimmed}](${destination}${title})${trailing}`;
    }
  }
  if ("children" in node && Array.isArray(node.children)) {
    return renderInline(node.children as PlateNode[]);
  }
  return "";
}

/**
 * Splits a quote into its paragraphs. Pasted Markdown quotes keep each
 * paragraph as a nested `p`, e.g. the archetype's quote and its attribution:
 *   > Opening quote goes here.
 *   >
 *   > —Author Name
 * Rendering them inline would glue "here.—Author" into one line.
 */
function quoteParagraphs(children: PlateNode[] | undefined): string[] {
  const paragraphs: string[] = [];
  let inlines: PlateNode[] = [];
  const flush = () => {
    if (inlines.length) paragraphs.push(renderInline(inlines));
    inlines = [];
  };
  for (const child of children ?? []) {
    const isNestedBlock =
      !isTextLeaf(child) &&
      "type" in child &&
      child.type !== "a" &&
      "children" in child;
    if (!isNestedBlock) {
      inlines.push(child);
      continue;
    }
    flush();
    paragraphs.push(renderInline(child.children as PlateNode[]));
  }
  flush();
  const nonEmpty = paragraphs.filter((para) => para.trim().length > 0);
  return nonEmpty.length ? nonEmpty : [""];
}

function renderImageBlock(
  block: PlateBlock,
  resolveImage: (img: ImageBlockContext) => ResolvedMarkdownImage,
): string | null {
  if (!isValidAssetId(block.assetId)) return null;
  const ctx: ImageBlockContext = {
    assetId: block.assetId,
    alt: typeof block.alt === "string" ? block.alt : "",
    caption: typeof block.caption === "string" ? block.caption : "",
    width: typeof block.width === "number" ? block.width : undefined,
    height: typeof block.height === "number" ? block.height : undefined,
  };
  const resolved = resolveImage(ctx);
  if (resolved === null) return null;
  if (typeof resolved === "string") return resolved;
  return formatMarkdownImage({
    src: resolved.src,
    alt: resolved.alt ?? ctx.alt,
    title: resolved.title ?? (ctx.caption.trim() || undefined),
  });
}

function renderBlock(
  block: PlateBlock,
  resolveImage: (img: ImageBlockContext) => ResolvedMarkdownImage,
): string | null {
  if (block.type === "p" && block.markdownLiteral) {
    // Literal syntax is the editable text itself. Keep newly applied marks
    // and links when the author formats part of a table or comment.
    return renderInline(
      block.children.map((child) =>
        isTextLeaf(child) ? { ...child, markdownLiteral: true } : child,
      ),
    );
  }
  if (block.type === "hr") {
    return "---";
  }

  if (block.type === "img") {
    return renderImageBlock(block, resolveImage);
  }

  if (block.type === "code_block") {
    const lang = typeof block.lang === "string" ? block.lang : "";
    const lines = (block.children ?? []).map((child) => getNodeText(child));
    return `\`\`\`${lang}\n${lines.join("\n")}\n\`\`\``;
  }

  const inline = escapeBlockMarkers(renderInline(block.children));

  if (block.listStyleType) {
    const marker = block.markdownMarker;
    if (
      typeof marker === "string" &&
      block.indent === 1 &&
      (block.listStyleType === "decimal"
        ? /^ *\d+[.)] +$/
        : /^ *[-*+] +$/
      ).test(marker)
    ) {
      return marker + inline;
    }
    const depth = Math.max(0, (block.indent ?? 1) - 1);
    const pad = "  ".repeat(depth);
    if (block.listStyleType === "decimal") {
      return `${pad}1. ${inline}`;
    }
    if (block.listStyleType === "todo") {
      return `${pad}- [${block.checked ? "x" : " "}] ${inline}`;
    }
    return `${pad}- ${inline}`;
  }

  switch (block.type) {
    case "h1":
      return `# ${inline}`;
    case "h2":
      return `## ${inline}`;
    case "h3":
      return `### ${inline}`;
    case "blockquote":
      return quoteParagraphs(block.children)
        .map((para) =>
          escapeBlockMarkers(para)
            .split("\n")
            .map((line) => (line ? `> ${line}` : ">"))
            .join("\n"),
        )
        .join("\n>\n");
    default:
      return inline;
  }
}

const FOOTNOTE_DEF_RE = /^\[\^[^\]\s]+\]:/;

/**
 * Serializes a Plate document into clean, human-readable Markdown for backups,
 * AI context, and publishing exports. Accepts either a legacy `title` string or
 * an options object with an optional `resolveImage` callback.
 */
export function plateDocToMarkdown(
  doc: PlateValue,
  titleOrOptions?: string | PlateToMarkdownOptions,
): string {
  const options: PlateToMarkdownOptions =
    typeof titleOrOptions === "string"
      ? { title: titleOrOptions }
      : (titleOrOptions ?? {});
  const resolveImage = options.resolveImage ?? defaultResolveImage;

  const parts: string[] = [];
  let inFootnote = false;
  let prevWasList = false;

  for (let i = 0; i < doc.length; i++) {
    const block = doc[i];
    let rendered = renderBlock(block, resolveImage);
    if (rendered === null) continue;

    const isFootnoteStart =
      block.type === "p" &&
      !block.listStyleType &&
      FOOTNOTE_DEF_RE.test(rendered);

    if (isFootnoteStart) {
      inFootnote = true;
    } else if (inFootnote && !block.listStyleType && (block.indent ?? 0) > 0) {
      rendered = rendered
        .split("\n")
        .map((line) => (line.length > 0 ? `    ${line}` : line))
        .join("\n");
    } else if (inFootnote && block.listStyleType && (block.indent ?? 1) > 1) {
      const nestedDepth = Math.max(0, (block.indent ?? 2) - 2);
      const pad = `    ${"  ".repeat(nestedDepth)}`;
      const inline = renderInline(block.children);
      if (block.listStyleType === "decimal") {
        rendered = `${pad}1. ${inline}`;
      } else if (block.listStyleType === "todo") {
        rendered = `${pad}- [${block.checked ? "x" : " "}] ${inline}`;
      } else {
        rendered = `${pad}- ${inline}`;
      }
    } else {
      inFootnote = false;
    }

    const currIsList = Boolean(block.listStyleType);
    if (parts.length > 0) {
      const gap = block.markdownGap;
      parts.push(
        typeof gap === "string" && /^\s+$/.test(gap)
          ? gap
          : prevWasList && currIsList
            ? "\n"
            : "\n\n",
      );
    }
    parts.push(rendered);
    prevWasList = currIsList;
  }

  const body = parts.join("").trimEnd();
  if (options.title && !doc[0]?.type?.startsWith("h1")) {
    return `# ${options.title}\n\n${body}\n`;
  }
  return body.length > 0 ? `${body}\n` : "";
}
