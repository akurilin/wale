"use client";

import {
  useCallback,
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
  Loader2,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { DocumentComment } from "@/lib/document/comments";
import { cn } from "@/lib/utils";

const CARD_GAP = 12;
const DEFAULT_CARD_HEIGHT = 120;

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
  // while an ancestor has `visibility: hidden`).
  useEffect(() => {
    if (!isVisible) return;
    inputRef.current?.focus();
    const raf = requestAnimationFrame(() => inputRef.current?.focus());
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
      className="rounded-xl border border-amber-400 bg-amber-50 p-3 shadow-md ring-1 ring-amber-300/60"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="truncate text-[11px] font-medium text-amber-900/75">
          &ldquo;{quotedText.slice(0, 48)}
          {quotedText.length > 48 ? "…" : ""}&rdquo;
        </span>
        <button
          type="button"
          onClick={onCancel}
          aria-label="Cancel comment"
          className="cursor-pointer rounded p-0.5 text-amber-800/60 hover:bg-amber-200/60 hover:text-amber-950"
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
        className="w-full resize-none rounded-lg border border-amber-200 bg-white/90 px-2.5 py-1.5 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-amber-400 focus:outline-none"
      />
      <div className="mt-2 flex items-center justify-between gap-1.5">
        <button
          type="button"
          disabled={!text.trim() || submitting}
          onClick={() => void submit(true)}
          title="Post comment and ask Wale (⌘↵)"
          className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-amber-100/90 px-2 py-1 text-xs font-medium text-amber-950 transition-colors hover:bg-amber-200/80 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Sparkles className="size-3" />
          Ask Wale
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onCancel}
            className="cursor-pointer rounded-md px-2 py-1 text-xs text-amber-900/70 hover:bg-amber-100"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={!text.trim() || submitting}
            onClick={() => void submit(false)}
            className="cursor-pointer rounded-md bg-amber-500 px-2.5 py-1 text-xs font-medium text-white transition-colors hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Comment
          </button>
        </div>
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
      el.focus();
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
      if (e.metaKey || e.ctrlKey) {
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
      onClick={(e) => {
        e.stopPropagation();
        onSelect();
      }}
      onMouseEnter={() => onHover(true)}
      onMouseLeave={() => onHover(false)}
      className={cn(
        "cursor-pointer rounded-xl border p-3 transition-shadow",
        isActive
          ? "border-amber-400 bg-amber-50 shadow-md ring-1 ring-amber-300/60"
          : isHovered
            ? "border-amber-300 bg-amber-50/95 shadow-sm"
            : "border-amber-200/90 bg-amber-50/80 shadow-xs hover:border-amber-300",
      )}
    >
      {/* Header */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-wide text-amber-900/70 uppercase">
          Comment
        </span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void onResolve();
            }}
            title="Resolve comment"
            aria-label="Resolve comment"
            className="cursor-pointer rounded p-1 text-amber-900/60 transition-colors hover:bg-amber-200/70 hover:text-amber-950"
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
            className="cursor-pointer rounded p-1 text-amber-900/60 transition-colors hover:bg-amber-200/70 hover:text-red-700"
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
                "rounded-lg px-2.5 py-1.5 text-xs leading-relaxed",
                msg.role === "assistant"
                  ? "border border-amber-200/80 bg-white/95 text-neutral-800"
                  : "bg-amber-100/70 text-neutral-900",
                isEditableUserMsg &&
                  !isEditingThis &&
                  "cursor-text transition-colors hover:bg-amber-200/55",
              )}
            >
              <div className="mb-0.5 flex items-center justify-between text-[10px] font-medium text-amber-900/60">
                <span>{msg.role === "assistant" ? "Wale" : "You"}</span>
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
                  className="w-full resize-none rounded border border-amber-400 bg-white px-2 py-1 text-xs leading-relaxed text-neutral-900 outline-none"
                />
              ) : (
                <p className="whitespace-pre-wrap break-words">{msg.content}</p>
              )}
              {msg.edit && (
                <div className="mt-1.5 flex items-center justify-between gap-2 rounded border border-amber-200 bg-amber-50/90 px-2 py-1 text-[11px] text-amber-950">
                  <span className="truncate font-medium">
                    Edited highlighted text
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUndoEdit();
                    }}
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium text-amber-900 hover:bg-amber-200/70"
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
          <div className="flex items-center gap-1.5 px-1 py-1 text-xs text-amber-900/70">
            <Loader2 className="size-3 animate-spin" />
            <span>Wale is thinking…</span>
          </div>
        )}
      </div>

      {/* Reply + Ask Wale controls (always shown when active, or compact Ask button) */}
      {isActive ? (
        <div
          className="mt-2.5 space-y-1.5 border-t border-amber-200/80 pt-2"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-1">
            <input
              type="text"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Reply or ask Wale…"
              aria-label="Reply to comment"
              className="min-w-0 flex-1 rounded-md border border-amber-200 bg-white/95 px-2 py-1 text-xs text-neutral-900 placeholder:text-neutral-400 focus:border-amber-400 focus:outline-none"
            />
            <button
              type="button"
              disabled={!reply.trim() || sending || isAsking}
              onClick={() => void handleSendNote()}
              title="Add reply note (↵)"
              aria-label="Send reply"
              className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md bg-amber-500 text-white hover:bg-amber-600 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Send className="size-3" />
            </button>
          </div>
          <div className="flex items-center justify-end">
            <button
              type="button"
              disabled={sending || isAsking}
              onClick={() => void handleAsk()}
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-amber-300 bg-amber-100/90 px-2 py-1 text-[11px] font-medium text-amber-950 transition-colors hover:bg-amber-200/80 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Sparkles className="size-3" />
              Ask Wale
            </button>
          </div>
        </div>
      ) : (
        <div className="mt-2 flex items-center justify-between border-t border-amber-200/50 pt-1.5 text-[11px] text-amber-900/60">
          <span>Click to reply</span>
          <button
            type="button"
            disabled={isAsking}
            onClick={(e) => {
              e.stopPropagation();
              onSelect();
              void onAskWale();
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 font-medium text-amber-900 hover:bg-amber-200/60"
          >
            <Sparkles className="size-3" />
            Ask Wale
          </button>
        </div>
      )}
    </div>
  );
}

