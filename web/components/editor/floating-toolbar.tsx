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
  MessageSquarePlus,
  Quote,
  Strikethrough,
  Underline,
} from "lucide-react";
import { KEYS } from "platejs";
import {
  useEditorId,
  useEditorRef,
  useEditorSelector,
  useEventEditorValue,
} from "platejs/react";
import { cn } from "@/lib/utils";
import { useCommentInteraction } from "./comment-context";

const MARK_BUTTONS = [
  { key: KEYS.bold, label: "Bold", icon: Bold },
  { key: KEYS.italic, label: "Italic", icon: Italic },
  { key: KEYS.underline, label: "Underline", icon: Underline },
  { key: KEYS.strikethrough, label: "Strikethrough", icon: Strikethrough },
  { key: KEYS.highlight, label: "Highlight", icon: Highlighter },
] as const;

const BLOCK_BUTTONS = [
  { type: KEYS.h1, label: "Heading 1", icon: Heading1 },
  { type: KEYS.h2, label: "Heading 2", icon: Heading2 },
  { type: KEYS.blockquote, label: "Quote", icon: Quote },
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

  const floatingToolbarState = useFloatingToolbarState({
    editorId,
    focusedEditorId,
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

  if (hidden) return null;

  return (
    <div
      ref={ref}
      {...rootProps}
      data-testid="floating-toolbar"
      role="toolbar"
      aria-label="Text formatting"
      className="z-50 flex items-center gap-0.5 rounded-lg border border-neutral-200 bg-white/95 p-1 shadow-md backdrop-blur"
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
              "flex size-7 items-center justify-center rounded-md text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950",
              isActive &&
                "bg-neutral-900 text-white hover:bg-neutral-800 hover:text-white",
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}

      <div className="mx-1 h-4 w-px bg-neutral-200" />

      {BLOCK_BUTTONS.map(({ type, label, icon: Icon }) => {
        const isActive = activeBlockType === type;
        return (
          <button
            key={type}
            type="button"
            title={label}
            aria-label={label}
            aria-pressed={isActive}
            onMouseDown={(e) => {
              e.preventDefault();
              editor.tf.setNodes({ type: isActive ? KEYS.p : type });
            }}
            className={cn(
              "flex size-7 items-center justify-center rounded-md text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950",
              isActive &&
                "bg-neutral-900 text-white hover:bg-neutral-800 hover:text-white",
            )}
          >
            <Icon className="size-3.5" />
          </button>
        );
      })}

      {commentInteraction && (
        <>
          <div className="mx-1 h-4 w-px bg-neutral-200" />
          <button
            type="button"
            title="Add comment (⌘⌥M)"
            aria-label="Comment"
            onMouseDown={(e) => {
              e.preventDefault();
              commentInteraction.startDraftComment();
            }}
            className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-amber-900 transition-colors hover:bg-amber-100"
          >
            <MessageSquarePlus className="size-3.5 text-amber-700" />
            <span>Comment</span>
          </button>
        </>
      )}
    </div>
  );
}
