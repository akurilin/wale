"use client";

import {
  createContext,
  type CSSProperties,
  type MutableRefObject,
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
import { isOrderedList } from "@platejs/list";
import { getOwnerAssetUrl, isValidAssetId } from "@/lib/assets/types";
import {
  Check,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  X,
} from "lucide-react";
import {
  KEYS,
  RangeApi,
  type TElement,
  type TText,
  type Value,
} from "platejs";
import {
  createPlatePlugin,
  Plate,
  PlateContent,
  PlateElement,
  type PlateElementProps,
  useEditorRef,
  usePlateEditor,
} from "platejs/react";
import {
  buildPendingHunkDisplayBlocks,
  buildReviewVoidDoc,
  createReviewHunkVoid,
  isReviewHunkElement,
  materializeReviewedDoc,
  materializeReviewEditorDoc,
  rangeTouchesPendingHunk,
  REVIEW_DECIDED_HUNK_PROP,
  REVIEW_HUNK_TYPE,
  type ReviewBlockState,
  type ReviewDecision,
  type ReviewHunk,
  type ReviewSession,
  stripReviewProps,
  tagDecidedHunkBlocks,
} from "@/lib/document/review-hunks";
import { cn } from "@/lib/utils";
import { CommentInteractionProvider } from "./comment-context";
import { FloatingToolbar } from "./floating-toolbar";
import { LinkPopoverProvider } from "./link-popover";
import { waleReviewBasePlugins } from "./plate-plugins";
import { HIDDEN_COMMENTS_INTERACTION } from "./wale-editor";

// Editors currently executing an internal review-decision splice bypass
// `ReviewLockPlugin`'s user-edit guards.
const splicingEditors = new WeakSet<object>();

function withReviewSplice<T>(editor: object, fn: () => T): T {
  splicingEditors.add(editor);
  try {
    return fn();
  } finally {
    splicingEditors.delete(editor);
  }
}

type ReviewUIContextValue = {
  activeHunkId: string | null;
  selectHunk: (id: string) => void;
  hunksById: ReadonlyMap<string, ReviewHunk>;
};

const ReviewUIContext = createContext<ReviewUIContextValue | null>(null);

// ---------------------------------------------------------------------------
// Static read-only renderer for pending diff blocks inside a Slate void island
// ---------------------------------------------------------------------------

function isTextNode(node: unknown): node is TText & Record<string, unknown> {
  return (
    typeof node === "object" &&
    node !== null &&
    typeof (node as { text?: unknown }).text === "string"
  );
}

function renderStaticLeaf(
  leaf: TText & Record<string, unknown>,
  key: string,
): ReactNode {
  let content: ReactNode = leaf.text;

  if (leaf.code) {
    content = (
      <code className="rounded bg-[#EEF4FA] px-1.5 py-0.5 font-mono text-[0.875em] text-[#172534]">
        {content}
      </code>
    );
  }
  if (leaf.bold) {
    content = <strong>{content}</strong>;
  }
  if (leaf.italic) {
    content = <em>{content}</em>;
  }
  if (leaf.underline) {
    content = <u>{content}</u>;
  }
  if (leaf.strikethrough) {
    content = <s>{content}</s>;
  }
  if (leaf.highlight) {
    content = (
      <mark className="rounded-sm bg-[#FDDCE5]/80 px-0.5 text-inherit">
        {content}
      </mark>
    );
  }

  if (leaf.reviewDiff === "removed") {
    return (
      <span
        key={key}
        data-review-diff="removed"
        className="rounded-[3px] bg-[#fdebf0] px-0.5 text-[#a83353] line-through decoration-[#e66a86]/85 [box-decoration-break:clone]"
      >
        {content}
      </span>
    );
  }

  if (leaf.reviewDiff === "added") {
    return (
      <span
        key={key}
        data-review-diff="added"
        className="rounded-[3px] bg-[#d6f5ea] px-0.5 text-[#0a5c46] [box-decoration-break:clone]"
      >
        {content}
      </span>
    );
  }

  return <span key={key}>{content}</span>;
}

function renderStaticInlines(children: unknown[], keyPrefix: string): ReactNode {
  return children.map((child, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (isTextNode(child)) {
      return renderStaticLeaf(child, key);
    }
    if (typeof child === "object" && child !== null) {
      const el = child as TElement & { url?: unknown; children?: unknown[] };
      if (el.type === KEYS.link && Array.isArray(el.children)) {
        const url = typeof el.url === "string" ? el.url : "";
        return (
          <a
            key={key}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            data-link-url={url}
            onClick={(e) => {
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
            }}
            className="cursor-pointer text-[#0E7A5E] underline decoration-[#129472]/45 underline-offset-[3px]"
          >
            {renderStaticInlines(el.children, key)}
          </a>
        );
      }
      if (Array.isArray(el.children)) {
        return <span key={key}>{renderStaticInlines(el.children, key)}</span>;
      }
    }
    return null;
  });
}

function renderStaticBlockContent(block: TElement, key: string): ReactNode {
  const el = block as TElement & {
    listStyleType?: string;
    listStart?: number;
    indent?: number;
    children?: unknown[];
  };
  const children = Array.isArray(el.children) ? el.children : [];

  let body: ReactNode;
  if (el.type === KEYS.hr) {
    body = (
      <div className="py-5">
        <hr className="mx-auto h-px w-24 border-0 bg-[#F3C2CE]" />
      </div>
    );
  } else if (el.type === "img") {
    const imgEl = el as TElement & {
      assetId?: unknown;
      alt?: unknown;
      caption?: unknown;
      width?: unknown;
      height?: unknown;
    };
    const assetId = isValidAssetId(imgEl.assetId) ? imgEl.assetId : null;
    const alt = typeof imgEl.alt === "string" ? imgEl.alt : "";
    const caption = typeof imgEl.caption === "string" ? imgEl.caption : "";
    const width =
      typeof imgEl.width === "number" && imgEl.width > 0
        ? imgEl.width
        : undefined;
    const height =
      typeof imgEl.height === "number" && imgEl.height > 0
        ? imgEl.height
        : undefined;
    body = (
      <figure className="my-5">
        {assetId ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={getOwnerAssetUrl(assetId)}
            alt={alt}
            width={width}
            height={height}
            style={
              width && height
                ? { aspectRatio: `${width} / ${height}` }
                : undefined
            }
            className="block max-h-[640px] w-full rounded-lg border border-border/70 object-contain"
          />
        ) : (
          <div className="flex h-24 items-center justify-center rounded-lg border border-border text-xs text-muted-foreground">
            Missing image
          </div>
        )}
        {caption.trim().length > 0 && (
          <figcaption className="mt-2 text-center text-[0.875rem] text-[#516478]">
            {caption}
          </figcaption>
        )}
      </figure>
    );
  } else if (el.type === KEYS.h1) {
    body = (
      <h1 className="mt-8 mb-3 first:mt-0 text-[2rem] font-bold leading-tight tracking-tight text-[#14202E]">
        {renderStaticInlines(children, key)}
      </h1>
    );
  } else if (el.type === KEYS.h2) {
    body = (
      <h2 className="mt-7 mb-2 first:mt-0 text-[1.5rem] font-semibold leading-snug tracking-tight text-[#172534]">
        {renderStaticInlines(children, key)}
      </h2>
    );
  } else if (el.type === KEYS.h3) {
    body = (
      <h3 className="mt-6 mb-1.5 first:mt-0 text-[1.2rem] font-semibold leading-snug text-[#1B2838]">
        {renderStaticInlines(children, key)}
      </h3>
    );
  } else if (el.type === KEYS.blockquote) {
    const hasNestedBlocks = children.some(
      (child) =>
        typeof child === "object" &&
        child !== null &&
        !isTextNode(child) &&
        typeof (child as TElement).type === "string" &&
        (child as TElement).type !== KEYS.link,
    );
    body = (
      <blockquote className="my-4 border-l-[3px] border-[#EE89A0] pl-5 italic text-[#516478]">
        {hasNestedBlocks
          ? children.map((child, idx) =>
              typeof child === "object" && child !== null && !isTextNode(child)
                ? (
                    <div key={`${key}-q-${idx}`}>
                      {renderStaticBlockContent(
                        child as TElement,
                        `${key}-q-${idx}`,
                      )}
                    </div>
                  )
                : isTextNode(child)
                  ? renderStaticLeaf(child, `${key}-q-${idx}`)
                  : null,
            )
          : renderStaticInlines(children, key)}
      </blockquote>
    );
  } else {
    const Tag = el.listStyleType ? "div" : "p";
    body = (
      <Tag className="my-2 text-[1.0625rem] leading-[1.8] text-[#1B2838]">
        {renderStaticInlines(children, key)}
      </Tag>
    );
  }

  if (el.listStyleType) {
    const ListTag = isOrderedList(el) ? "ol" : "ul";
    const indentPx =
      typeof el.indent === "number" && el.indent > 1
        ? (el.indent - 1) * 24
        : undefined;
    return (
      <ListTag
        start={el.listStart}
        style={{
          listStyleType: el.listStyleType,
          marginLeft: indentPx,
        }}
        className="m-0 pl-5"
      >
        <li className="pl-1">{body}</li>
      </ListTag>
    );
  }

  return body;
}

