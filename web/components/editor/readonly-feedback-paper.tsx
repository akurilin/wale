"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { MessageSquarePlus } from "lucide-react";
import type { Value } from "platejs";
import { Plate, PlateContent, usePlateEditor } from "platejs/react";
import {
  DEFAULT_REVIEWER_PALETTE,
  type ReviewerColorPalette,
} from "@/lib/share/colors";
import {
  captureReadOnlySelection,
  type CapturedFeedbackSelection,
} from "@/lib/share/selection";
import type { FeedbackAnchorSegmentInput } from "@/lib/share/types";
import { cn } from "@/lib/utils";
import {
  type FeedbackDecorationSpan,
  FeedbackHighlightProvider,
  setFeedbackDecorations,
  waleReadOnlyFeedbackPlugins,
} from "./feedback-decoration";
import { FeedbackRail, type FeedbackRailThread } from "./feedback-rail";

export type PendingFeedbackDraft = {
  segments: FeedbackAnchorSegmentInput[];
  quotedText: string;
};

/**
 * Shared read-only Plate snapshot viewer with display-only feedback highlight
 * decorations, optional selection-to-comment floating button (for reviewers),
 * and aligned margin rail / mobile sheet.
 */
export function ReadOnlyFeedbackPaper({
  snapshotKey,
  doc,
  mode,
  compact,
  sheetOpen,
  onCloseSheet,
  threads,
  resolvedThreads = [],
  draft = null,
  reviewerName,
  activeId,
  hoveredId,
  onSelect,
  onHover,
  onStartDraft,
  onSubmitDraft,
  onCancelDraft,
  onReply,
  onEditMessage,
  onResolve,
  onReopen,
  onDelete,
  canvasRef,
}: {
  snapshotKey: string;
  doc: Value;
  mode: "reviewer" | "owner";
  compact: boolean;
  sheetOpen: boolean;
  onCloseSheet: () => void;
  threads: FeedbackRailThread[];
  resolvedThreads?: FeedbackRailThread[];
  draft?: PendingFeedbackDraft | null;
  reviewerName?: string | null;
  activeId: string | null;
  hoveredId: string | null;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onStartDraft?: (selection: PendingFeedbackDraft) => void;
  onSubmitDraft?: (message: string) => Promise<void>;
  onCancelDraft?: () => void;
  onReply: (commentId: string, text: string) => Promise<void>;
  onEditMessage: (
    commentId: string,
    messageId: string,
    content: string,
  ) => Promise<void>;
  onResolve?: (commentId: string) => Promise<void>;
  onReopen?: (commentId: string) => Promise<void>;
  onDelete?: (commentId: string) => Promise<void>;
  canvasRef?: RefObject<HTMLDivElement | null>;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [pillState, setPillState] = useState<{
    selection: CapturedFeedbackSelection;
    top: number;
    left: number;
  } | null>(null);

  const editor = usePlateEditor(
    {
      plugins: waleReadOnlyFeedbackPlugins,
      value: doc,
      nodeId: {
        filterText: true,
      },
    },
    [snapshotKey],
  );

  // Sync display-only decoration ranges whenever visible threads or draft change.
  const decorationsByBlock = useMemo(() => {
    const map = new Map<string, FeedbackDecorationSpan[]>();
    const push = (blockId: string, span: FeedbackDecorationSpan) => {
      const list = map.get(blockId);
      if (list) list.push(span);
      else map.set(blockId, [span]);
    };

    for (const thread of threads) {
      for (const seg of thread.anchor.segments) {
        push(seg.blockId, { id: thread.id, start: seg.start, end: seg.end });
      }
    }

    if (draft) {
      for (const seg of draft.segments) {
        push(seg.blockId, { id: "draft", start: seg.start, end: seg.end });
      }
    }

    return map;
  }, [threads, draft]);

  useEffect(() => {
    setFeedbackDecorations(editor, decorationsByBlock);
    setLayoutVersion((v) => v + 1);
  }, [editor, decorationsByBlock]);

  // Reviewer selection capture for the floating "Add comment" pill.
  const updateSelectionPill = useCallback(() => {
    if (mode !== "reviewer" || !onStartDraft || draft) {
      setPillState(null);
      return;
    }

    const paperEl = paperRef.current;
    if (!paperEl) return;

    const captured = captureReadOnlySelection(editor);
    if (!captured) {
      setPillState(null);
      return;
    }

    const paperRect = paperEl.getBoundingClientRect();
    const isCoarsePointer =
      typeof window !== "undefined" &&
      window.matchMedia("(pointer: coarse)").matches;

    // Place pill below selection on touch devices so it doesn't collide with
    // the iOS native selection callout; above selection on desktop.
    const rawTop = isCoarsePointer
      ? captured.rect.bottom - paperRect.top + 10
      : captured.rect.top - paperRect.top - 42;
    const top = Math.max(8, rawTop);
    const centerX =
      captured.rect.left + captured.rect.width / 2 - paperRect.left;
    const left = Math.max(
      64,
      Math.min(centerX, Math.max(64, paperRect.width - 64)),
    );

    setPillState({ selection: captured, top, left });
  }, [draft, editor, mode, onStartDraft]);

  useEffect(() => {
    if (mode !== "reviewer" || !onStartDraft) return;

    const onSelectionEvent = () => {
      requestAnimationFrame(updateSelectionPill);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === "m") {
        const captured = captureReadOnlySelection(editor);
        if (captured) {
          e.preventDefault();
          setPillState(null);
          window.getSelection()?.removeAllRanges();
          onStartDraft({
            segments: captured.segments,
            quotedText: captured.quotedText,
          });
        }
      }
    };

    document.addEventListener("selectionchange", onSelectionEvent);
    document.addEventListener("mouseup", onSelectionEvent);
    document.addEventListener("keyup", onSelectionEvent);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("selectionchange", onSelectionEvent);
      document.removeEventListener("mouseup", onSelectionEvent);
      document.removeEventListener("keyup", onSelectionEvent);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [editor, mode, onStartDraft, updateSelectionPill]);

  // Keep pill cleared when a draft opens.
  useEffect(() => {
    if (draft) setPillState(null);
  }, [draft]);

  // Also recompute pill position on scroll if visible.
  useEffect(() => {
    const canvas = canvasRef?.current;
    if (!canvas || !pillState) return;
    const onScroll = () => updateSelectionPill();
    canvas.addEventListener("scroll", onScroll, { passive: true });
    return () => canvas.removeEventListener("scroll", onScroll);
  }, [canvasRef, pillState, updateSelectionPill]);

  const paletteById = useMemo(() => {
    const map = new Map<string, ReviewerColorPalette>();
    for (const thread of threads) {
      map.set(thread.id, thread.palette ?? DEFAULT_REVIEWER_PALETTE);
    }
    return map;
  }, [threads]);

  const highlightContext = useMemo(
    () => ({
      activeId,
      hoveredId,
      selectId: onSelect,
      hoverId: onHover,
      paletteById,
    }),
    [activeId, hoveredId, onSelect, onHover, paletteById],
  );

  const hasRailContent =
    threads.length > 0 ||
    resolvedThreads.length > 0 ||
    Boolean(draft) ||
    mode === "owner";

  return (
    <FeedbackHighlightProvider value={highlightContext}>
      <div
        className={cn(
          "mx-auto w-full",
          !compact && hasRailContent
            ? "flex max-w-[1040px] items-start justify-center gap-5"
            : "max-w-[720px]",
        )}
      >
        <div
          ref={paperRef}
          data-testid="readonly-feedback-paper"
          className="paper relative min-w-0 flex-1 max-w-[720px]"
        >
          {mode === "reviewer" && pillState && onStartDraft && (
            <button
              type="button"
              data-testid="reviewer-comment-pill"
              onMouseDown={(e) => {
                // Capture before focus moves away from the document.
                e.preventDefault();
                const sel = pillState.selection;
                setPillState(null);
                window.getSelection()?.removeAllRanges();
                onStartDraft({
                  segments: sel.segments,
                  quotedText: sel.quotedText,
                });
              }}
              style={{
                top: `${pillState.top}px`,
                left: `${pillState.left}px`,
              }}
              className="absolute z-30 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-lg border border-[#C7D2FE] bg-white/95 px-2.5 py-1.5 text-xs font-medium text-[#3647A8] shadow-md backdrop-blur transition-colors hover:bg-[#EEF2FF]"
            >
              <MessageSquarePlus className="size-3.5 text-[#4F46E5]" />
              <span>Comment</span>
            </button>
          )}

          <Plate editor={editor} readOnly>
            <PlateContent
              data-testid="readonly-plate-editor"
              className="wale-editor min-h-[calc(100vh-14rem)] outline-none"
            />
          </Plate>
        </div>

        {(hasRailContent || sheetOpen) && (
          <FeedbackRail
            mode={mode}
            compact={compact}
            open={sheetOpen}
            onClose={onCloseSheet}
            paperRef={paperRef}
            threads={threads}
            resolvedThreads={resolvedThreads}
            draftQuotedText={draft?.quotedText ?? null}
            reviewerName={reviewerName}
            activeId={activeId}
            hoveredId={hoveredId}
            layoutVersion={layoutVersion}
            onSelect={onSelect}
            onHover={onHover}
            onSubmitDraft={onSubmitDraft}
            onCancelDraft={onCancelDraft}
            onReply={onReply}
            onEditMessage={onEditMessage}
            onResolve={onResolve}
            onReopen={onReopen}
            onDelete={onDelete}
          />
        )}
      </div>
    </FeedbackHighlightProvider>
  );
}
