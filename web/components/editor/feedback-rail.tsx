"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Pencil,
  RotateCcw,
  Send,
  Trash2,
  X,
} from "lucide-react";
import { useSheetKeyboard } from "@/components/use-sheet-keyboard";
import {
  DEFAULT_REVIEWER_PALETTE,
  type ReviewerColorPalette,
} from "@/lib/share/colors";
import {
  type FeedbackAnchor,
  MAX_MESSAGE_LENGTH,
} from "@/lib/share/types";
import { cn } from "@/lib/utils";
import { useMarginLayout } from "./use-margin-layout";

export type FeedbackRailMessage = {
  id: string;
  authorType: "reviewer" | "owner";
  authorName: string;
  content: string;
  createdAt: string;
  editedAt?: string;
  canEdit: boolean;
};

export type FeedbackRailThread = {
  id: string;
  status: "open" | "resolved";
  authorName: string;
  anchor: FeedbackAnchor;
  quotedText: string;
  messages: FeedbackRailMessage[];
  canDelete: boolean;
  canResolve: boolean;
  /** False when the parent share link was revoked (owner can still view history). */
  canReply?: boolean;
  createdAt: string;
  palette?: ReviewerColorPalette;
};

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function FeedbackDraftBubble({
  quotedText,
  initialText = "",
  reviewerName,
  isVisible,
  onTextChange,
  onSubmit,
  onCancel,
}: {
  quotedText: string;
  initialText?: string;
  reviewerName?: string | null;
  isVisible: boolean;
  onTextChange?: (text: string) => void;
  onSubmit: (message: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [submitting, setSubmitting] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    onTextChange?.(text);
  }, [onTextChange, text]);

  useEffect(() => {
    if (!isVisible) return;
    const focusInput = () => {
      const el = inputRef.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    };
    focusInput();
    const raf = requestAnimationFrame(focusInput);
    return () => cancelAnimationFrame(raf);
  }, [isVisible]);

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      const ok = await onSubmit(trimmed);
      if (ok) {
        setText("");
        onTextChange?.("");
      }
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
      void submit();
    }
  };

  return (
    <div
      data-testid="feedback-draft-bubble"
      className="rounded-xl border border-[#818CF8] bg-[#F5F7FF] p-3 shadow-md ring-1 ring-[#C7D2FE]/70"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-[#3647A8]/85">
          &ldquo;{quotedText.slice(0, 48)}
          {quotedText.length > 48 ? "…" : ""}&rdquo;
        </span>
        <button
          type="button"
          onClick={onCancel}
          title="Cancel (Esc)"
          aria-label="Cancel comment"
          className="cursor-pointer rounded p-0.5 text-[#3647A8]/60 hover:bg-[#E0E7FF] hover:text-[#1E2B75]"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <textarea
        ref={inputRef}
        rows={3}
        value={text}
        maxLength={MAX_MESSAGE_LENGTH}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={
          reviewerName
            ? `Add a comment as ${reviewerName}…`
            : "Add a comment…"
        }
        aria-label="New feedback comment"
        className="w-full resize-none rounded-lg border border-[#C7D2FE] bg-white px-2.5 py-1.5 text-sm text-[#1B2838] placeholder:text-[#98ABC0] focus:border-[#4F46E5] focus:outline-none"
      />
      <div className="mt-2 flex items-center justify-between gap-2">
        <span className="text-[10px] text-[#5B6B82]">
          Private to you &amp; author
        </span>
        <button
          type="button"
          data-testid="feedback-draft-submit"
          disabled={!text.trim() || submitting}
          onClick={() => void submit()}
          title="Post comment (↵)"
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#4F46E5] px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-[#4338CA] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <span>{submitting ? "Posting…" : "Comment"}</span>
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

export function FeedbackThreadCard({
  thread,
  mode,
  isActive,
  isHovered,
  showQuote = false,
  onSelect,
  onHover,
  onReply,
  onEditMessage,
  onResolve,
  onReopen,
  onDelete,
}: {
  thread: FeedbackRailThread;
  mode: "reviewer" | "owner";
  isActive: boolean;
  isHovered: boolean;
  showQuote?: boolean;
  onSelect: () => void;
  onHover: (hovering: boolean) => void;
  onReply: (text: string) => Promise<boolean>;
  onEditMessage: (messageId: string, content: string) => Promise<boolean>;
  onResolve?: () => Promise<void>;
  onReopen?: () => Promise<void>;
  onDelete?: () => Promise<void>;
}) {
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const editTextareaRef = useRef<HTMLTextAreaElement>(null);

  const palette = thread.palette ?? DEFAULT_REVIEWER_PALETTE;
  const isResolved = thread.status === "resolved";
  const canReply = thread.canReply ?? true;

  useEffect(() => {
    if (!isActive) setConfirmingDelete(false);
  }, [isActive]);

  useEffect(() => {
    if (editingMessageId && editTextareaRef.current) {
      const el = editTextareaRef.current;
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editingMessageId]);

  const startEditing = (messageId: string, currentText: string) => {
    onSelect();
    setEditingMessageId(messageId);
    setEditingText(currentText);
  };

  const cancelEditing = () => {
    if (savingEdit) return;
    setEditingMessageId(null);
    setEditingText("");
  };

  const commitEditing = async () => {
    if (!editingMessageId || savingEdit) return;
    const msgId = editingMessageId;
    const trimmed = editingText.trim();
    const original = thread.messages.find((m) => m.id === msgId);

    if (!trimmed || (original && trimmed === original.content)) {
      cancelEditing();
      return;
    }

    setSavingEdit(true);
    try {
      const ok = await onEditMessage(msgId, trimmed);
      if (ok) {
        setEditingMessageId(null);
        setEditingText("");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSendReply = async () => {
    const trimmed = reply.trim();
    if (!trimmed || sending || !canReply) return;
    setSending(true);
    try {
      const ok = await onReply(trimmed);
      if (ok) setReply("");
    } finally {
      setSending(false);
    }
  };

  const replyPlaceholder =
    mode === "owner" ? `Reply to ${thread.authorName}…` : "Add a reply…";

  return (
    <div
      role="region"
      aria-label={`Feedback thread by ${thread.authorName}`}
      tabIndex={0}
      data-testid={`feedback-bubble-${thread.id}`}
      data-active={isActive}
      data-status={thread.status}
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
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
        "cursor-pointer rounded-xl border p-3 transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-[#4F46E5]",
        isResolved && "opacity-85",
        isActive
          ? palette.cardActive
          : isHovered
            ? palette.cardHover
            : palette.cardIdle,
      )}
    >
      {/* Header */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn("size-2 shrink-0 rounded-full", palette.dot)}
          />
          <span
            className={cn(
              "truncate text-[11px] font-semibold",
              palette.badgeText,
            )}
          >
            {thread.authorName}
          </span>
          {isResolved && (
            <span className="shrink-0 rounded bg-[#E3F7F0] px-1.5 py-0.5 text-[10px] font-medium text-[#0E6E54]">
              Resolved
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          {confirmingDelete && thread.canDelete && onDelete ? (
            <div
              className="flex items-center gap-1"
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                data-testid={`feedback-delete-confirm-${thread.id}`}
                onClick={() => {
                  setConfirmingDelete(false);
                  void onDelete();
                }}
                className="cursor-pointer rounded bg-[#D44466] px-1.5 py-0.5 text-[10px] font-medium text-white hover:bg-[#B83252]"
              >
                Delete
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] text-muted-foreground hover:bg-black/5"
              >
                Cancel
              </button>
            </div>
          ) : (
            <>
              {thread.canResolve && !isResolved && onResolve && (
                <button
                  type="button"
                  data-testid={`feedback-resolve-${thread.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onResolve();
                  }}
                  title="Resolve comment"
                  aria-label="Resolve comment"
                  className="cursor-pointer rounded p-1 text-[#54687B] transition-colors hover:bg-[#E3F7F0] hover:text-[#129472]"
                >
                  <Check className="size-3.5" />
                </button>
              )}
              {thread.canResolve && isResolved && onReopen && (
                <button
                  type="button"
                  data-testid={`feedback-reopen-${thread.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    void onReopen();
                  }}
                  title="Reopen comment"
                  aria-label="Reopen comment"
                  className="cursor-pointer rounded p-1 text-[#54687B] transition-colors hover:bg-[#EEF2FF] hover:text-[#4F46E5]"
                >
                  <RotateCcw className="size-3.5" />
                </button>
              )}
              {thread.canDelete && onDelete && (
                <button
                  type="button"
                  data-testid={`feedback-delete-${thread.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect();
                    setConfirmingDelete(true);
                  }}
                  title="Delete comment"
                  aria-label="Delete comment"
                  className="cursor-pointer rounded p-1 text-[#54687B] transition-colors hover:bg-[#FDEBF0] hover:text-[#D44466]"
                >
                  <Trash2 className="size-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {showQuote && thread.quotedText && (
        <p
          className={cn(
            "mb-2 line-clamp-2 border-l-2 pl-2 text-xs text-muted-foreground",
            palette.quoteBorder,
          )}
        >
          &ldquo;{thread.quotedText}&rdquo;
        </p>
      )}

      {/* Messages — strictly plain text (no Markdown images/HTML) */}
      <div className="max-h-60 space-y-2 overflow-y-auto pr-0.5">
        {thread.messages.map((msg, index) => {
          const isOwnerMsg = msg.authorType === "owner";
          const isEditingThis = editingMessageId === msg.id;
          const prevMsg = index > 0 ? thread.messages[index - 1] : null;
          // The card header already shows the reviewer's name, so omit the
          // per-message label on the opening message and consecutive messages
          // from the same speaker.
          const showAuthorName =
            index === 0
              ? isOwnerMsg || msg.authorName !== thread.authorName
              : prevMsg?.authorType !== msg.authorType ||
                prevMsg?.authorName !== msg.authorName;

          const timestampEl = (
            <span suppressHydrationWarning className="text-[#8092A5]">
              {formatShortTime(msg.createdAt)}
              {msg.editedAt ? " · edited" : ""}
            </span>
          );

          const editButtonEl = msg.canEdit && !isEditingThis && (
            <button
              type="button"
              data-testid={`feedback-edit-msg-${msg.id}`}
              onClick={(e) => {
                e.stopPropagation();
                startEditing(msg.id, msg.content);
              }}
              title="Edit message"
              aria-label="Edit message"
              className="cursor-pointer rounded p-0.5 text-[#8092A5] opacity-0 transition-opacity hover:bg-black/5 hover:text-[#1B2838] focus:opacity-100 group-hover:opacity-100"
            >
              <Pencil className="size-2.5" />
            </button>
          );

          return (
            <div
              key={msg.id}
              data-author-type={msg.authorType}
              className={cn(
                "group rounded-lg px-2.5 py-1.5 text-xs leading-relaxed text-[#1B2838]",
                isOwnerMsg
                  ? "border border-[#129472]/25 bg-[#EAF9F3]/80"
                  : "border border-black/5 bg-white/90",
              )}
            >
              <div className="mb-0.5 flex items-center justify-between gap-2 text-[10px]">
                {showAuthorName ? (
                  <>
                    <span
                      className={cn(
                        "font-semibold",
                        isOwnerMsg ? "text-[#0E7A5E]" : palette.badgeText,
                      )}
                    >
                      {isOwnerMsg ? "Author" : msg.authorName}
                    </span>
                    <div className="flex items-center gap-1">
                      {timestampEl}
                      {editButtonEl}
                    </div>
                  </>
                ) : (
                  <>
                    {timestampEl}
                    {editButtonEl}
                  </>
                )}
              </div>

              {isEditingThis ? (
                <div
                  className="space-y-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  <textarea
                    ref={editTextareaRef}
                    rows={Math.max(2, editingText.split("\n").length)}
                    value={editingText}
                    maxLength={MAX_MESSAGE_LENGTH}
                    aria-label="Edit message"
                    onChange={(e) => setEditingText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") {
                        e.preventDefault();
                        cancelEditing();
                      } else if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void commitEditing();
                      }
                    }}
                    className="w-full resize-none rounded border border-[#4F46E5] bg-white px-2 py-1 text-xs leading-relaxed text-[#1B2838] outline-none"
                  />
                  <div className="flex items-center justify-end gap-1">
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={cancelEditing}
                      className="cursor-pointer rounded px-2 py-0.5 text-[10px] text-muted-foreground hover:bg-black/5"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={!editingText.trim() || savingEdit}
                      onClick={() => void commitEditing()}
                      className="cursor-pointer rounded bg-[#4F46E5] px-2 py-0.5 text-[10px] font-medium text-white hover:bg-[#4338CA] disabled:opacity-40"
                    >
                      {savingEdit ? "Saving…" : "Save"}
                    </button>
                  </div>
                </div>
              ) : (
                <p
                  onClick={
                    msg.canEdit
                      ? (e) => {
                          e.stopPropagation();
                          startEditing(msg.id, msg.content);
                        }
                      : undefined
                  }
                  className={cn(
                    "min-w-0 whitespace-pre-wrap break-words",
                    msg.canEdit && "cursor-text",
                  )}
                >
                  {msg.content}
                </p>
              )}
            </div>
          );
        })}
      </div>

      {/* Reply input */}
      {!canReply ? (
        <div className="mt-2 border-t border-black/8 pt-1.5 text-[10px] text-[#64748B]">
          Link revoked — replies disabled
        </div>
      ) : isActive ? (
        <div
          className="mt-2.5 space-y-1 border-t border-black/8 pt-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              data-testid={`feedback-reply-input-${thread.id}`}
              value={reply}
              maxLength={MAX_MESSAGE_LENGTH}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void handleSendReply();
                }
              }}
              placeholder={replyPlaceholder}
              aria-label={replyPlaceholder}
              className="min-w-0 flex-1 rounded-md border border-[#CBD5E1] bg-white px-2 py-1 text-xs text-[#1B2838] placeholder:text-[#98ABC0] focus:border-[#4F46E5] focus:outline-none"
            />
            <button
              type="button"
              data-testid={`feedback-reply-send-${thread.id}`}
              disabled={!reply.trim() || sending}
              onClick={() => void handleSendReply()}
              title={
                mode === "owner"
                  ? `Send private reply to ${thread.authorName} (↵)`
                  : "Send reply (↵)"
              }
              aria-label="Send reply"
              className={cn(
                "flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-white disabled:cursor-not-allowed disabled:opacity-40",
                mode === "owner"
                  ? "bg-[#129472] hover:bg-[#0E7A5E]"
                  : "bg-[#4F46E5] hover:bg-[#4338CA]",
              )}
            >
              <Send className="size-3" />
            </button>
          </div>
          {mode === "owner" && (
            <p className="text-[10px] text-[#64748B]">
              Visible only to {thread.authorName} on their review link
            </p>
          )}
        </div>
      ) : (
        <div className="mt-2 border-t border-black/8 pt-1.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
            }}
            className="cursor-pointer text-[11px] text-[#64748B] hover:text-foreground"
          >
            {mode === "owner"
              ? `Reply to ${thread.authorName}`
              : isResolved
                ? "Reply to reopen"
                : "Reply"}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Margin comment rail + mobile sheet for external feedback threads (used by
 * both `/s/[token]` and `/d/[docId]/feedback`).
 */
export function FeedbackRail({
  mode,
  compact,
  splitLayout = false,
  compactRail = false,
  open,
  onClose,
  paperRef,
  threads,
  resolvedThreads = [],
  draftQuotedText,
  initialDraftText,
  reviewerName,
  activeId,
  hoveredId,
  layoutVersion,
  onSelect,
  onHover,
  onDraftTextChange,
  onSubmitDraft,
  onCancelDraft,
  onReply,
  onEditMessage,
  onResolve,
  onReopen,
  onDelete,
}: {
  mode: "reviewer" | "owner";
  compact: boolean;
  splitLayout?: boolean;
  compactRail?: boolean;
  open: boolean;
  onClose: () => void;
  paperRef: RefObject<HTMLDivElement | null>;
  threads: FeedbackRailThread[];
  resolvedThreads?: FeedbackRailThread[];
  draftQuotedText?: string | null;
  initialDraftText?: string;
  reviewerName?: string | null;
  activeId: string | null;
  hoveredId: string | null;
  layoutVersion: number;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onDraftTextChange?: (text: string) => void;
  onSubmitDraft?: (message: string) => Promise<boolean>;
  onCancelDraft?: () => void;
  onReply: (commentId: string, text: string) => Promise<boolean>;
  onEditMessage: (
    commentId: string,
    messageId: string,
    content: string,
  ) => Promise<boolean>;
  onResolve?: (commentId: string) => Promise<void>;
  onReopen?: (commentId: string) => Promise<void>;
  onDelete?: (commentId: string) => Promise<void>;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const [resolvedExpanded, setResolvedExpanded] = useState(false);

  const visibleIds = useMemo(() => {
    const ids = threads.map((t) => t.id);
    if (draftQuotedText) ids.push("draft");
    return ids;
  }, [threads, draftQuotedText]);

  const { positions, minHeight, animatedIds, cardRefs, setCardRef } =
    useMarginLayout({
      compact,
      paperRef,
      railRef,
      visibleIds,
      pinnedId: draftQuotedText ? "draft" : activeId,
      layoutVersion,
    });

  useSheetKeyboard(railRef, open);

  useLayoutEffect(() => {
    if (!open || !railRef.current) return;
    const target = draftQuotedText ? "draft" : activeId;
    const card = target ? cardRefs.current.get(target) : null;
    const headerHeight = railRef.current.firstElementChild?.clientHeight ?? 0;
    railRef.current.scrollTop = card ? card.offsetTop - headerHeight : 0;
  }, [open, activeId, draftQuotedText, cardRefs]);

  return (
    <div
      ref={railRef}
      data-testid="feedback-rail"
      style={compact ? undefined : { minHeight }}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "wale-comments relative shrink-0 self-stretch",
        splitLayout
          ? compactRail
            ? "w-[228px] 2xl:w-[260px]"
            : "w-[228px] xl:w-[260px]"
          : "w-[280px]",
        "max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-40 max-lg:max-h-[65dvh] max-lg:w-full max-lg:overflow-y-auto max-lg:overscroll-contain max-lg:rounded-t-2xl max-lg:border-t max-lg:bg-white max-lg:px-4 max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:shadow-[0_-4px_24px_#1b283820]",
        !open && "max-lg:hidden",
      )}
    >
      {compact && (
        <div className="sticky top-0 z-10 flex h-12 items-center justify-between bg-white text-sm font-semibold">
          Comments
          <button
            type="button"
            aria-label="Close comments"
            className="grid size-10 place-items-center"
            onClick={onClose}
          >
            <X className="size-5" />
          </button>
        </div>
      )}

      {visibleIds.length === 0 && resolvedThreads.length === 0 && (
        <p className="pb-4 text-xs text-muted-foreground">
          {mode === "reviewer"
            ? `Highlight any passage to leave a private comment${compact ? "" : " (⌘⌥M)"}.`
            : "No comments match the current filter."}
        </p>
      )}

      {threads.map((thread) => {
        const y = positions[thread.id];
        const canAnimate = animatedIds.has(thread.id);
        return (
          <div
            key={thread.id}
            ref={setCardRef(thread.id)}
            style={
              compact
                ? undefined
                : {
                    top: `${y ?? 0}px`,
                    visibility: y === undefined ? "hidden" : "visible",
                  }
            }
            className={cn(
              compact ? "mb-3" : "absolute right-0 left-0",
              canAnimate && "transition-[top] duration-150 ease-out",
            )}
          >
            <FeedbackThreadCard
              thread={thread}
              mode={mode}
              isActive={activeId === thread.id}
              isHovered={hoveredId === thread.id}
              showQuote={compact}
              onSelect={() => onSelect(thread.id)}
              onHover={(hovering) => onHover(hovering ? thread.id : null)}
              onReply={(text) => onReply(thread.id, text)}
              onEditMessage={(messageId, content) =>
                onEditMessage(thread.id, messageId, content)
              }
              onResolve={onResolve ? () => onResolve(thread.id) : undefined}
              onReopen={onReopen ? () => onReopen(thread.id) : undefined}
              onDelete={onDelete ? () => onDelete(thread.id) : undefined}
            />
          </div>
        );
      })}

      {draftQuotedText && onSubmitDraft && onCancelDraft && (
        <div
          ref={setCardRef("draft")}
          style={
            compact
              ? undefined
              : {
                  top: `${positions["draft"] ?? 0}px`,
                  visibility:
                    positions["draft"] === undefined ? "hidden" : "visible",
                }
          }
          className={cn(
            compact ? "mb-3" : "absolute right-0 left-0",
            animatedIds.has("draft") &&
              "transition-[top] duration-150 ease-out",
          )}
        >
          <FeedbackDraftBubble
            quotedText={draftQuotedText}
            initialText={initialDraftText}
            reviewerName={reviewerName}
            isVisible={compact ? open : positions["draft"] !== undefined}
            onTextChange={onDraftTextChange}
            onSubmit={onSubmitDraft}
            onCancel={onCancelDraft}
          />
        </div>
      )}

      {resolvedThreads.length > 0 && (
        <div
          data-testid="resolved-feedback-section"
          style={
            compact
              ? undefined
              : {
                  marginTop: `${visibleIds.length > 0 ? minHeight : 0}px`,
                }
          }
          className="mt-4 border-t border-border/70 pt-3"
        >
          <button
            type="button"
            data-testid="resolved-feedback-toggle"
            aria-expanded={resolvedExpanded}
            onClick={() => setResolvedExpanded((v) => !v)}
            className="flex w-full cursor-pointer items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
          >
            {resolvedExpanded ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            <span>Resolved by author ({resolvedThreads.length})</span>
          </button>

          {resolvedExpanded && (
            <div className="mt-2.5 space-y-2.5">
              {resolvedThreads.map((thread) => (
                <FeedbackThreadCard
                  key={thread.id}
                  thread={thread}
                  mode={mode}
                  isActive={activeId === thread.id}
                  isHovered={hoveredId === thread.id}
                  showQuote
                  onSelect={() => onSelect(thread.id)}
                  onHover={(hovering) => onHover(hovering ? thread.id : null)}
                  onReply={(text) => onReply(thread.id, text)}
                  onEditMessage={(messageId, content) =>
                    onEditMessage(thread.id, messageId, content)
                  }
                  onReopen={onReopen ? () => onReopen(thread.id) : undefined}
                  onDelete={onDelete ? () => onDelete(thread.id) : undefined}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