/**
 * Atomic Slate void element representing a single pending AI review hunk.
 * Renders its red/green diff blocks statically inside `contentEditable={false}`
 * so pending diffs can never be corrupted by typing, IME, or normalizers while
 * all surrounding unchanged and decided blocks remain fully editable.
 */
function ReviewHunkVoidElement(props: PlateElementProps) {
  const editor = useEditorRef();
  const ctx = useContext(ReviewUIContext);
  const element = props.element as TElement & { reviewHunkId?: unknown };
  const hunkId =
    typeof element.reviewHunkId === "string" ? element.reviewHunkId : "";
  const hunk = ctx?.hunksById.get(hunkId);
  const isActive = ctx?.activeHunkId === hunkId;

  const displayBlocks = useMemo(
    () => (hunk ? buildPendingHunkDisplayBlocks(hunk) : []),
    [hunk],
  );

  const primaryState: ReviewBlockState =
    ((displayBlocks[0] as { reviewBlockState?: ReviewBlockState } | undefined)
      ?.reviewBlockState) ?? "modified";

  return (
    <PlateElement {...props} as="div">
      <div
        contentEditable={false}
        data-review-hunk-id={hunkId}
        data-review-state={primaryState}
        data-review-active={isActive ? "true" : undefined}
        onMouseDown={(e) => {
          // Allow Cmd/Ctrl+Click on links inside a pending hunk to open in a new tab
          if (
            (e.metaKey || e.ctrlKey) &&
            (e.target as HTMLElement | null)?.closest("a[href]")
          ) {
            return;
          }
          // Prevent Slate from placing a caret/selection inside the void and
          // immediately blur the editor so Y / N / J / K / Esc shortcuts work.
          e.preventDefault();
          e.stopPropagation();
          ctx?.selectHunk(hunkId);
          try {
            editor.tf.deselect();
          } catch {
            // Ignore if editor is not mounted
          }
          if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
          }
        }}
        className={cn(
          "-mx-3 my-1 cursor-pointer rounded-lg border-l-[3px] px-3 py-0.5 transition-colors select-none",
          primaryState === "modified" &&
            (isActive
              ? "border-l-[#129472] bg-[#eefaf5] ring-1 ring-[#129472]/35"
              : "border-l-[#129472]/50 bg-[#f7fcfa]/70 hover:bg-[#eefaf5]/80"),
          primaryState === "added" &&
            (isActive
              ? "border-l-[#129472] bg-[#dcf5eb] ring-1 ring-[#129472]/35"
              : "border-l-[#129472]/70 bg-[#e9f8f2]/75 hover:bg-[#dcf5eb]/80"),
          primaryState === "removed" &&
            (isActive
              ? "border-l-[#d44466] bg-[#fde8ee]/95 ring-1 ring-[#e66a86]/40"
              : "border-l-[#e66a86]/75 bg-[#fef2f5]/85 hover:bg-[#fde8ee]/80"),
        )}
      >
        {displayBlocks.map((block, idx) => {
          const state =
            ((block as { reviewBlockState?: ReviewBlockState })
              .reviewBlockState) ?? primaryState;
          const showSubTint =
            displayBlocks.length > 1 && state !== primaryState;
          return (
            <div
              key={`${hunkId}-${idx}`}
              className={cn(
                showSubTint &&
                  state === "added" &&
                  "-mx-1.5 rounded bg-[#dcf5eb]/70 px-1.5",
                showSubTint &&
                  state === "removed" &&
                  "-mx-1.5 rounded bg-[#fde8ee]/75 px-1.5",
              )}
            >
              {renderStaticBlockContent(block, `${hunkId}-${idx}`)}
            </div>
          );
        })}
      </div>
      <span className="sr-only" aria-hidden="true">
        {props.children}
      </span>
    </PlateElement>
  );
}

