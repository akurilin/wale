"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowUpDown,
  Columns2,
  Eye,
  Filter,
  Link2,
  Lock,
  MessageSquare,
  MessageSquareText,
  PencilLine,
  Users,
  X,
} from "lucide-react";
import type { Value } from "platejs";
import {
  FeedbackThreadCard,
  type FeedbackRailThread,
} from "@/components/editor/feedback-rail";
import { ReadOnlyFeedbackPaper } from "@/components/editor/readonly-feedback-paper";
import {
  deselectEditorOnCanvasMouseDown,
  useWaleEditor,
  WaleDocumentPaper,
} from "@/components/editor/wale-editor";
import { FeedbackExportControl } from "@/components/feedback-export-control";
import { SaveStatusIndicator } from "@/components/save-status-indicator";
import { ShareLinksModal } from "@/components/share-links-modal";
import { WaleLogo } from "@/components/wale-logo";
import { canonicalJsonString } from "@/lib/document/canonical-json";
import {
  captureScrollMetrics,
  computeSyncedScrollTop,
  type ScrollMetricsSnapshot,
} from "@/lib/document/scroll-sync";
import { useDocumentSync } from "@/lib/document/use-document-sync";
import { getReviewerPalette } from "@/lib/share/colors";
import type {
  DocumentFeedbackPayload,
  FeedbackComment,
} from "@/lib/share/types";
import { cn } from "@/lib/utils";

const COMPACT_QUERY = "(width < 64rem)";
const FEEDBACK_LAYOUT_STORAGE_KEY = "wale:feedbackLayout";

const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

type StatusFilter = "open" | "resolved" | "all";
type DesktopViewMode = "review" | "split";
type MobilePane = "review" | "editor";

type PendingScrollTransition =
  | {
      kind: "mobile-flip";
      target: MobilePane;
      sourceMetrics: ScrollMetricsSnapshot;
    }
  | {
      kind: "desktop-toggle";
      toSplit: boolean;
      reviewMetrics: ScrollMetricsSnapshot;
    };

function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(COMPACT_QUERY);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

