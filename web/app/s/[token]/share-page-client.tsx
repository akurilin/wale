"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Lock, MessageSquare, RefreshCw, User, X } from "lucide-react";
import type { Value } from "platejs";
import type { FeedbackRailThread } from "@/components/editor/feedback-rail";
import {
  getNextPageWidth,
  isPageWidthMode,
  PAGE_WIDTH_CONFIG,
  PageWidthToggle,
  type PageWidthMode,
} from "@/components/editor/page-width";
import {
  type PendingFeedbackDraft,
  ReadOnlyFeedbackPaper,
} from "@/components/editor/readonly-feedback-paper";
import { WaleLogo } from "@/components/wale-logo";
import { getShareAssetUrl } from "@/lib/assets/types";
import {
  MAX_REVIEWER_NAME_LENGTH,
  type PublicFeedbackComment,
} from "@/lib/share/types";
import { cn } from "@/lib/utils";

const COMPACT_QUERY = "(width < 64rem)";
const POLL_INTERVAL_MS = 15_000;
const SHARE_LAYOUT_STORAGE_KEY = "wale:shareLayout";
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(COMPACT_QUERY);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

function formatSnapshotDate(iso: string): string {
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

function toRailThread(comment: PublicFeedbackComment): FeedbackRailThread {
  return {
    id: comment.id,
    status: comment.status,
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
      canEdit: m.canEdit,
    })),
    canDelete: comment.canDelete,
    canResolve: false,
    canReply: true,
    createdAt: comment.createdAt,
  };
}

