"use client";

import {
  BlockquoteRules,
  BoldRules,
  CodeRules,
  HeadingRules,
  HighlightRules,
  HorizontalRuleRules,
  ItalicRules,
  StrikethroughRules,
} from "@platejs/basic-nodes";
import {
  BlockquotePlugin,
  BoldPlugin,
  CodePlugin,
  H1Plugin,
  H2Plugin,
  H3Plugin,
  HighlightPlugin,
  HorizontalRulePlugin,
  ItalicPlugin,
  StrikethroughPlugin,
  UnderlinePlugin,
} from "@platejs/basic-nodes/react";
import { getCommentKeys, getDraftCommentKey } from "@platejs/comment";
import { CommentPlugin } from "@platejs/comment/react";
import { IndentPlugin } from "@platejs/indent/react";
import {
  BulletedListRules,
  ListStyleType,
  OrderedListRules,
  toggleList,
} from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import {
  createSlatePlugin,
  ElementApi,
  ExitBreakPlugin,
  KEYS,
  NodeApi,
  PathApi,
  PointApi,
  RangeApi,
  TextApi,
  TrailingBlockPlugin,
  type Point,
  type SlateEditor,
  type TElement,
  type TText,
} from "platejs";
import type { PlateEditor } from "platejs/react";
import { createPlatePlugin, ParagraphPlugin } from "platejs/react";
import { extractImageFilesFromDataTransfer } from "@/lib/assets/client";
import {
  DRAFT_COMMENT_DECORATION_KEY,
  getDraftCommentRange,
} from "@/lib/document/comment-editor-ops";
import {
  extractStandaloneUrl,
  getLinkAbove,
  isLinkElement,
  normalizeLinkUrl,
  selectAfterLink,
  upsertLink,
} from "@/lib/document/link-utils";
import {
  htmlHasRichFormatting,
  parseMarkdownToPlate,
} from "@/lib/document/markdown-to-plate";
import { splitElementOnBlankLines } from "@/lib/document/split-blocks";
import { AgentEditFlashPlugin } from "./agent-edit-flash";
import { BlurredSelectionPlugin } from "./blurred-selection";
import { FootnotePlugin } from "./footnote-popover";
import { PassagePulsePlugin } from "./passage-navigation";
import { ImageElement } from "./image-element";
import { dispatchEditorImageFiles } from "./image-upload-context";
import {
  BlockList,
  BlockquoteElement,
  CodeLeaf,
  CommentLeaf,
  H1Element,
  H2Element,
  H3Element,
  HighlightLeaf,
  HrElement,
  LinkElement,
  ParagraphElement,
} from "./plate-elements";

/**
 * Comment plugin configured with Google Docs-style boundary behavior:
 * - Typing strictly *inside* a commented phrase expands the comment highlight.
 * - Typing at the *trailing or leading outer edge* of a commented phrase strips
 *   the comment mark so new prose typed after/before it doesn't stay yellow.
 */
const WaleCommentPlugin = CommentPlugin.withComponent(CommentLeaf)
  .extend({
    decorate: ({ editor, entry: [, path] }) => {
      if (path.length !== 1) return [];
      const draftRange = getDraftCommentRange(editor as unknown as PlateEditor);
      if (!draftRange) return [];
      const blockRange = editor.api.range(path);
      if (!blockRange) return [];
      const intersection = RangeApi.intersection(draftRange, blockRange);
      if (!intersection || RangeApi.isCollapsed(intersection)) return [];
      return [
        {
          ...intersection,
          [KEYS.comment]: true,
          [DRAFT_COMMENT_DECORATION_KEY]: true,
        },
      ];
    },
  })
  .overrideEditor(
  ({ editor, tf: { insertText } }) => ({
    transforms: {
      insertText(text, options) {
        const selection = editor.selection;
        if (!options?.at && selection && editor.api.isCollapsed()) {
          const point = selection.anchor;
          const entry = editor.api.node<TText>(point.path);
          if (entry && TextApi.isText(entry[0])) {
            const [leaf, path] = entry;
            const commentKeys = getCommentKeys(leaf);
            if (commentKeys.length > 0) {
              const atEnd = point.offset === leaf.text.length;
              const atStart = point.offset === 0;

              if (atEnd || atStart) {
                const adjacentPath = atEnd
                  ? editor.api.after(path)
                  : editor.api.before(path);
                const adjacentLeaf =
                  adjacentPath &&
                  NodeApi.get(editor, adjacentPath.path);

                const keysToStrip: string[] = [];
                for (const key of commentKeys) {
                  const adjacentHasKey =
                    adjacentLeaf &&
                    TextApi.isText(adjacentLeaf) &&
                    Boolean((adjacentLeaf as Record<string, unknown>)[key]);

                  if (!adjacentHasKey) {
                    keysToStrip.push(key);
                  }
                }

                if (keysToStrip.length > 0) {
                  for (const key of keysToStrip) {
                    editor.tf.removeMark(key);
                  }
                  const remainingKeys = commentKeys.filter(
                    (k) => !keysToStrip.includes(k),
                  );
                  if (
                    remainingKeys.length === 0 ||
                    (remainingKeys.length === 1 &&
                      remainingKeys[0] === getDraftCommentKey())
                  ) {
                    editor.tf.removeMark(KEYS.comment);
                  }
                }
              }
            }
          }
        }

        insertText(text, options);
      },
    },
  }),
);