// ---------------------------------------------------------------------------
// Slate/Plate locking plugin for pending hunk voids + clipboard sanitization
// ---------------------------------------------------------------------------

function isBoundaryIntoPendingHunk(
  editor: {
    children: unknown[];
    selection: { anchor: { path: number[]; offset: number }; focus: { path: number[]; offset: number } } | null;
    api: {
      isStart: (point: { path: number[]; offset: number }, at: number[]) => boolean;
      isEnd: (point: { path: number[]; offset: number }, at: number[]) => boolean;
    };
  },
  direction: "backward" | "forward",
): boolean {
  const { selection } = editor;
  if (!selection || !RangeApi.isCollapsed(selection)) return false;

  const topIdx = selection.anchor.path[0];
  if (typeof topIdx !== "number") return false;

  if (direction === "backward") {
    return (
      topIdx > 0 &&
      isReviewHunkElement(editor.children[topIdx - 1]) &&
      editor.api.isStart(selection.anchor, [topIdx])
    );
  }

  return (
    topIdx < editor.children.length - 1 &&
    isReviewHunkElement(editor.children[topIdx + 1]) &&
    editor.api.isEnd(selection.anchor, [topIdx])
  );
}

function sanitizeClipboardSlateFragment(data: DataTransfer) {
  try {
    const encoded = data.getData("application/x-slate-fragment");
    if (!encoded) return;
    const decoded = decodeURIComponent(window.atob(encoded));
    const parsed = JSON.parse(decoded);
    const cleaned = stripReviewProps(parsed);
    const reencoded = window.btoa(encodeURIComponent(JSON.stringify(cleaned)));
    data.setData("application/x-slate-fragment", reencoded);
  } catch {
    // Ignore malformed or non-writable clipboard payloads
  }
}

