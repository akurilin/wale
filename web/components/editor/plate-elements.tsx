"use client";

import type { ReactNode } from "react";
import {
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
  useEditorSelector,
  useFocused,
  useSelected,
} from "platejs/react";
import { DRAFT_COMMENT_DECORATION_KEY } from "@/lib/document/comment-editor-ops";
import { getFootnotes, isFootnoteParagraph } from "@/lib/document/footnotes";
import { useArticleLink } from "../document-list";
import { cn } from "@/lib/utils";
import { useCommentInteraction } from "./comment-context";
import { useIsFeedbackSnapshot } from "./feedback-highlight-context";

export function ParagraphElement(props: PlateElementProps) {
  const isListItem = Boolean(
    (props.element as { listStyleType?: unknown }).listStyleType,
  );
  const isNote = isFootnoteParagraph(props.element);
  return (
    <PlateElement
      {...props}
      as={isListItem || isNote ? "div" : "p"}
      className="my-2 text-[1.0625rem] leading-[1.8] text-[#1B2838]"
    >
      {isNote && <FootnoteDivider block={props.element} />}
      {props.children}
    </PlateElement>
  );
}

export function H1Element(props: PlateElementProps) {
  return (
    <PlateElement
      {...props}
      as="h1"
      className="mt-8 mb-3 first:mt-0 text-[2rem] font-bold leading-tight tracking-tight text-[#14202E]"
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
      className="mt-7 mb-2 first:mt-0 text-[1.5rem] font-semibold leading-snug tracking-tight text-[#172534]"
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
      className="mt-6 mb-1.5 first:mt-0 text-[1.2rem] font-semibold leading-snug text-[#1B2838]"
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
      className="my-4 border-l-[3px] border-[#EE89A0] pl-5 italic text-[#516478]"
    >
      {props.children}
    </PlateElement>
  );
}

function FootnoteDivider({ block }: { block: TElement }) {
  const visible = useEditorSelector(
    (editor) => getFootnotes(editor.children).divider === block,
    [block],
  );
  return visible ? <HorizontalRule /> : null;
}

function HorizontalRule({ active = false }: { active?: boolean }) {
  return (
    <div className="py-5" contentEditable={false}>
      <hr
        className={cn(
          "mx-auto h-px w-24 border-0 bg-[#F3C2CE] transition-colors",
          active && "bg-[#129472] ring-2 ring-[#129472]/25",
        )}
      />
    </div>
  );
}

export function HrElement(props: PlateElementProps) {
  const selected = useSelected();
  const focused = useFocused();

  return (
    <PlateElement {...props}>
      <HorizontalRule active={selected && focused} />
      {props.children}
    </PlateElement>
  );
}

export function HighlightLeaf(props: PlateLeafProps) {
  return (
    <PlateLeaf
      {...props}
      as="mark"
      className="rounded-sm bg-[#FDDCE5]/80 px-0.5 text-inherit"
    >
      {props.children}
    </PlateLeaf>
  );
}

export function CodeLeaf(props: PlateLeafProps) {
  return (
    <PlateLeaf
      {...props}
      as="code"
      className="rounded bg-[#EEF4FA] px-1.5 py-0.5 font-mono text-[0.875em] text-[#172534]"
    >
      {props.children}
    </PlateLeaf>
  );
}

export function LinkElement(props: PlateElementProps) {
  const isSnapshot = useIsFeedbackSnapshot();
  const rawUrl = (props.element as Record<string, unknown>).url;
  const article = useArticleLink(isSnapshot ? null : props.element);
  const url = article?.href ?? (typeof rawUrl === "string" ? rawUrl : "");
  const hint = isSnapshot ? url : `${url} (⌘+Click to open)`;

  return (
    <PlateElement
      {...props}
      as="a"
      attributes={{
        ...props.attributes,
        href: url,
        target: "_blank",
        rel: "noopener noreferrer",
        "data-link-url": url,
        "aria-description": article?.warning ?? undefined,
        title: article?.warning ?? (url ? hint : undefined),
        onClick: (e: React.MouseEvent<HTMLAnchorElement>) => {
          if (isSnapshot) {
            // In frozen snapshot views, allow plain clicks to follow links
            // unless the reader is finishing a drag text selection.
            const domSelection = window.getSelection();
            if (domSelection && !domSelection.isCollapsed) {
              e.preventDefault();
            }
            return;
          }
          if (e.metaKey || e.ctrlKey) {
            if (url) {
              e.preventDefault();
              window.open(url, "_blank", "noopener,noreferrer");
            }
            return;
          }
          // Plain click places the caret inside the link and reveals the
          // floating link bar rather than navigating away while editing.
          e.preventDefault();
        },
      }}
      className={cn(
        "cursor-pointer text-[#0E7A5E] underline underline-offset-[3px] transition-colors hover:text-[#095C47]",
        article?.warning
          ? "decoration-wavy decoration-[#D44466]"
          : "decoration-[#129472]/45 hover:decoration-[#129472]",
      )}
    >
      {props.children}
    </PlateElement>
  );
}