/**
 * Inline hyperlinks (`a` elements):
 * - Deserializes `<a href="...">` from pasted HTML
 * - Converts typed Markdown links `[label](url)` on closing `)`
 * - Auto-links typed `http(s)://...` URLs when followed by a space
 * - Removes empty link wrappers during normalization
 */
const MARKDOWN_LINK_TYPED_RE = /\[([^\[\]]+)\]\(([^()\s]+)\)$/;
const TYPED_BARE_URL_RE = /(?:^|[\s(])(https?:\/\/[^\s<>()[\]]+)$/;

function extractLeafMarks(leaf: TText): Record<string, unknown> {
  const marks: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(leaf)) {
    if (key !== "text" && value !== undefined) {
      marks[key] = value;
    }
  }
  return marks;
}

const WaleLinkPlugin = createPlatePlugin({
  key: KEYS.link,
  node: {
    isElement: true,
    isInline: true,
  },
  parsers: {
    html: {
      deserializer: {
        rules: [{ validNodeName: "A" }],
        parse: ({ element }) => {
          const url = normalizeLinkUrl(element.getAttribute("href") ?? "");
          if (!url) return undefined;
          return {
            type: KEYS.link,
            url,
          };
        },
      },
    },
  },
})
  .withComponent(LinkElement)
  .overrideEditor(({ editor, tf: { insertText, normalizeNode } }) => {
    const editorWithAffinity = editor as SlateEditor & {
      inlineEdgeAffinity?: (
        element: TElement,
        edge: "start" | "end",
      ) => "inside" | "outside";
    };
    const baseInlineEdgeAffinity = editorWithAffinity.inlineEdgeAffinity;
    if (typeof baseInlineEdgeAffinity === "function") {
      editorWithAffinity.inlineEdgeAffinity = (element, edge) =>
        isLinkElement(element)
          ? "outside"
          : baseInlineEdgeAffinity.call(editor, element, edge);
    }

    return {
      transforms: {
        normalizeNode([node, path]) {
          if (isLinkElement(node)) {
            if (editor.api.string(path).length === 0) {
              editor.tf.removeNodes({ at: path });
              return;
            }
            const parentLink = editor.api.above({
              at: path,
              match: (n, p) => p.length < path.length && isLinkElement(n),
            });
            if (parentLink) {
              editor.tf.unwrapNodes({ at: path });
              return;
            }
          }
          normalizeNode([node, path]);
        },
        insertText(text, options) {
          // Non-inclusive link boundaries (ProseMirror / Google Docs style):
          // Typing at either outer edge of a link inserts into surrounding prose
          // instead of extending the hyperlink, while typing strictly inside a
          // link (including across internal bold/italic seams) still edits it.
          if (!options?.at && editor.selection && editor.api.isCollapsed()) {
            const linkEntry = getLinkAbove(editor);
            if (linkEntry) {
              const [, linkPath] = linkEntry;
              const point = editor.selection.anchor;
              let outsidePoint: Point | undefined;

              if (editor.api.isEnd(point, linkPath)) {
                const nextPath = PathApi.next(linkPath);
                if (editor.api.hasPath(nextPath)) {
                  outsidePoint = editor.api.start(nextPath);
                }
              } else if (editor.api.isStart(point, linkPath)) {
                const prevPath = PathApi.previous(linkPath);
                if (prevPath && editor.api.hasPath(prevPath)) {
                  outsidePoint = editor.api.end(prevPath);
                }
              }

              if (outsidePoint) {
                const pendingMarks = editor.marks;
                editor.tf.select(outsidePoint);
                if (pendingMarks) {
                  editor.marks = pendingMarks;
                }
              }
            }
          }

          const selection = editor.selection;
          if (
            !options?.at &&
            selection &&
            editor.api.isCollapsed() &&
            !getLinkAbove(editor)
          ) {
            const point = selection.anchor;
            const entry = editor.api.node<TText>(point.path);

            if (entry && TextApi.isText(entry[0])) {
              const [leaf, path] = entry;
              const textBefore = leaf.text.slice(0, point.offset);

              // Typing `[label](url)` converts on closing `)`
              if (text === ")") {
                const match = MARKDOWN_LINK_TYPED_RE.exec(textBefore + ")");
                if (match) {
                  const label = match[1];
                  const url = normalizeLinkUrl(match[2]);
                  if (url) {
                    const startOffset = point.offset - (match[0].length - 1);
                    const marks = extractLeafMarks(leaf);
                    editor.tf.delete({
                      at: {
                        anchor: { path, offset: startOffset },
                        focus: point,
                      },
                    });
                    editor.tf.insertNodes({
                      type: KEYS.link,
                      url,
                      children: [{ ...marks, text: label }],
                    });
                    const created = getLinkAbove(editor);
                    if (created) {
                      selectAfterLink(editor, created[1]);
                    }
                    return;
                  }
                }
              }

              // Typing `https://example.com ` auto-links on Space
              if (text === " ") {
                const match = TYPED_BARE_URL_RE.exec(textBefore);
                if (match) {
                  const rawUrl = match[1];
                  const trailingPunct = /[.,!?;:]+$/.exec(rawUrl)?.[0] ?? "";
                  const cleanUrl = rawUrl.slice(
                    0,
                    rawUrl.length - trailingPunct.length,
                  );
                  const url = normalizeLinkUrl(cleanUrl);
                  if (url && cleanUrl.length > 0) {
                    const urlEndOffset = point.offset - trailingPunct.length;
                    const urlStartOffset = urlEndOffset - cleanUrl.length;
                    const marks = extractLeafMarks(leaf);
                    editor.tf.delete({
                      at: {
                        anchor: { path, offset: urlStartOffset },
                        focus: { path, offset: urlEndOffset },
                      },
                    });
                    editor.tf.insertNodes({
                      type: KEYS.link,
                      url,
                      children: [{ ...marks, text: cleanUrl }],
                    });
                    const created = getLinkAbove(editor);
                    if (created) {
                      selectAfterLink(editor, created[1]);
                    }
                    if (trailingPunct.length > 0 && editor.selection) {
                      editor.tf.select({
                        path: editor.selection.anchor.path,
                        offset:
                          editor.selection.anchor.offset + trailingPunct.length,
                      });
                    }
                    insertText(text, options);
                    return;
                  }
                }
              }
            }
          }

          insertText(text, options);
        },
      },
    };
  });

