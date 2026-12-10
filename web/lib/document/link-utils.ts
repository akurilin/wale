import {
  ElementApi,
  KEYS,
  PathApi,
  RangeApi,
  TextApi,
  type Point,
  type SlateEditor,
  type TElement,
  type TRange,
  type TText,
} from "platejs";

export type LinkNode = TElement & {
  type: typeof KEYS.link;
  url: string;
};

const SAFE_PROTOCOL_RE = /^(https?:|mailto:|tel:)/i;
const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const BARE_DOMAIN_RE =
  /^(?:www\.)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+(?:[/:?#][^\s]*)?$/;
const STANDALONE_URL_RE = /^(?:https?:\/\/[^\s<>()[\]]+|mailto:[^\s@]+@[^\s@]+)$/i;

/**
 * Normalizes and validates user-entered or pasted link URLs.
 *
 * - Accepts `http:`, `https:`, `mailto:`, `tel:`, and relative `/...` or `#...`.
 * - Auto-prefixes `https://` for bare domains (e.g. `example.com/docs`) and
 *   `mailto:` for email addresses so Cmd+K feels like Google Docs and Notion.
 * - Rejects unsafe protocols such as `javascript:` or `data:`.
 */
export function normalizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  if (trimmed.startsWith("/") || trimmed.startsWith("#")) {
    return trimmed;
  }

  if (SAFE_PROTOCOL_RE.test(trimmed)) {
    if (/^https?:/i.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return null;
        }
        return trimmed;
      } catch {
        return null;
      }
    }
    return trimmed;
  }

  // Reject any other explicit scheme (e.g. javascript:, data:, vbscript:)
  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    return null;
  }

  if (EMAIL_RE.test(trimmed)) {
    return `mailto:${trimmed}`;
  }

  if (BARE_DOMAIN_RE.test(trimmed)) {
    const candidate = `https://${trimmed}`;
    try {
      new URL(candidate);
      return candidate;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * If `text` is a single standalone URL (e.g. copied from the browser address
 * bar), returns its normalized form; otherwise returns `null`.
 */
export function extractStandaloneUrl(text: string): string | null {
  const trimmed = text.trim();
  if (!STANDALONE_URL_RE.test(trimmed)) return null;
  return normalizeLinkUrl(trimmed);
}

/** Formats a URL cleanly for compact display in the link preview pill. */
export function formatDisplayUrl(url: string): string {
  return url
    .replace(/^mailto:/i, "")
    .replace(/^https?:\/\//i, "")
    .replace(/^www\./i, "")
    .replace(/\/$/, "");
}

export function isLinkElement(node: unknown): node is LinkNode {
  return (
    ElementApi.isElement(node) &&
    node.type === KEYS.link &&
    typeof (node as { url?: unknown }).url === "string"
  );
}

/** Finds the enclosing link element entry at the given location (or current selection). */
export function getLinkAbove(
  editor: SlateEditor,
  at?: TRange | null,
): [LinkNode, number[]] | undefined {
  const location = at ?? editor.selection;
  if (!location) return undefined;

  return editor.api.above<LinkNode>({
    at: location,
    match: (n) => isLinkElement(n),
  });
}

/** Moves the cursor cleanly right after the inline link at `linkPath`. */
export function selectAfterLink(editor: SlateEditor, linkPath: number[]): void {
  const nextPath = PathApi.next(linkPath);
  if (editor.api.hasPath(nextPath)) {
    const start = editor.api.start(nextPath);
    if (start) {
      editor.tf.select(start);
      return;
    }
  }
  const after = editor.api.after(linkPath);
  if (after) {
    editor.tf.select(after);
  } else {
    editor.tf.select(editor.api.end(linkPath));
  }
}

/**
 * Shrinks an expanded range to exclude leading and trailing whitespace so
 * double-click selections (e.g. `"Photoshop "`) don't wrap stray spaces inside
 * a link element.
 */
function trimRangeWhitespace(editor: SlateEditor, range: TRange): TRange {
  if (RangeApi.isCollapsed(range)) return range;
  const [start, end] = RangeApi.edges(range);
  let firstNonWs: Point | null = null;
  let lastNonWs: Point | null = null;

  for (const [leaf, path] of editor.api.nodes<TText>({
    at: range,
    match: (n) => TextApi.isText(n),
  })) {
    const from = PathApi.equals(path, start.path) ? start.offset : 0;
    const to = PathApi.equals(path, end.path) ? end.offset : leaf.text.length;
    const slice = leaf.text.slice(from, to);

    for (let i = 0; i < slice.length; i++) {
      if (!/\s/.test(slice[i])) {
        if (!firstNonWs) {
          firstNonWs = { path, offset: from + i };
        }
        lastNonWs = { path, offset: from + i + 1 };
      }
    }
  }

  if (!firstNonWs || !lastNonWs) return range;
  return { anchor: firstNonWs, focus: lastNonWs };
}

/** Removes the link wrapper while keeping its text and inline marks intact. */
export function unwrapLink(editor: SlateEditor, at?: TRange | number[]): void {
  const target = at ?? editor.selection;
  if (!target) return;

  editor.tf.unwrapNodes({
    at: target,
    match: (n) => isLinkElement(n),
    split: true,
  });
}

/**
 * Inserts or updates a link at `range` (defaults to `editor.selection`).
 *
 * - If inside an existing link, updates its URL (and text if modified).
 * - If text is selected, wraps the selection in a link while preserving inline
 *   marks (or replaces text if the user edited the display text).
 * - If selection is collapsed in plain text, inserts a new inline link node.
 */
export function upsertLink(
  editor: SlateEditor,
  options: {
    url: string;
    hugoReference?: { url: string; shortcode: string } | null;
    text?: string;
    at?: TRange | null;
  },
): boolean {
  const normalizedUrl = normalizeLinkUrl(options.url);
  if (!normalizedUrl) return false;

  const linkProps = {
    url: normalizedUrl,
    ...(options.hugoReference && { hugoReference: options.hugoReference }),
  };

  const targetRange = options.at ?? editor.selection;
  if (!targetRange) return false;

  const desiredText = options.text?.trim();
  const existingEntry = getLinkAbove(editor, targetRange);

  editor.tf.withoutNormalizing(() => {
    editor.tf.select(targetRange);

    if (existingEntry) {
      const [existingNode, linkPath] = existingEntry;
      const currentText = editor.api.string(linkPath);
      const nextText = desiredText && desiredText.length > 0 ? desiredText : currentText;

      if (nextText !== currentText) {
        const firstTextLeaf = existingNode.children.find(
          (child): child is { text: string } & Record<string, unknown> =>
            typeof child === "object" &&
            child !== null &&
            "text" in child &&
            typeof (child as { text?: unknown }).text === "string",
        );
        const preservedMarks: Record<string, unknown> = {};
        if (firstTextLeaf) {
          for (const [key, value] of Object.entries(firstTextLeaf)) {
            if (key !== "text" && value !== undefined) {
              preservedMarks[key] = value;
            }
          }
        }
        editor.tf.replaceNodes(
          {
            ...existingNode,
            type: KEYS.link,
            ...linkProps,
            children: [{ ...preservedMarks, text: nextText }],
          },
          { at: linkPath },
        );
      } else {
        editor.tf.setNodes(linkProps, { at: linkPath });
      }
      if (existingNode.hugoReference && !options.hugoReference) {
        editor.tf.unsetNodes("hugoReference", { at: linkPath });
      }
      selectAfterLink(editor, linkPath);
      return;
    }

    const isExpanded = !RangeApi.isCollapsed(targetRange);
    if (isExpanded) {
      const wrapRange = trimRangeWhitespace(editor, targetRange);
      const selectedText = editor.api.string(wrapRange);
      const textChanged =
        Boolean(desiredText) && desiredText !== selectedText.trim();

      editor.tf.select(wrapRange);

      // Unwrap any partial/overlapping links inside the selection first
      editor.tf.unwrapNodes({
        at: wrapRange,
        match: (n) => isLinkElement(n),
        split: true,
      });

      if (textChanged && desiredText) {
        editor.tf.delete();
        editor.tf.insertNodes({
          type: KEYS.link,
          ...linkProps,
          children: [{ text: desiredText }],
        });
      } else {
        editor.tf.wrapNodes(
          {
            type: KEYS.link,
            ...linkProps,
            children: [],
          },
          { split: true },
        );
      }
    } else {
      const label = desiredText && desiredText.length > 0 ? desiredText : normalizedUrl;
      editor.tf.insertNodes({
        type: KEYS.link,
        ...linkProps,
        children: [{ text: label }],
      });
    }
  });

  // Place cursor outside the newly created link so typing continues as normal prose
  const createdLink = getLinkAbove(editor);
  if (createdLink) {
    selectAfterLink(editor, createdLink[1]);
  }

  return true;
}