export function SharePageClient({
  token,
  linkId,
  snapshotKey,
  title,
  doc,
  revision,
  initialLockedAt,
  initialReviewerName,
  suggestedReviewerName,
  initialOpenComments,
  initialResolvedComments,
}: {
  token: string;
  linkId: string;
  snapshotKey: string;
  title: string;
  doc: Value;
  revision: string;
  initialLockedAt: string | null;
  initialReviewerName: string | null;
  suggestedReviewerName: string;
  initialOpenComments: PublicFeedbackComment[];
  initialResolvedComments: PublicFeedbackComment[];
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(COMPACT_QUERY).matches,
    () => false,
  );

  // Monotonic counter bumped on every local write so an in-flight poll that
  // started earlier can never overwrite a newer local mutation.
  const mutationSeqRef = useRef(0);
  const pollAbortRef = useRef<AbortController | null>(null);
  const draftTextRef = useRef("");
  const draftStorageKey = `wale:shareDraft:${linkId}`;

  const [lockedAt, setLockedAt] = useState<string | null>(initialLockedAt);
  const [draftUpdatedReason, setDraftUpdatedReason] = useState<
    "poll" | "conflict" | null
  >(null);
  const [stashedDraftText, setStashedDraftText] = useState("");

  const [reviewerName, setReviewerName] = useState<string | null>(
    initialReviewerName,
  );
  const [identityModalOpen, setIdentityModalOpen] = useState(
    initialReviewerName === null,
  );
  const [nameInput, setNameInput] = useState(suggestedReviewerName);
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [disambiguatedNotice, setDisambiguatedNotice] = useState<{
    requestedName: string;
    assignedName: string;
  } | null>(null);

  const [openComments, setOpenComments] = useState<PublicFeedbackComment[]>(
    initialOpenComments,
  );
  const [resolvedComments, setResolvedComments] = useState<
    PublicFeedbackComment[]
  >(initialResolvedComments);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PendingFeedbackDraft | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [revokedNotice, setRevokedNotice] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [pageWidth, setPageWidth] = useState<PageWidthMode>("medium");

  useIsomorphicLayoutEffect(() => {
    try {
      const raw = localStorage.getItem(SHARE_LAYOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { pageWidth?: unknown };
      if (isPageWidthMode(parsed.pageWidth)) {
        setPageWidth(parsed.pageWidth);
      }
    } catch {
      // Ignore malformed stored layout
    }
  }, []);

  const cyclePageWidth = useCallback(() => {
    setPageWidth((prev) => {
      const next = getNextPageWidth(prev);
      try {
        localStorage.setItem(
          SHARE_LAYOUT_STORAGE_KEY,
          JSON.stringify({ pageWidth: next }),
        );
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  }, []);

  const apiBase = `/api/share/${encodeURIComponent(token)}`;

  const stashDraftText = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      try {
        sessionStorage.setItem(draftStorageKey, trimmed);
      } catch {
        // Ignore storage errors (private browsing / quota)
      }
    },
    [draftStorageKey],
  );

  const clearStashedDraft = useCallback(() => {
    setStashedDraftText("");
    try {
      sessionStorage.removeItem(draftStorageKey);
    } catch {
      // Ignore storage errors
    }
  }, [draftStorageKey]);

  // Restore any unsent comment stashed before reloading to the latest draft.
  useEffect(() => {
    try {
      const saved = sessionStorage.getItem(draftStorageKey);
      if (saved && saved.trim().length > 0) {
        setStashedDraftText(saved);
      }
    } catch {
      // Ignore storage errors
    }
  }, [draftStorageKey]);

  const handleReloadLatest = useCallback(() => {
    if (draftTextRef.current.trim().length > 0) {
      stashDraftText(draftTextRef.current);
    }
    window.location.reload();
  }, [stashDraftText]);

  const handleDraftTextChange = useCallback((text: string) => {
    draftTextRef.current = text;
  }, []);

  const refreshComments = useCallback(async () => {
    if (revokedNotice) return;
    pollAbortRef.current?.abort();
    const controller = new AbortController();
    pollAbortRef.current = controller;
    const seqAtStart = mutationSeqRef.current;

    try {
      const res = await fetch(`${apiBase}/comments`, {
        cache: "no-store",
        signal: controller.signal,
      });
      if (seqAtStart !== mutationSeqRef.current) return;
      if (res.status === 404) {
        const body = await safeJson<{ code?: string }>(res);
        if (!body?.code || body.code === "link_unavailable") {
          setRevokedNotice(true);
        }
        return;
      }
      if (!res.ok) return;
      const body = await safeJson<{
        open?: PublicFeedbackComment[];
        resolved?: PublicFeedbackComment[];
        revision?: string;
        lockedAt?: string | null;
        reviewerName?: string | null;
      }>(res);
      if (seqAtStart !== mutationSeqRef.current) return;

      if (body?.revision && body.revision !== revision) {
        setDraftUpdatedReason((prev) => prev ?? "poll");
        return;
      }

      if (body && "lockedAt" in body) {
        setLockedAt(body.lockedAt ?? null);
      }

      if (body && "reviewerName" in body) {
        if (body.reviewerName === null && reviewerName !== null) {
          // Owner deleted this reviewer's copy -> reset local state cleanly.
          setReviewerName(null);
          setOpenComments([]);
          setResolvedComments([]);
          setActiveId(null);
          setDraft(null);
          setIdentityModalOpen(true);
          return;
        }
        if (body.reviewerName && body.reviewerName !== reviewerName) {
          setReviewerName(body.reviewerName);
          setNameInput(body.reviewerName);
        }
      }

      if (body?.reviewerName || reviewerName) {
        if (Array.isArray(body?.open)) setOpenComments(body.open);
        if (Array.isArray(body?.resolved)) setResolvedComments(body.resolved);
      }
    } catch {
      // Skip transient or aborted polling errors
    }
  }, [apiBase, reviewerName, revision, revokedNotice]);

  // Poll for draft updates and author replies / resolutions while visible and on window focus.
  useEffect(() => {
    if (revokedNotice) return;

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void refreshComments();
      }
    };
    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshComments();
      }
    }, POLL_INTERVAL_MS);

    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      clearInterval(interval);
      pollAbortRef.current?.abort();
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [refreshComments, revokedNotice]);

  // Close rename modal on Escape only after the reviewer has already identified themselves.
  useEffect(() => {
    if (!identityModalOpen || !reviewerName) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setIdentityModalOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [identityModalOpen, reviewerName]);

  const handleSaveIdentity = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = nameInput.trim();
    if (!trimmed || savingName) return;
    setSavingName(true);
    setNameError(null);
    try {
      const res = await fetch(`${apiBase}/identity`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: trimmed }),
      });
      const body = await safeJson<{
        reviewer?: {
          name: string;
          requestedName?: string;
          disambiguated?: boolean;
        };
        code?: string;
        error?: string;
      }>(res);
      if (res.status === 404 && (!body?.code || body.code === "link_unavailable")) {
        setRevokedNotice(true);
        setIdentityModalOpen(false);
        return;
      }
      if (!res.ok || !body?.reviewer) {
        setNameError(body?.error ?? "Could not save your name.");
        return;
      }
      const nextName = body.reviewer.name;
      setReviewerName(nextName);
      setNameInput(nextName);
      if (body.reviewer.disambiguated && body.reviewer.requestedName) {
        setDisambiguatedNotice({
          requestedName: body.reviewer.requestedName,
          assignedName: nextName,
        });
      } else {
        setDisambiguatedNotice(null);
      }
      const renameComment = (c: PublicFeedbackComment): PublicFeedbackComment => ({
        ...c,
        authorName: nextName,
        messages: c.messages.map((m) =>
          m.authorType === "reviewer" ? { ...m, authorName: nextName } : m,
        ),
      });
      setOpenComments((prev) => prev.map(renameComment));
      setResolvedComments((prev) => prev.map(renameComment));
      setIdentityModalOpen(false);
    } catch {
      setNameError("Network error. Please try again.");
    } finally {
      setSavingName(false);
    }
  };

  const handleStartDraft = useCallback(
    (selection: PendingFeedbackDraft) => {
      if (revokedNotice || !reviewerName) return;
      setActionError(null);
      setDraft(selection);
      setActiveId(null);
      if (compact) setSheetOpen(true);
    },
    [compact, reviewerName, revokedNotice],
  );

  const upsertComment = useCallback((updated: PublicFeedbackComment) => {
    if (updated.status === "resolved") {
      setOpenComments((prev) => prev.filter((c) => c.id !== updated.id));
      setResolvedComments((prev) =>
        prev.some((c) => c.id === updated.id)
          ? prev.map((c) => (c.id === updated.id ? updated : c))
          : [...prev, updated],
      );
    } else {
      setResolvedComments((prev) => prev.filter((c) => c.id !== updated.id));
      setOpenComments((prev) =>
        prev.some((c) => c.id === updated.id)
          ? prev.map((c) => (c.id === updated.id ? updated : c))
          : [...prev, updated],
      );
    }
  }, []);

  const handleSubmitDraft = useCallback(
    async (message: string): Promise<boolean> => {
      if (!draft) return false;
      setActionError(null);
      mutationSeqRef.current += 1;
      pollAbortRef.current?.abort();
      try {
        const res = await fetch(`${apiBase}/comments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            segments: draft.segments,
            message,
            expectedRevision: revision,
          }),
        });
        const body = await safeJson<{
          comment?: PublicFeedbackComment;
          lockedAt?: string | null;
          code?: string;
          error?: string;
        }>(res);
        if (res.status === 404 && (!body?.code || body.code === "link_unavailable")) {
          setRevokedNotice(true);
          setDraft(null);
          return false;
        }
        if (res.status === 401 && body?.code === "identity_required") {
          setIdentityModalOpen(true);
          return false;
        }
        if (res.status === 409 && body?.code === "revision_changed") {
          stashDraftText(message);
          setDraftUpdatedReason("conflict");
          return false;
        }
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not post comment.");
          return false;
        }
        clearStashedDraft();
        draftTextRef.current = "";
        if (body.lockedAt) {
          setLockedAt(body.lockedAt);
        }
        setOpenComments((prev) => [...prev, body.comment!]);
        setDraft(null);
        setActiveId(body.comment.id);
        return true;
      } catch {
        setActionError("Network error while posting comment. Please try again.");
        return false;
      }
    },
    [apiBase, clearStashedDraft, draft, revision, stashDraftText],
  );

  const handleReply = useCallback(
    async (commentId: string, text: string): Promise<boolean> => {
      setActionError(null);
      mutationSeqRef.current += 1;
      pollAbortRef.current?.abort();
      try {
        const res = await fetch(`${apiBase}/comments/${commentId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ message: text }),
        });
        const body = await safeJson<{
          comment?: PublicFeedbackComment;
          code?: string;
          error?: string;
        }>(res);
        if (res.status === 404) {
          if (body?.code === "comment_not_found") {
            setActionError("That comment was removed by the author.");
            void refreshComments();
          } else {
            setRevokedNotice(true);
          }
          return false;
        }
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not send reply.");
          return false;
        }
        upsertComment(body.comment);
        return true;
      } catch {
        setActionError("Network error while sending reply. Please try again.");
        return false;
      }
    },
    [apiBase, refreshComments, upsertComment],
  );

  const handleEditMessage = useCallback(
    async (
      commentId: string,
      messageId: string,
      content: string,
    ): Promise<boolean> => {
      setActionError(null);
      mutationSeqRef.current += 1;
      pollAbortRef.current?.abort();
      try {
        const res = await fetch(`${apiBase}/comments/${commentId}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ messageId, content }),
        });
        const body = await safeJson<{
          comment?: PublicFeedbackComment;
          code?: string;
          error?: string;
        }>(res);
        if (res.status === 404) {
          if (body?.code === "comment_not_found") {
            setActionError("That comment was removed by the author.");
            void refreshComments();
          } else {
            setRevokedNotice(true);
          }
          return false;
        }
        if (!res.ok || !body?.comment) {
          setActionError(body?.error ?? "Could not edit message.");
          return false;
        }
        upsertComment(body.comment);
        return true;
      } catch {
        setActionError("Network error while editing message. Please try again.");
        return false;
      }
    },
    [apiBase, refreshComments, upsertComment],
  );

  const handleDelete = useCallback(
    async (commentId: string) => {
      setActionError(null);
      mutationSeqRef.current += 1;
      pollAbortRef.current?.abort();
      try {
        const res = await fetch(`${apiBase}/comments/${commentId}`, {
          method: "DELETE",
        });
        const body = await safeJson<{ code?: string; error?: string }>(res);
        if (res.status === 404) {
          if (body?.code === "link_unavailable") {
            setRevokedNotice(true);
          } else {
            void refreshComments();
          }
          return;
        }
        if (!res.ok) {
          setActionError(body?.error ?? "Could not delete comment.");
          return;
        }
        setOpenComments((prev) => prev.filter((c) => c.id !== commentId));
        setResolvedComments((prev) => prev.filter((c) => c.id !== commentId));
        setActiveId((curr) => (curr === commentId ? null : curr));
      } catch {
        setActionError("Network error while deleting comment.");
      }
    },
    [apiBase, refreshComments],
  );

  const openThreads = useMemo(
    () => openComments.map(toRailThread),
    [openComments],
  );
  const resolvedThreads = useMemo(
    () => resolvedComments.map(toRailThread),
    [resolvedComments],
  );

  const totalCount = openComments.length + resolvedComments.length;
  const widthConfig = PAGE_WIDTH_CONFIG[pageWidth];

  return (
    <div className="flex h-dvh flex-col bg-background">
      {/* Minimal reviewer top bar */}
      <header
        data-testid="reviewer-top-bar"
        className="flex h-11 max-lg:h-12 max-lg:px-2.5 shrink-0 items-center justify-between gap-2 sm:gap-3 border-b border-border bg-background px-4 select-none"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold tracking-tight text-foreground">
            <WaleLogo className="size-5 shadow-2xs" />
            <span className="max-sm:hidden">Wale</span>
          </span>
          <span className="max-sm:hidden text-muted-foreground/45">/</span>
          <span
            data-testid="snapshot-title"
            className="truncate font-medium text-foreground"
            title={title}
          >
            {title}
          </span>
          <span
            data-testid="snapshot-locked-badge"
            data-locked={lockedAt !== null}
            suppressHydrationWarning
            className="max-md:hidden inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/50 px-2 py-0.5 text-[11px] text-muted-foreground"
          >
            {lockedAt ? (
              <>
                <Lock className="size-2.5" />
                Your snapshot · {formatSnapshotDate(lockedAt)}
              </>
            ) : (
              <>
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-[#129472]"
                />
                Live draft · locks on your first comment
              </>
            )}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            data-testid="reviewer-identity-chip"
            aria-label={
              reviewerName ? `Reviewing as ${reviewerName}` : "Enter your name"
            }
            title={
              reviewerName ? `Reviewing as ${reviewerName}` : "Enter your name"
            }
            onClick={() => {
              setNameInput(reviewerName ?? suggestedReviewerName);
              setNameError(null);
              setIdentityModalOpen(true);
            }}
            className="inline-flex min-h-8 max-lg:min-h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[#C7D2FE] bg-[#EEF2FF] px-2.5 py-1 text-xs font-medium text-[#3647A8] transition-colors hover:bg-[#E0E7FF]"
          >
            <User className="size-3 shrink-0" />
            <span className="max-w-[140px] max-sm:max-w-[100px] truncate">
              {reviewerName ? (
                <>
                  <span className="max-sm:hidden">Reviewing as </span>
                  {reviewerName}
                </>
              ) : (
                "Enter your name"
              )}
            </span>
          </button>

          {compact && (
            <button
              type="button"
              data-testid="reviewer-mobile-comments-toggle"
              aria-pressed={sheetOpen}
              onClick={() => setSheetOpen((v) => !v)}
              className={cn(
                "relative flex size-10 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
                sheetOpen && "bg-accent text-foreground",
              )}
              aria-label={`Comments (${totalCount})`}
            >
              <MessageSquare className="size-[18px]" />
              {totalCount > 0 && (
                <span className="absolute top-1 right-1 min-w-4 rounded-full bg-[#4F46E5] px-1 text-[10px] leading-4 text-white">
                  {totalCount}
                </span>
              )}
            </button>
          )}
        </div>
      </header>

      {revokedNotice && (
        <div
          role="alert"
          data-testid="revoked-banner"
          className="border-b border-[#F5C6D2] bg-[#FDEBF0] px-4 py-2 text-center text-xs text-[#A83353]"
        >
          This share link has been revoked by the author. Commenting is now
          closed.
        </div>
      )}

      {draftUpdatedReason && !revokedNotice && (
        <div
          role="status"
          data-testid="draft-updated-banner"
          className="flex flex-wrap items-center justify-center gap-2 border-b border-[#C7D2FE] bg-[#EEF2FF] px-4 py-2 text-xs text-[#3647A8]"
        >
          <span>
            {draftUpdatedReason === "conflict"
              ? "This draft was updated while you were reading. Your typed comment is saved — reload to post it on the latest version."
              : "The author updated this draft."}
          </span>
          <button
            type="button"
            data-testid="refresh-latest-draft-button"
            onClick={handleReloadLatest}
            className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-[#4F46E5] px-2.5 py-1 text-[11px] font-medium text-white transition-colors hover:bg-[#4338CA]"
          >
            <RefreshCw className="size-3" />
            Refresh to latest
          </button>
        </div>
      )}

      {stashedDraftText && !draftUpdatedReason && !revokedNotice && (
        <div
          role="status"
          data-testid="restored-draft-banner"
          className="flex items-center justify-center gap-2 border-b border-[#C7D2FE] bg-[#F5F7FF] px-4 py-1.5 text-xs text-[#3647A8]"
        >
          <span>
            Your unsent comment is ready — highlight a passage to pre-fill it.
          </span>
          <button
            type="button"
            onClick={clearStashedDraft}
            aria-label="Discard saved comment"
            className="shrink-0 cursor-pointer rounded p-0.5 max-lg:p-1.5 hover:bg-white/60"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {disambiguatedNotice && !revokedNotice && (
        <div
          role="status"
          data-testid="reviewer-name-disambiguated-banner"
          className="flex items-center justify-center gap-2 border-b border-[#C7D2FE] bg-[#F5F7FF] px-4 py-1.5 text-xs text-[#3647A8]"
        >
          <span>
            &ldquo;{disambiguatedNotice.requestedName}&rdquo; was already taken
            on this draft, so you&rsquo;re reviewing as{" "}
            <strong className="font-medium">
              {disambiguatedNotice.assignedName}
            </strong>
            .
          </span>
          <button
            type="button"
            onClick={() => setDisambiguatedNotice(null)}
            aria-label="Dismiss name notice"
            className="shrink-0 cursor-pointer rounded p-0.5 max-lg:p-1.5 hover:bg-white/60"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {actionError && !revokedNotice && (
        <div
          role="alert"
          data-testid="reviewer-action-error"
          className="flex items-center justify-center gap-2 border-b border-[#F5C6D2] bg-[#FDEBF0] px-4 py-1.5 text-xs text-[#A83353]"
        >
          <span>{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss error"
            className="shrink-0 cursor-pointer rounded p-0.5 max-lg:p-1.5 hover:bg-white/60"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* Frozen snapshot canvas */}
      <div
        ref={canvasRef}
        data-testid="reviewer-canvas"
        className="wale-canvas relative flex-1 overflow-y-auto px-6 py-10 max-lg:p-0"
        onClick={() => {
          const domSelection = window.getSelection();
          if (domSelection && !domSelection.isCollapsed) return;
          setActiveId(null);
        }}
      >
        <div
          className={cn(
            "mx-auto mb-4 max-lg:mb-0 max-lg:border-b max-lg:border-border/70 max-lg:bg-muted/40 max-lg:px-4 max-lg:py-2",
            widthConfig.containerWithRailMaxClass,
          )}
        >
          <p className="max-w-[720px] text-xs text-muted-foreground">
            Highlight any passage to leave a comment. Your comments are private
            between you and the author.
          </p>
        </div>

        <ReadOnlyFeedbackPaper
          snapshotKey={snapshotKey}
          doc={doc}
          mode="reviewer"
          compact={compact}
          pageWidth={pageWidth}
          topRightControl={
            <PageWidthToggle mode={pageWidth} onCycle={cyclePageWidth} />
          }
          sheetOpen={sheetOpen}
          onCloseSheet={() => setSheetOpen(false)}
          threads={openThreads}
          resolvedThreads={resolvedThreads}
          draft={draft}
          initialDraftText={stashedDraftText}
          reviewerName={reviewerName}
          activeId={activeId}
          hoveredId={hoveredId}
          onSelect={(id) => {
            setActiveId(id);
            if (compact && id) setSheetOpen(true);
          }}
          onHover={setHoveredId}
          onStartDraft={handleStartDraft}
          onDraftTextChange={handleDraftTextChange}
          onSubmitDraft={handleSubmitDraft}
          onCancelDraft={() => {
            draftTextRef.current = "";
            setDraft(null);
            setSheetOpen(false);
          }}
          onReply={handleReply}
          onEditMessage={handleEditMessage}
          onDelete={handleDelete}
          canvasRef={canvasRef}
          assetUrlResolver={(assetId) => getShareAssetUrl(token, assetId)}
        />
      </div>

      {/* Lightweight Reviewer Identity Modal */}
      {identityModalOpen && !revokedNotice && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Identify yourself to comment"
          data-testid="reviewer-identity-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
        >
          <div className="w-full max-w-sm rounded-xl border border-border bg-background p-5 shadow-xl">
            <h2 className="text-base font-semibold text-foreground">
              {reviewerName ? "Change your display name" : "Who’s reviewing?"}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Enter your name so the author knows who left feedback on{" "}
              <strong className="font-medium text-foreground">{title}</strong>.
              No account needed.
            </p>
            <p className="mt-1.5 text-[11px] text-muted-foreground/85">
              You get your own private copy of this draft, saved to this browser
              profile. It stays live until you post your first comment.
            </p>

            <form onSubmit={handleSaveIdentity} className="mt-4 space-y-3">
              <input
                type="text"
                autoFocus
                data-testid="reviewer-name-input"
                value={nameInput}
                onChange={(e) => setNameInput(e.target.value)}
                maxLength={MAX_REVIEWER_NAME_LENGTH}
                placeholder="Your name (e.g. Phil)"
                aria-label="Your name"
                className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm max-lg:text-base text-foreground placeholder:text-muted-foreground focus:border-[#4F46E5] focus:outline-none"
              />

              {nameError && (
                <p role="alert" className="text-xs text-[#D44466]">
                  {nameError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2">
                {reviewerName && (
                  <button
                    type="button"
                    data-testid="reviewer-identity-cancel"
                    onClick={() => setIdentityModalOpen(false)}
                    className="cursor-pointer rounded-md px-3 py-1.5 max-lg:min-h-10 max-lg:px-4 text-xs max-lg:text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="submit"
                  data-testid="reviewer-identity-submit"
                  disabled={!nameInput.trim() || savingName}
                  className="cursor-pointer rounded-md bg-[#4F46E5] px-3.5 py-1.5 max-lg:min-h-10 max-lg:px-4 text-xs max-lg:text-sm font-medium text-white transition-colors hover:bg-[#4338CA] disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {savingName
                    ? "Saving…"
                    : reviewerName
                      ? "Save name"
                      : "Start reviewing"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