/**
 * Handles smart pasting in Wale:
 * 1. Pasting a URL over selected text wraps the selection into a hyperlink.
 * 2. Converts pasted Markdown (plain-text or code-editor-wrapped HTML without
 *    semantic rich formatting) into formatted Plate blocks and inline marks.
 * 3. Splits pasted content on blank lines (`\n\n` or `<br><br>` from web pages
 *    like Genius) into real separate blocks while preserving single line breaks
 *    inside stanzas/paragraphs and all inline formatting marks.
 */
const SPLITTABLE_PASTE_TYPES = new Set<string>([KEYS.p, KEYS.blockquote]);
const BLANK_LINE_RE = /\r?\n[ \t]*\r?\n+/;

const WalePastePlugin = createSlatePlugin({
  key: "walePaste",
}).overrideEditor(({ editor, tf: { insertData, insertFragment } }) => ({
  transforms: {
    insertFragment(fragment, options) {
      const normalized = fragment.flatMap((node) => {
        if (
          ElementApi.isElement(node) &&
          SPLITTABLE_PASTE_TYPES.has(node.type as string)
        ) {
          return splitElementOnBlankLines(node as TElement) as typeof fragment;
        }
        return [node];
      });
      insertFragment(normalized, options);
    },
    insertData(data) {
      const hasSlateFragment = Boolean(
        data.getData("application/x-slate-fragment"),
      );
      if (hasSlateFragment) {
        insertData(data);
        return;
      }

      const imageFiles = extractImageFilesFromDataTransfer(data);
      if (imageFiles.length > 0 && dispatchEditorImageFiles(editor, imageFiles)) {
        return;
      }

      const html = data.getData("text/html");
      const plainText = data.getData("text/plain");

      // Notion / Google Docs style: pasting a URL over selected text turns it into a link
      if (plainText && editor.selection && !editor.api.isCollapsed()) {
        const standaloneUrl = extractStandaloneUrl(plainText);
        if (standaloneUrl) {
          upsertLink(editor, { url: standaloneUrl });
          return;
        }
      }

      if (plainText && (!html || !htmlHasRichFormatting(html))) {
        const parsed = parseMarkdownToPlate(plainText);
        if (parsed.hasFormatting && parsed.nodes.length > 0) {
          editor.tf.insertFragment(parsed.nodes);
          return;
        }

        if (!html && BLANK_LINE_RE.test(plainText)) {
          const blocks = plainText
            .replace(/\r\n/g, "\n")
            .split(/\n[ \t]*\n+/)
            .filter((part) => part.trim().length > 0)
            .map((part) => ({
              type: KEYS.p,
              children: [{ text: part }],
            }));

          if (blocks.length > 1) {
            editor.tf.insertFragment(blocks);
            return;
          }
        }
      }

      insertData(data);
    },
  },
}));

