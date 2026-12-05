"use client";

import { useSyncExternalStore } from "react";
import { isCommentNodeById } from "@platejs/comment";
import { TextApi, type TElement, type TRange, type TText } from "platejs";
import {
  createPlatePlugin,
  PlateLeaf,
  type PlateEditor,
  type PlateLeafProps,
} from "platejs/react";
import {
  diffBlockText,
  getBlockPlainText,
  resolveBlockCharRangeToSlateRange,
  type RemovedBlockSpan,
  type RemovedSpanKind,
  type TextRangeHighlight,
} from "@/lib/document/agent-edit-diff";
import { parseMarkdownToPlate } from "@/lib/document/markdown-to-plate";
import { cn } from "@/lib/utils";

export const AGENT_EDIT_FLASH_KEY = "agentEditFlash";

const ADDED_FLASH_CLEANUP_MS = 950;
const REMOVED_GHOST_CLEANUP_MS = 760;
const MAX_REMOVED_GHOSTS = 6;
const MAX_INLINE_GHOST_CHARS = 64;
const MAX_BLOCK_GHOST_CHARS = 160;

type ActiveBlockRange = {
  start: number;
  end: number;
  batchId: number;
};

export type RemovedGhost = {
  id: string;
  batchId: number;
  kind: RemovedSpanKind;
  top: number;
  left: number;
  width: number;
  height: number;
  text: string;
  fontSize?: string;
  fontWeight?: string;
  lineHeight?: string;
};

type EditorFlashStore = {
  addedByBlockId: Map<string, ActiveBlockRange[]>;
  removedGhosts: readonly RemovedGhost[];
  docCanonical: string | null;
  addedTimer: ReturnType<typeof setTimeout> | null;
  removedTimer: ReturnType<typeof setTimeout> | null;
  listeners: Set<() => void>;
};

const EMPTY_GHOSTS: readonly RemovedGhost[] = [];
const flashStores = new WeakMap<object, EditorFlashStore>();
let nextBatchId = 1;

function getOrCreateStore(editor: object): EditorFlashStore {
  let store = flashStores.get(editor);
  if (!store) {
    store = {
      addedByBlockId: new Map(),
      removedGhosts: EMPTY_GHOSTS,
      docCanonical: null,
      addedTimer: null,
      removedTimer: null,
      listeners: new Set(),
    };
    flashStores.set(editor, store);
  }
  return store;
}

function notifyStore(store: EditorFlashStore): void {
  for (const listener of store.listeners) {
    listener();
  }
}

function safeRedecorate(editor: PlateEditor): void {
  try {
    editor.api.redecorate();
  } catch {
    // Editor may not be mounted yet or already torn down
  }
}

function truncateGhostText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

function rectsOverlap(
  a: { top: number; left: number; width: number; height: number },
  b: { top: number; left: number; width: number; height: number },
): boolean {
  const verticalOverlap =
    a.top < b.top + Math.max(b.height, 22) &&
    b.top < a.top + Math.max(a.height, 22);
  if (!verticalOverlap) return false;
  const horizontalOverlap =
    a.left < b.left + Math.max(b.width, 80) &&
    b.left < a.left + Math.max(a.width, 80);
  return horizontalOverlap;
}

/**
 * Measures DOM coordinates of removed text/blocks relative to the `.paper`
 * container *before* an agent edit replaces the document, so ephemeral
 * flamingo-rose strikethrough ghosts can dissolve from the exact spot the text
 * disappeared.
 */
