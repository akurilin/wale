"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { MessageSquarePlus } from "lucide-react";
import type { Value } from "platejs";
import { Plate, PlateContent, usePlateEditor } from "platejs/react";
import { getOwnerAssetUrl } from "@/lib/assets/types";
import {
  DEFAULT_REVIEWER_PALETTE,
  type ReviewerColorPalette,
} from "@/lib/share/colors";
import {
  captureReadOnlySelection,
  type FeedbackSelectionCapture,
} from "@/lib/share/selection";
import type { FeedbackAnchorSegmentInput } from "@/lib/share/types";
import { cn } from "@/lib/utils";
import {
  AssetUrlProvider,
  type AssetUrlResolver,
} from "./asset-url-context";
import {
  type FeedbackDecorationSpan,
  FeedbackHighlightProvider,
  setFeedbackDecorations,
  waleReadOnlyFeedbackPlugins,
} from "./feedback-decoration";
import { FeedbackRail, type FeedbackRailThread } from "./feedback-rail";
import { FootnotePopoverProvider } from "./footnote-popover";
import { PAGE_WIDTH_CONFIG, type PageWidthMode } from "./page-width";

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
  splitLayout = false,
  compactRail = false,
  pageWidth = "narrow",
  topRightControl,
  sheetOpen,
  onCloseSheet,
  threads,
  resolvedThreads = [],
  draft = null,
  initialDraftText,
  reviewerName,
  activeId,
  hoveredId,
  onSelect,
  onHover,
  onStartDraft,
  onDraftTextChange,
  onSubmitDraft,
  onCancelDraft,
  onReply,
  onEditMessage,
  onResolve,
  onReopen,
  onDelete,
  canvasRef,
  assetUrlResolver,
}: {
  snapshotKey: string;
  doc: Value;
  mode: "reviewer" | "owner";
  compact: boolean;
  splitLayout?: boolean;
  compactRail?: boolean;
  pageWidth?: PageWidthMode;
  topRightControl?: ReactNode;
  sheetOpen: boolean;
  onCloseSheet: () => void;
  threads: FeedbackRailThread[];
  resolvedThreads?: FeedbackRailThread[];
  draft?: PendingFeedbackDraft | null;
  initialDraftText?: string;
  reviewerName?: string | null;
  activeId: string | null;
  hoveredId: string | null;
  onSelect: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onStartDraft?: (selection: PendingFeedbackDraft) => void;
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
  canvasRef?: RefObject<HTMLDivElement | null>;
  assetUrlResolver?: AssetUrlResolver;
}) {
  const paperRef = useRef<HTMLDivElement>(null);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const [pillState, setPillState] = useState<{
    capture: FeedbackSelectionCapture;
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

  useEffect(() => {
    setLayoutVersion((v) => v + 1);
  }, [splitLayout, pageWidth]);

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

    setPillState({ capture: captured, top, left });
  }, [draft, editor, mode, onStartDraft]);

  useEffect(() => {
    if (mode !== "reviewer" || !onStartDraft) return;

    const onSelectionEvent = () => {
      requestAnimationFrame(updateSelectionPill);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === "m") {
        const captured = captureReadOnlySelection(editor);
        if (captured && captured.kind === "ok") {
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

  // Also recompute pill position on scroll or page-width change if visible.
  const pillVisible = pillState !== null;
  useEffect(() => {
    const canvas = canvasRef?.current;
    if (!canvas || !pillVisible) return;
    const onScroll = () => updateSelectionPill();
    canvas.addEventListener("scroll", onScroll, { passive: true });
    return () => canvas.removeEventListener("scroll", onScroll);
  }, [canvasRef, pillVisible, updateSelectionPill]);

  useEffect(() => {
    if (!pillVisible) return;
    const raf = requestAnimationFrame(updateSelectionPill);
    return () => cancelAnimationFrame(raf);
  }, [pageWidth, pillVisible, updateSelectionPill]);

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

  // Always reserve the desktop rail column in both modes so starting the first
  // comment never causes the article paper to jump left.
  const showDesktopRail = !compact;
  const widthConfig = PAGE_WIDTH_CONFIG[pageWidth];

  const triggerPillDraft = useCallback(() => {
    if (!pillState || pillState.capture.kind !== "ok" || !onStartDraft) return;
    const sel = pillState.capture;
    setPillState(null);
    window.getSelection()?.removeAllRanges();
    onStartDraft({
      segments: sel.segments,
      quotedText: sel.quotedText,
    });
  }, [onStartDraft, pillState]);

  return (
    <AssetUrlProvider resolver={assetUrlResolver ?? getOwnerAssetUrl}>
      <FeedbackHighlightProvider value={highlightContext}>
      <div
        className={cn(
          "mx-auto w-full",
          showDesktopRail
            ? cn(
                "flex items-start justify-center",
                splitLayout
                  ? "max-w-[980px] gap-3.5 xl:gap-4"
                  : cn(widthConfig.containerWithRailMaxClass, "gap-5"),
              )
            : splitLayout
              ? "max-w-[720px]"
              : widthConfig.containerMaxClass,
        )}
      >
        <div
          ref={paperRef}
          data-testid="readonly-feedback-paper"
          className={cn(
            "paper relative min-w-0 flex-1",
            splitLayout
              ? "max-w-[720px] paper-split"
              : widthConfig.paperMaxClass,
          )}
        >
          {!splitLayout && topRightControl}
          {mode === "reviewer" && pillState && onStartDraft && (
            pillState.capture.kind === "ok" ? (
              <button
                type="button"
                data-testid="reviewer-comment-pill"
                onPointerDown={(e) => {
                  // Capture before focus/selection clears on desktop & touch.
                  e.preventDefault();
                  triggerPillDraft();
                }}
                onClick={(e) => {
                  // Keyboard activation fallback (Enter/Space on focused button).
                  if (e.detail === 0) triggerPillDraft();
                }}
                style={{
                  top: `${pillState.top}px`,
                  left: `${pillState.left}px`,
                }}
                className="absolute z-30 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-lg border border-[#C7D2FE] bg-white/95 px-2.5 py-1.5 max-lg:px-3 max-lg:py-2 text-xs font-medium text-[#3647A8] shadow-md backdrop-blur transition-colors hover:bg-[#EEF2FF]"
              >
                <MessageSquarePlus className="size-3.5 text-[#4F46E5]" />
                <span>Comment</span>
              </button>
            ) : (
              <div
                role="status"
                data-testid="reviewer-selection-limit-pill"
                style={{
                  top: `${pillState.top}px`,
                  left: `${pillState.left}px`,
                }}
                className="pointer-events-none absolute z-30 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-lg border border-[#F5C6D2] bg-[#FFF5F7]/95 px-2.5 py-1 text-center text-[11px] font-medium text-[#A83353] shadow-sm backdrop-blur sm:whitespace-nowrap"
              >
                {pillState.capture.reason}
              </div>
            )
          )}

          <Plate editor={editor} readOnly>
            <FootnotePopoverProvider readOnly>
              <PlateContent
                data-testid="readonly-plate-editor"
                className="wale-editor min-h-[calc(100vh-14rem)] outline-none"
              />
            </FootnotePopoverProvider>
          </Plate>
        </div>

        {(showDesktopRail || sheetOpen) && (
          <FeedbackRail
            mode={mode}
            compact={compact}
            splitLayout={splitLayout}
            compactRail={compactRail}
            open={sheetOpen}
            onClose={onCloseSheet}
            paperRef={paperRef}
            threads={threads}
            resolvedThreads={resolvedThreads}
            draftQuotedText={draft?.quotedText ?? null}
            initialDraftText={initialDraftText}
            reviewerName={reviewerName}
            activeId={activeId}
            hoveredId={hoveredId}
            layoutVersion={layoutVersion}
            onSelect={onSelect}
            onHover={onHover}
            onDraftTextChange={onDraftTextChange}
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
    </AssetUrlProvider>
  );
}