/**
 * Notion-style block shortcuts:
 * - Cmd/Ctrl + Option/Shift + 0 → plain text (resets headings, quotes, lists)
 * - Cmd/Ctrl + Option/Shift + 1 → Heading 1
 * - Cmd/Ctrl + Option/Shift + 2 → Heading 2
 * - Cmd/Ctrl + Option/Shift + 3 → Heading 3
 * - Cmd/Ctrl + Option/Shift + 5 → Bulleted list
 * - Cmd/Ctrl + Option/Shift + 6 → Numbered list
 *
 * Matches on `event.code` (`Digit0`..`Digit6`) so macOS Option+digit dead/symbol
 * keys (`º`, `¡`, `™`, `£`, `∞`, `§`) and Shift+digit symbols (`)`, `!`, ...)
 * work reliably across platforms.
 */
const LIST_NODE_PROPS = [
  KEYS.listType,
  KEYS.indent,
  "listStart",
  "listRestart",
  "listRestartPolite",
];

function getDigitFromKeyboardEvent(event: {
  code: string;
  key: string;
}): string | null {
  const codeMatch = /^Digit([0-9])$/.exec(event.code);
  if (codeMatch) return codeMatch[1];
  if (/^[0-9]$/.test(event.key)) return event.key;
  return null;
}

function unwrapBlockquotes(editor: SlateEditor) {
  editor.tf.unwrapNodes({
    match: (n) =>
      ElementApi.isElement(n) &&
      n.type === KEYS.blockquote &&
      Array.isArray(n.children) &&
      n.children.some((c) => ElementApi.isElement(c)),
    split: true,
  });
}

function setBlockToTextType(editor: SlateEditor, targetType: string) {
  editor.tf.withoutNormalizing(() => {
    unwrapBlockquotes(editor);
    editor.tf.unsetNodes(LIST_NODE_PROPS, {
      match: (n) => ElementApi.isElement(n) && editor.api.isBlock(n),
    });
    editor.tf.setNodes(
      { type: targetType },
      { match: (n) => ElementApi.isElement(n) && editor.api.isBlock(n) },
    );
  });
}