export function captureRemovedGhosts(
  editor: PlateEditor,
  paperEl: HTMLElement | null,
  removedSpans: RemovedBlockSpan[],
): RemovedGhost[] {
  if (!paperEl || removedSpans.length === 0) return [];

  const paperRect = paperEl.getBoundingClientRect();
  if (paperRect.width === 0 || paperRect.height === 0) return [];

  const ghosts: RemovedGhost[] = [];
  const batchId = nextBatchId;

  for (let i = 0; i < removedSpans.length; i++) {
    if (ghosts.length >= MAX_REMOVED_GHOSTS) break;

    const span = removedSpans[i];
    const block = editor.children[span.blockIndex] as
      | (TElement & { id?: unknown })
      | undefined;
    if (!block || block.id !== span.blockId) continue;

    if (span.kind === "block") {
      try {
        const blockEl = editor.api.toDOMNode(block);
        if (!blockEl) continue;
        const rect = blockEl.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue;

        const computed = getComputedStyle(blockEl);
        const candidate: RemovedGhost = {
          id: `ghost-${batchId}-${i}`,
          batchId,
          kind: "block",
          top: rect.top - paperRect.top,
          left: rect.left - paperRect.left,
          width: rect.width,
          height: rect.height,
          text: truncateGhostText(span.text, MAX_BLOCK_GHOST_CHARS),
          fontSize: computed.fontSize,
          fontWeight: computed.fontWeight,
          lineHeight: computed.lineHeight,
        };
        if (candidate.text.length === 0) continue;
        if (ghosts.some((existing) => rectsOverlap(existing, candidate))) {
          continue;
        }
        ghosts.push(candidate);
      } catch {
        // Ignore unmounted DOM nodes
      }
      continue;
    }

    const slateRange = resolveBlockCharRangeToSlateRange(
      block,
      span.blockIndex,
      span.start,
      span.end,
    );
    if (!slateRange) continue;

    try {
      const domRange = editor.api.toDOMRange(slateRange);
      if (!domRange) continue;

      const clientRects = Array.from(domRange.getClientRects()).filter(
        (r) => r.width > 0 || r.height > 0,
      );
      const rect = clientRects[0] ?? domRange.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) continue;

      const text = truncateGhostText(span.text, MAX_INLINE_GHOST_CHARS);
      if (text.length === 0) continue;

      const rawLeft = rect.left - paperRect.left;
      const clampedLeft = Math.max(
        12,
        Math.min(rawLeft, Math.max(12, paperRect.width - 140)),
      );

      const candidate: RemovedGhost = {
        id: `ghost-${batchId}-${i}`,
        batchId,
        kind: span.kind,
        top: rect.top - paperRect.top,
        left: clampedLeft,
        width: rect.width,
        height: rect.height,
        text,
      };
      if (ghosts.some((existing) => rectsOverlap(existing, candidate))) {
        continue;
      }
      ghosts.push(candidate);
    } catch {
      // Ignore if DOM range cannot be resolved
    }
  }

  return ghosts;
}

/**
 * Captures removal ghosts for a margin-comment replacement right before
 * `replaceCommentedRange` mutates the live editor.
 */
export function captureCommentReplacementGhosts(
  editor: PlateEditor,
  paperEl: HTMLElement | null,
  commentId: string,
  newMarkdownText: string,
): RemovedGhost[] {
  if (!paperEl) return [];

  const entries = [
    ...editor.api.nodes({
      at: [],
      match: (n) => TextApi.isText(n) && isCommentNodeById(n, commentId),
    }),
  ];
  if (entries.length === 0) return [];

  const firstPath = entries[0][1];
  const lastPath = entries[entries.length - 1][1];
  const blockIndex = firstPath[0];
  const block = editor.children[blockIndex] as
    | (TElement & { id?: unknown })
    | undefined;
  const blockId =
    block && typeof block.id === "string" && block.id.length > 0
      ? block.id
      : null;
  if (!block || !blockId) return [];

  const parsed = parseMarkdownToPlate(newMarkdownText);
  const nextPlainText =
    parsed.hasFormatting && parsed.nodes.length === 1
      ? getBlockPlainText(parsed.nodes[0])
      : newMarkdownText;

  // Single-block comment: diff exact words inside the commented range.
  if (lastPath[0] === blockIndex) {
    const oldSpanText = entries.map(([n]) => (n as TText).text).join("");
    const textDiff = diffBlockText(oldSpanText, nextPlainText);
    if (textDiff.removed.length === 0) return [];

    // Compute the character offset where `firstPath` starts inside `block`.
    let offsetBeforeFirst = 0;
    let found = false;
    const walk = (node: unknown, path: number[]) => {
      if (found || !node || typeof node !== "object") return;
      if (TextApi.isText(node)) {
        if (
          path.length === firstPath.length &&
          path.every((seg, idx) => seg === firstPath[idx])
        ) {
          found = true;
          return;
        }
        offsetBeforeFirst += node.text.length;
        return;
      }
      if ("children" in node && Array.isArray(node.children)) {
        for (let i = 0; i < node.children.length; i++) {
          walk(node.children[i], [...path, i]);
          if (found) return;
        }
      }
    };
    walk(block, [blockIndex]);
    if (!found) return [];

    const removedSpans: RemovedBlockSpan[] = textDiff.removed.map((rem) => ({
      blockId,
      blockIndex,
      start: offsetBeforeFirst + rem.start,
      end: offsetBeforeFirst + rem.end,
      text: rem.text,
      kind: rem.kind,
    }));

    return captureRemovedGhosts(editor, paperEl, removedSpans);
  }

  // Multi-block comment fallback: ghost the opening block's commented slice.
  const firstText = (entries[0][0] as TText).text;
  if (!firstText.trim()) return [];
  return captureRemovedGhosts(editor, paperEl, [
    {
      blockId,
      blockIndex,
      start: 0,
      end: firstText.length,
      text: firstText,
      kind: nextPlainText.trim().length > 0 ? "inline-replace" : "inline-delete",
    },
  ]);
}

