"use client";

import { createContext, useContext } from "react";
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
import { IndentPlugin } from "@platejs/indent/react";
import { ListPlugin } from "@platejs/list/react";
import { KEYS, type TElement, type TRange } from "platejs";
import {
  createPlatePlugin,
  ParagraphPlugin,
  PlateLeaf,
  type PlateEditor,
  type PlateLeafProps,
} from "platejs/react";
import { resolveBlockCharRangeToSlateRange } from "@/lib/document/agent-edit-diff";
import {
  DEFAULT_REVIEWER_PALETTE,
  type ReviewerColorPalette,
} from "@/lib/share/colors";
import { cn } from "@/lib/utils";
import {
  BlockList,
  BlockquoteElement,
  CodeLeaf,
  H1Element,
  H2Element,
  H3Element,
  HighlightLeaf,
  HrElement,
  LinkElement,
  ParagraphElement,
} from "./plate-elements";

export const FEEDBACK_DECORATION_KEY = "feedbackDec";
const FEEDBACK_ID_PREFIX = "feedbackDec_";
const DRAFT_KEY = `${FEEDBACK_ID_PREFIX}draft`;

export type FeedbackDecorationSpan = {
  id: string; // `rc_...` or `"draft"`
  start: number;
  end: number;
};

type FeedbackDecorationStore = {
  byBlockId: Map<string, FeedbackDecorationSpan[]>;
};

const decorationStores = new WeakMap<object, FeedbackDecorationStore>();

function getOrCreateStore(editor: object): FeedbackDecorationStore {
  let store = decorationStores.get(editor);
  if (!store) {
    store = { byBlockId: new Map() };
    decorationStores.set(editor, store);
  }
  return store;
}

/**
 * Updates display-only feedback highlight ranges for an editor and triggers
 * `redecorate()` without mutating `editor.children` or undo history.
 */
export function setFeedbackDecorations(
  editor: PlateEditor,
  byBlockId: Map<string, FeedbackDecorationSpan[]>,
): void {
  const store = getOrCreateStore(editor);
  store.byBlockId = byBlockId;
  try {
    editor.api.redecorate();
  } catch {
    // Editor may not be mounted yet or already torn down
  }
}

export type FeedbackHighlightContextValue = {
  activeId: string | null;
  hoveredId: string | null;
  selectId: (id: string | null) => void;
  hoverId: (id: string | null) => void;
  paletteById: ReadonlyMap<string, ReviewerColorPalette>;
};

const FeedbackHighlightContext =
  createContext<FeedbackHighlightContextValue | null>(null);

export const FeedbackHighlightProvider = FeedbackHighlightContext.Provider;