/**
 * Renders inline highlights for commented spans: warm amber for user-initiated
 * threads and cool mint/emerald for AI-initiated threads. Supports overlapping
 * comments (deeper tint), active/hover states, and attaches `data-comment-id`,
 * `data-comment-ids`, and `data-comment-origin` so the margin rail can anchor
 * bubbles and distinguish origin at a glance.
 */
export function CommentLeaf(props: PlateLeafProps) {
  const interaction = useCommentInteraction();
  if (
    interaction &&
    !interaction.commentsInteractive &&
    interaction.openCommentIds.size === 0
  ) {
    return <PlateLeaf {...props} />;
  }

  const leaf = props.leaf as TText & Record<string, unknown>;
  const draftKey = getDraftCommentKey();
  const isDraft = leaf[DRAFT_COMMENT_DECORATION_KEY] === true;

  const commentIds = getCommentKeys(leaf)
    .filter((key) => key !== draftKey && leaf[key] === true)
    .map(getCommentKeyId)
    .filter((id) => !interaction || interaction.openCommentIds.has(id));

  // Undo or history can restore old marks after the thread was closed.
  if (!isDraft && !commentIds.length) return <PlateLeaf {...props} />;

  const primaryId = isDraft ? "draft" : (commentIds.at(-1) ?? null);
  const overlapCount = commentIds.length;

  const isInteractive = interaction?.commentsInteractive ?? true;

  const activeMatchId =
    !isDraft &&
    isInteractive &&
    interaction?.activeCommentId &&
    commentIds.includes(interaction.activeCommentId)
      ? interaction.activeCommentId
      : null;

  const hoveredMatchId =
    !isDraft &&
    isInteractive &&
    interaction?.hoveredCommentId &&
    commentIds.includes(interaction.hoveredCommentId)
      ? interaction.hoveredCommentId
      : null;

  const isActive = isDraft || activeMatchId !== null;
  const isHovered = hoveredMatchId !== null;

  const displayCommentId = activeMatchId ?? hoveredMatchId ?? primaryId;
  const isAiOrigin =
    !isDraft &&
    displayCommentId !== null &&
    Boolean(interaction?.aiCommentIds.has(displayCommentId));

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
        "data-comment-origin": isAiOrigin ? "assistant" : "user",
        onClick: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (!isDraft && isInteractive && primaryId && interaction) {
            e.stopPropagation();
            const domSelection = window.getSelection();
            if (domSelection && !domSelection.isCollapsed) return;
            interaction.selectComment(primaryId);
          }
        },
        onMouseEnter: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (e.buttons !== 0) return;
          if (!isDraft && isInteractive && primaryId && interaction) {
            interaction.hoverComment(primaryId);
          }
        },
        onMouseLeave: (e: React.MouseEvent<HTMLSpanElement>) => {
          if (e.buttons !== 0) return;
          if (!isDraft && isInteractive && primaryId && interaction) {
            interaction.hoverComment(null);
          }
        },
      }}
      className={cn(
        "rounded-[2px] border-b-2 transition-colors",
        isInteractive && "cursor-text",
        isAiOrigin
          ? isActive
            ? "bg-[#A7EAD4]/80 border-[#129472]"
            : isHovered
              ? "bg-[#C2F2E2]/80 border-[#28A882]"
              : overlapCount > 1
                ? "bg-[#B7EEDC]/60 border-[#28A882]/90"
                : cn(
                    "bg-[#D6F5EA]/70 border-[#5BC4A3]/80",
                    isInteractive && "hover:bg-[#B7EEDC]/70",
                  )
          : isActive
            ? "bg-[#FDE68A]/80 border-[#E0A526]"
            : isHovered
              ? "bg-[#FEF0B3]/80 border-[#E8B84B]"
              : overlapCount > 1
                ? "bg-[#FDE68A]/55 border-[#E8B84B]/90"
                : cn(
                    "bg-[#FEF3C7]/65 border-[#F3D06E]/80",
                    isInteractive && "hover:bg-[#FDE68A]/65",
                  ),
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
