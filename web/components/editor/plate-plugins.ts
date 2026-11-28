"use client";

import {
  BlockquoteRules,
  BoldRules,
  HeadingRules,
  HighlightRules,
  HorizontalRuleRules,
  ItalicRules,
  StrikethroughRules,
} from "@platejs/basic-nodes";
import {
  BlockquotePlugin,
  BoldPlugin,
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
import { BulletedListRules, OrderedListRules } from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import {
  ExitBreakPlugin,
  KEYS,
  NodeApi,
  TextApi,
  TrailingBlockPlugin,
  type TText,
} from "platejs";
import { ParagraphPlugin } from "platejs/react";
import {
  BlockList,
  BlockquoteElement,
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
  HighlightPlugin.withComponent(HighlightLeaf).extend({
    inputRules: [HighlightRules.markdown()],
  }),

  // Google Docs-style inline comments
  WaleCommentPlugin,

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
