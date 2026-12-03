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
  TextApi,
  TrailingBlockPlugin,
  type SlateEditor,
  type TElement,
  type TText,
} from "platejs";
import { createPlatePlugin, ParagraphPlugin } from "platejs/react";
import {
  htmlHasRichFormatting,
  parseMarkdownToPlate,
} from "@/lib/document/markdown-to-plate";
import { splitElementOnBlankLines } from "@/lib/document/split-blocks";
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
  ParagraphElement,
} from "./plate-elements";

/**
 * Comment plugin configured with Google Docs-style boundary behavior:
 * - Typing strictly *inside* a commented phrase expands the comment highlight.
 * - Typing at the *trailing or leading outer edge* of a commented phrase strips
 *   the comment mark so new prose typed after/before it doesn't stay yellow.
 */
const WaleCommentPlugin = CommentPlugin.withComponent(CommentLeaf).overrideEditor(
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
 * Handles smart pasting in Wale:
 * 1. Converts pasted Markdown (plain-text or code-editor-wrapped HTML without
 *    semantic rich formatting) into formatted Plate blocks and inline marks.
 * 2. Splits pasted content on blank lines (`\n\n` or `<br><br>` from web pages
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

      const html = data.getData("text/html");
      const plainText = data.getData("text/plain");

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
  BlockquotePlugin.withComponent(BlockquoteElement).extend({
    inputRules: [BlockquoteRules.markdown()],
  }),
  HorizontalRulePlugin.withComponent(HrElement).extend({
    inputRules: [HorizontalRuleRules.markdown()],
  }),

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

  // Google Docs-style inline comments, smart paste splitting, and Notion block shortcuts
  WaleCommentPlugin,
  WalePastePlugin,
  WaleShortcutsPlugin,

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
