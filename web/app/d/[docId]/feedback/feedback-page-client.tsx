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
  Link2,
  Lock,
  MessageSquare,
  MessageSquareText,
  PencilLine,
  Trash2,
  Users,
  X,
} from "lucide-react";
import type { Value } from "platejs";
import { SidebarPaneIcon } from "@/components/app-top-bar";
import {
  FeedbackThreadCard,
  type FeedbackRailThread,
} from "@/components/editor/feedback-rail";
import {
  getNextPageWidth,
  isPageWidthMode,
  PAGE_WIDTH_CONFIG,
  PageWidthToggle,
  type PageWidthMode,
} from "@/components/editor/page-width";
import { ReadOnlyFeedbackPaper } from "@/components/editor/readonly-feedback-paper";
import {
  deselectEditorOnCanvasMouseDown,
  useWaleEditor,
  WaleDocumentPaper,
} from "@/components/editor/wale-editor";
import { FeedbackExportControl } from "@/components/feedback-export-control";
import { DeleteReviewerDialog } from "@/components/delete-reviewer-dialog";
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
  ReviewerCopySummary,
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
    palette: getReviewerPalette(comment.reviewerCopyId),
  };
}

function getDefaultSelectedReviewerId(
  payload: DocumentFeedbackPayload,
): string | "all" {
  if (payload.reviewers.length === 0) return "all";
  if (payload.sharedRevision) return "all";
  return payload.selectedSnapshot?.id ?? payload.reviewers[0]?.id ?? "all";
}

