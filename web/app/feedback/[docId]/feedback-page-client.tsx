"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Eye,
  Filter,
  Link2,
  Lock,
  MessageSquare,
  Users,
  X,
} from "lucide-react";
import {
  FeedbackThreadCard,
  type FeedbackRailThread,
} from "@/components/editor/feedback-rail";
import { ReadOnlyFeedbackPaper } from "@/components/editor/readonly-feedback-paper";
import { ShareLinksModal } from "@/components/share-links-modal";
import { WaleLogo } from "@/components/wale-logo";
import { getReviewerPalette } from "@/lib/share/colors";
import type {
  DocumentFeedbackPayload,
  FeedbackComment,
} from "@/lib/share/types";
import { cn } from "@/lib/utils";

const COMPACT_QUERY = "(width < 64rem)";

type StatusFilter = "open" | "resolved" | "all";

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
  backHref,
  useTempStorage,
}: {
  initialPayload: DocumentFeedbackPayload;
  backHref: string;
  useTempStorage: boolean;
}) {
  const canvasRef = useRef<HTMLDivElement>(null);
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
    initialPayload.selectedSnapshot?.id ?? "all",
  );
  const [selectedAuthorId, setSelectedAuthorId] = useState<string | "all">(
    "all",
  );
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("open");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [shareModalOpen, setShareModalOpen] = useState(false);
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [mobileSheetOpen, setMobileSheetOpen] = useState(false);
  const [loadingSnapshot, setLoadingSnapshot] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const tmpSuffix = useTempStorage ? "?tmp=true" : "";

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
        if (useTempStorage) params.set("tmp", "true");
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
          setSelectedLinkId(next.selectedSnapshot?.id ?? "all");
        }
      } catch {
        // Ignore aborted or transient refresh failures
      } finally {
        if (seq === fetchSeqRef.current && showSpinner) {
          setLoadingSnapshot(false);
        }
      }
    },
    [payload.documentId, useTempStorage],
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

  const handleSelectLink = useCallback(
    (linkId: string | "all", focusCommentId?: string) => {
      setSelectedLinkId(linkId);
      setActiveId(focusCommentId ?? null);
      setMobileFiltersOpen(false);
      setActionError(null);
      void fetchPayload(linkId, true);
    },
    [fetchPayload],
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
        const res = await fetch(`/api/feedback/${commentId}${tmpSuffix}`, {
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
    [patchLocalComment, tmpSuffix],
  );

  const handleEditMessage = useCallback(
    async (
      commentId: string,
      messageId: string,
      content: string,
    ): Promise<boolean> => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}${tmpSuffix}`, {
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
    [patchLocalComment, tmpSuffix],
  );

  const handleUpdateStatus = useCallback(
    async (commentId: string, status: "open" | "resolved") => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}${tmpSuffix}`, {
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
    [patchLocalComment, statusFilter, tmpSuffix],
  );

  const handleDelete = useCallback(
    async (commentId: string) => {
      setActionError(null);
      try {
        const res = await fetch(`/api/feedback/${commentId}${tmpSuffix}`, {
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
    [removeLocalComment, tmpSuffix],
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
              setMobileFiltersOpen(false);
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
                  setMobileFiltersOpen(false);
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
                  {formatDate(link.createdAt)}
                  {isRevoked ? " · Revoked" : ""}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );

  const showingSnapshot =
    selectedLinkId !== "all" &&
    payload.selectedSnapshot !== null &&
    payload.selectedSnapshot.id === selectedLinkId;

  return (
    <div className="flex h-dvh flex-col bg-background">
      {/* Top bar */}
      <header
        data-testid="feedback-top-bar"
        className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-3 select-none"
      >
        <div className="flex min-w-0 items-center gap-2 text-sm">
          <Link
            href={backHref}
            data-testid="feedback-back-to-editor"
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
          <span className="max-md:hidden shrink-0 rounded-full bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-medium text-[#3647A8]">
            {totalOpen} open · {payload.participants.length}{" "}
            {payload.participants.length === 1 ? "reviewer" : "reviewers"}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {compact && (
            <button
              type="button"
              onClick={() => setMobileFiltersOpen((v) => !v)}
              aria-label="Toggle filters"
              className="flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              <Filter className="size-4" />
            </button>
          )}
          {compact && showingSnapshot && (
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
          <button
            type="button"
            data-testid="feedback-manage-links-button"
            onClick={() => setShareModalOpen(true)}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
          >
            <Link2 className="size-3.5" />
            <span>Share links</span>
          </button>
        </div>
      </header>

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
        {/* Filter sidebar */}
        {(!compact || mobileFiltersOpen) && (
          <div
            className={cn(
              "w-[250px] shrink-0 border-r border-border bg-sidebar",
              compact && "absolute inset-y-0 left-0 z-30 shadow-xl",
            )}
          >
            {compact && (
              <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
                <span className="text-xs font-semibold">Filters</span>
                <button
                  type="button"
                  onClick={() => setMobileFiltersOpen(false)}
                  aria-label="Close filters"
                  className="p-1 text-muted-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
            )}
            {filterSidebar}
          </div>
        )}

        {/* Main review workspace */}
        <div
          ref={canvasRef}
          data-testid="feedback-main-canvas"
          className="wale-canvas relative flex-1 overflow-y-auto px-6 py-8 max-lg:p-4"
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
                Share a locked, read-only copy of this article with reviewers.
                Each reviewer gets their own private comment space, and all
                their notes appear here for you to review.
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
              <div className="mx-auto mb-4 flex max-w-[1040px] flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <div className="flex items-center gap-2">
                  <Lock className="size-3.5" />
                  <span>
                    Snapshot:{" "}
                    <strong
                      suppressHydrationWarning
                      className="font-medium text-foreground"
                    >
                      {payload.selectedSnapshot.label ||
                        formatDate(payload.selectedSnapshot.createdAt)}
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
                snapshotKey={payload.selectedSnapshot.id}
                doc={payload.selectedSnapshot.snapshotDoc}
                mode="owner"
                compact={compact}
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
                canvasRef={canvasRef}
              />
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
          useTempStorage={useTempStorage}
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