/**
 * Activates a transient, sub-second visual cue on the editor for newly
 * inserted/updated spans (via Slate decorations) and removed spans (via the
 * paper overlay). Never mutates `editor.children`, autosave state, or undo
 * history.
 */
export function triggerAgentEditFlash(
  editor: PlateEditor,
  {
    addedRanges,
    removedGhosts,
    docCanonical,
  }: {
    addedRanges: TextRangeHighlight[];
    removedGhosts: RemovedGhost[];
    docCanonical: string;
  },
): void {
  if (addedRanges.length === 0 && removedGhosts.length === 0) return;

  const store = getOrCreateStore(editor);
  const batchId = nextBatchId++;

  if (store.addedTimer !== null) {
    clearTimeout(store.addedTimer);
    store.addedTimer = null;
  }
  if (store.removedTimer !== null) {
    clearTimeout(store.removedTimer);
    store.removedTimer = null;
  }

  store.docCanonical = docCanonical;

  const nextMap = new Map<string, ActiveBlockRange[]>();
  for (const range of addedRanges) {
    if (range.end <= range.start) continue;
    const list = nextMap.get(range.blockId);
    const entry: ActiveBlockRange = {
      start: range.start,
      end: range.end,
      batchId,
    };
    if (list) list.push(entry);
    else nextMap.set(range.blockId, [entry]);
  }
  store.addedByBlockId = nextMap;

  if (nextMap.size > 0) {
    safeRedecorate(editor);
    store.addedTimer = setTimeout(() => {
      store.addedTimer = null;
      if (store.addedByBlockId.size > 0) {
        store.addedByBlockId = new Map();
        safeRedecorate(editor);
      }
    }, ADDED_FLASH_CLEANUP_MS);
  } else {
    safeRedecorate(editor);
  }

  if (removedGhosts.length > 0) {
    const stamped = removedGhosts.map((ghost, idx) => ({
      ...ghost,
      id: `ghost-${batchId}-${idx}`,
      batchId,
    }));
    store.removedGhosts = stamped;
    notifyStore(store);

    store.removedTimer = setTimeout(() => {
      store.removedTimer = null;
      if (store.removedGhosts.length > 0) {
        store.removedGhosts = EMPTY_GHOSTS;
        notifyStore(store);
      }
    }, REMOVED_GHOST_CLEANUP_MS);
  } else if (store.removedGhosts.length > 0) {
    store.removedGhosts = EMPTY_GHOSTS;
    notifyStore(store);
  }
}

/**
 * Clears active transient highlights immediately if the user modifies the
 * document locally while an animation is still playing, preventing decoration
 * offsets from drifting.
 */
export function clearAgentEditFlashIfDocChanged(
  editor: PlateEditor,
  canonical: string,
): void {
  const store = flashStores.get(editor);
  if (!store) return;
  if (store.addedByBlockId.size === 0 && store.removedGhosts.length === 0) {
    return;
  }
  if (store.docCanonical === canonical) return;

  if (store.addedTimer !== null) {
    clearTimeout(store.addedTimer);
    store.addedTimer = null;
  }
  if (store.removedTimer !== null) {
    clearTimeout(store.removedTimer);
    store.removedTimer = null;
  }
  store.docCanonical = null;

  if (store.addedByBlockId.size > 0) {
    store.addedByBlockId = new Map();
    safeRedecorate(editor);
  }
  if (store.removedGhosts.length > 0) {
    store.removedGhosts = EMPTY_GHOSTS;
    notifyStore(store);
  }
}