async function safeJson<T>(res: Response): Promise<T | null> {
  try {
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function toOwnerRailThread(
  comment: FeedbackComment,
  isLinkRevoked: boolean,
): FeedbackRailThread {
  return {
    id: comment.id,
    status: comment.status === "resolved" ? "resolved" : "open",
    authorName: comment.authorName,
    anchor: comment.anchor,
    quotedText: comment.quotedText,
    messages: comment.messages.map((m) => ({
      id: m.id,
      authorType: m.authorType,
      authorName: m.authorName,
      content: m.content,
      createdAt: m.createdAt,
      editedAt: m.editedAt,
      canEdit: m.authorType === "owner" && !isLinkRevoked,
    })),
    canDelete: true,
    canResolve: true,
    canReply: !isLinkRevoked,
    createdAt: comment.createdAt,
    palette: getReviewerPalette(comment.authorId),
  };
}

export function FeedbackPageClient({
  initialPayload,
  initialDoc,
  initialRevision,
  backHref,
}: {
  initialPayload: DocumentFeedbackPayload;
  initialDoc: Value;
  initialRevision: string;
  backHref: string;
}) {
  const router = useRouter();
  const editorCanvasRef = useRef<HTMLDivElement>(null);
  const reviewCanvasRef = useRef<HTMLDivElement>(null);
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(COMPACT_QUERY).matches,
    () => false,
  );

  // Prevents out-of-order responses when rapidly switching snapshots or on focus refresh.
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const [payload, setPayload] =
    useState<DocumentFeedbackPayload>(initialPayload);
  const [selectedLinkId, setSelectedLinkId] = useState<string | "all">(
    initialPayload.selectedSnapshot?.id ?? initialPayload.links[0]?.id ?? "all",
  );
  const [selectedAuthorId, setSelectedAuthorId] = useState<string | "all">(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [desktopView, setDesktopView] = useState<DesktopViewMode>("review");
  const [mobilePane, setMobilePane] = useState<MobilePane>("review");
  const [scrollSyncEnabled, setScrollSyncEnabled] = useState(true);
  const [splitFiltersOpen, setSplitFiltersOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const persistFeedbackLayout = useCallback(
    (next: { desktopView: DesktopViewMode; scrollSyncEnabled: boolean }) => {
      try {
        localStorage.setItem(FEEDBACK_LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
    },
    [],
  );

  // Restore saved desktop feedback view pre-paint after mount (avoids SSR hydration mismatch).
  useIsomorphicLayoutEffect(() => {
    try {
      const raw = localStorage.getItem(FEEDBACK_LAYOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        desktopView?: unknown;
        scrollSyncEnabled?: unknown;
      };
      if (parsed.desktopView === "review" || parsed.desktopView === "split") {
        setDesktopView(parsed.desktopView);
      }
      if (typeof parsed.scrollSyncEnabled === "boolean") {
        setScrollSyncEnabled(parsed.scrollSyncEnabled);
      }
    } catch {
      // Ignore malformed stored layout
    }
  }, []);

  // Reuses the exact same Plate editor setup as the primary document view.
  const { editor, handleSelectionChange } = useWaleEditor({
    initialValue: initialDoc,
  });

  const [initialCanonical] = useState(() => canonicalJsonString(initialDoc));
  const noopCommentsSaved = useCallback(() => {}, []);

  const {
    saveStatus,
    conflict,
    conflictError,
    handleChange,
    save,
    getRevision,
    loadLatestFromConflict,
    keepLocalDraft,
  } = useDocumentSync({
    editor,
    initialCanonical,
    onCommentsSaved: noopCommentsSaved,
    initialRevision,
    docId: payload.documentId,
  });

  const handleEditorChange = useCallback(
    (value: Value) => {
      handleChange(canonicalJsonString(value));
    },
    [handleChange],
  );

  const handleBackToEditor = useCallback(
    async (e: ReactMouseEvent<HTMLAnchorElement>) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.shiftKey ||
        e.altKey ||
        e.button !== 0
      ) {
        return;
      }
      e.preventDefault();
      try {
        await save();
      } catch {
        // Keep the page mounted when flush fails so save status / conflict UI stays visible.
        return;
      }
      router.push(backHref);
    },
    [backHref, router, save],
  );

  const handleBeforeCreateShareLink = useCallback(async () => {
    await save();
    return getRevision();
  }, [getRevision, save]);

  const handleRetrySave = useCallback(() => {
    void save().catch(() => {});
  }, [save]);

  // Scroll synchronization & transition preservation across desktop split & mobile flip.
  const pendingScrollRef = useRef<PendingScrollTransition | null>(null);
  const programmaticScrollRef = useRef<{
    editor: { top: number; at: number } | null;
    review: { top: number; at: number } | null;
  }>({ editor: null, review: null });
  const activeLeaderRef = useRef<"editor" | "review" | null>(null);
  const lastLeaderScrollAtRef = useRef(0);

  const applyProgrammaticScroll = useCallback(
    (pane: "editor" | "review", el: HTMLElement, targetTop: number) => {
      el.scrollTop = targetTop;
      programmaticScrollRef.current[pane] = {
        top: el.scrollTop,
        at: performance.now(),
      };
    },
    [],
  );

  const isDesktopSplit = !compact && desktopView === "split";
  const showEditorPane = compact
    ? mobilePane === "editor"
    : desktopView === "split";
  const showReviewPane = compact ? mobilePane === "review" : true;
  const filtersAsOverlay = compact || isDesktopSplit;
  const showFilters = compact
    ? mobileFiltersOpen
    : isDesktopSplit
      ? splitFiltersOpen
      : true;

  const handleSelectDesktopView = useCallback(
    (next: DesktopViewMode) => {
      if (next === desktopView) return;
      const reviewEl = reviewCanvasRef.current;
      if (reviewEl) {
        pendingScrollRef.current = {
          kind: "desktop-toggle",
          toSplit: next === "split",
          reviewMetrics: captureScrollMetrics(reviewEl),
        };
      }
      if (next === "split") {
        setSplitFiltersOpen(false);
      }
      setDesktopView(next);
      persistFeedbackLayout({ desktopView: next, scrollSyncEnabled });
    },
    [desktopView, persistFeedbackLayout, scrollSyncEnabled],
  );

  const handleSelectMobilePane = useCallback(
    (next: MobilePane) => {
      if (next === mobilePane) return;
      const sourceEl =
        mobilePane === "editor"
          ? editorCanvasRef.current
          : reviewCanvasRef.current;
      if (sourceEl) {
        pendingScrollRef.current = {
          kind: "mobile-flip",
          target: next,
          sourceMetrics: captureScrollMetrics(sourceEl),
        };
      }
      if (next === "editor") {
        setMobileFiltersOpen(false);
        setMobileSheetOpen(false);
      }
      setMobilePane(next);
    },
    [mobilePane],
  );

  const handleToggleScrollSync = useCallback(() => {
    setScrollSyncEnabled((prev) => {
      const next = !prev;
      persistFeedbackLayout({ desktopView, scrollSyncEnabled: next });
      return next;
    });
  }, [desktopView, persistFeedbackLayout]);

  // Apply scroll alignment synchronously pre-paint after toggling split view or flipping on mobile.
  useLayoutEffect(() => {
    const pending = pendingScrollRef.current;
    if (!pending) return;
    pendingScrollRef.current = null;

    if (pending.kind === "mobile-flip") {
      const targetEl =
        pending.target === "editor"
          ? editorCanvasRef.current
          : reviewCanvasRef.current;
      if (!targetEl) return;
      const targetMetrics = captureScrollMetrics(targetEl);
      const nextTop = computeSyncedScrollTop(
        pending.sourceMetrics,
        targetMetrics,
      );
      applyProgrammaticScroll(pending.target, targetEl, nextTop);
      return;
    }

    const reviewEl = reviewCanvasRef.current;
    if (reviewEl) {
      const afterReview = captureScrollMetrics(reviewEl);
      const nextReviewTop = computeSyncedScrollTop(
        pending.reviewMetrics,
        afterReview,
      );
      applyProgrammaticScroll("review", reviewEl, nextReviewTop);
    }

    if (pending.toSplit) {
      const editorEl = editorCanvasRef.current;
      if (editorEl) {
        const afterEditor = captureScrollMetrics(editorEl);
        const nextEditorTop = computeSyncedScrollTop(
          pending.reviewMetrics,
          afterEditor,
        );
        applyProgrammaticScroll("editor", editorEl, nextEditorTop);
      }
    }
  }, [applyProgrammaticScroll, compact, desktopView, mobilePane]);

  // Live linked scroll synchronization in desktop Side-by-side mode.
  useEffect(() => {
    if (!isDesktopSplit || !scrollSyncEnabled) return;
    const editorEl = editorCanvasRef.current;
    const reviewEl = reviewCanvasRef.current;
    if (!editorEl || !reviewEl) return;

    let rafId: number | null = null;
    let pendingSource: "editor" | "review" | null = null;

    const claimEditor = () => {
      activeLeaderRef.current = "editor";
      lastLeaderScrollAtRef.current = performance.now();
    };
    const claimReview = () => {
      activeLeaderRef.current = "review";
      lastLeaderScrollAtRef.current = performance.now();
    };

    const flushSync = () => {
      rafId = null;
      const source = pendingSource;
      pendingSource = null;
      if (!source) return;

      const sourceEl = source === "editor" ? editorEl : reviewEl;
      const targetPane = source === "editor" ? "review" : "editor";
      const targetEl = targetPane === "editor" ? editorEl : reviewEl;

      const targetTop = computeSyncedScrollTop(
        captureScrollMetrics(sourceEl),
        captureScrollMetrics(targetEl),
      );
      if (Math.abs(targetEl.scrollTop - targetTop) >= 1) {
        applyProgrammaticScroll(targetPane, targetEl, targetTop);
      }
    };

    const onPaneScroll = (pane: "editor" | "review", el: HTMLElement) => {
      const now = performance.now();
      const prog = programmaticScrollRef.current[pane];
      if (
        prog &&
        Math.abs(el.scrollTop - prog.top) <= 2 &&
        now - prog.at < 180
      ) {
        return;
      }

      if (
        activeLeaderRef.current &&
        activeLeaderRef.current !== pane &&
        now - lastLeaderScrollAtRef.current < 120
      ) {
        return;
      }

      activeLeaderRef.current = pane;
      lastLeaderScrollAtRef.current = now;
      pendingSource = pane;
      if (rafId === null) {
        rafId = requestAnimationFrame(flushSync);
      }
    };

    const onEditorScroll = () => onPaneScroll("editor", editorEl);
    const onReviewScroll = () => onPaneScroll("review", reviewEl);

    editorEl.addEventListener("wheel", claimEditor, { passive: true });
    editorEl.addEventListener("touchstart", claimEditor, { passive: true });
    editorEl.addEventListener("pointerdown", claimEditor, { passive: true });
    editorEl.addEventListener("scroll", onEditorScroll, { passive: true });

    reviewEl.addEventListener("wheel", claimReview, { passive: true });
    reviewEl.addEventListener("touchstart", claimReview, { passive: true });
    reviewEl.addEventListener("pointerdown", claimReview, { passive: true });
    reviewEl.addEventListener("scroll", onReviewScroll, { passive: true });

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      editorEl.removeEventListener("wheel", claimEditor);
      editorEl.removeEventListener("touchstart", claimEditor);
      editorEl.removeEventListener("pointerdown", claimEditor);
      editorEl.removeEventListener("scroll", onEditorScroll);

      reviewEl.removeEventListener("wheel", claimReview);
      reviewEl.removeEventListener("touchstart", claimReview);
      reviewEl.removeEventListener("pointerdown", claimReview);
      reviewEl.removeEventListener("scroll", onReviewScroll);
    };
  }, [applyProgrammaticScroll, isDesktopSplit, scrollSyncEnabled]);

  const fetchPayload = useCallback(
    async (linkTarget: string | "all", showSpinner = false) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const seq = ++fetchSeqRef.current;

      if (showSpinner) setLoadingSnapshot(true);
      try {
        const params = new URLSearchParams({
          docId: payload.documentId,
          linkId: linkTarget,
        });
        const res = await fetch(`/api/feedback?${params.toString()}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (seq !== fetchSeqRef.current) return;
        if (!res.ok) return;
        const next = await safeJson<DocumentFeedbackPayload>(res);
        if (seq !== fetchSeqRef.current || !next) return;
        setPayload(next);
        if (
          linkTarget !== "all" &&
          !next.links.some((l) => l.id === linkTarget)
        ) {
          setSelectedLinkId(
            next.selectedSnapshot?.id ?? next.links[0]?.id ?? "all",
          );
        }
      } catch {
        // Ignore aborted or transient refresh failures
      } finally {
        if (seq === fetchSeqRef.current && showSpinner) {
          setLoadingSnapshot(false);
        }
      }
    },
    [payload.documentId],
  );

  // Refresh on tab focus / visibility return so new reviewer comments appear.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void fetchPayload(selectedLinkId, false);
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      fetchAbortRef.current?.abort();
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [fetchPayload, selectedLinkId]);

  const closeOverlayFilters = useCallback(() => {
    setMobileFiltersOpen(false);
    setSplitFiltersOpen(false);
  }, []);

  const handleSelectLink = useCallback(
    (linkId: string | "all", focusCommentId?: string) => {
      setSelectedLinkId(linkId);
      setActiveId(focusCommentId ?? null);
      closeOverlayFilters();
      setActionError(null);
      void fetchPayload(linkId, true);
    },
    [closeOverlayFilters, fetchPayload],
  );

  const patchLocalComment = useCallback((updated: FeedbackComment) => {
    setPayload((prev) => {
      const nextComments = prev.comments.map((c) =>
        c.id === updated.id ? updated : c,
      );
      return rebuildCounts(prev, nextComments);
    });
  }, []);

  const removeLocalComment = useCallback((commentId: string) => {
    setPayload((prev) => {
      const nextComments = prev.comments.filter((c) => c.id !== commentId);
      return rebuildCounts(prev, nextComments);
    });
  }, []);

  const handleReply = useCallback(
    async (commentId: string, text: string): Promise<boolean> => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: text }),
        });
        const body = await safeJson<{
          comment?: FeedbackComment;
          error?: string;
        }>(res);
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not send reply.");
          return false;
        }
        patchLocalComment(body.comment);
        return true;
      } catch {
        setActionError("Network error while sending reply. Please try again.");
        return false;
      }
    },
    [patchLocalComment],
  );

  const handleEditMessage = useCallback(
    async (
      commentId: string,
      messageId: string,
      content: string,
    ): Promise<boolean> => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messageId, content }),
        });
        const body = await safeJson<{
          comment?: FeedbackComment;
          error?: string;
        }>(res);
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not update reply.");
          return false;
        }
        patchLocalComment(body.comment);
        return true;
      } catch {
        setActionError("Network error while updating reply. Please try again.");
        return false;
      }
    },
    [patchLocalComment],
  );

  const handleUpdateStatus = useCallback(
    async (commentId: string, status: "open" | "resolved") => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status }),
        });
        const body = await safeJson<{
          comment?: FeedbackComment;
          error?: string;
        }>(res);
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not update thread status.");
          return;
        }
        patchLocalComment(body.comment);
        if (statusFilter !== "all" && status !== statusFilter) {
          setActiveId((curr) => (curr === commentId ? null : curr));
        }
      } catch {
        setActionError("Network error while updating thread status.");
      }
    },
    [patchLocalComment, statusFilter],
  );

  const handleDelete = useCallback(
    async (commentId: string) => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: string }>(res);
          setActionError(body?.error ?? "Could not delete thread.");
          return;
        }
        removeLocalComment(commentId);
        setActiveId((curr) => (curr === commentId ? null : curr));
      } catch {
        setActionError("Network error while deleting thread.");
      }
    },
    [removeLocalComment],
  );

  const linkById = useMemo(
    () => new Map(payload.links.map((l) => [l.id, l])),
    [payload.links],
  );

  const filteredComments = useMemo(() => {
    return payload.comments.filter((c) => {
      if (selectedLinkId !== "all" && c.shareLinkId !== selectedLinkId) {
        return false;
      }
      if (selectedAuthorId !== "all" && c.authorId !== selectedAuthorId) {
        return false;
      }
      if (statusFilter !== "all" && c.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [payload.comments, selectedAuthorId, selectedLinkId, statusFilter]);

  const railThreads = useMemo(
    () =>
      filteredComments.map((c) =>
        toOwnerRailThread(c, linkById.get(c.shareLinkId)?.revokedAt !== null),
      ),
    [filteredComments, linkById],
  );

  const totalOpen = useMemo(
    () => payload.comments.filter((c) => c.status === "open").length,
    [payload.comments],
  );
  const totalResolved = useMemo(
    () => payload.comments.filter((c) => c.status === "resolved").length,
    [payload.comments],
  );

  const hasNonDefaultFilters =
    statusFilter !== "open" || selectedAuthorId !== "all";

  const filterSidebar = (
    <aside
      data-testid="feedback-filter-sidebar"
      className="flex h-full flex-col gap-5 overflow-y-auto p-4"
    >
      {/* Status filter */}
      <div>
        <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          Status
        </h3>
        <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted/60 p-1">
          {(
            [
              { id: "open", label: `Open (${totalOpen})` },
              { id: "resolved", label: `Done (${totalResolved})` },
              { id: "all", label: "All" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              aria-pressed={statusFilter === tab.id}
              data-testid={`status-filter-${tab.id}`}
              onClick={() => setStatusFilter(tab.id)}
              className={cn(
                "cursor-pointer rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                statusFilter === tab.id
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Reviewers / Participants */}
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          <Users className="size-3" />
          <span>Reviewers ({payload.participants.length})</span>
        </div>
        <div className="space-y-1">
          <button
            type="button"
            aria-pressed={selectedAuthorId === "all"}
            data-testid="participant-filter-all"
            onClick={() => {
              setSelectedAuthorId("all");
              closeOverlayFilters();
            }}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors",
              selectedAuthorId === "all"
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <span>All reviewers</span>
            <span className="tabular-nums text-[11px]">
              {payload.comments.length}
            </span>
          </button>

          {payload.participants.map((p) => {
            const palette = getReviewerPalette(p.authorId);
            const isSelected = selectedAuthorId === p.authorId;
            return (
              <button
                key={p.authorId}
                type="button"
                aria-pressed={isSelected}
                data-testid={`participant-filter-${p.authorId}`}
                data-participant-name={p.authorName}
                data-author-id={p.authorId}
                onClick={() => {
                  setSelectedAuthorId(p.authorId);
                  closeOverlayFilters();
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition-colors",
                  isSelected
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className={cn("size-2 shrink-0 rounded-full", palette.dot)}
                  />
                  <span className="truncate">{p.authorName}</span>
                </span>
                <span className="shrink-0 tabular-nums text-[11px]">
                  {p.openCount}
                  {p.resolvedCount > 0 ? `/${p.openCount + p.resolvedCount}` : ""}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Snapshots / Share links */}
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          <Lock className="size-3" />
          <span>Snapshots ({payload.links.length})</span>
        </div>
        <div className="space-y-1">
          <button
            type="button"
            aria-pressed={selectedLinkId === "all"}
            data-testid="snapshot-filter-all"
            onClick={() => handleSelectLink("all")}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-xs transition-colors",
              selectedLinkId === "all"
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <span>All snapshots (feed)</span>
            <span className="tabular-nums text-[11px]">
              {payload.comments.length}
            </span>
          </button>

          {payload.links.map((link) => {
            const isSelected = selectedLinkId === link.id;
            const isRevoked = link.revokedAt !== null;
            const isLocked = link.lockedAt !== null;
            return (
              <button
                key={link.id}
                type="button"
                aria-pressed={isSelected}
                data-testid={`snapshot-filter-${link.id}`}
                onClick={() => handleSelectLink(link.id)}
                className={cn(
                  "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 text-left transition-colors",
                  isSelected
                    ? "bg-accent text-foreground"
                    : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    suppressHydrationWarning
                    className="truncate text-xs font-medium"
                  >
                    {link.label || formatDate(link.createdAt)}
                  </span>
                  <span className="shrink-0 tabular-nums text-[11px]">
                    {link.openCount}
                  </span>
                </div>
                <span
                  suppressHydrationWarning
                  className="text-[10px] text-muted-foreground"
                >
                  {isLocked
                    ? `Locked ${formatDate(link.lockedAt!)}${isRevoked ? " · Revoked" : ""}`
                    : isRevoked
                      ? `${formatDate(link.createdAt)} · Revoked`
                      : `${formatDate(link.createdAt)} · Live`}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );

  const selectedLink =
    selectedLinkId !== "all" ? linkById.get(selectedLinkId) ?? null : null;

  const showingSnapshot =
    selectedLinkId !== "all" &&
    payload.selectedSnapshot !== null &&
    payload.selectedSnapshot.id === selectedLinkId;

  const showSaveStatus = showEditorPane || saveStatus !== "saved";

  return (
    <div className="flex h-dvh flex-col bg-background">
      {/* Top bar */}
      <header
        data-testid="feedback-top-bar"
        className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 select-none"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Link
            href={backHref}
            data-testid="feedback-back-to-editor"
            onClick={(e) => void handleBackToEditor(e)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ArrowLeft className="size-3.5" />
            <span className="max-sm:hidden">Editor</span>
          </Link>
          <span className="text-muted-foreground/45">/</span>
          <WaleLogo className="size-4 shrink-0" />
          <span className="truncate font-medium text-foreground">
            {payload.documentTitle}
          </span>
          <span
            className={cn(
              "shrink-0 rounded-full bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-medium text-[#3647A8]",
              isDesktopSplit ? "max-xl:hidden" : "max-md:hidden",
            )}
          >
            {totalOpen} open · {payload.participants.length}{" "}
            {payload.participants.length === 1 ? "reviewer" : "reviewers"}
          </span>

          {showSaveStatus && (
            <SaveStatusIndicator
              saveStatus={saveStatus}
              onRetrySave={handleRetrySave}
              onConflictLoadLatest={() => void loadLatestFromConflict()}
              onConflictKeepMine={() => void keepLocalDraft()}
            />
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Desktop view mode toggle: Reviewer only vs Side by side */}
          {!compact && (
            <div
              role="group"
              aria-label="View mode"
              data-testid="feedback-desktop-view-toggle"
              className="inline-flex items-center gap-0.5 rounded-lg bg-muted/75 p-0.5"
            >
              <button
                type="button"
                aria-pressed={desktopView === "review"}
                data-testid="feedback-view-review"
                onClick={() => handleSelectDesktopView("review")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  desktopView === "review"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <MessageSquareText className="size-3.5" />
                <span>Reviewer</span>
              </button>
              <button
                type="button"
                aria-pressed={desktopView === "split"}
                data-testid="feedback-view-split"
                onClick={() => handleSelectDesktopView("split")}
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                  desktopView === "split"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Columns2 className="size-3.5" />
                <span>Side by side</span>
              </button>
            </div>
          )}

          {/* Desktop side-by-side utilities: scroll sync + overlay filters */}
          {isDesktopSplit && (
            <>
              <button
                type="button"
                aria-pressed={scrollSyncEnabled}
                data-testid="feedback-scroll-sync-toggle"
                onClick={handleToggleScrollSync}
                title={
                  scrollSyncEnabled
                    ? "Synced scrolling is on — click to scroll independently"
                    : "Synced scrolling is off — click to link both panes"
                }
                aria-label={
                  scrollSyncEnabled
                    ? "Disable synced scrolling"
                    : "Enable synced scrolling"
                }
                className={cn(
                  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs font-medium transition-colors",
                  scrollSyncEnabled
                    ? "border-[#129472]/30 bg-[#EAF9F3] text-[#0E7A5E] hover:bg-[#DCF4EA]"
                    : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                <ArrowUpDown className="size-3.5" />
                <span className="max-xl:hidden">Sync scroll</span>
              </button>

              <button
                type="button"
                aria-pressed={splitFiltersOpen}
                data-testid="feedback-filters-toggle"
                onClick={() => setSplitFiltersOpen((v) => !v)}
                aria-label="Toggle filters"
                title="Filter by status, reviewer, or snapshot"
                className={cn(
                  "relative inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors",
                  splitFiltersOpen
                    ? "border-border bg-accent text-foreground"
                    : "border-border bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <Filter className="size-3.5" />
                <span>Filters</span>
                {hasNonDefaultFilters && (
                  <span
                    aria-hidden="true"
                    className="size-1.5 rounded-full bg-[#4F46E5]"
                  />
                )}
              </button>
            </>
          )}

          {/* Mobile review utilities */}
          {compact && showReviewPane && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-label="Toggle filters"
              data-testid="feedback-mobile-filters-toggle"
              className="relative flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Filter className="size-4" />
              {hasNonDefaultFilters && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[#4F46E5]"
                />
              )}
            </button>
          )}
          {compact && showReviewPane && showingSnapshot && (
            <button
              type="button"
              onClick={() => setMobileSheetOpen((v) => !v)}
              aria-label={`Comments (${railThreads.length})`}
              className="relative flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <MessageSquare className="size-4" />
              {railThreads.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-[#4F46E5] px-1 text-[10px] leading-4 text-white">
                  {railThreads.length}
                </span>
              )}
            </button>
          )}

          <FeedbackExportControl
            documentTitle={payload.documentTitle}
            comments={payload.comments}
            links={payload.links}
            selectedLinkId={selectedLinkId}
            selectedAuthorId={selectedAuthorId}
            compact={compact}
            isDesktopSplit={isDesktopSplit}
          />

          <button
            type="button"
            data-testid="feedback-manage-links-button"
            onClick={() => setShareModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
          >
            <Link2 className="size-3.5" />
            <span className="max-sm:hidden">Share links</span>
          </button>
        </div>
      </header>

      {/* Mobile quick flip bar between active draft and reviewer view */}
      {compact && (
        <div
          role="tablist"
          aria-label="Switch between active draft and reviewer feedback"
          data-testid="feedback-mobile-view-toggle"
          className="flex shrink-0 items-center gap-2 border-b border-border bg-background px-3 py-1.5 select-none"
        >
          <div className="grid flex-1 grid-cols-2 gap-1 rounded-lg bg-muted/75 p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "editor"}
              data-testid="feedback-mobile-tab-editor"
              onClick={() => handleSelectMobilePane("editor")}
              className={cn(
                "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                mobilePane === "editor"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <PencilLine className="size-3.5" />
              <span>My draft</span>
              {saveStatus === "saving" && (
                <span
                  aria-label="Saving"
                  className="size-1.5 rounded-full bg-[#129472]"
                />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mobilePane === "review"}
              data-testid="feedback-mobile-tab-review"
              onClick={() => handleSelectMobilePane("review")}
              className={cn(
                "inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                mobilePane === "review"
                  ? "bg-background text-foreground shadow-2xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <MessageSquareText className="size-3.5" />
              <span>Reviewer</span>
              {totalOpen > 0 && (
                <span className="rounded-full bg-[#EEF2FF] px-1.5 py-px text-[10px] font-semibold tabular-nums text-[#3647A8]">
                  {totalOpen}
                </span>
              )}
            </button>
          </div>
        </div>
      )}

      {conflictError && (
        <p
          role="alert"
          className="border-b border-[#F5C6D2] bg-[#FDEBF0] px-4 py-1.5 text-center text-xs text-[#A83353]"
        >
          Couldn’t load the latest version. Your draft is still here. Try again.
        </p>
      )}

      {actionError && (
        <div
          role="alert"
          data-testid="owner-feedback-error"
          className="flex items-center justify-center gap-2 border-b border-[#F5C6D2] bg-[#FDEBF0] px-4 py-1.5 text-xs text-[#A83353]"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="cursor-pointer rounded p-0.5 hover:bg-white/60"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* Body */}
      <div className="relative flex min-h-0 flex-1">
        {/* Overlay backdrop for collapsible filters in split/mobile modes */}
        {filtersAsOverlay && showFilters && (
          <div
            aria-hidden="true"
            onClick={closeOverlayFilters}
            className="absolute inset-0 z-20 bg-black/15"
          />
        )}

        {/* Filter sidebar */}
        {showFilters && (
          <div
            className={cn(
              "w-[250px] shrink-0 border-r border-border bg-sidebar",
              filtersAsOverlay &&
                "absolute inset-y-0 left-0 z-30 flex flex-col shadow-xl",
            )}
          >
            {filtersAsOverlay && (
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <span className="text-xs font-semibold">Filters</span>
                <button
                  type="button"
                  onClick={closeOverlayFilters}
                  aria-label="Close filters"
                  className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            )}
            <div className="min-h-0 flex-1">{filterSidebar}</div>
          </div>
        )}

        {/* Left pane: Active live document editor (reuses shared WaleDocumentPaper) */}
        <div
          ref={editorCanvasRef}
          data-testid="feedback-editor-canvas"
          onMouseDown={(e) => deselectEditorOnCanvasMouseDown(e, editor)}
          className={cn(
            "wale-canvas relative min-w-0 overflow-y-auto",
            !showEditorPane && "hidden",
            isDesktopSplit
              ? cn(
                  "border-r border-border/80 px-4 py-6 xl:px-6 xl:py-8",
                  showingSnapshot ? "basis-[44%] grow-[44]" : "basis-1/2 grow",
                )
              : "flex-1 px-6 py-8 max-lg:p-0",
          )}
        >
          <div
            className={cn(
              "mx-auto w-full max-w-[720px]",
              !isDesktopSplit && "max-lg:max-w-none",
            )}
          >
            {isDesktopSplit && (
              <div className="mb-4 flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <PencilLine className="size-3.5 text-[#129472]" />
                  <span className="font-medium text-foreground">
                    Active document
                  </span>
                </div>
                <span>Live draft</span>
              </div>
            )}

            <WaleDocumentPaper
              editor={editor}
              readOnly={Boolean(conflict)}
              onChange={handleEditorChange}
              onSelectionChange={handleSelectionChange}
              testId="feedback-active-editor-paper"
              paperClassName={isDesktopSplit ? "paper-split" : undefined}
              uploadSessionKey={payload.documentId}
            />
          </div>
        </div>

        {/* Right (or full) pane: Reviewer feedback snapshot & comments */}
        <div
          ref={reviewCanvasRef}
          data-testid="feedback-main-canvas"
          className={cn(
            "wale-canvas relative min-w-0 overflow-y-auto",
            !showReviewPane && "hidden",
            isDesktopSplit
              ? cn(
                  "px-4 py-6 xl:px-6 xl:py-8",
                  showingSnapshot ? "basis-[56%] grow-[56]" : "basis-1/2 grow",
                )
              : "flex-1 px-6 py-8 max-lg:p-4",
          )}
          onClick={() => setActiveId(null)}
        >
          {payload.links.length === 0 ? (
            <div className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center">
              <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-[#EEF2FF] text-[#4F46E5]">
                <Users className="size-5" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                No review links yet
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                Share a read-only link for this article with reviewers. It stays
                live until the first comment locks it in place, and all
                reviewers&rsquo; notes appear here for you to review.
              </p>
              <button
                type="button"
                onClick={() => setShareModalOpen(true)}
                className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3.5 py-2 text-xs font-medium text-white hover:opacity-90"
              >
                <Link2 className="size-3.5" />
                Create review link
              </button>
            </div>
          ) : loadingSnapshot ? (
            <div className="py-16 text-center text-xs text-muted-foreground">
              Loading snapshot…
            </div>
          ) : showingSnapshot && payload.selectedSnapshot ? (
            <div>
              <div
                className={cn(
                  "mx-auto mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground",
                  isDesktopSplit ? "max-w-[980px]" : "max-w-[1040px]",
                )}
              >
                <div className="flex items-center gap-2">
                  <Lock className="size-3.5" />
                  <span>
                    Snapshot:{" "}
                    <strong
                      suppressHydrationWarning
                      className="font-medium text-foreground"
                    >
                      {payload.selectedSnapshot.label ||
                        formatDate(payload.selectedSnapshot.lockedAt)}
                    </strong>
                    {payload.selectedSnapshot.revokedAt ? " (Revoked)" : ""}
                  </span>
                </div>
                <span>
                  Showing {railThreads.length}{" "}
                  {railThreads.length === 1 ? "comment" : "comments"}
                  {selectedAuthorId !== "all"
                    ? ` from ${
                        payload.participants.find(
                          (p) => p.authorId === selectedAuthorId,
                        )?.authorName ?? "reviewer"
                      }`
                    : ""}
                </span>
              </div>

              <ReadOnlyFeedbackPaper
                snapshotKey={`${payload.selectedSnapshot.id}:${payload.selectedSnapshot.sourceRev}`}
                doc={payload.selectedSnapshot.snapshotDoc}
                mode="owner"
                compact={compact}
                splitLayout={isDesktopSplit}
                sheetOpen={mobileSheetOpen}
                onCloseSheet={() => setMobileSheetOpen(false)}
                threads={railThreads}
                activeId={activeId}
                hoveredId={hoveredId}
                onSelect={(id) => {
                  setActiveId(id);
                  if (compact && id) setMobileSheetOpen(true);
                }}
                onHover={setHoveredId}
                onReply={handleReply}
                onEditMessage={handleEditMessage}
                onResolve={(id) => handleUpdateStatus(id, "resolved")}
                onReopen={(id) => handleUpdateStatus(id, "open")}
                onDelete={handleDelete}
                canvasRef={reviewCanvasRef}
              />
            </div>
          ) : selectedLink && selectedLink.lockedAt === null ? (
            <div
              data-testid={
                selectedLink.revokedAt
                  ? "feedback-revoked-unlocked-state"
                  : "feedback-live-unlocked-state"
              }
              className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center"
            >
              <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
                <Link2 className="size-5" />
              </div>
              <h2 className="text-base font-semibold text-foreground">
                {selectedLink.revokedAt
                  ? "Revoked before feedback"
                  : "Live review link — waiting for feedback"}
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                {selectedLink.revokedAt
                  ? "This link was revoked before any reviewer commented, so no snapshot was locked."
                  : "Reviewers see your latest saved draft whenever they open this link. The snapshot locks automatically once someone posts the first comment."}
              </p>
            </div>
          ) : (
            /* All snapshots cross-link inbox feed */
            <div className="mx-auto max-w-2xl space-y-3">
              <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  All snapshots · {filteredComments.length}{" "}
                  {filteredComments.length === 1 ? "comment" : "comments"}
                </span>
              </div>

              {filteredComments.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border py-12 text-center text-xs text-muted-foreground">
                  No comments match the current filter.
                </p>
              ) : (
                filteredComments.map((comment) => {
                  const link = linkById.get(comment.shareLinkId);
                  const thread = toOwnerRailThread(
                    comment,
                    link?.revokedAt !== null,
                  );
                  return (
                    <div key={comment.id} className="space-y-1.5">
                      <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                        <span suppressHydrationWarning>
                          {link?.label ||
                            (link
                              ? `Snapshot · ${formatDate(link.createdAt)}`
                              : "Snapshot")}
                          {link?.revokedAt ? " (Revoked)" : ""}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            handleSelectLink(comment.shareLinkId, comment.id)
                          }
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-[#4F46E5] hover:underline"
                        >
                          <Eye className="size-3" />
                          View in snapshot
                        </button>
                      </div>
                      <FeedbackThreadCard
                        thread={thread}
                        mode="owner"
                        isActive={activeId === comment.id}
                        isHovered={hoveredId === comment.id}
                        showQuote
                        onSelect={() => setActiveId(comment.id)}
                        onHover={(h) => setHoveredId(h ? comment.id : null)}
                        onReply={(text) => handleReply(comment.id, text)}
                        onEditMessage={(msgId, content) =>
                          handleEditMessage(comment.id, msgId, content)
                        }
                        onResolve={() =>
                          handleUpdateStatus(comment.id, "resolved")
                        }
                        onReopen={() => handleUpdateStatus(comment.id, "open")}
                        onDelete={() => handleDelete(comment.id)}
                      />
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {shareModalOpen && (
        <ShareLinksModal
          docId={payload.documentId}
          docTitle={payload.documentTitle}
          disabledReason={
            conflict
              ? "Resolve the save conflict before creating a review link."
              : null
          }
          onBeforeCreate={handleBeforeCreateShareLink}
          onClose={() => {
            setShareModalOpen(false);
            void fetchPayload(selectedLinkId, false);
          }}
        />
      )}
    </div>
  );
}

/** Recomputes link & participant counts locally after an owner status/delete mutation. */
function rebuildCounts(
  prev: DocumentFeedbackPayload,
  nextComments: FeedbackComment[],
): DocumentFeedbackPayload {
  const openByLink = new Map<string, number>();
  const resolvedByLink = new Map<string, number>();
  const authorsByLink = new Map<string, Set<string>>();
  const participantMap = new Map<
    string,
    {
      authorId: string;
      authorName: string;
      openCount: number;
      resolvedCount: number;
      latestAt: string;
    }
  >();

  for (const c of nextComments) {
    const isOpen = c.status === "open";
    if (isOpen) {
      openByLink.set(c.shareLinkId, (openByLink.get(c.shareLinkId) ?? 0) + 1);
    } else {
      resolvedByLink.set(
        c.shareLinkId,
        (resolvedByLink.get(c.shareLinkId) ?? 0) + 1,
      );
    }
    let set = authorsByLink.get(c.shareLinkId);
    if (!set) {
      set = new Set();
      authorsByLink.set(c.shareLinkId, set);
    }
    set.add(c.authorId);

    const existing = participantMap.get(c.authorId);
    if (!existing) {
      participantMap.set(c.authorId, {
        authorId: c.authorId,
        authorName: c.authorName,
        openCount: isOpen ? 1 : 0,
        resolvedCount: isOpen ? 0 : 1,
        latestAt: c.updatedAt,
      });
    } else {
      if (isOpen) existing.openCount += 1;
      else existing.resolvedCount += 1;
      if (c.updatedAt >= existing.latestAt) {
        existing.latestAt = c.updatedAt;
        existing.authorName = c.authorName;
      }
    }
  }

  return {
    ...prev,
    comments: nextComments,
    links: prev.links.map((l) => ({
      ...l,
      openCount: openByLink.get(l.id) ?? 0,
      resolvedCount: resolvedByLink.get(l.id) ?? 0,
      participantCount: authorsByLink.get(l.id)?.size ?? 0,
    })),
    participants: Array.from(participantMap.values()).sort((a, b) =>
      b.latestAt.localeCompare(a.latestAt),
    ),
  };
}
