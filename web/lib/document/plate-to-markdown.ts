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
    case "blockquote":
      return inline
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    default:
      return inline;
  }
}

/** Serializes a Plate document into clean, human-readable Markdown for backups. */
export function plateDocToMarkdown(doc: PlateValue, title?: string): string {
  const parts: string[] = [];
  for (let i = 0; i < doc.length; i++) {
    const block = doc[i];
    const rendered = renderBlock(block);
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
