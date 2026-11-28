"use client";

import type { ReactNode } from "react";
import {
  getCommentCount,
  getCommentKeyId,
  getCommentKeys,
  getDraftCommentKey,
} from "@platejs/comment";
import { isOrderedList } from "@platejs/list";
import type { TElement, TText } from "platejs";
import {
  PlateElement,
  type PlateElementProps,
  PlateLeaf,
  type PlateLeafProps,
  type RenderNodeWrapper,
  useFocused,
  useSelected,
} from "platejs/react";
import { cn } from "@/lib/utils";
import { useCommentInteraction } from "./comment-context";

export function ParagraphElement(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="p"
      className="my-2 text-[1.0625rem] leading-[1.8] text-neutral-800"
    >
      {props.children}
    </PlateElement>
  );
}

export function H1Element(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="h1"
      className="mt-8 mb-3 first:mt-0 text-[2rem] font-bold leading-tight tracking-tight text-neutral-950"
    >
      {props.children}
    </PlateElement>
  );
}

export function H2Element(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="h2"
      className="mt-7 mb-2 first:mt-0 text-[1.5rem] font-semibold leading-snug tracking-tight text-neutral-950"
    >
      {props.children}
    </PlateElement>
  );
}

export function H3Element(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="h3"
      className="mt-6 mb-1.5 first:mt-0 text-[1.2rem] font-semibold leading-snug text-neutral-900"
    >
      {props.children}
    </PlateElement>
  );
}

export function BlockquoteElement(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="blockquote"
      className="my-4 border-l-[3px] border-neutral-300 pl-5 italic text-neutral-600"
    >
      {props.children}
    </PlateElement>
  );
}

export function HrElement(props: PlateElementProps) {
  const selected = useSelected();
  const focused = useFocused();

  return (
    <PlateElement {...props}>
      <div className="py-5" contentEditable={false}>
        <hr
          className={cn(
            "mx-auto h-px w-24 border-0 bg-neutral-300 transition-colors",
            selected && focused && "bg-neutral-500 ring-2 ring-neutral-300",
          )}
        />
      </div>
      {props.children}
    </PlateElement>
  );
}

export function HighlightLeaf(props: PlateLeafProps) {
  return (
    <PlateLeaf
      {...props}
      as="mark"
      className="rounded-sm bg-amber-100/90 px-0.5 text-inherit"
    >
      {props.children}
    </PlateLeaf>
  );
}

/**
 * Renders inline Google Docs-style yellow highlights for commented spans.
 * Supports overlapping comments (deeper amber tint), active/hover states, and
 * attaches `data-comment-id` / `data-comment-ids` so the right margin rail can
 * measure each comment's exact vertical anchor position.
 */
export function CommentLeaf(props: PlateLeafProps) {
  const interaction = useCommentInteraction();
  const leaf = props.leaf as TText & Record<string, unknown>;
  const draftKey = getDraftCommentKey();
  const isDraft = Boolean(leaf[draftKey]);

  const commentIds = getCommentKeys(leaf)
    .filter((key) => key !== draftKey && leaf[key] === true)
    .map(getCommentKeyId);

  const primaryId = isDraft ? "draft" : (commentIds.at(-1) ?? null);
  const overlapCount = getCommentCount(leaf);

  const isActive =
    isDraft ||
    (interaction?.activeCommentId !== null &&
      interaction?.activeCommentId !== undefined &&
      commentIds.includes(interaction.activeCommentId));

  const isHovered =
    interaction?.hoveredCommentId !== null &&
    interaction?.hoveredCommentId !== undefined &&
    commentIds.includes(interaction.hoveredCommentId);

  return (
    <PlateLeaf
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        ...(primaryId ? { "data-comment-id": primaryId } : {}),
        ...(commentIds.length > 0
          ? { "data-comment-ids": commentIds.join(" ") }
          : {}),
        ...(isDraft ? { "data-comment-draft": "true" } : {}),
        onClick: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (!isDraft && primaryId && interaction) {
            e.stopPropagation();
            interaction.selectComment(primaryId);
          }
        },
        onMouseEnter: () => {
          if (!isDraft && primaryId && interaction) {
            interaction.hoverComment(primaryId);
          }
        },
        onMouseLeave: () => {
          if (!isDraft && primaryId && interaction) {
            interaction.hoverComment(null);
          }
        },
      }}
      className={cn(
        "rounded-[2px] border-b-2 transition-colors cursor-pointer",
        isActive
          ? "bg-amber-300/75 border-amber-500"
          : isHovered
            ? "bg-amber-200/75 border-amber-400"
            : overlapCount > 1
              ? "bg-amber-300/45 border-amber-300/90"
              : "bg-amber-200/40 border-amber-300/70 hover:bg-amber-200/65",
      )}
    >
      {props.children}
    </PlateLeaf>
  );
}

type ListElement = TElement & {
  listStyleType?: string;
  listStart?: number;
};

/** Wraps bulleted and numbered list paragraphs with clean prose spacing. */
export const BlockList: RenderNodeWrapper = (props) => {
  const element = props.element as ListElement;
  if (!element.listStyleType) return;

  return function WrappedList({ children }: { children: ReactNode }) {
    const ListTag = isOrderedList(element) ? "ol" : "ul";
    return (
      <ListTag
        start={element.listStart}
        style={{ listStyleType: element.listStyleType }}
        className="m-0 pl-5"
      >
        <li className="pl-1">{children}</li>
      </ListTag>
    );
  };
};