const ReviewHunkVoidPlugin = createPlatePlugin({
  key: REVIEW_HUNK_TYPE,
  node: {
    isElement: true,
    isVoid: true,
  },
}).withComponent(ReviewHunkVoidElement);

const ReviewLockPlugin = createPlatePlugin({
  key: "reviewLock",
  handlers: {
    onKeyDown: ({ editor, event }) => {
      // Esc inside the editable review surface returns focus to review shortcuts
      // without immediately exiting review mode (LinkEditPopover stops Esc first).
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        try {
          editor.tf.deselect();
        } catch {
          // Ignore
        }
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      }
    },
  },
}).overrideEditor(
  ({
    editor,
    tf: {
      apply,
      deleteBackward,
      deleteForward,
      deleteFragment,
      insertBreak,
      insertData,
      insertFragment,
      insertText,
      setFragmentData,
    },
  }) => ({
    transforms: {
      apply(op) {
        // Path-neutral safety net: block `set_node` on pending hunk voids
        // (e.g. from Cmd+Opt+1..6 block shortcuts or toggleList).
        if (
          !splicingEditors.has(editor) &&
          op.type === "set_node" &&
          op.path.length === 1 &&
          isReviewHunkElement(editor.children[op.path[0]])
        ) {
          return;
        }
        apply(op);
      },
      deleteBackward(unit) {
        if (
          !splicingEditors.has(editor) &&
          (rangeTouchesPendingHunk(editor, editor.selection) ||
            isBoundaryIntoPendingHunk(editor, "backward"))
        ) {
          return;
        }
        deleteBackward(unit);
      },
      deleteForward(unit) {
        if (
          !splicingEditors.has(editor) &&
          (rangeTouchesPendingHunk(editor, editor.selection) ||
            isBoundaryIntoPendingHunk(editor, "forward"))
        ) {
          return;
        }
        deleteForward(unit);
      },
      deleteFragment(options) {
        if (
          !splicingEditors.has(editor) &&
          rangeTouchesPendingHunk(editor, editor.selection)
        ) {
          return;
        }
        deleteFragment(options);
      },
      insertText(text, options) {
        if (!splicingEditors.has(editor)) {
          const atRange =
            options?.at && RangeApi.isRange(options.at)
              ? options.at
              : editor.selection;
          if (rangeTouchesPendingHunk(editor, atRange)) {
            return;
          }
        }
        insertText(text, options);
      },
      insertBreak() {
        if (
          !splicingEditors.has(editor) &&
          rangeTouchesPendingHunk(editor, editor.selection)
        ) {
          return;
        }
        insertBreak();
      },
      insertFragment(fragment, options) {
        if (
          !splicingEditors.has(editor) &&
          rangeTouchesPendingHunk(editor, editor.selection)
        ) {
          return;
        }
        insertFragment(fragment, options);
      },
      insertData(data) {
        if (
          !splicingEditors.has(editor) &&
          rangeTouchesPendingHunk(editor, editor.selection)
        ) {
          return;
        }
        insertData(data);
      },
      setFragmentData(data, originEvent) {
        setFragmentData(data, originEvent);
        sanitizeClipboardSlateFragment(data);
      },
    },
  }),
);