export function CommentRail({
  paperRef,
  comments,
  draftQuotedText,
  activeCommentId,
  hoveredCommentId,
  askingCommentIds,
  layoutVersion,
  onSelectComment,
  onHoverComment,
  onSubmitDraft,
  onCancelDraft,
  onReply,
  onEditMessage,
  onAskWale,
  onResolve,
  onDelete,
  onUndoEdit,
}: {
  paperRef: RefObject<HTMLDivElement | null>;
  comments: DocumentComment[];
  draftQuotedText: string | null;
  activeCommentId: string | null;
  hoveredCommentId: string | null;
  askingCommentIds: Set<string>;
  layoutVersion: number;
  onSelectComment: (id: string | null) => void;
  onHoverComment: (id: string | null) => void;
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
  }, [paperRef, visibleIds, draftQuotedText, activeCommentId]);

  useLayoutEffect(() => {
    recomputePositions();
    const raf = requestAnimationFrame(recomputePositions);
    return () => cancelAnimationFrame(raf);
  }, [recomputePositions, layoutVersion, comments]);

  // Enable smooth gliding only AFTER a card's initial position has painted,
  // so brand-new bubbles appear right beside their anchor instead of flying
  // down from y=0.
  useEffect(() => {
    const newlyPositioned = Object.keys(positions).filter(
      (id) => !animatedIds.has(id),
    );
    if (newlyPositioned.length === 0) return;

    const raf = requestAnimationFrame(() => {
      setAnimatedIds((prev) => {
        const next = new Set(prev);
        for (const id of newlyPositioned) next.add(id);
        return next;
      });
    });
    return () => cancelAnimationFrame(raf);
  }, [positions, animatedIds]);

  useEffect(() => {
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
  }, [paperRef, recomputePositions, visibleIds]);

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

  if (visibleIds.length === 0) return null;

  return (
    <div
      ref={railRef}
      data-testid="comment-rail"
      style={{ minHeight }}
      className="relative w-[260px] shrink-0 self-stretch"
    >
      {comments.map((comment) => {
        const y = positions[comment.id];
        const canAnimate = animatedIds.has(comment.id);
        return (
          <div
            key={comment.id}
            ref={setCardRef(comment.id)}
            style={{
              transform: `translateY(${y ?? 0}px)`,
              visibility: y === undefined ? "hidden" : "visible",
            }}
            className={cn(
              "absolute top-0 right-0 left-0",
              canAnimate && "transition-transform duration-150 ease-out",
            )}
          >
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
          style={{
            transform: `translateY(${positions["draft"] ?? 0}px)`,
            visibility: positions["draft"] === undefined ? "hidden" : "visible",
          }}
          className={cn(
            "absolute top-0 right-0 left-0",
            animatedIds.has("draft") &&
              "transition-transform duration-150 ease-out",
          )}
        >
          <DraftCommentBubble
            quotedText={draftQuotedText}
            isVisible={positions["draft"] !== undefined}
            onSubmit={onSubmitDraft}
            onCancel={onCancelDraft}
          />
        </div>
      )}
    </div>
  );
}