export function AgentEditFlashLeaf(props: PlateLeafProps) {
  const leaf = props.leaf as Record<string, unknown>;
  const batchId =
    typeof leaf.agentEditFlashBatchId === "number"
      ? leaf.agentEditFlashBatchId
      : 0;

  return (
    <PlateLeaf
      {...props}
      as="span"
      attributes={{
        ...props.attributes,
        "data-agent-edit-flash": "added",
        "data-agent-edit-batch": String(batchId),
      }}
      className={cn(
        "wale-agent-added-flash",
        batchId % 2 === 0
          ? "wale-agent-added-flash-a"
          : "wale-agent-added-flash-b",
      )}
    >
      {props.children}
    </PlateLeaf>
  );
}

/**
 * Transient Slate decoration plugin that highlights exact spans brought in or
 * modified by the assistant without touching document state or undo history.
 */
export const AgentEditFlashPlugin = createPlatePlugin({
  key: AGENT_EDIT_FLASH_KEY,
  node: {
    isLeaf: true,
    isDecoration: true,
  },
  decorate: ({ editor, entry: [node, path] }) => {
    if (path.length !== 1) return [];
    const store = flashStores.get(editor);
    if (!store || store.addedByBlockId.size === 0) return [];

    const blockId = (node as { id?: unknown }).id;
    if (typeof blockId !== "string") return [];

    const activeRanges = store.addedByBlockId.get(blockId);
    if (!activeRanges || activeRanges.length === 0) return [];

    const ranges: Array<
      TRange & { [AGENT_EDIT_FLASH_KEY]: true; agentEditFlashBatchId: number }
    > = [];
    for (const item of activeRanges) {
      const slateRange = resolveBlockCharRangeToSlateRange(
        node as TElement,
        path[0],
        item.start,
        item.end,
      );
      if (slateRange) {
        ranges.push({
          ...slateRange,
          [AGENT_EDIT_FLASH_KEY]: true,
          agentEditFlashBatchId: item.batchId,
        });
      }
    }
    return ranges;
  },
}).withComponent(AgentEditFlashLeaf);

/**
 * Ephemeral, non-interactive overlay anchored inside `.paper` that briefly
 * dissolves removed text/blocks in soft flamingo-rose strikethrough.
 */
export function AgentEditOverlay({ editor }: { editor: PlateEditor }) {
  const ghosts = useSyncExternalStore(
    (onStoreChange) => {
      const store = getOrCreateStore(editor);
      store.listeners.add(onStoreChange);
      return () => {
        store.listeners.delete(onStoreChange);
      };
    },
    () => flashStores.get(editor)?.removedGhosts ?? EMPTY_GHOSTS,
    () => EMPTY_GHOSTS,
  );

  if (ghosts.length === 0) return null;

  return (
    <div
      data-testid="agent-edit-overlay"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none"
    >
      {ghosts.map((ghost) =>
        ghost.kind === "block" ? (
          <div
            key={ghost.id}
            data-agent-edit-flash="removed"
            data-agent-edit-removed-kind="block"
            className="wale-agent-removed-block absolute line-clamp-3 rounded-md border-l-2 border-[#e66a86]/70 bg-[#fdebf0]/85 px-2 py-0.5 text-[#a83353] line-through decoration-[#e66a86]/80"
            style={{
              top: ghost.top,
              left: Math.max(8, ghost.left - 8),
              width: ghost.width + 16,
              fontSize: ghost.fontSize,
              fontWeight: ghost.fontWeight,
              lineHeight: ghost.lineHeight,
            }}
          >
            {ghost.text}
          </div>
        ) : (
          <span
            key={ghost.id}
            data-agent-edit-flash="removed"
            data-agent-edit-removed-kind={ghost.kind}
            className="wale-agent-removed-inline absolute inline-block max-w-[min(32rem,calc(100%-24px))] truncate rounded bg-[#fdebf0]/92 px-1.5 py-0.5 text-sm leading-snug text-[#a83353] line-through decoration-[#e66a86]/85 shadow-[0_1px_4px_rgba(168,51,83,0.12)] ring-1 ring-[#e66a86]/30"
            style={{
              top: Math.max(4, ghost.top - 4),
              left: ghost.left,
            }}
          >
            {ghost.text}
          </span>
        ),
      )}
    </div>
  );
}