const editableReviewPlugins = [
  ...waleReviewBasePlugins,
  ReviewHunkVoidPlugin,
  ReviewLockPlugin,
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

// ---------------------------------------------------------------------------
// Review session state & imperative splice bridge
// ---------------------------------------------------------------------------

type ReviewUndoAnchor = {
  prevBlockId: string | null;
  nextBlockId: string | null;
  fallbackIndex: number;
};

type ReviewHistoryEntry = {
  hunkId: string;
  previous: ReviewDecision;
  anchor: ReviewUndoAnchor | null;
};

export type ReviewEditorBridge = {
  spliceDecision: (
    hunkId: string,
    chosenBlocks: readonly TElement[],
  ) => ReviewUndoAnchor | null;
  spliceUndo: (hunkId: string, anchor: ReviewUndoAnchor | null) => void;
  materialize: (
    decisions: ReadonlyMap<string, ReviewDecision>,
    defaultPendingResolution?: "accepted" | "rejected",
  ) => Value;
  blur: () => void;
};

export type ProposalReviewState = {
  decisions: Map<string, ReviewDecision>;
  activeHunkId: string | null;
  history: ReviewHistoryEntry[];
  editorBridgeRef: MutableRefObject<ReviewEditorBridge | null>;
  selectHunk: (id: string) => void;
  decideHunk: (id: string, decision: "accepted" | "rejected") => void;
  stepHunk: (delta: 1 | -1) => void;
  undoDecision: () => void;
  acceptAll: () => void;
  rejectAll: () => void;
  finish: () => void;
  getFinalDoc: (defaultPendingResolution?: "accepted" | "rejected") => Value;
};

/**
 * Manages Accept / Reject / Undo / Navigation decisions for a review session,
 * coordinates live in-place splices with the editable `ProposalReviewPaper`,
 * and exposes keyboard shortcuts (`Y`, `N`, `J`/`K`, `↑`/`↓`, `⌘Z`, `Esc`)
 * scoped away from inputs and editable text.
 */
export function useProposalReviewState({
  session,
  onFinish,
}: {
  session: ReviewSession | null;
  onFinish: (finalDoc: Value) => void;
}): ProposalReviewState | null {
  const [decisions, setDecisions] = useState<Map<string, ReviewDecision>>(
    () => new Map(),
  );
  const [activeHunkId, setActiveHunkId] = useState<string | null>(null);
  const [history, setHistory] = useState<ReviewHistoryEntry[]>([]);
  const editorBridgeRef = useRef<ReviewEditorBridge | null>(null);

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

  const getFinalDoc = useCallback(
    (
      defaultPendingResolution: "accepted" | "rejected" = "accepted",
      overrideDecisions?: ReadonlyMap<string, ReviewDecision>,
    ): Value => {
      const effectiveDecisions = overrideDecisions ?? decisions;
      if (!session) {
        return [{ id: "empty", type: "p", children: [{ text: "" }] }] as Value;
      }
      if (editorBridgeRef.current) {
        return editorBridgeRef.current.materialize(
          effectiveDecisions,
          defaultPendingResolution,
        );
      }
      if (defaultPendingResolution === "rejected") {
        const next = new Map(effectiveDecisions);
        for (const h of session.hunks) {
          if ((next.get(h.id) ?? "pending") === "pending") {
            next.set(h.id, "rejected");
          }
        }
        return materializeReviewedDoc(session.segments, next);
      }
      return materializeReviewedDoc(session.segments, effectiveDecisions);
    },
    [decisions, session],
  );

  const selectHunk = useCallback((id: string) => {
    setActiveHunkId(id);
  }, []);

  // Decided hunks become normal editable prose, so navigation only cycles
  // through the hunks still awaiting a decision.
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
      const hunk = session.hunks.find((h) => h.id === id);
      if (!hunk) return;

      const previous = decisions.get(id) ?? "pending";
      const nextMap = new Map(decisions);
      nextMap.set(id, decision);

      // Advance focus to the next still-pending hunk (wrapping around).
      const currentIdx = session.hunks.findIndex((h) => h.id === id);
      const total = session.hunks.length;
      let nextPendingId: string | null = null;
      for (let step = 1; step < total; step++) {
        const candidate = session.hunks[(currentIdx + step) % total];
        if ((nextMap.get(candidate.id) ?? "pending") === "pending") {
          nextPendingId = candidate.id;
          break;
        }
      }

      if (!nextPendingId) {
        // Last undecided hunk: materialize directly from live children + final decision.
        onFinish(getFinalDoc("accepted", nextMap));
        return;
      }

      const chosenBlocks =
        decision === "rejected" ? hunk.baseBlocks : hunk.proposedBlocks;
      const anchor =
        editorBridgeRef.current?.spliceDecision(id, chosenBlocks) ?? null;

      setDecisions(nextMap);
      setHistory((prev) => [...prev, { hunkId: id, previous, anchor }]);
      setActiveHunkId(nextPendingId);
    },
    [decisions, getFinalDoc, onFinish, session],
  );

  const undoDecision = useCallback(() => {
    if (history.length === 0) return;
    const last = history[history.length - 1];
    editorBridgeRef.current?.spliceUndo(last.hunkId, last.anchor);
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
    onFinish(getFinalDoc("accepted"));
  }, [getFinalDoc, onFinish, session]);

  // Rejects all remaining pending hunks while keeping already-decided hunks
  // (and any manual edits made inside them) intact.
  const rejectAll = useCallback(() => {
    if (!session) return;
    onFinish(getFinalDoc("rejected"));
  }, [getFinalDoc, onFinish, session]);

  const finish = useCallback(() => {
    if (!session) return;
    onFinish(getFinalDoc("accepted"));
  }, [getFinalDoc, onFinish, session]);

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
    editorBridgeRef,
    selectHunk,
    decideHunk,
    stepHunk,
    undoDecision,
    acceptAll,
    rejectAll,
    finish,
    getFinalDoc,
  };
}