function setBlockToList(editor: SlateEditor, listStyleType: string) {
  editor.tf.withoutNormalizing(() => {
    unwrapBlockquotes(editor);
    editor.tf.setNodes(
      { type: KEYS.p },
      { match: (n) => ElementApi.isElement(n) && editor.api.isBlock(n) },
    );
  });
  toggleList(editor, { listStyleType });
}

const WaleShortcutsPlugin = createPlatePlugin({
  key: "waleShortcuts",
  handlers: {
    onKeyDown: ({ editor, event }) => {
      const hasPrimaryMod = event.metaKey || event.ctrlKey;
      if (!hasPrimaryMod || (event.metaKey && event.ctrlKey)) return;

      // Require exactly one of Option/Alt or Shift (Notion's cmd/ctrl + option/shift + digit)
      if (event.altKey === event.shiftKey) return;

      const digit = getDigitFromKeyboardEvent(event);
      if (!digit) return;

      switch (digit) {
        case "0":
          event.preventDefault();
          setBlockToTextType(editor, KEYS.p);
          return;
        case "1":
          event.preventDefault();
          setBlockToTextType(editor, KEYS.h1);
          return;
        case "2":
          event.preventDefault();
          setBlockToTextType(editor, KEYS.h2);
          return;
        case "3":
          event.preventDefault();
          setBlockToTextType(editor, KEYS.h3);
          return;
        case "5":
          event.preventDefault();
          setBlockToList(editor, ListStyleType.Disc);
          return;
        case "6":
          event.preventDefault();
          setBlockToList(editor, ListStyleType.Decimal);
          return;
        default:
          return;
      }
    },
  },
});

/**
 * Prevents OS/browser "double-space to insert a period" text substitution
 * (macOS / iOS / mobile keyboards) from mutating typed spaces into `". "`.
 *
 * 1. On `keydown`, when pressing Space right after an existing space in the
 *    same block, we prevent the native keystroke from reaching the OS text
 *    substitution engine and insert a literal `" "` directly into Slate.
 * 2. On `beforeinput`, as a fallback for virtual keyboards or browsers that
 *    bypass `keydown`, we intercept replacement sequences that turn a trailing
 *    space into `". "` and insert literal space(s) instead.
 */
interface LiteralSpaceState {
  lastBackspaceKeydownAt: number;
  deletedSpaceAt: number;
}

const literalSpaceStates = new WeakMap<SlateEditor, LiteralSpaceState>();

function getLiteralSpaceState(editor: SlateEditor): LiteralSpaceState {
  let state = literalSpaceStates.get(editor);
  if (!state) {
    state = { lastBackspaceKeydownAt: 0, deletedSpaceAt: 0 };
    literalSpaceStates.set(editor, state);
  }
  return state;
}

function isPrecededBySpaceInBlock(editor: SlateEditor): boolean {
  const selection = editor.selection;
  if (!selection || !editor.api.isCollapsed()) return false;

  const point = selection.anchor;
  const blockEntry = editor.api.block({ at: point });
  if (!blockEntry) return false;

  const [, blockPath] = blockEntry;
  const blockStart = editor.api.start(blockPath);
  if (!blockStart || PointApi.equals(point, blockStart)) return false;

  const prevPoint = editor.api.before(point, { unit: "character" });
  if (!prevPoint || !PathApi.isDescendant(prevPoint.path, blockPath)) {
    return false;
  }

  const prevChar = editor.api.string({ anchor: prevPoint, focus: point });
  return prevChar === " " || prevChar === "\u00A0";
}

function getStaticRangeText(targetRange: StaticRange): string | null {
  try {
    const domRange = document.createRange();
    domRange.setStart(targetRange.startContainer, targetRange.startOffset);
    domRange.setEnd(targetRange.endContainer, targetRange.endOffset);
    return domRange.toString().replace(/\u00A0/g, " ");
  } catch {
    return null;
  }
}