export function FeedbackPageClient({
  initialPayload,
  initialSelectedReviewerId,
  initialDoc,
  initialRevision,
  backHref,
}: {
  initialPayload: DocumentFeedbackPayload;
  initialSelectedReviewerId: string | "all";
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

  // Prevents out-of-order responses when rapidly switching reviewers or on focus refresh.
  const fetchSeqRef = useRef(0);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const [payload, setPayload] =
    useState<DocumentFeedbackPayload>(initialPayload);
  const [selectedReviewerId, setSelectedReviewerId] = useState<string | "all">(
    initialSelectedReviewerId,
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [desktopView, setDesktopView] = useState<DesktopViewMode>("review");
  const [mobilePane, setMobilePane] = useState<MobilePane>("review");
  const [scrollSyncEnabled, setScrollSyncEnabled] = useState(true);
  const [pageWidth, setPageWidth] = useState<PageWidthMode>("medium");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [confirmDeleteCopyId, setConfirmDeleteCopyId] = useState<string | null>(
    null,
  );
  const [deletingCopyId, setDeletingCopyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const persistFeedbackLayout = useCallback(
    (next: {
      desktopView: DesktopViewMode;
      scrollSyncEnabled: boolean;
      pageWidth: PageWidthMode;
      sidebarOpen: boolean;
    }) => {
      try {
        localStorage.setItem(FEEDBACK_LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors
      }
    },
    [],
  );

  useIsomorphicLayoutEffect(() => {
    try {
      const raw = localStorage.getItem(FEEDBACK_LAYOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        desktopView?: unknown;
        scrollSyncEnabled?: unknown;
        pageWidth?: unknown;
        sidebarOpen?: unknown;
      };
      if (parsed.desktopView === "review" || parsed.desktopView === "split") {
        setDesktopView(parsed.desktopView);
      }
      if (typeof parsed.scrollSyncEnabled === "boolean") {
        setScrollSyncEnabled(parsed.scrollSyncEnabled);
      }
      if (isPageWidthMode(parsed.pageWidth)) {
        setPageWidth(parsed.pageWidth);
      }
      if (typeof parsed.sidebarOpen === "boolean") {
        setSidebarOpen(parsed.sidebarOpen);
      }
    } catch {
      // Ignore malformed stored layout
    }
  }, []);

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
  const filtersAsOverlay = compact;
  const showFilters = compact ? mobileFiltersOpen : sidebarOpen;

  const toggleSidebar = useCallback(() => {
    if (compact) {
      setMobileFiltersOpen((v) => !v);
      return;
    }
    setSidebarOpen((prev) => {
      const next = !prev;
      persistFeedbackLayout({
        desktopView,
        scrollSyncEnabled,
        pageWidth,
        sidebarOpen: next,
      });
      return next;
    });
  }, [compact, desktopView, pageWidth, persistFeedbackLayout, scrollSyncEnabled]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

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
      setDesktopView(next);
      persistFeedbackLayout({
        desktopView: next,
        scrollSyncEnabled,
        pageWidth,
        sidebarOpen,
      });
    },
    [
      desktopView,
      pageWidth,
      persistFeedbackLayout,
      scrollSyncEnabled,
      sidebarOpen,
    ],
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
      persistFeedbackLayout({
        desktopView,
        scrollSyncEnabled: next,
        pageWidth,
        sidebarOpen,
      });
      return next;
    });
  }, [desktopView, pageWidth, persistFeedbackLayout, sidebarOpen]);

  const cyclePageWidth = useCallback(() => {
    setPageWidth((prev) => {
      const next = getNextPageWidth(prev);
      persistFeedbackLayout({
        desktopView,
        scrollSyncEnabled,
        pageWidth: next,
        sidebarOpen,
      });
      return next;
    });
  }, [desktopView, persistFeedbackLayout, scrollSyncEnabled, sidebarOpen]);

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
    async (
      reviewerTarget: string | "all" | undefined,
      showSpinner = false,
      options: { syncDefaultSelection?: boolean } = {},
    ) => {
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;
      const seq = ++fetchSeqRef.current;

      if (showSpinner) setLoadingSnapshot(true);
      try {
        const params = new URLSearchParams({
          docId: payload.documentId,
        });
        if (reviewerTarget !== undefined) {
          params.set("reviewer", reviewerTarget);
        }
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
          options.syncDefaultSelection ||
          (reviewerTarget !== undefined &&
            reviewerTarget !== "all" &&
            !next.reviewers.some((r) => r.id === reviewerTarget))
        ) {
          setSelectedReviewerId(getDefaultSelectedReviewerId(next));
        }
      } catch {
        // Ignore aborted or transient refresh failures
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoadingSnapshot(false);
        }
      }
    },
    [payload.documentId],
  );

  // Abort any in-flight feedback fetch only on unmount (not when switching reviewers).
  useEffect(() => {
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, []);

  // Refresh on tab focus / visibility return so new reviewer comments appear.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void fetchPayload(selectedReviewerId, false);
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [fetchPayload, selectedReviewerId]);

  const closeOverlayFilters = useCallback(() => {
    setMobileFiltersOpen(false);
  }, []);

  const handleSelectReviewer = useCallback(
    (copyId: string | "all", focusCommentId?: string) => {
      setSelectedReviewerId(copyId);
      setActiveId(focusCommentId ?? null);
      setConfirmDeleteCopyId(null);
      closeOverlayFilters();
      setActionError(null);
      void fetchPayload(copyId, true);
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

  const handleDeleteComment = useCallback(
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
        const remainingComments = payload.comments.filter(
          (c) => c.id !== commentId,
        );
        const nextPayload = rebuildCounts(payload, remainingComments);
        removeLocalComment(commentId);
        setActiveId((curr) => (curr === commentId ? null : curr));
        if (
          selectedReviewerId !== "all" &&
          !nextPayload.reviewers.some((r) => r.id === selectedReviewerId)
        ) {
          setConfirmDeleteCopyId(null);
          void fetchPayload(undefined, true, { syncDefaultSelection: true });
        }
      } catch {
        setActionError("Network error while deleting thread.");
      }
    },
    [fetchPayload, payload, removeLocalComment, selectedReviewerId],
  );

  const handleDeleteReviewerCopy = useCallback(
    async (copyId: string) => {
      if (deletingCopyId) return;
      setDeletingCopyId(copyId);
      setActionError(null);
      try {
        const res = await fetch(`/api/reviewer-copies/${copyId}`, {
          method: "DELETE",
        });
        if (!res.ok) {
          const body = await safeJson<{ error?: string }>(res);
          setActionError(body?.error ?? "Could not delete reviewer copy.");
          return;
        }
        setConfirmDeleteCopyId(null);
        // Deleting the reviewer being viewed falls back to the default
        // selection; deleting another one (e.g. from the sidebar) keeps the
        // current view and just refreshes counts and the reviewer list.
        if (copyId === selectedReviewerId) {
          setActiveId(null);
          await fetchPayload(undefined, true, { syncDefaultSelection: true });
        } else {
          await fetchPayload(selectedReviewerId, false);
        }
      } catch {
        setActionError("Network error while deleting reviewer copy.");
      } finally {
        setDeletingCopyId(null);
      }
    },
    [deletingCopyId, fetchPayload, selectedReviewerId],
  );

  const closeDeleteReviewerDialog = useCallback(() => {
    setConfirmDeleteCopyId(null);
    setActionError(null);
  }, []);

  const reviewerById = useMemo(
    () => new Map(payload.reviewers.map((r) => [r.id, r])),
    [payload.reviewers],
  );

  const filteredComments = useMemo(() => {
    return payload.comments.filter((c) => {
      if (
        selectedReviewerId !== "all" &&
        c.reviewerCopyId !== selectedReviewerId
      ) {
        return false;
      }
      if (statusFilter !== "all" && c.status !== statusFilter) {
        return false;
      }
      return true;
    });
  }, [payload.comments, selectedReviewerId, statusFilter]);

  const railThreads = useMemo(
    () =>
      filteredComments.map((c) =>
        toOwnerRailThread(
          c,
          reviewerById.get(c.reviewerCopyId)?.linkRevokedAt !== null,
        ),
      ),
    [filteredComments, reviewerById],
  );

  const totalOpen = useMemo(
    () => payload.comments.filter((c) => c.status === "open").length,
    [payload.comments],
  );
  const totalResolved = useMemo(
    () => payload.comments.filter((c) => c.status === "resolved").length,
    [payload.comments],
  );

  const confirmDeleteReviewer = confirmDeleteCopyId
    ? reviewerById.get(confirmDeleteCopyId) ?? null
    : null;

  const selectedReviewer =
    selectedReviewerId !== "all"
      ? reviewerById.get(selectedReviewerId) ?? null
      : null;

  const showingSnapshot =
    payload.selectedSnapshot !== null &&
    (selectedReviewerId === "all"
      ? payload.sharedRevision
      : payload.selectedSnapshot.id === selectedReviewerId);

  const hasNonDefaultFilters =
    statusFilter !== "open" || selectedReviewerId !== "all";

  const filterSidebar = (
    <aside
      data-testid="feedback-filter-sidebar"
      className={cn(
        "flex h-full flex-col gap-5 overflow-y-auto",
        isDesktopSplit ? "p-3 2xl:p-4" : "p-4",
      )}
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
                "cursor-pointer whitespace-nowrap rounded-md px-1.5 py-1 text-[11px] font-medium transition-colors",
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

      {/* Reviewers (each backed by their own isolated copy/snapshot) */}
      <div>
        <div className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">
          <Users className="size-3" />
          <span>Reviewers ({payload.reviewers.length})</span>
        </div>
        <div className="space-y-1">
          <button
            type="button"
            aria-pressed={selectedReviewerId === "all"}
            data-testid="participant-filter-all"
            onClick={() => handleSelectReviewer("all")}
            className={cn(
              "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors",
              selectedReviewerId === "all"
                ? "bg-accent font-medium text-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <div className="flex items-center justify-between gap-2">
              <span>All reviewers</span>
              <span className="tabular-nums text-[11px]">
                {payload.comments.length}
              </span>
            </div>
            {payload.reviewers.length > 1 && !payload.sharedRevision && (
              <span className="text-[10px] font-normal text-muted-foreground">
                Combined feed across copies
              </span>
            )}
          </button>

          {payload.reviewers.map((r) => {
            const palette = getReviewerPalette(r.id);
            const isSelected = selectedReviewerId === r.id;
            // Row = select button + a sibling delete button pinned to the
            // bottom-right (buttons can't nest). The trash icon appears on
            // hover/focus, stays visible on the selected row and on touch
            // devices, and opens a confirmation dialog rather than deleting.
            return (
              <div key={r.id} className="group relative">
                <button
                  type="button"
                  aria-pressed={isSelected}
                  data-testid={`participant-filter-${r.id}`}
                  data-participant-name={r.reviewerName}
                  data-copy-id={r.id}
                  onClick={() => handleSelectReviewer(r.id)}
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-2 text-left text-xs transition-colors",
                    isSelected
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn(
                          "size-2 shrink-0 rounded-full",
                          palette.dot,
                        )}
                      />
                      <span className="truncate">{r.reviewerName}</span>
                    </span>
                    <span className="shrink-0 tabular-nums text-[11px]">
                      {r.openCount}
                      {r.resolvedCount > 0
                        ? `/${r.openCount + r.resolvedCount}`
                        : ""}
                    </span>
                  </div>
                  <span
                    suppressHydrationWarning
                    className="min-h-4 truncate pl-4 pr-6 text-[10px] font-normal text-muted-foreground"
                  >
                    {r.lockedAt && (
                      <>
                        Locked {formatDate(r.lockedAt)}
                        {r.linkRevokedAt ? " · Revoked" : ""}
                      </>
                    )}
                  </span>
                </button>
                <button
                  type="button"
                  data-testid={`delete-reviewer-${r.id}`}
                  onClick={() => setConfirmDeleteCopyId(r.id)}
                  aria-label={`Delete ${r.reviewerName}’s review`}
                  title={`Delete ${r.reviewerName}’s review copy and comments`}
                  className={cn(
                    "absolute right-1.5 bottom-1.5 flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-opacity hover:bg-[#FDEBF0] hover:text-[#D44466] focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                    isSelected
                      ? "opacity-100"
                      : "opacity-0 group-hover:opacity-100",
                  )}
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </aside>
  );

  const showSaveStatus = showEditorPane || saveStatus !== "saved";
  const widthConfig = PAGE_WIDTH_CONFIG[pageWidth];

  return (
    <div className="flex h-dvh flex-col bg-background">
      {/* Top bar */}
      <header
        data-testid="feedback-top-bar"
        className="flex h-11 max-lg:h-12 max-lg:px-2 shrink-0 items-center justify-between gap-2 border-b border-border bg-background px-3 select-none"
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
            {totalOpen} open · {payload.reviewers.length}{" "}
            {payload.reviewers.length === 1 ? "reviewer" : "reviewers"}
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
          {isDesktopSplit && (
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
          )}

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

          {!compact && (
            <button
              type="button"
              aria-pressed={sidebarOpen}
              data-testid="feedback-filters-toggle"
              onClick={toggleSidebar}
              aria-label="Toggle reviewers panel"
              title={`${sidebarOpen ? "Hide" : "Show"} reviewers panel (⌘⇧B)`}
              className={cn(
                "relative flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
                sidebarOpen ? "text-foreground" : "text-muted-foreground",
              )}
            >
              <SidebarPaneIcon side="left" active={sidebarOpen} />
              {!sidebarOpen && hasNonDefaultFilters && (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-[#4F46E5]"
                />
              )}
            </button>
          )}

          {compact && showReviewPane && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-label="Toggle reviewers panel"
              aria-pressed={mobileFiltersOpen}
              data-testid="feedback-mobile-filters-toggle"
              className={cn(
                "relative flex size-10 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
                mobileFiltersOpen && "bg-accent text-foreground",
              )}
            >
              <SidebarPaneIcon side="left" active={mobileFiltersOpen} />
              {!mobileFiltersOpen && hasNonDefaultFilters && (
                <span
                  aria-hidden="true"
                  className="absolute top-2 right-2 size-1.5 rounded-full bg-[#4F46E5]"
                />
              )}
            </button>
          )}
          {compact && showReviewPane && showingSnapshot && (
            <button
              type="button"
              onClick={() => setMobileSheetOpen((v) => !v)}
              aria-label={`Comments (${railThreads.length})`}
              aria-pressed={mobileSheetOpen}
              className={cn(
                "relative flex size-10 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
                mobileSheetOpen && "bg-accent text-foreground",
              )}
            >
              <MessageSquare className="size-[18px]" />
              {railThreads.length > 0 && (
                <span className="absolute top-1 right-1 min-w-4 rounded-full bg-[#4F46E5] px-1 text-[10px] leading-4 text-white">
                  {railThreads.length}
                </span>
              )}
            </button>
          )}

          <FeedbackExportControl
            documentTitle={payload.documentTitle}
            comments={payload.comments}
            selectedCopyId={selectedReviewerId}
            compact={compact}
          />

          <button
            type="button"
            data-testid="feedback-manage-links-button"
            onClick={() => setShareModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
          >
            <Link2 className="size-3.5" />
            <span className="max-sm:hidden">Share link</span>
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
        {filtersAsOverlay && showFilters && (
          <div
            aria-hidden="true"
            onClick={closeOverlayFilters}
            className="absolute inset-0 z-20 bg-black/15"
          />
        )}

        {showFilters && (
          <div
            className={cn(
              "shrink-0 border-r border-border bg-sidebar",
              filtersAsOverlay
                ? "absolute inset-y-0 left-0 z-30 flex w-[250px] flex-col shadow-xl"
                : cn(
                    "max-lg:hidden",
                    isDesktopSplit ? "w-[232px] 2xl:w-[250px]" : "w-[250px]",
                  ),
            )}
          >
            {filtersAsOverlay && (
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <span className="text-xs font-semibold">Reviewers</span>
                <button
                  type="button"
                  onClick={closeOverlayFilters}
                  aria-label="Close reviewers panel"
                  className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            )}
            <div className="min-h-0 flex-1">{filterSidebar}</div>
          </div>
        )}

        {/* Left pane: Active live document editor */}
        <div
          ref={editorCanvasRef}
          data-testid="feedback-editor-canvas"
          onMouseDown={(e) => deselectEditorOnCanvasMouseDown(e, editor)}
          className={cn(
            "wale-canvas relative min-w-0 overflow-y-auto",
            !showEditorPane && "hidden",
            isDesktopSplit
              ? cn(
                  "border-r border-border/80 px-4 py-6",
                  showFilters ? "2xl:px-6 2xl:py-8" : "xl:px-6 xl:py-8",
                  showingSnapshot
                    ? showFilters
                      ? "basis-[42%] grow-[42]"
                      : "basis-[44%] grow-[44]"
                    : "basis-1/2 grow",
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

        {/* Right (or full) pane: Reviewer feedback copy & comments */}
        <div
          ref={reviewCanvasRef}
          data-testid="feedback-main-canvas"
          className={cn(
            "wale-canvas relative min-w-0 overflow-y-auto",
            !showReviewPane && "hidden",
            isDesktopSplit
              ? cn(
                  "px-4 py-6",
                  showFilters ? "2xl:px-6 2xl:py-8" : "xl:px-6 xl:py-8",
                  showingSnapshot
                    ? showFilters
                      ? "basis-[58%] grow-[58]"
                      : "basis-[56%] grow-[56]"
                    : "basis-1/2 grow",
                )
              : showingSnapshot
                ? "flex-1 px-6 py-8 max-lg:p-0"
                : "flex-1 px-6 py-8 max-lg:p-4",
          )}
          onClick={() => setActiveId(null)}
        >
          {payload.reviewers.length === 0 ? (
            payload.activeLink ? (
              <div
                data-testid="feedback-live-unlocked-state"
                className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center"
              >
                <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Link2 className="size-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  Live review link — waiting for feedback
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Each reviewer who opens your link sees the latest saved draft
                  and gets their own private copy locked on their first comment.
                </p>
                <button
                  type="button"
                  onClick={() => setShareModalOpen(true)}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3.5 py-2 text-xs font-medium text-foreground hover:bg-accent"
                >
                  <Link2 className="size-3.5" />
                  Copy review link
                </button>
              </div>
            ) : payload.hasRevokedLink ? (
              <div
                data-testid="feedback-revoked-unlocked-state"
                className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center"
              >
                <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Link2 className="size-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  Revoked before feedback
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Your review link was revoked before any reviewer commented, so
                  no copies were locked.
                </p>
                <button
                  type="button"
                  onClick={() => setShareModalOpen(true)}
                  className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3.5 py-2 text-xs font-medium text-white hover:opacity-90"
                >
                  <Link2 className="size-3.5" />
                  Create new review link
                </button>
              </div>
            ) : (
              <div className="mx-auto flex max-w-md flex-col items-center justify-center py-20 text-center">
                <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-[#EEF2FF] text-[#4F46E5]">
                  <Users className="size-5" />
                </div>
                <h2 className="text-base font-semibold text-foreground">
                  No review link yet
                </h2>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  Create one review link to share with a person or a group. Each
                  reviewer gets their own isolated copy that locks on their
                  first comment, and all feedback appears here.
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
            )
          ) : loadingSnapshot ||
            (selectedReviewerId !== "all" && !showingSnapshot) ? (
            <div className="py-16 text-center text-xs text-muted-foreground">
              Loading snapshot…
            </div>
          ) : showingSnapshot && payload.selectedSnapshot ? (
            <div>
              <div
                className={cn(
                  "mx-auto mb-4 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground max-lg:mb-0 max-lg:border-b max-lg:border-border/70 max-lg:bg-muted/40 max-lg:px-4 max-lg:py-2.5",
                  isDesktopSplit
                    ? "max-w-[980px]"
                    : widthConfig.containerWithRailMaxClass,
                )}
              >
                <div className="flex items-center gap-2">
                  <Lock className="size-3.5" />
                  {selectedReviewer ? (
                    <span>
                      Copy for{" "}
                      <strong className="font-medium text-foreground">
                        {selectedReviewer.reviewerName}
                      </strong>
                      {selectedReviewer.lockedAt && (
                        <span suppressHydrationWarning>
                          {" "}
                          · Locked {formatDate(selectedReviewer.lockedAt)}
                        </span>
                      )}
                      {selectedReviewer.linkRevokedAt ? " (Revoked)" : ""}
                    </span>
                  ) : (
                    <span>
                      Shared draft revision ·{" "}
                      <strong className="font-medium text-foreground">
                        {payload.reviewers.length}{" "}
                        {payload.reviewers.length === 1
                          ? "reviewer"
                          : "reviewers"}
                      </strong>
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-3">
                  <span>
                    Showing {railThreads.length}{" "}
                    {railThreads.length === 1 ? "comment" : "comments"}
                  </span>

                  {selectedReviewer && (
                    <button
                      type="button"
                      data-testid="delete-reviewer-copy-button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setConfirmDeleteCopyId(selectedReviewer.id);
                      }}
                      title={`Delete ${selectedReviewer.reviewerName}’s review copy and comments`}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#F5C6D2] hover:bg-[#FDEBF0] hover:text-[#D44466]"
                    >
                      <Trash2 className="size-3" />
                      <span>Delete review</span>
                    </button>
                  )}
                </div>
              </div>

              <ReadOnlyFeedbackPaper
                snapshotKey={
                  selectedReviewerId === "all" && payload.sharedRevision
                    ? `shared:${payload.selectedSnapshot.sourceRev}`
                    : `${payload.selectedSnapshot.id}:${payload.selectedSnapshot.sourceRev}`
                }
                doc={payload.selectedSnapshot.snapshotDoc}
                mode="owner"
                compact={compact}
                splitLayout={isDesktopSplit}
                compactRail={isDesktopSplit && showFilters}
                pageWidth={pageWidth}
                topRightControl={
                  <PageWidthToggle mode={pageWidth} onCycle={cyclePageWidth} />
                }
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
                onDelete={handleDeleteComment}
                canvasRef={reviewCanvasRef}
              />
            </div>
          ) : (
            /* Cross-copy inbox feed when reviewers commented on different draft revisions */
            <div
              data-testid="feedback-cross-copy-feed"
              className="mx-auto max-w-2xl space-y-3"
            >
              <div className="mb-3 flex items-center justify-between text-xs text-muted-foreground">
                <span>
                  All reviewers · {filteredComments.length}{" "}
                  {filteredComments.length === 1 ? "comment" : "comments"}
                </span>
                <span>Reviewers commented on different draft revisions</span>
              </div>

              {filteredComments.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border py-12 text-center text-xs text-muted-foreground">
                  No comments match the current filter.
                </p>
              ) : (
                filteredComments.map((comment) => {
                  const reviewer = reviewerById.get(comment.reviewerCopyId);
                  const thread = toOwnerRailThread(
                    comment,
                    reviewer?.linkRevokedAt !== null,
                  );
                  return (
                    <div key={comment.id} className="space-y-1.5">
                      <div className="flex items-center justify-between px-1 text-[11px] text-muted-foreground">
                        <span suppressHydrationWarning>
                          {reviewer?.lockedAt
                            ? `Locked ${formatDate(reviewer.lockedAt)}`
                            : ""}
                          {reviewer?.linkRevokedAt
                            ? reviewer?.lockedAt
                              ? " · Revoked"
                              : "Revoked"
                            : ""}
                        </span>
                        <button
                          type="button"
                          data-testid={`view-in-copy-${comment.id}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectReviewer(
                              comment.reviewerCopyId,
                              comment.id,
                            );
                          }}
                          className="inline-flex cursor-pointer items-center gap-1 font-medium text-[#4F46E5] hover:underline"
                        >
                          <Eye className="size-3" />
                          View in copy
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
                        onDelete={() => handleDeleteComment(comment.id)}
                      />
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>

      {confirmDeleteReviewer && (
        <DeleteReviewerDialog
          reviewerName={confirmDeleteReviewer.reviewerName}
          openCount={confirmDeleteReviewer.openCount}
          resolvedCount={confirmDeleteReviewer.resolvedCount}
          deleting={deletingCopyId === confirmDeleteReviewer.id}
          error={actionError}
          onConfirm={() =>
            void handleDeleteReviewerCopy(confirmDeleteReviewer.id)
          }
          onCancel={closeDeleteReviewerDialog}
        />
      )}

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
            void fetchPayload(selectedReviewerId, false);
          }}
        />
      )}
    </div>
  );
}

/** Recomputes reviewer counts & sharedRevision locally after an owner mutation. */
function rebuildCounts(
  prev: DocumentFeedbackPayload,
  nextComments: FeedbackComment[],
): DocumentFeedbackPayload {
  const openByCopy = new Map<string, number>();
  const resolvedByCopy = new Map<string, number>();
  const latestByCopy = new Map<string, string>();

  for (const c of nextComments) {
    if (c.status === "open") {
      openByCopy.set(
        c.reviewerCopyId,
        (openByCopy.get(c.reviewerCopyId) ?? 0) + 1,
      );
    } else if (c.status === "resolved") {
      resolvedByCopy.set(
        c.reviewerCopyId,
        (resolvedByCopy.get(c.reviewerCopyId) ?? 0) + 1,
      );
    }
    const existingLatest = latestByCopy.get(c.reviewerCopyId);
    if (!existingLatest || c.updatedAt > existingLatest) {
      latestByCopy.set(c.reviewerCopyId, c.updatedAt);
    }
  }

  const nextReviewers: ReviewerCopySummary[] = prev.reviewers
    .map((r) => ({
      ...r,
      openCount: openByCopy.get(r.id) ?? 0,
      resolvedCount: resolvedByCopy.get(r.id) ?? 0,
      latestAt: latestByCopy.get(r.id) ?? r.latestAt,
    }))
    .filter((r) => r.openCount + r.resolvedCount > 0)
    .sort((a, b) => b.latestAt.localeCompare(a.latestAt));

  const distinctRevs = new Set(
    nextReviewers
      .map((r) => r.sourceRev)
      .filter((rev): rev is string => typeof rev === "string" && rev.length > 0),
  );
  const sharedRevision = nextReviewers.length > 0 && distinctRevs.size === 1;

  return {
    ...prev,
    comments: nextComments,
    reviewers: nextReviewers,
    sharedRevision,
  };
}
