import { isValidAssetId } from "@/lib/assets/types";
import {
  getNodeText,
  isTextLeaf,
  type PlateBlock,
  type PlateLeaf,
  type PlateNode,
  type PlateValue,
} from "./plate-doc";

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
  return alt.replace(/\r?\n+/g, " ").replace(/([\\[\]])/g, "\\$1").trim();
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
  if (
    img.caption.trim().length > 0 &&
    img.caption.trim() !== img.alt.trim()
  ) {
    parts.push(img.caption.trim());
  }
  return parts.length > 0 ? `[Image: ${parts.join(" — ")}]` : "[Image]";
}

function renderLeaf(leaf: PlateLeaf): string {
  if (!leaf.text) return "";
  let out = leaf.text;
  if (leaf.code) {
    out = `\`${out.replace(/`/g, "\\`")}\``;
  } else {
    if (leaf.bold && leaf.italic) {
      out = `***${out}***`;
    } else if (leaf.bold) {
      out = `**${out}**`;
    } else if (leaf.italic) {
      out = `*${out}*`;
    }
    if (leaf.strikethrough) {
      out = `~~${out}~~`;
    }
  }
  return out;
}

function renderInline(nodes: PlateNode[] | undefined): string {
  if (!Array.isArray(nodes)) return "";
  return nodes
    .map((node) => {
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
          return `${leading}[${trimmed}](${rawUrl})${trailing}`;
        }
      }
      if ("children" in node && Array.isArray(node.children)) {
        return renderInline(node.children as PlateNode[]);
      }
      return "";
    })
    .join("");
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

  const inline = renderInline(block.children);

  if (block.listStyleType) {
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
      return inline
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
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
      parts.push(prevWasList && currIsList ? "\n" : "\n\n");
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
