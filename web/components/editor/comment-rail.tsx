"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  Check,
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { DocumentComment } from "@/lib/document/comments";
import { useSheetKeyboard } from "@/components/use-sheet-keyboard";
import { cn } from "@/lib/utils";
import { getCommentOrigin } from "./comment-context";

const CARD_GAP = 12;
const DEFAULT_CARD_HEIGHT = 120;

const COMMENT_REMARK_PLUGINS = [remarkGfm];

const COMMENT_MARKDOWN_COMPONENTS: Components = {
  p: ({ children }) => (
    <p className="my-1.5 first:mt-0 last:mb-0">{children}</p>
  ),
  ul: ({ children }) => (
    <ul className="my-1.5 ml-3.5 list-disc space-y-1 first:mt-0 last:mb-0 marker:text-[#607285]">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-1.5 ml-3.5 list-decimal space-y-1 first:mt-0 last:mb-0 marker:text-[#607285]">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-relaxed [&>p]:my-0.5 [&>p:first-child]:mt-0 [&>p:last-child]:mb-0">
      {children}
    </li>
  ),
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="line-through opacity-75">{children}</del>,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => e.stopPropagation()}
      className="text-[#0E7A5E] underline underline-offset-2 hover:text-[#129472]"
    >
      {children}
    </a>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-1.5 border-l-2 border-[#129472]/40 pl-2 italic text-[#475B70] first:mt-0 last:mb-0">
      {children}
    </blockquote>
  ),
  pre: ({ children }) => (
    <pre className="my-1.5 overflow-x-auto rounded-md bg-[#1B2838]/6 p-2 font-mono text-[11px] leading-relaxed first:mt-0 last:mb-0 [&_code]:bg-transparent [&_code]:p-0">
      {children}
    </pre>
  ),
  code: ({ children }) => (
    <code className="rounded bg-[#1B2838]/8 px-1 py-px font-mono text-[11px]">
      {children}
    </code>
  ),
  h1: ({ children }) => (
    <h1 className="mt-2 mb-1 text-xs font-semibold first:mt-0 last:mb-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-2 mb-1 text-xs font-semibold first:mt-0 last:mb-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-1.5 mb-0.5 text-xs font-semibold first:mt-0 last:mb-0">
      {children}
    </h3>
  ),
  hr: () => <hr className="my-2 border-current/15" />,
};

const CommentMarkdown = memo(function CommentMarkdown({
  content,
}: {
  content: string;
}) {
  return (
    <div className="min-w-0 break-words">
      <Markdown
        remarkPlugins={COMMENT_REMARK_PLUGINS}
        components={COMMENT_MARKDOWN_COMPONENTS}
      >
        {content}
      </Markdown>
    </div>
  );
});

type LayoutEntry = {
  id: string;
  idealY: number;
  height: number;
};

/**
 * 1D collision-free vertical layout with Google Docs-style active-card pinning.
 * Keeps bubbles in document order, pins the active bubble directly beside its
 * anchor, and glides neighboring bubbles out of the way cleanly.
 */
function resolveVerticalLayout(
  entries: LayoutEntry[],
  activeId: string | null,
): Record<string, number> {
  if (entries.length === 0) return {};

  const sorted = [...entries].sort((a, b) => a.idealY - b.idealY);
  const positions = new Array<number>(sorted.length);
  const activeIdx = activeId
    ? sorted.findIndex((entry) => entry.id === activeId)
    : -1;

  if (activeIdx === -1) {
    let cursor = 0;
    for (let i = 0; i < sorted.length; i++) {
      const y = Math.max(sorted[i].idealY, cursor);
      positions[i] = y;
      cursor = y + sorted[i].height + CARD_GAP;
    }
  } else {
    // Pin the active card at its anchor
    positions[activeIdx] = Math.max(0, sorted[activeIdx].idealY);

    // Push cards below active downward
    let lowerCursor =
      positions[activeIdx] + sorted[activeIdx].height + CARD_GAP;
    for (let i = activeIdx + 1; i < sorted.length; i++) {
      const y = Math.max(sorted[i].idealY, lowerCursor);
      positions[i] = y;
      lowerCursor = y + sorted[i].height + CARD_GAP;
    }

    // Push cards above active upward
    let upperLimit = positions[activeIdx] - CARD_GAP;
    for (let i = activeIdx - 1; i >= 0; i--) {
      const y = Math.min(sorted[i].idealY, upperLimit - sorted[i].height);
      positions[i] = y;
      upperLimit = y - CARD_GAP;
    }

    // If upper cards got pushed above 0, clamp and sweep downward
    if (positions[0] < 0) {
      let cursor = 0;
      for (let i = 0; i < sorted.length; i++) {
        const y = Math.max(positions[i], cursor);
        positions[i] = y;
        cursor = y + sorted[i].height + CARD_GAP;
      }
    }
  }

  const map: Record<string, number> = {};
  for (let i = 0; i < sorted.length; i++) {
    map[sorted[i].id] = Math.round(positions[i]);
  }
  return map;
}