// ---------------------------------------------------------------------------
// Shared hunk toolbar + right-margin rail
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Editable review surface with atomic void pending hunks
// ---------------------------------------------------------------------------

/**
 * Editable merged diff surface rendered inside `.paper` during review mode.
 * Unchanged and already-decided blocks are live, editable Plate nodes (with
 * full formatting and link editing), while pending hunks are locked void
 * islands that splice into editable canonical blocks as you Keep or Reject.
 */
export function ProposalReviewPaper({
  session,
  review,
  hideInlinePopover = false,
  onUserEdit,
}: {
  session: ReviewSession;
  review: ProposalReviewState;
  hideInlinePopover?: boolean;
  onUserEdit?: () => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const initialValue = useMemo(
    () => buildReviewVoidDoc(session.segments),
    [session],
  );
  const hunksById = useMemo(
    () => new Map(session.hunks.map((h) => [h.id, h])),
    [session],
  );

  const reviewEditor = usePlateEditor(
    {
      plugins: editableReviewPlugins,
      value: initialValue,
      nodeId: {
        filterText: true,
      },
    },
    [session],
  );

  // Register imperative splice / materialize bridge for `useProposalReviewState`.
  useEffect(() => {
    const bridge: ReviewEditorBridge = {
      spliceDecision: (hunkId, chosenBlocks) => {
        const children = reviewEditor.children as TElement[];
        const idx = children.findIndex(
          (node) => isReviewHunkElement(node) && node.reviewHunkId === hunkId,
        );
        if (idx === -1) return null;

        const prevBlock = idx > 0 ? (children[idx - 1] as { id?: unknown }) : null;
        const nextBlock =
          idx < children.length - 1
            ? (children[idx + 1] as { id?: unknown })
            : null;
        const anchor: ReviewUndoAnchor = {
          prevBlockId:
            typeof prevBlock?.id === "string" ? prevBlock.id : null,
          nextBlockId:
            typeof nextBlock?.id === "string" ? nextBlock.id : null,
          fallbackIndex: idx,
        };

        const tagged = tagDecidedHunkBlocks(chosenBlocks, hunkId);

        withReviewSplice(reviewEditor, () => {
          reviewEditor.tf.withoutNormalizing(() => {
            reviewEditor.tf.withoutSaving(() => {
              // Remove old void before inserting so NodeId preserves original block IDs.
              reviewEditor.tf.removeNodes({ at: [idx] });
              if (tagged.length > 0) {
                reviewEditor.tf.insertNodes(tagged, { at: [idx] });
              } else if (reviewEditor.children.length === 0) {
                reviewEditor.tf.insertNodes(
                  { id: "review-empty", type: KEYS.p, children: [{ text: "" }] },
                  { at: [0] },
                );
              }
            });
          });
        });

        // Reset Slate history so pre-splice paths never corrupt a subsequent Cmd+Z.
        if (reviewEditor.history) {
          reviewEditor.history.undos = [];
          reviewEditor.history.redos = [];
        }
        try {
          reviewEditor.tf.deselect();
        } catch {
          // Ignore
        }

        return anchor;
      },

      spliceUndo: (hunkId, anchor) => {
        const children = reviewEditor.children as Array<
          TElement & Record<string, unknown>
        >;
        const taggedIndices: number[] = [];
        for (let i = 0; i < children.length; i++) {
          if (children[i][REVIEW_DECIDED_HUNK_PROP] === hunkId) {
            taggedIndices.push(i);
          }
        }

        const voidNode = createReviewHunkVoid(hunkId);

        withReviewSplice(reviewEditor, () => {
          reviewEditor.tf.withoutNormalizing(() => {
            reviewEditor.tf.withoutSaving(() => {
              if (taggedIndices.length > 0) {
                const insertAt = taggedIndices[0];
                for (let k = taggedIndices.length - 1; k >= 0; k--) {
                  reviewEditor.tf.removeNodes({ at: [taggedIndices[k]] });
                }
                reviewEditor.tf.insertNodes(voidNode, { at: [insertAt] });
              } else {
                // Pure deletion / rejected insertion / user-deleted block: re-anchor cleanly.
                let insertAt = anchor?.fallbackIndex ?? 0;
                if (anchor?.nextBlockId) {
                  const nextIdx = children.findIndex(
                    (b) => b.id === anchor.nextBlockId,
                  );
                  if (nextIdx !== -1) insertAt = nextIdx;
                } else if (anchor?.prevBlockId) {
                  const prevIdx = children.findIndex(
                    (b) => b.id === anchor.prevBlockId,
                  );
                  if (prevIdx !== -1) insertAt = prevIdx + 1;
                }
                insertAt = Math.max(
                  0,
                  Math.min(insertAt, reviewEditor.children.length),
                );
                reviewEditor.tf.insertNodes(voidNode, { at: [insertAt] });
              }
            });
          });
        });

        if (reviewEditor.history) {
          reviewEditor.history.undos = [];
          reviewEditor.history.redos = [];
        }
        try {
          reviewEditor.tf.deselect();
        } catch {
          // Ignore
        }
      },

      materialize: (decisions, defaultPendingResolution = "accepted") =>
        materializeReviewEditorDoc(
          reviewEditor.children as TElement[],
          session,
          decisions,
          defaultPendingResolution,
        ),

      blur: () => {
        try {
          reviewEditor.tf.deselect();
        } catch {
          // Ignore
        }
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      },
    };

    review.editorBridgeRef.current = bridge;
    return () => {
      if (review.editorBridgeRef.current === bridge) {
        review.editorBridgeRef.current = null;
      }
    };
  }, [review.editorBridgeRef, reviewEditor, session]);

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
  }, [hideInlinePopover, measureActiveHunk, review.decisions, session]);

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
      hunksById,
    }),
    [hunksById, review.activeHunkId, review.selectHunk],
  );

  return (
    <CommentInteractionProvider value={HIDDEN_COMMENTS_INTERACTION}>
      <ReviewUIContext.Provider value={uiContext}>
        <div
          ref={containerRef}
          data-testid="proposal-review-paper"
          className="relative"
        >
          <Plate
            editor={reviewEditor}
            onValueChange={() => {
              if (!splicingEditors.has(reviewEditor)) {
                onUserEdit?.();
              }
            }}
          >
            <LinkPopoverProvider>
              <FloatingToolbar />
              <PlateContent
                data-testid="proposal-review-content"
                autoCorrect="off"
                autoCapitalize="off"
                onDrop={(e) => e.preventDefault()}
                onDragStart={(e) => e.preventDefault()}
                className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
              />
            </LinkPopoverProvider>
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
    </CommentInteractionProvider>
  );
}

/**
 * Floating bottom HUD docked over the editor canvas while reviewing AI edits.
 * Gives one-click Accept All / Reject All (or Reject remaining) / Undo / Done
 * plus clear progress.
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
  const hasDecidedAny = pendingCount < session.hunks.length;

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
            title={
              hasDecidedAny
                ? "Reject all remaining pending changes"
                : "Reject all changes"
            }
            className="cursor-pointer rounded-md border border-[#e66a86]/45 bg-[#fdebf0]/80 px-2.5 py-1 font-medium text-[#a83353] transition-colors hover:bg-[#fdebf0]"
          >
            {hasDecidedAny ? "Reject remaining" : "Reject all"}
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
