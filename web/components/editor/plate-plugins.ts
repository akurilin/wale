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
import { IndentPlugin } from "@platejs/indent/react";
import { BulletedListRules, OrderedListRules } from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import { ExitBreakPlugin, KEYS, TrailingBlockPlugin } from "platejs";
import { ParagraphPlugin } from "platejs/react";
import {
  BlockList,
  BlockquoteElement,
  H1Element,
  H2Element,
  H3Element,
  HighlightLeaf,
  HrElement,
  ParagraphElement,
} from "./plate-elements";

/**
 * Wale's prose-first Plate v53 plugin kit for essays and long-form writing.
 * Keeps the surface quiet and distraction-free while supporting natural
 * Markdown shortcuts (`# `, `> `, `- `, `1. `, `--- `, `**bold**`, `*italic*`,
 * `==highlight==`) and persistent block IDs via Plate's built-in `NodeIdPlugin`.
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