function FeedbackDecorationLeaf(props: PlateLeafProps) {
  const ctx = useContext(FeedbackHighlightContext);
  const leaf = props.leaf as Record<string, unknown>;

  const isDraft = leaf[DRAFT_KEY] === true;
  const ids: string[] = [];
  for (const [key, value] of Object.entries(leaf)) {
    if (
      key.startsWith(FEEDBACK_ID_PREFIX) &&
      key !== DRAFT_KEY &&
      value === true
    ) {
      ids.push(key.slice(FEEDBACK_ID_PREFIX.length));
    }
  }

  if (!isDraft && ids.length === 0) {
    return <PlateLeaf {...props} />;
  }

  const activeMatch =
    !isDraft && ctx?.activeId && ids.includes(ctx.activeId)
      ? ctx.activeId
      : null;
  const hoveredMatch =
    !isDraft && ctx?.hoveredId && ids.includes(ctx.hoveredId)
      ? ctx.hoveredId
      : null;
  const primaryId = isDraft ? "draft" : (activeMatch ?? hoveredMatch ?? ids[0]);

  const palette =
    (!isDraft && primaryId && ctx?.paletteById.get(primaryId)) ||
    DEFAULT_REVIEWER_PALETTE;

  const isActive = isDraft || activeMatch !== null;
  const isHovered = hoveredMatch !== null;

  return (
    <PlateLeaf
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        ...(primaryId ? { "data-comment-id": primaryId } : {}),
        ...(ids.length > 0 ? { "data-comment-ids": ids.join(" ") } : {}),
        ...(isDraft ? { "data-comment-draft": "true" } : {}),
        onClick: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (isDraft || !ctx || ids.length === 0) return;
          const domSelection = window.getSelection();
          if (domSelection && !domSelection.isCollapsed) return;
          e.stopPropagation();
          // Cycle through overlapping threads if the active one is already here.
          if (ctx.activeId && ids.includes(ctx.activeId) && ids.length > 1) {
            const nextIdx = (ids.indexOf(ctx.activeId) + 1) % ids.length;
            ctx.selectId(ids[nextIdx]);
          } else {
            ctx.selectId(primaryId);
          }
        },
        onMouseEnter: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (e.buttons !== 0 || isDraft || !ctx || !primaryId) return;
          ctx.hoverId(primaryId);
        },
        onMouseLeave: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (e.buttons !== 0 || isDraft || !ctx) return;
          ctx.hoverId(null);
        },
      }}
      className={cn(
        "rounded-[2px] border-b-2 transition-colors",
        !isDraft && "cursor-pointer",
        isDraft
          ? "bg-[#C7D2FE]/90 border-[#4F46E5]"
          : isActive
            ? palette.highlightActive
            : isHovered
              ? palette.highlightHover
              : palette.highlightIdle,
      )}
    >
      {props.children}
    </PlateLeaf>
  );
}

/**
 * Slate decoration plugin painting per-comment feedback highlights using unique
 * boolean keys (`feedbackDec_<id>: true`) so overlapping comments compose
 * cleanly without overwriting each other's leaf props.
 */
export const FeedbackDecorationPlugin = createPlatePlugin({
  key: FEEDBACK_DECORATION_KEY,
  node: {
    isLeaf: true,
    isDecoration: true,
  },
  decorate: ({ editor, entry: [node, path] }) => {
    if (path.length !== 1) return [];
    const store = decorationStores.get(editor);
    if (!store || store.byBlockId.size === 0) return [];

    const blockId = (node as { id?: unknown }).id;
    if (typeof blockId !== "string") return [];

    const spans = store.byBlockId.get(blockId);
    if (!spans || spans.length === 0) return [];

    const ranges: Array<TRange & Record<string, unknown>> = [];
    for (const span of spans) {
      const slateRange = resolveBlockCharRangeToSlateRange(
        node as TElement,
        path[0],
        span.start,
        span.end,
      );
      if (slateRange) {
        ranges.push({
          ...slateRange,
          [FEEDBACK_DECORATION_KEY]: true,
          [`${FEEDBACK_ID_PREFIX}${span.id}`]: true,
        });
      }
    }
    return ranges;
  },
}).withComponent(FeedbackDecorationLeaf);

const ReadOnlyLinkPlugin = createPlatePlugin({
  key: KEYS.link,
  node: {
    isElement: true,
    isInline: true,
  },
}).withComponent(LinkElement);

/**
 * Lightweight read-only Plate plugin set matching Wale's exact prose styling
 * (headings, quotes, links, lists, inline marks) plus display-only feedback
 * highlight decorations.
 */
export const waleReadOnlyFeedbackPlugins = [
  ParagraphPlugin.withComponent(ParagraphElement),
  H1Plugin.withComponent(H1Element),
  H2Plugin.withComponent(H2Element),
  H3Plugin.withComponent(H3Element),
  BlockquotePlugin.withComponent(BlockquoteElement),
  HorizontalRulePlugin.withComponent(HrElement),
  BoldPlugin,
  ItalicPlugin,
  UnderlinePlugin,
  StrikethroughPlugin,
  CodePlugin.withComponent(CodeLeaf),
  HighlightPlugin.withComponent(HighlightLeaf),
  ReadOnlyLinkPlugin,
  FeedbackDecorationPlugin,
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
  }),
];