const WaleLiteralSpacesPlugin = createPlatePlugin({
  key: "waleLiteralSpaces",
  handlers: {
    onKeyDown: ({ editor, event }) => {
      const state = getLiteralSpaceState(editor);

      if (event.key === "Backspace") {
        state.lastBackspaceKeydownAt = Date.now();
        return;
      }

      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        event.key !== " "
      ) {
        return;
      }

      if (!isPrecededBySpaceInBlock(editor)) return;

      event.preventDefault();
      editor.tf.insertText(" ");
      return true;
    },
    onDOMBeforeInput: ({ editor, event }) => {
      const nativeEvent =
        "nativeEvent" in event && event.nativeEvent instanceof Event
          ? (event.nativeEvent as InputEvent)
          : (event as InputEvent);

      if (nativeEvent.defaultPrevented) return;

      const state = getLiteralSpaceState(editor);
      const { inputType } = nativeEvent;

      if (inputType === "deleteContentBackward") {
        if (
          isPrecededBySpaceInBlock(editor) &&
          Date.now() - state.lastBackspaceKeydownAt > 50
        ) {
          state.deletedSpaceAt = Date.now();
        }
        return;
      }

      if (inputType !== "insertReplacementText" && inputType !== "insertText") {
        return;
      }

      const rawText =
        nativeEvent.data ??
        nativeEvent.dataTransfer?.getData("text/plain") ??
        null;
      if (typeof rawText !== "string") return;

      const normalizedText = rawText.replace(/\u00A0/g, " ");
      if (!normalizedText.endsWith(". ")) return;

      const targetRanges =
        typeof nativeEvent.getTargetRanges === "function"
          ? nativeEvent.getTargetRanges()
          : [];
      const targetRange = targetRanges[0];

      if (targetRange && !targetRange.collapsed) {
        const slateRange = editor.api.toSlateRange(targetRange, {
          exactMatch: false,
          suppressThrow: true,
        });
        const replacedText =
          slateRange && !RangeApi.isCollapsed(slateRange)
            ? editor.api.string(slateRange).replace(/\u00A0/g, " ")
            : getStaticRangeText(targetRange);

        if (
          replacedText &&
          replacedText.endsWith(" ") &&
          normalizedText === `${replacedText.slice(0, -1)}. `
        ) {
          nativeEvent.preventDefault();
          if (slateRange && !RangeApi.isCollapsed(slateRange)) {
            editor.tf.select(RangeApi.end(slateRange));
          }
          editor.tf.insertText(" ");
          return true;
        }
      }

      if (normalizedText === ". ") {
        if (Date.now() - state.deletedSpaceAt < 100) {
          state.deletedSpaceAt = 0;
          nativeEvent.preventDefault();
          editor.tf.insertText("  ");
          return true;
        }
        if (isPrecededBySpaceInBlock(editor)) {
          nativeEvent.preventDefault();
          editor.tf.insertText(" ");
          return true;
        }
      }
      return;
    },
  },
});

/**
 * Blockquote plugin configured so cutting (Cmd/Ctrl+X) the entire contents of a
 * blockquote copies the quote to the clipboard and removes the blockquote node
 * cleanly instead of leaving an empty quote bar behind.
 */
const WaleBlockquotePlugin = BlockquotePlugin.withComponent(
  BlockquoteElement,
).extend({
  inputRules: [BlockquoteRules.markdown()],
  handlers: {
    onCut: ({ editor, event }) => {
      if (event.defaultPrevented || editor.dom.readOnly) return;

      const selection = editor.selection;
      if (!selection || editor.api.isCollapsed()) return;

      const unhungRange = editor.api.unhangRange(selection);
      const [start, end] = RangeApi.edges(unhungRange);

      const startQuote = editor.api.above({
        at: start,
        match: (n) => ElementApi.isElement(n) && n.type === KEYS.blockquote,
      });
      const endQuote = editor.api.above({
        at: end,
        match: (n) => ElementApi.isElement(n) && n.type === KEYS.blockquote,
      });

      if (
        !startQuote ||
        !endQuote ||
        !PathApi.equals(startQuote[1], endQuote[1])
      ) {
        return;
      }

      const [, quotePath] = startQuote;
      if (
        !editor.api.isStart(start, quotePath) ||
        !editor.api.isEnd(end, quotePath)
      ) {
        return;
      }

      event.preventDefault();

      if (!RangeApi.equals(unhungRange, selection)) {
        editor.tf.select(unhungRange);
      }

      if (event.clipboardData) {
        editor.tf.setFragmentData(event.clipboardData, "cut");
      }

      if (editor.children.length > 1) {
        const nextPath = PathApi.next(quotePath);
        const nextRef = editor.api.hasPath(nextPath)
          ? editor.api.pathRef(nextPath)
          : null;
        const prevPath = PathApi.previous(quotePath);
        const prevRef = prevPath ? editor.api.pathRef(prevPath) : null;

        editor.tf.removeNodes({ at: quotePath });

        const resolvedNext = nextRef?.unref();
        const resolvedPrev = prevRef?.unref();
        const target = resolvedNext
          ? editor.api.start(resolvedNext)
          : resolvedPrev
            ? editor.api.end(resolvedPrev)
            : undefined;
        if (target) {
          editor.tf.select(target);
        }
      } else {
        editor.tf.withoutNormalizing(() => {
          editor.tf.removeNodes({ at: quotePath });
          editor.tf.insertNodes(
            { type: KEYS.p, children: [{ text: "" }] },
            { at: [0] },
          );
          editor.tf.select({
            anchor: { path: [0, 0], offset: 0 },
            focus: { path: [0, 0], offset: 0 },
          });
        });
      }

      return true;
    },
  },
});

