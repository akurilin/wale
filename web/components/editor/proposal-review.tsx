"use client";

import {
  createContext,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import {
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  X,
} from "lucide-react";
import { KEYS, type TElement } from "platejs";
import {
  createPlatePlugin,
  ParagraphPlugin,
  Plate,
  PlateContent,
  PlateLeaf,
  type PlateLeafProps,
  type RenderNodeWrapper,
  usePlateEditor,
} from "platejs/react";
import {
  buildReviewDisplayDoc,
  type ReviewBlockState,
  type ReviewDecision,
  type ReviewSession,
} from "@/lib/document/review-hunks";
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

type ReviewUIContextValue = {
  activeHunkId: string | null;
  selectHunk: (id: string) => void;
};

const ReviewUIContext = createContext<ReviewUIContextValue | null>(null);

function ReviewDiffLeaf(props: PlateLeafProps) {
  const leaf = props.leaf as Record<string, unknown>;
  const diff = leaf.reviewDiff;

  if (diff === "removed") {
    return (
      <PlateLeaf
        {...props}
        as="span"
        attributes={{
          ...props.attributes,
          "data-review-diff": "removed",
        }}
        className="rounded-[3px] bg-[#fdebf0] px-0.5 text-[#a83353] line-through decoration-[#e66a86]/85 [box-decoration-break:clone]"
      >
        {props.children}
      </PlateLeaf>
    );
  }

  if (diff === "added") {
    return (
      <PlateLeaf
        {...props}
        as="span"
        attributes={{
          ...props.attributes,
          "data-review-diff": "added",
        }}
        className="rounded-[3px] bg-[#d6f5ea] px-0.5 text-[#0a5c46] [box-decoration-break:clone]"
      >
        {props.children}
      </PlateLeaf>
    );
  }

  return <PlateLeaf {...props}>{props.children}</PlateLeaf>;
}

const ReviewHunkWrapper: RenderNodeWrapper = (props) => {
  const element = props.element as TElement & {
    reviewHunkId?: unknown;
    reviewBlockState?: unknown;
  };
  const hunkId =
    typeof element.reviewHunkId === "string" ? element.reviewHunkId : null;
  if (!hunkId) return;

  const state = (element.reviewBlockState as ReviewBlockState | undefined) ?? "modified";

  return function WrappedReviewHunk({ children }: { children: ReactNode }) {
    const ctx = useContext(ReviewUIContext);
    const isActive = ctx?.activeHunkId === hunkId;

    return (
      <div
        data-review-hunk-id={hunkId}
        data-review-state={state}
        data-review-active={isActive ? "true" : undefined}
        onClick={(e) => {
          e.stopPropagation();
          ctx?.selectHunk(hunkId);
        }}
        className={cn(
          "-mx-3 cursor-pointer rounded-lg border-l-[3px] px-3 py-0.5 transition-colors",
          state === "modified" &&
            (isActive
              ? "border-l-[#129472] bg-[#eefaf5] ring-1 ring-[#129472]/35"
              : "border-l-[#129472]/50 bg-[#f7fcfa]/70 hover:bg-[#eefaf5]/80"),
          state === "added" &&
            (isActive
              ? "border-l-[#129472] bg-[#dcf5eb] ring-1 ring-[#129472]/35"
              : "border-l-[#129472]/70 bg-[#e9f8f2]/75 hover:bg-[#dcf5eb]/80"),
          state === "removed" &&
            (isActive
              ? "border-l-[#d44466] bg-[#fde8ee]/95 ring-1 ring-[#e66a86]/40"
              : "border-l-[#e66a86]/75 bg-[#fef2f5]/85 hover:bg-[#fde8ee]/80"),
        )}
      >
        {children}
      </div>
    );
  };
};

const ReviewDiffPlugin = createPlatePlugin({
  key: "reviewDiff",
  node: { isLeaf: true },
}).withComponent(ReviewDiffLeaf);

const ReviewLinkPlugin = createPlatePlugin({
  key: KEYS.link,
  node: { isElement: true, isInline: true },
}).withComponent(LinkElement);

const ReviewHunkBlockPlugin = createPlatePlugin({
  key: "reviewHunkBlock",
  inject: {
    targetPlugins: [
      KEYS.p,
      KEYS.h1,
      KEYS.h2,
      KEYS.h3,
      KEYS.blockquote,
      KEYS.hr,
    ],
  },
  render: {
    aboveNodes: ReviewHunkWrapper,
  },
});

/**
 * Read-only Plate plugin set matching Wale's exact essay typography while
 * omitting CommentPlugin (so comment click handlers cannot swallow hunk clicks).
 */
const reviewEditorPlugins = [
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
  ReviewLinkPlugin,
  ReviewDiffPlugin,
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
  ReviewHunkBlockPlugin,
];

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

function escapeAttr(value: string): string {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(value)
    : value.replace(/"/g, '\\"');
}

export type ProposalReviewState = {
  decisions: Map<string, ReviewDecision>;
  activeHunkId: string | null;
  history: Array<{ hunkId: string; previous: ReviewDecision }>;
  selectHunk: (id: string) => void;
  decideHunk: (id: string, decision: "accepted" | "rejected") => void;
  stepHunk: (delta: 1 | -1) => void;
  undoDecision: () => void;
  acceptAll: () => void;
  rejectAll: () => void;
  finish: () => void;
};

/**
 * Manages local Accept / Reject / Undo / Navigation decisions for a review
 * session and exposes keyboard shortcuts (`Y`, `N`, `J`/`K`, `↑`/`↓`, `⌘Z`,
 * `Esc`) scoped away from inputs and editable elements.
 */
export function useProposalReviewState({
  session,
  onFinish,
}: {
  session: ReviewSession | null;
  onFinish: (decisions: ReadonlyMap<string, ReviewDecision>) => void;
}): ProposalReviewState | null {
  const [decisions, setDecisions] = useState<Map<string, ReviewDecision>>(
    () => new Map(),
  );
  const [activeHunkId, setActiveHunkId] = useState<string | null>(null);
  const [history, setHistory] = useState<
    Array<{ hunkId: string; previous: ReviewDecision }>
  >([]);

  // Reset local decisions whenever a fresh review session starts.
  useEffect(() => {
    if (!session) {
      setDecisions(new Map());
      setActiveHunkId(null);
      setHistory([]);
      return;
    }
    setDecisions(new Map(session.hunks.map((h) => [h.id, "pending"])));
    setActiveHunkId(session.hunks[0]?.id ?? null);
    setHistory([]);
  }, [session]);

  const selectHunk = useCallback((id: string) => {
    setActiveHunkId(id);
  }, []);

  // Decided hunks render as plain prose, so navigation only cycles through
  // the ones still awaiting a decision.
  const stepHunk = useCallback(
    (delta: 1 | -1) => {
      if (!session) return;
      const pending = session.hunks.filter(
        (h) => (decisions.get(h.id) ?? "pending") === "pending",
      );
      if (pending.length === 0) return;
      setActiveHunkId((current) => {
        const idx = current ? pending.findIndex((h) => h.id === current) : -1;
        const nextIdx =
          idx === -1 ? 0 : (idx + delta + pending.length) % pending.length;
        return pending[nextIdx].id;
      });
    },
    [decisions, session],
  );

  const decideHunk = useCallback(
    (id: string, decision: "accepted" | "rejected") => {
      if (!session) return;
      const previous = decisions.get(id) ?? "pending";
      const nextMap = new Map(decisions);
      nextMap.set(id, decision);

      // Advance focus to the next still-pending hunk (wrapping around).
      const currentIdx = session.hunks.findIndex((h) => h.id === id);
      const total = session.hunks.length;
      for (let step = 1; step < total; step++) {
        const candidate = session.hunks[(currentIdx + step) % total];
        if ((nextMap.get(candidate.id) ?? "pending") === "pending") {
          setDecisions(nextMap);
          setHistory((prev) => [...prev, { hunkId: id, previous }]);
          setActiveHunkId(candidate.id);
          return;
        }
      }

      // That was the last undecided change: apply the decisions and leave
      // review, e.g. rejecting a lone 1/1 change restores the original text.
      onFinish(nextMap);
    },
    [decisions, onFinish, session],
  );

  const undoDecision = useCallback(() => {
    if (history.length === 0) return;
    const last = history[history.length - 1];
    setHistory((prev) => prev.slice(0, -1));
    setDecisions((prev) => {
      const next = new Map(prev);
      next.set(last.hunkId, last.previous);
      return next;
    });
    setActiveHunkId(last.hunkId);
  }, [history]);

  const acceptAll = useCallback(() => {
    if (!session) return;
    const next = new Map(decisions);
    for (const hunk of session.hunks) {
      if ((next.get(hunk.id) ?? "pending") === "pending") {
        next.set(hunk.id, "accepted");
      }
    }
    onFinish(next);
  }, [decisions, onFinish, session]);

  const rejectAll = useCallback(() => {
    if (!session) return;
    const next = new Map<string, ReviewDecision>();
    for (const hunk of session.hunks) {
      next.set(hunk.id, "rejected");
    }
    onFinish(next);
  }, [onFinish, session]);

  const finish = useCallback(() => {
    if (!session) return;
    onFinish(decisions);
  }, [decisions, onFinish, session]);

  // Scoped review keyboard shortcuts
  useEffect(() => {
    if (!session) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;

      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === "z" && !e.shiftKey) {
        if (history.length > 0) {
          e.preventDefault();
          undoDecision();
        }
        return;
      }

      if (mod && e.key === "Enter" && activeHunkId) {
        e.preventDefault();
        decideHunk(activeHunkId, "accepted");
        return;
      }

      if (mod && e.key === "Backspace" && activeHunkId) {
        e.preventDefault();
        decideHunk(activeHunkId, "rejected");
        return;
      }

      if (mod || e.altKey) return;

      if (key === "y" && activeHunkId) {
        e.preventDefault();
        decideHunk(activeHunkId, "accepted");
      } else if (key === "n" && activeHunkId) {
        e.preventDefault();
        decideHunk(activeHunkId, "rejected");
      } else if (key === "j" || e.key === "ArrowDown") {
        e.preventDefault();
        stepHunk(1);
      } else if (key === "k" || e.key === "ArrowUp") {
        e.preventDefault();
        stepHunk(-1);
      } else if (e.key === "Escape") {
        e.preventDefault();
        finish();
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [
    activeHunkId,
    decideHunk,
    finish,
    history.length,
    session,
    stepHunk,
    undoDecision,
  ]);

  if (!session) return null;

  return {
    decisions,
    activeHunkId,
    history,
    selectHunk,
    decideHunk,
    stepHunk,
    undoDecision,
    acceptAll,
    rejectAll,
    finish,
  };
}

function ReviewHunkToolbar({
  session,
  review,
  style,
  className,
}: {
  session: ReviewSession;
  review: ProposalReviewState;
  style?: CSSProperties;
  className?: string;
}) {
  if (!review.activeHunkId) return null;

  // Count only undecided changes, e.g. "2/3" = second of three left.
  const pendingHunks = session.hunks.filter(
    (h) => (review.decisions.get(h.id) ?? "pending") === "pending",
  );
  const activeIndex = pendingHunks.findIndex(
    (h) => h.id === review.activeHunkId,
  );
  if (activeIndex === -1) return null;

  return (
    <div
      data-testid="review-hunk-popover"
      role="toolbar"
      aria-label="Review active change"
      onClick={(e) => e.stopPropagation()}
      style={style}
      className={cn(
        "flex items-center gap-1 rounded-xl border border-[#d6e4f0] bg-white/95 px-2 py-1.5 text-xs shadow-md backdrop-blur select-none",
        className,
      )}
    >
      <span className="px-1 font-medium text-muted-foreground tabular-nums">
        {activeIndex + 1}/{pendingHunks.length}
      </span>
      <button
        type="button"
        data-testid="review-hunk-accept"
        onClick={() => review.decideHunk(review.activeHunkId!, "accepted")}
        title="Keep this change (Y or ⌘↵)"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#129472] px-2 py-0.5 font-medium text-white transition-colors hover:bg-[#0e7a5e]"
      >
        <Check className="size-3" />
        Keep
      </button>
      <button
        type="button"
        data-testid="review-hunk-reject"
        onClick={() => review.decideHunk(review.activeHunkId!, "rejected")}
        title="Reject this change (N or ⌘⌫)"
        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[#e66a86]/45 bg-[#fdebf0] px-2 py-0.5 font-medium text-[#a83353] transition-colors hover:bg-[#fbd7e1]"
      >
        <X className="size-3" />
        Reject
      </button>
      {pendingHunks.length > 1 && (
        <div className="ml-0.5 flex items-center border-l border-border pl-0.5">
          <button
            type="button"
            onClick={() => review.stepHunk(-1)}
            title="Previous change (K or ↑)"
            aria-label="Previous change"
            className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ChevronUp className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => review.stepHunk(1)}
            title="Next change (J or ↓)"
            aria-label="Next change"
            className="flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <ChevronDown className="size-3.5" />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Right-margin rail shown in place of the comment rail during desktop diff
 * review so the Keep/Reject toolbar sits beside the active hunk instead of
 * covering prose above it.
 */
export function ProposalReviewRail({
  paperRef,
  session,
  review,
}: {
  paperRef: RefObject<HTMLDivElement | null>;
  session: ReviewSession;
  review: ProposalReviewState;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const [anchorTop, setAnchorTop] = useState<number | null>(null);

  const measureActiveHunk = useCallback(() => {
    const railEl = railRef.current;
    const paperEl = paperRef.current;
    const activeId = review.activeHunkId;
    if (!railEl || !paperEl || !activeId) {
      setAnchorTop(null);
      return;
    }

    const hunkEl = paperEl.querySelector<HTMLElement>(
      `[data-review-hunk-id="${escapeAttr(activeId)}"]`,
    );
    if (!hunkEl) {
      setAnchorTop(null);
      return;
    }

    const railRect = railEl.getBoundingClientRect();
    const hunkRect = hunkEl.getBoundingClientRect();
    setAnchorTop(Math.max(0, Math.round(hunkRect.top - railRect.top)));
  }, [paperRef, review.activeHunkId]);

  useLayoutEffect(() => {
    measureActiveHunk();
    const raf = requestAnimationFrame(measureActiveHunk);
    return () => cancelAnimationFrame(raf);
  }, [measureActiveHunk, review.decisions, session]);

  useEffect(() => {
    const paperEl = paperRef.current;
    const railEl = railRef.current;
    const resizeObserver =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(measureActiveHunk)
        : null;
    if (resizeObserver) {
      if (paperEl) resizeObserver.observe(paperEl);
      if (railEl) resizeObserver.observe(railEl);
    }

    const mutationObserver =
      paperEl && typeof MutationObserver !== "undefined"
        ? new MutationObserver(measureActiveHunk)
        : null;
    mutationObserver?.observe(paperEl!, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-review-hunk-id", "data-review-active"],
    });

    window.addEventListener("resize", measureActiveHunk);
    return () => {
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener("resize", measureActiveHunk);
    };
  }, [measureActiveHunk, paperRef]);

  return (
    <div
      ref={railRef}
      data-testid="proposal-review-rail"
      onClick={(e) => e.stopPropagation()}
      className="relative w-[260px] shrink-0 self-stretch max-lg:hidden"
    >
      {review.activeHunkId && anchorTop !== null && (
        <ReviewHunkToolbar
          session={session}
          review={review}
          style={{ top: anchorTop }}
          className="absolute left-0 z-30 w-max max-w-full transition-[top] duration-150 ease-out"
        />
      )}
    </div>
  );
}

/**
 * Read-only merged diff surface rendered inside `.paper` during review mode.
 * On desktop, the hunk toolbar sits in `ProposalReviewRail` to the right of
 * the paper so prose is never covered; on compact screens without a margin
 * rail, it falls back to an anchored popover.
 */
export function ProposalReviewPaper({
  session,
  review,
  hideInlinePopover = false,
}: {
  session: ReviewSession;
  review: ProposalReviewState;
  hideInlinePopover?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const displayDoc = useMemo(
    () => buildReviewDisplayDoc(session.segments, review.decisions),
    [review.decisions, session.segments],
  );

  const reviewEditor = usePlateEditor({
    plugins: reviewEditorPlugins,
    value: displayDoc,
  });

  const lastAppliedDocRef = useRef(displayDoc);
  useEffect(() => {
    if (lastAppliedDocRef.current === displayDoc) return;
    lastAppliedDocRef.current = displayDoc;
    reviewEditor.tf.setValue(displayDoc);
  }, [displayDoc, reviewEditor]);

  const [anchorPos, setAnchorPos] = useState<{
    top: number;
    right: number;
  } | null>(null);

  const measureActiveHunk = useCallback(() => {
    if (hideInlinePopover) {
      setAnchorPos(null);
      return;
    }
    const containerEl = containerRef.current;
    const activeId = review.activeHunkId;
    if (!containerEl || !activeId) {
      setAnchorPos(null);
      return;
    }

    const hunkEl = containerEl.querySelector<HTMLElement>(
      `[data-review-hunk-id="${escapeAttr(activeId)}"]`,
    );
    if (!hunkEl) {
      setAnchorPos(null);
      return;
    }

    const containerRect = containerEl.getBoundingClientRect();
    const hunkRect = hunkEl.getBoundingClientRect();
    const top = Math.max(-36, hunkRect.top - containerRect.top - 36);
    const right = Math.max(0, containerRect.right - hunkRect.right);
    setAnchorPos({ top, right });
  }, [hideInlinePopover, review.activeHunkId]);

  useLayoutEffect(() => {
    if (hideInlinePopover) return;
    measureActiveHunk();
    const raf = requestAnimationFrame(measureActiveHunk);
    return () => cancelAnimationFrame(raf);
  }, [displayDoc, hideInlinePopover, measureActiveHunk]);

  useEffect(() => {
    if (hideInlinePopover) return;
    const containerEl = containerRef.current;
    if (!containerEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureActiveHunk);
    observer.observe(containerEl);
    return () => observer.disconnect();
  }, [hideInlinePopover, measureActiveHunk]);

  // Smoothly keep the focused hunk visible as the user steps through changes.
  useEffect(() => {
    const containerEl = containerRef.current;
    const activeId = review.activeHunkId;
    if (!containerEl || !activeId) return;
    const hunkEl = containerEl.querySelector<HTMLElement>(
      `[data-review-hunk-id="${escapeAttr(activeId)}"]`,
    );
    hunkEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [review.activeHunkId]);

  const uiContext = useMemo(
    () => ({
      activeHunkId: review.activeHunkId,
      selectHunk: review.selectHunk,
    }),
    [review.activeHunkId, review.selectHunk],
  );

  return (
    <ReviewUIContext.Provider value={uiContext}>
      <div
        ref={containerRef}
        data-testid="proposal-review-paper"
        className="relative"
      >
        <Plate editor={reviewEditor} readOnly>
          <PlateContent
            data-testid="proposal-review-content"
            className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
          />
        </Plate>

        {!hideInlinePopover && review.activeHunkId && anchorPos && (
          <ReviewHunkToolbar
            session={session}
            review={review}
            style={{ top: anchorPos.top, right: anchorPos.right }}
            className="absolute z-30"
          />
        )}
      </div>
    </ReviewUIContext.Provider>
  );
}

/**
 * Floating bottom HUD docked over the editor canvas while reviewing AI edits.
 * Gives one-click Accept All / Reject All / Undo / Done plus clear progress.
 */
export function ProposalReviewBar({
  session,
  review,
}: {
  session: ReviewSession;
  review: ProposalReviewState;
}) {
  // Review closes itself once nothing is pending, so this is always >= 1.
  const pendingCount = session.hunks.filter(
    (h) => (review.decisions.get(h.id) ?? "pending") === "pending",
  ).length;

  return (
    <div
      data-testid="proposal-review-bar"
      role="region"
      aria-label="Review AI changes"
      className="pointer-events-none absolute inset-x-0 bottom-4 z-30 flex justify-center px-4"
    >
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-[#d6e4f0] bg-white/95 px-3 py-2 text-xs shadow-lg backdrop-blur">
        <span
          data-testid="review-bar-status"
          className="font-medium text-foreground tabular-nums"
        >
          {`${pendingCount} of ${session.hunks.length} ${session.hunks.length === 1 ? "change" : "changes"} to review`}
        </span>

        <span className="hidden text-[11px] text-muted-foreground sm:inline">
          Y keep · N reject · ↑↓ move
        </span>

        <div className="flex items-center gap-1.5">
          {review.history.length > 0 && (
            <button
              type="button"
              data-testid="review-undo"
              onClick={review.undoDecision}
              title="Undo last decision (⌘Z)"
              className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <RotateCcw className="size-3" />
              Undo
            </button>
          )}

          <button
            type="button"
            data-testid="review-reject-all"
            onClick={review.rejectAll}
            className="cursor-pointer rounded-md border border-[#e66a86]/45 bg-[#fdebf0]/80 px-2.5 py-1 font-medium text-[#a83353] transition-colors hover:bg-[#fdebf0]"
          >
            Reject all
          </button>

          <button
            type="button"
            data-testid="review-accept-all"
            onClick={review.acceptAll}
            className="cursor-pointer rounded-md border border-[#129472]/35 bg-[#d6f5ea]/80 px-2.5 py-1 font-medium text-[#0a5c46] transition-colors hover:bg-[#d6f5ea]"
          >
            Accept all
          </button>

          <button
            type="button"
            data-testid="review-done"
            onClick={review.finish}
            title="Keep accepted & undecided changes, revert rejected (Esc)"
            className="cursor-pointer rounded-md bg-[#129472] px-3 py-1 font-medium text-white transition-colors hover:bg-[#0e7a5e]"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
