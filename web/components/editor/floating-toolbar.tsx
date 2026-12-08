"use client";

import {
  flip,
  offset,
  useFloatingToolbar,
  useFloatingToolbarState,
} from "@platejs/floating";
import {
  Bold,
  Heading1,
  Heading2,
  Highlighter,
  Italic,
  Link2,
  MessageSquarePlus,
  Quote,
  Strikethrough,
  Superscript,
  Underline,
} from "lucide-react";
import { KEYS } from "platejs";
import {
  useEditorId,
  useEditorRef,
  useEditorSelector,
  useEventEditorValue,
} from "platejs/react";
import { getLinkAbove } from "@/lib/document/link-utils";
import { rangeTouchesPendingHunk } from "@/lib/document/review-hunks";
import { cn } from "@/lib/utils";
import { useCommentInteraction } from "./comment-context";
import { useFootnotePopover } from "./footnote-popover";
import { useLinkPopover } from "./link-popover";

const MARK_BUTTONS = [
  { key: KEYS.bold, label: "Bold", icon: Bold },
  { key: KEYS.italic, label: "Italic", icon: Italic },
  { key: KEYS.underline, label: "Underline", icon: Underline },
  { key: KEYS.strikethrough, label: "Strikethrough", icon: Strikethrough },
  { key: KEYS.highlight, label: "Highlight", icon: Highlighter },
] as const;

const BLOCK_BUTTONS = [
  { type: KEYS.h1, label: "Heading 1", title: "Heading 1 (⌘⌥1)", icon: Heading1 },
  { type: KEYS.h2, label: "Heading 2", title: "Heading 2 (⌘⌥2)", icon: Heading2 },
  { type: KEYS.blockquote, label: "Quote", title: "Quote", icon: Quote },
] as const;

/**
 * Quiet, selection-anchored formatting pill powered by `@platejs/floating`.
 * Includes formatting controls and a Google Docs-style Comment trigger.
 */
export function FloatingToolbar() {
  const editor = useEditorRef();
  const editorId = useEditorId();
  const focusedEditorId = useEventEditorValue("focus");
  const commentInteraction = useCommentInteraction();
  const linkPopover = useLinkPopover();
  const footnotePopover = useFootnotePopover();

  const touchesPendingHunk = useEditorSelector(
    (ed) => rangeTouchesPendingHunk(ed, ed.selection),
    [],
  );

  const floatingToolbarState = useFloatingToolbarState({
    editorId,
    focusedEditorId,
    hideToolbar: Boolean(linkPopover?.isOpen || footnotePopover?.isOpen) || touchesPendingHunk,
    floatingOptions: {
      placement: "top",
      middleware: [offset(10), flip({ padding: 12 })],
    },
  });

  const {
    hidden,
    props: rootProps,
    ref,
  } = useFloatingToolbar(floatingToolbarState);

  const activeMarks = useEditorSelector((ed) => ed.api.marks() ?? {}, []);
  const activeBlockType = useEditorSelector((ed) => {
    const entry = ed.api.block();
    return entry ? (entry[0].type as string) : KEYS.p;
  }, []);
  const isInLink = useEditorSelector((ed) => Boolean(getLinkAbove(ed)), []);

  if (hidden) return null;

  return (
    <div
      ref={ref}
      {...rootProps}
      data-testid="floating-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      className="wale-toolbar z-50 flex items-center gap-0.5 rounded-lg border border-[#D8E6F2] bg-white/95 p-1 shadow-md backdrop-blur"
    >
      {MARK_BUTTONS.map(({ key, label, icon: Icon }) => {
        const isActive = Boolean(activeMarks[key]);
        return (
          <button
            key={key}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={isActive}
            onMouseDown={(e) => {
              e.preventDefault();
              editor.tf.toggleMark(key);
            }}
            className={cn(
              "flex size-7 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#A83353]",
              isActive &&
                "bg-[#129472] text-white hover:bg-[#0E7A5E] hover:text-white",
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}

      {linkPopover && (
        <button
          type="button"
          title="Link (⌘K)"
          aria-label="Link"
          aria-pressed={isInLink}
          onMouseDown={(e) => {
            e.preventDefault();
            linkPopover.openLinkPopover();
          }}
          className={cn(
            "flex size-7 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#A83353]",
            isInLink &&
              "bg-[#129472] text-white hover:bg-[#0E7A5E] hover:text-white",
          )}
        >
          <Link2 className="size-3.5" />
        </button>
      )}

      {footnotePopover?.canEdit && (
        <button
          type="button"
          title="Add footnote (⌘⌥F / Ctrl+Alt+F)"
          aria-label="Add footnote"
          onMouseDown={(event) => event.preventDefault()}
          onClick={footnotePopover.open}
          className="flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-xs font-medium text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#A83353]"
        >
          <Superscript className="size-3.5" />
          <span className="hidden sm:inline">Footnote</span>
        </button>
      )}

      <div className="mx-1 h-4 w-px bg-[#E1EBF4]" />

      {BLOCK_BUTTONS.map(({ type, label, title, icon: Icon }) => {
        const isActive = activeBlockType === type;
        return (
          <button
            key={type}
            type="button"
            title={title}
            aria-label={label}
            aria-pressed={isActive}
            onMouseDown={(e) => {
              e.preventDefault();
              editor.tf.setNodes({ type: isActive ? KEYS.p : type });
            }}
            className={cn(
              "flex size-7 items-center justify-center rounded-md text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#A83353]",
              isActive &&
                "bg-[#129472] text-white hover:bg-[#0E7A5E] hover:text-white",
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}

      {commentInteraction?.startDraftComment && (
        <>
          <div className="mx-1 h-4 w-px bg-[#E1EBF4]" />
          <button
            type="button"
            title="Add comment (⌘⌥M)"
            aria-label="Comment"
            onMouseDown={(e) => {
              e.preventDefault();
              commentInteraction.startDraftComment?.();
            }}
            className="max-lg:order-first max-lg:shrink-0 flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[#A83353] transition-colors hover:bg-[#FDEBF0]"
          >
            <MessageSquarePlus className="size-3.5 text-[#E66A86]" />
            <span>Comment</span>
          </button>
        </>
      )}
    </div>
  );
}
