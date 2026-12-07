import {
  getNodeText,
  isTextLeaf,
  type PlateBlock,
  type PlateLeaf,
  type PlateNode,
  type PlateValue,
} from "./plate-doc";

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

function renderBlock(block: PlateBlock): string {
  if (block.type === "hr") {
    return "---";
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
    case "blockquote": {
      const hasNestedBlocks = (block.children ?? []).some(
        (child) =>
          !isTextLeaf(child) &&
          "type" in child &&
          child.type !== "a" &&
          "children" in child &&
          Array.isArray(child.children),
      );
      if (hasNestedBlocks) {
        const paragraphs: string[] = [];
        let pendingInlines: PlateNode[] = [];
        const flushPending = () => {
          if (pendingInlines.length === 0) return;
          const text = renderInline(pendingInlines);
          if (text.length > 0) {
            paragraphs.push(text);
          }
          pendingInlines = [];
        };

        for (const child of block.children ?? []) {
          if (
            !isTextLeaf(child) &&
            "type" in child &&
            child.type !== "a" &&
            "children" in child &&
            Array.isArray(child.children)
          ) {
            flushPending();
            paragraphs.push(renderInline(child.children as PlateNode[]));
          } else {
            pendingInlines.push(child);
          }
        }
        flushPending();

        return paragraphs
          .map((para) =>
            para
              .split("\n")
              .map((line) => (line.length > 0 ? `> ${line}` : ">"))
              .join("\n"),
          )
          .join("\n>\n");
      }
      return inline
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    }
    default:
      return inline;
  }
}

const FOOTNOTE_DEF_RE = /^\[\^[^\]\s]+\]:/;

/** Serializes a Plate document into clean, human-readable Markdown for backups. */
export function plateDocToMarkdown(doc: PlateValue, title?: string): string {
  const parts: string[] = [];
  let inFootnote = false;

  for (let i = 0; i < doc.length; i++) {
    const block = doc[i];
    let rendered = renderBlock(block);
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

    const prevIsList = i > 0 && Boolean(doc[i - 1].listStyleType);
    const currIsList = Boolean(block.listStyleType);
    if (i > 0) {
      parts.push(prevIsList && currIsList ? "\n" : "\n\n");
    }
    parts.push(rendered);
  }

  const body = parts.join("").trimEnd();
  if (title && !doc[0]?.type?.startsWith("h1")) {
    return `# ${title}\n\n${body}\n`;
  }
  return `${body}\n`;
}