function DraftCommentBubble({
  quotedText,
  isVisible,
  onSubmit,
  onCancel,
}: {
  quotedText: string;
  isVisible: boolean;
  onSubmit: (message: string, askWale: boolean) => Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Focus once the bubble is actually visible (browsers ignore `.focus()`
  // while an ancestor has `visibility: hidden`). Pass `preventScroll: true` so
  // focusing never yanks the article canvas away from the highlighted passage.
  useEffect(() => {
    if (!isVisible) return;
    inputRef.current?.focus({ preventScroll: true });
    const raf = requestAnimationFrame(() =>
      inputRef.current?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(raf);
  }, [isVisible]);

  const submit = async (askWale: boolean) => {
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onSubmit(trimmed, askWale);
    } finally {
      setSubmitting(false);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      void submit(e.metaKey || e.ctrlKey);
    }
  };

  return (
    <div
      data-testid="draft-comment-bubble"
      className="rounded-xl border border-[#F3C85E] bg-[#FFFBEB] p-3 shadow-md ring-1 ring-[#FDE68A]/70"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-[#8B6214]/80">
          &ldquo;{quotedText.slice(0, 48)}
          {quotedText.length > 48 ? "…" : ""}&rdquo;
        </span>
        <button
          type="button"
          onClick={onCancel}
          title="Cancel (Esc)"
          aria-label="Cancel comment"
          className="cursor-pointer rounded p-0.5 text-[#8B6214]/60 hover:bg-[#FEF3C7] hover:text-[#5C3F0A]"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <textarea
        ref={inputRef}
        rows={2}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="Add a comment…"
        aria-label="New comment"
        className="w-full resize-none rounded-lg border border-[#F3DC9B] bg-white px-2.5 py-1.5 text-sm text-[#1B2838] placeholder:text-[#98ABC0] focus:border-[#129472] focus:outline-none"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={!text.trim() || submitting}
          onClick={() => void submit(true)}
          title="Post comment and ask Wale (⌘↵)"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#129472]/30 bg-[#E3F7F0] px-2 py-1 text-xs font-medium text-[#0E6E54] transition-colors hover:bg-[#D0F1E6] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Sparkles className="size-3 text-[#129472]" />
          <span>Ask Wale</span>
          <kbd
            aria-hidden="true"
            className="rounded bg-[#129472]/12 px-1 py-px font-sans text-[10px] leading-none font-medium text-[#0E6E54]/85"
          >
            ⌘↵
          </kbd>
        </button>
        <button
          type="button"
          disabled={!text.trim() || submitting}
          onClick={() => void submit(false)}
          title="Post comment (↵)"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#E66A86] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#D45271] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span>Comment</span>
          <kbd
            aria-hidden="true"
            className="rounded bg-white/20 px-1 py-px font-sans text-[10px] leading-none font-medium text-white/95"
          >
            ↵
          </kbd>
        </button>
      </div>
    </div>
  );
}

function CommentBubbleCard({
  comment,
  isActive,
  isHovered,
  isAsking,
  onSelect,
  onHover,
  onReply,
  onEditMessage,
  onAskWale,
  onResolve,
  onDelete,
  onUndoEdit,
}: {
  comment: DocumentComment;
  isActive: boolean;
  isHovered: boolean;
  isAsking: boolean;
  onSelect: () => void;
  onHover: (hovering: boolean) => void;
  onReply: (text: string) => Promise<void>;
  onEditMessage: (messageId: string, content: string) => Promise<void>;
  onAskWale: (pendingText?: string) => Promise<void>;
  onResolve: () => Promise<void>;
  onDelete: () => Promise<void>;
  onUndoEdit: () => void;
}) {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (editingMessageId && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editingMessageId]);

  const startEditingMessage = (messageId: string, currentText: string) => {
    onSelect();
    setEditingMessageId(messageId);
    setEditingText(currentText);
  };

  const cancelEditingMessage = () => {
    setEditingMessageId(null);
    setEditingText("");
  };

  const commitEditingMessage = async () => {
    if (!editingMessageId) return;
    const messageId = editingMessageId;
    const trimmed = editingText.trim();
    const original = comment.messages.find((m) => m.id === messageId);

    cancelEditingMessage();

    if (!trimmed || (original && trimmed === original.content)) {
      return;
    }

    await onEditMessage(messageId, trimmed);
  };

  const isAi = getCommentOrigin(comment) === "assistant";
  const hasAgentEngaged = comment.messages.some((m) => m.role === "assistant");

  const handleSendNote = async () => {
    const trimmed = reply.trim();
    if (!trimmed || sending || isAsking) return;
    setSending(true);
    setReply("");
    try {
      await onReply(trimmed);
    } finally {
      setSending(false);
    }
  };

  const handleAsk = async () => {
    if (sending || isAsking) return;
    const pending = reply.trim() || undefined;
    if (pending) setReply("");
    await onAskWale(pending);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (hasAgentEngaged) {
        if (reply.trim()) void handleAsk();
      } else if (e.metaKey || e.ctrlKey) {
        void handleAsk();
      } else {
        void handleSendNote();
      }
    }
  };

  return (
    <div
      data-testid={`comment-bubble-${comment.id}`}
      data-active={isActive}
      data-comment-origin={isAi ? "assistant" : "user"}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onMouseEnter={(e) => {
        if (e.buttons !== 0) return;
        onHover(true);
      }}
      onMouseLeave={(e) => {
        if (e.buttons !== 0) return;
        onHover(false);
      }}
      className={cn(
        "cursor-pointer rounded-xl border p-3 transition-shadow",
        isAi
          ? isActive
            ? "border-[#38B28E] bg-[#EAF9F3] shadow-md ring-1 ring-[#9CE0C9]/70"
            : isHovered
              ? "border-[#6CC9AC] bg-[#F1FBF7] shadow-sm"
              : "border-[#B5E3D3] bg-[#F3FCF9]/95 shadow-xs hover:border-[#38B28E]"
          : isActive
            ? "border-[#F3C85E] bg-[#FFFBEB] shadow-md ring-1 ring-[#FDE68A]/70"
            : isHovered
              ? "border-[#F5D67B] bg-[#FFFDF4] shadow-sm"
              : "border-[#F4E3B2] bg-[#FFFDF5]/95 shadow-xs hover:border-[#F3C85E]",
      )}
    >
      {/* Header */}
      <div className="mb-2 flex items-center justify-between gap-2">
        {isAi ? (
          <span className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-wide text-[#0E7A5E] uppercase">
            <Sparkles className="size-3 text-[#129472]" aria-hidden="true" />
            Wale
          </span>
        ) : (
          <span className="text-[11px] font-semibold tracking-wide text-[#9A6F1B]/75 uppercase">
            Comment
          </span>
        )}
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void onResolve();
            }}
            title="Resolve comment"
            aria-label="Resolve comment"
            className={cn(
              "cursor-pointer rounded p-1 transition-colors",
              isAi
                ? "text-[#0E7A5E]/60 hover:bg-[#D0F1E6] hover:text-[#0E6E54]"
                : "text-[#8B6214]/60 hover:bg-[#E3F7F0] hover:text-[#129472]",
            )}
          >
            <Check className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void onDelete();
            }}
            title="Delete comment"
            aria-label="Delete comment"
            className={cn(
              "cursor-pointer rounded p-1 transition-colors hover:bg-[#FDEBF0] hover:text-[#D44466]",
              isAi ? "text-[#0E7A5E]/60" : "text-[#8B6214]/60",
            )}
          >
            <Trash2 className="size-3.5" />
          </button>
        </div>
      </div>

      {/* Messages */}
      <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
        {comment.messages.map((msg) => {
          const isEditingThis = editingMessageId === msg.id;
          const isEditableUserMsg = msg.role === "user" && !isAsking;

          return (
            <div
              key={msg.id}
              onClick={
                isEditableUserMsg && !isEditingThis
                  ? (e) => {
                      e.stopPropagation();
                      startEditingMessage(msg.id, msg.content);
                    }
                  : undefined
              }
              title={
                isEditableUserMsg && !isEditingThis
                  ? "Click to edit"
                  : undefined
              }
              className={cn(
                "rounded-lg px-2.5 py-1.5 text-xs leading-relaxed text-[#1B2838]",
                msg.role === "assistant"
                  ? isAi
                    ? "bg-[#D6F3E8]/70"
                    : "border border-[#129472]/20 bg-white"
                  : isAi
                    ? "border border-[#EBC96E]/60 bg-white"
                    : "bg-[#FEF3C7]/75",
                isEditableUserMsg &&
                  !isEditingThis &&
                  (isAi
                    ? "cursor-text transition-colors hover:bg-[#FFFDF4]"
                    : "cursor-text transition-colors hover:bg-[#FDE68A]/70"),
              )}
            >
              <div className="mb-0.5 flex items-center justify-between text-[10px] font-medium">
                <span
                  className={
                    msg.role === "assistant"
                      ? isAi
                        ? "text-[#0E7A5E]"
                        : "text-[#129472]"
                      : "text-[#9A6F1B]/80"
                  }
                >
                  {msg.role === "assistant" ? "Wale" : "You"}
                </span>
              </div>
              {isEditingThis ? (
                <textarea
                  ref={editTextareaRef}
                  rows={Math.max(2, editingText.split("\n").length)}
                  value={editingText}
                  aria-label="Edit comment text"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setEditingText(e.target.value)}
                  onBlur={() => void commitEditingMessage()}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      cancelEditingMessage();
                    } else if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void commitEditingMessage();
                    }
                  }}
                  className="w-full resize-none rounded border border-[#129472] bg-white px-2 py-1 text-xs leading-relaxed text-[#1B2838] outline-none"
                />
              ) : (
                <CommentMarkdown content={msg.content} />
              )}
              {msg.edit && (
                <div
                  className={cn(
                    "mt-1.5 flex items-center justify-between gap-2 rounded border px-2 py-1 text-[11px] text-[#0E6E54]",
                    isAi
                      ? "border-[#129472]/25 bg-white/85"
                      : "border-[#129472]/20 bg-[#E3F7F0]/80",
                  )}
                >
                  <span className="truncate font-medium">
                    Edited highlighted text
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUndoEdit();
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-[#129472] hover:bg-[#D0F1E6]"
                  >
                    <RotateCcw className="size-2.5" />
                    Undo
                  </button>
                </div>
              )}
            </div>
          );
        })}

        {isAsking && (
          <div className="flex items-center gap-1.5 px-1 py-1 text-xs text-[#129472]">
            <Loader2 className="size-3 animate-spin" />
            <span>Wale is thinking…</span>
          </div>
        )}
      </div>

      {/* Reply controls: once Wale is engaged in a thread, every reply goes straight to Wale */}
      {isActive ? (
        <div
          className={cn(
            "mt-2.5 space-y-1.5 border-t pt-2",
            isAi ? "border-[#C2E9DC]" : "border-[#F4E3B2]",
          )}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder={
                hasAgentEngaged ? "Reply to Wale…" : "Reply or ask Wale…"
              }
              aria-label="Reply to comment"
              className={cn(
                "min-w-0 flex-1 rounded-md border bg-white px-2 py-1 text-xs text-[#1B2838] placeholder:text-[#98ABC0] focus:border-[#129472] focus:outline-none",
                isAi ? "border-[#B5E3D3]" : "border-[#F3DC9B]",
              )}
            />
            <button
              type="button"
              disabled={!reply.trim() || sending || isAsking}
              onClick={() =>
                void (hasAgentEngaged ? handleAsk() : handleSendNote())
              }
              title={hasAgentEngaged ? "Reply to Wale (↵)" : "Add reply note (↵)"}
              aria-label="Send reply"
              className={cn(
                "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-white disabled:cursor-not-allowed disabled:opacity-40",
                hasAgentEngaged
                  ? "bg-[#129472] hover:bg-[#0E7A5E]"
                  : "bg-[#E66A86] hover:bg-[#D45271]",
              )}
            >
              <Send className="size-3" />
            </button>
          </div>
          {!hasAgentEngaged && (
            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={sending || isAsking}
                onClick={() => void handleAsk()}
                title="Ask Wale (⌘↵)"
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#129472]/30 px-2 py-1 text-[11px] font-medium text-[#0E6E54] transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                  isAi
                    ? "bg-white hover:bg-[#D6F3E8]"
                    : "bg-[#E3F7F0] hover:bg-[#D0F1E6]",
                )}
              >
                <Sparkles className="size-3 text-[#129472]" />
                <span>Ask Wale</span>
                <kbd
                  aria-hidden="true"
                  className="rounded bg-[#129472]/12 px-1 py-px font-sans text-[10px] leading-none font-medium text-[#0E6E54]/85"
                >
                  ⌘↵
                </kbd>
              </button>
            </div>
          )}
        </div>
      ) : (
        <div
          className={cn(
            "mt-2 flex items-center justify-between border-t pt-1.5 text-[11px]",
            isAi
              ? "border-[#C2E9DC]/70 text-[#0E7A5E]/75"
              : "border-[#F4E3B2]/70 text-[#9A6F1B]/75",
          )}
        >
          <span>{hasAgentEngaged ? "Click to reply to Wale" : "Click to reply"}</span>
          {!hasAgentEngaged && (
            <button
              type="button"
              disabled={isAsking}
              onClick={(e) => {
                e.stopPropagation();
                onSelect();
                void onAskWale();
              }}
              className={cn(
                "inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium",
                isAi
                  ? "text-[#0E7A5E] hover:bg-[#D6F3E8]"
                  : "text-[#129472] hover:bg-[#E3F7F0]",
              )}
            >
              <Sparkles className="size-3" />
              Ask Wale
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function CommentRail({
  compact,
  open,
  onClose,
  paperRef,
  comments,
  draftQuotedText,
  activeCommentId,
  hoveredCommentId,
  askingCommentIds,
  layoutVersion,
  onSelectComment,
  onHoverComment,
  pendingNotes,
  onSubmitDraft,
  onCancelDraft,
  onReply,
  onEditMessage,
  onAskWale,
  onResolve,
  onDelete,
  onUndoEdit,
}: {
  compact: boolean;
  open: boolean;
  onClose: () => void;
  paperRef: RefObject<HTMLDivElement | null>;
  comments: DocumentComment[];
  draftQuotedText: string | null;
  activeCommentId: string | null;
  hoveredCommentId: string | null;
  askingCommentIds: Set<string>;
  layoutVersion: number;
  onSelectComment: (id: string | null) => void;
  onHoverComment: (id: string | null) => void;
  pendingNotes: DocumentComment[];
  onSubmitDraft: (message: string, askWale: boolean) => Promise<void>;
  onCancelDraft: () => void;
  onReply: (commentId: string, text: string) => Promise<void>;
  onEditMessage: (
    commentId: string,
    messageId: string,
    content: string,
  ) => Promise<void>;
  onAskWale: (commentId: string, pendingText?: string) => Promise<void>;
  onResolve: (commentId: string) => Promise<void>;
  onDelete: (commentId: string) => Promise<void>;
  onUndoEdit: () => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const cardRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const [animatedIds, setAnimatedIds] = useState<Set<string>>(() => new Set());
  const [positions, setPositions] = useState<Record<string, number>>({});
  const [minHeight, setMinHeight] = useState(200);

  const visibleIds = useMemo(() => {
    const ids = comments.map((c) => c.id);
    if (draftQuotedText !== null) ids.push("draft");
    return ids;
  }, [comments, draftQuotedText]);

  const recomputePositions = useCallback(() => {
    if (compact) return;
    const paperEl = paperRef.current;
    const railEl = railRef.current;
    if (!paperEl || !railEl) return;

    const railRect = railEl.getBoundingClientRect();
    const entries: LayoutEntry[] = [];

    for (const id of visibleIds) {
      const anchor =
        id === "draft"
          ? paperEl.querySelector<HTMLElement>('[data-comment-draft="true"]')
          : (paperEl.querySelector<HTMLElement>(
              `[data-comment-ids~="${id}"]`,
            ) ??
            paperEl.querySelector<HTMLElement>(`[data-comment-id="${id}"]`));

      if (!anchor) continue;

      const anchorRect = anchor.getBoundingClientRect();
      const cardEl = cardRefs.current.get(id);
      const height = cardEl?.offsetHeight || DEFAULT_CARD_HEIGHT;

      entries.push({
        id,
        idealY: Math.max(0, anchorRect.top - railRect.top),
        height,
      });
    }

    const next = resolveVerticalLayout(
      entries,
      draftQuotedText !== null ? "draft" : activeCommentId,
    );

    let maxBottom = 200;
    for (const entry of entries) {
      const y = next[entry.id] ?? 0;
      maxBottom = Math.max(maxBottom, y + entry.height + 32);
    }
    setMinHeight(maxBottom);

    setPositions((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === next[k])
      ) {
        return prev;
      }
      return next;
    });
  }, [compact, paperRef, visibleIds, draftQuotedText, activeCommentId]);

  useLayoutEffect(() => {
    recomputePositions();
    const raf = requestAnimationFrame(recomputePositions);
    return () => cancelAnimationFrame(raf);
  }, [recomputePositions, layoutVersion, comments]);

  // Enable smooth gliding only AFTER a card's initial position has painted,
  // so brand-new bubbles appear right beside their anchor instead of sliding
  // down from y=0. Prune unmounted IDs (especially `"draft"`) immediately so
  // subsequent drafts also mount without animating from the top.
  useEffect(() => {
    const currentIds = new Set(Object.keys(positions));
    const hasStale = Array.from(animatedIds).some((id) => !currentIds.has(id));
    const newlyPositioned = Object.keys(positions).filter(
      (id) => !animatedIds.has(id),
    );
    if (!hasStale && newlyPositioned.length === 0) return;

    if (hasStale) {
      setAnimatedIds((prev) => {
        const next = new Set<string>();
        for (const id of prev) {
          if (currentIds.has(id)) next.add(id);
        }
        return next;
      });
    }

    if (newlyPositioned.length === 0) return;

    const raf = requestAnimationFrame(() => {
      setAnimatedIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyPositioned) {
          if (currentIds.has(id)) next.add(id);
        }
        return next;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [positions, animatedIds]);

  useEffect(() => {
    if (compact) return;
    const paperEl = paperRef.current;
    const railEl = railRef.current;
    if (!paperEl || !railEl) return;

    const resizeObserver = new ResizeObserver(() => {
      recomputePositions();
    });

    resizeObserver.observe(paperEl);
    resizeObserver.observe(railEl);
    for (const card of cardRefs.current.values()) {
      resizeObserver.observe(card);
    }

    // Recompute immediately whenever Slate adds/removes/updates comment spans
    // inside the essay DOM (e.g. draft -> committed, Cmd+Z, AI edits).
    const mutationObserver = new MutationObserver(() => {
      recomputePositions();
    });
    mutationObserver.observe(paperEl, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        "data-comment-id",
        "data-comment-ids",
        "data-comment-draft",
      ],
    });

    window.addEventListener("resize", recomputePositions);
    return () => {
      resizeObserver.disconnect();
      mutationObserver.disconnect();
      window.removeEventListener("resize", recomputePositions);
    };
  }, [compact, paperRef, recomputePositions, visibleIds]);

  const setCardRef = useCallback(
    (id: string) => (el: HTMLDivElement | null) => {
      if (el) {
        cardRefs.current.set(id, el);
      } else {
        cardRefs.current.delete(id);
      }
    },
    [],
  );

  useSheetKeyboard(railRef, open);

  // A tapped highlight can be far down the list. Scroll just the sheet
  // so the reader keeps their place in the document.
  useLayoutEffect(() => {
    if (!open || !railRef.current) return;
    const target = draftQuotedText !== null ? "draft" : activeCommentId;
    const card = target ? cardRefs.current.get(target) : null;
    const headerHeight = railRef.current.firstElementChild?.clientHeight ?? 0;
    railRef.current.scrollTop = card ? card.offsetTop - headerHeight : 0;
  }, [open, activeCommentId, draftQuotedText]);

  return (
    <div
      ref={railRef}
      data-testid="comment-rail"
      style={compact ? undefined : { minHeight }}
      onClick={(event) => event.stopPropagation()}
      className={cn(
        "wale-comments relative w-[260px] shrink-0 self-stretch",
        "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:max-h-[60dvh] max-lg:w-full max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:rounded-t-2xl max-lg:border-t max-lg:bg-white max-lg:px-4 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:shadow-[0_-4px_24px_#1b283820]",
        !open && "max-lg:hidden",
      )}
    >
      {compact && (
        <div className="sticky top-0 z-10 flex h-12 items-center justify-between bg-white text-sm font-semibold">
          Comments
          <button type="button" aria-label="Close comments" className="grid size-10 place-items-center" onClick={onClose}>
            <X className="size-5" />
          </button>
        </div>
      )}
      {visibleIds.length === 0 && (
        <p className="pb-4 text-sm text-muted-foreground">
          Select text in the document and tap Comment to start a thread.
        </p>
      )}
      {comments.map((comment) => {
        const y = positions[comment.id];
        const canAnimate = animatedIds.has(comment.id);
        return (
          <div
            key={comment.id}
            inert={pendingNotes.includes(comment)}
            ref={setCardRef(comment.id)}
            style={compact ? undefined : {
              top: `${y ?? 0}px`,
              visibility: y === undefined ? "hidden" : "visible",
            }}
            className={cn(
              compact ? "mb-3" : "absolute right-0 left-0",
              canAnimate && "transition-[top] duration-150 ease-out",
            )}
          >
            {compact && (
              <p
                className={cn(
                  "mb-2 line-clamp-2 border-l-2 pl-2 text-sm text-muted-foreground",
                  getCommentOrigin(comment) === "assistant"
                    ? "border-[#47BA96]"
                    : "border-amber-300",
                )}
              >
                {comment.quotedText}
              </p>
            )}
            <CommentBubbleCard
              comment={comment}
              isActive={activeCommentId === comment.id}
              isHovered={hoveredCommentId === comment.id}
              isAsking={askingCommentIds.has(comment.id)}
              onSelect={() => onSelectComment(comment.id)}
              onHover={(hovering) =>
                onHoverComment(hovering ? comment.id : null)
              }
              onReply={(text) => onReply(comment.id, text)}
              onEditMessage={(messageId, content) =>
                onEditMessage(comment.id, messageId, content)
              }
              onAskWale={(pendingText) => onAskWale(comment.id, pendingText)}
              onResolve={() => onResolve(comment.id)}
              onDelete={() => onDelete(comment.id)}
              onUndoEdit={onUndoEdit}
            />
          </div>
        );
      })}

      {draftQuotedText !== null && (
        <div
          ref={setCardRef("draft")}
          style={compact ? undefined : {
            top: `${positions["draft"] ?? 0}px`,
            visibility: positions["draft"] === undefined ? "hidden" : "visible",
          }}
          className={cn(
            compact ? "mb-3" : "absolute right-0 left-0",
            animatedIds.has("draft") &&
              "transition-[top] duration-150 ease-out",
          )}
        >
          <DraftCommentBubble
            quotedText={draftQuotedText}
            isVisible={compact ? open : positions["draft"] !== undefined}
            onSubmit={onSubmitDraft}
            onCancel={onCancelDraft}
          />
        </div>
      )}
    </div>
  );
}