const WaleImagePlugin = createPlatePlugin({
  key: "img",
  node: {
    isElement: true,
    isVoid: true,
  },
}).withComponent(ImageElement);

/**
 * Wale's prose-first Plate v53 plugin kit for essays and long-form writing.
 */
export const waleEditorPlugins = [
  ParagraphPlugin.withComponent(ParagraphElement),
  H1Plugin.withComponent(H1Element).extend({
    inputRules: [HeadingRules.markdown()],
  }),
  H2Plugin.withComponent(H2Element).extend({
    inputRules: [HeadingRules.markdown()],
  }),
  H3Plugin.withComponent(H3Element).extend({
    inputRules: [HeadingRules.markdown()],
  }),
  WaleBlockquotePlugin,
  HorizontalRulePlugin.withComponent(HrElement).extend({
    inputRules: [HorizontalRuleRules.markdown()],
  }),
  WaleImagePlugin,

  // Inline prose marks + Markdown shortcuts
  BoldPlugin.extend({ inputRules: [BoldRules.markdown()] }),
  ItalicPlugin.extend({ inputRules: [ItalicRules.markdown()] }),
  UnderlinePlugin,
  StrikethroughPlugin.extend({ inputRules: [StrikethroughRules.markdown()] }),
  CodePlugin.withComponent(CodeLeaf).extend({
    inputRules: [CodeRules.markdown()],
  }),
  HighlightPlugin.withComponent(HighlightLeaf).extend({
    inputRules: [HighlightRules.markdown()],
  }),

  // Google Docs-style inline comments, transient agent edit cues, chat passage-jump pulse, blurred selection, hyperlinks, smart paste, and Notion block shortcuts
  WaleCommentPlugin,
  AgentEditFlashPlugin,
  PassagePulsePlugin,
  BlurredSelectionPlugin,
  WaleLinkPlugin,
  FootnotePlugin,
  WalePastePlugin,
  WaleShortcutsPlugin,
  WaleLiteralSpacesPlugin,

  // Simple bulleted & numbered lists
  IndentPlugin.configure({
    inject: {
      targetPlugins: [KEYS.p, KEYS.h1, KEYS.h2, KEYS.h3, KEYS.blockquote],
    },
  }),
  ListPlugin.configure({
    inject: {
      targetPlugins: [KEYS.p, KEYS.h1, KEYS.h2, KEYS.h3, KEYS.blockquote],
    },
    render: {
      belowNodes: BlockList,
    },
  }).extend({
    inputRules: [BulletedListRules.markdown(), OrderedListRules.markdown()],
  }),

  // Smooth block transitions
  ExitBreakPlugin,
  TrailingBlockPlugin.configure({ options: { type: KEYS.p } }),
];

/**
 * Editable Plate plugin kit for diff review mode: shares Wale's full prose,
 * formatting, hyperlink, list, comment-mark, paste, and shortcut plugins while
 * omitting transient agent-edit flash, passage pulse, and blurred-selection
 * decorations.
 */
export const waleReviewBasePlugins = waleEditorPlugins.filter(
  (plugin) =>
    plugin !== AgentEditFlashPlugin &&
    plugin !== PassagePulsePlugin &&
    plugin !== BlurredSelectionPlugin,
);
