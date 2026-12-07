"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  Eye,
  Users,
  X,
} from "lucide-react";
import { getReviewerPalette } from "@/lib/share/colors";
import { formatFeedbackExport } from "@/lib/share/export-feedback";
import type { FeedbackComment, ShareLinkSummary } from "@/lib/share/types";
import { cn } from "@/lib/utils";

type ScopeParticipant = {
  authorId: string;
  authorName: string;
  openCount: number;
  resolvedCount: number;
  totalCount: number;
  latestAt: string;
};

/**
 * Top-bar control on `/d/[docId]/feedback` that copies a reviewer's comments
 * and the author's replies (including resolved threads by default) as one
 * paste-ready text blob, with a quick reviewer picker and preview modal.
 */
export function FeedbackExportControl({
  documentTitle,
  comments,
  links,
  selectedLinkId,
  selectedAuthorId,
  compact,
  isDesktopSplit,
}: {
  documentTitle: string;
  comments: FeedbackComment[];
  links: ShareLinkSummary[];
  selectedLinkId: string | "all";
  selectedAuthorId: string | "all";
  compact: boolean;
  isDesktopSplit: boolean;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modalCopyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );

  const [includeResolved, setIncludeResolved] = useState(true);
  const [menuOpen, setMenuOpen] = useState(false);
  const [copiedNotice, setCopiedNotice] = useState<string | null>(null);

  // Preview / fallback modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [modalAuthorId, setModalAuthorId] = useState<string | "all">("all");
  const [modalText, setModalText] = useState("");
  const [modalClipboardFallback, setModalClipboardFallback] = useState(false);
  const [modalCopied, setModalCopied] = useState(false);

  // All non-deleted comments (open + resolved) for the selected snapshot scope.
  const linkScopedComments = useMemo(
    () =>
      comments.filter((c) => {
        if (c.status === "deleted") return false;
        if (selectedLinkId !== "all" && c.shareLinkId !== selectedLinkId) {
          return false;
        }
        return true;
      }),
    [comments, selectedLinkId],
  );

  // Participants who have at least one comment (open or resolved) in scope.
  const scopeParticipants = useMemo<ScopeParticipant[]>(() => {
    const map = new Map<string, ScopeParticipant>();
    for (const c of linkScopedComments) {
      const isResolved = c.status === "resolved";
      const existing = map.get(c.authorId);
      if (!existing) {
        map.set(c.authorId, {
          authorId: c.authorId,
          authorName: c.authorName,
          openCount: isResolved ? 0 : 1,
          resolvedCount: isResolved ? 1 : 0,
          totalCount: 1,
          latestAt: c.updatedAt,
        });
      } else {
        if (isResolved) existing.resolvedCount += 1;
        else existing.openCount += 1;
        existing.totalCount += 1;
        if (c.updatedAt >= existing.latestAt) {
          existing.latestAt = c.updatedAt;
          existing.authorName = c.authorName;
        }
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      b.latestAt.localeCompare(a.latestAt),
    );
  }, [linkScopedComments]);

  // When a single reviewer is unambiguous (either filtered in the sidebar or
  // the only reviewer in this snapshot), clicking the main button copies
  // immediately in one click without risking leaking another reviewer's notes.
  const directAuthor = useMemo<ScopeParticipant | null>(() => {
    if (selectedAuthorId !== "all") {
      return (
        scopeParticipants.find((p) => p.authorId === selectedAuthorId) ?? null
      );
    }
    if (scopeParticipants.length === 1) {
      return scopeParticipants[0];
    }
    return null;
  }, [scopeParticipants, selectedAuthorId]);

  const buildExport = useCallback(
    (authorId: string | "all", withResolved: boolean) =>
      formatFeedbackExport({
        documentTitle,
        comments,
        links,
        selectedLinkId,
        authorId,
        includeResolved: withResolved,
      }),
    [comments, documentTitle, links, selectedLinkId],
  );

  const flashCopied = useCallback((label: string) => {
    setCopiedNotice(label);
    if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
    copyResetTimerRef.current = setTimeout(() => {
      setCopiedNotice(null);
    }, 2500);
  }, []);

  const openPreviewModal = useCallback(
    (
      authorId: string | "all",
      options: { clipboardFallback?: boolean; withResolved?: boolean } = {},
    ) => {
      const resolvedFlag = options.withResolved ?? includeResolved;
      const result = buildExport(authorId, resolvedFlag);
      setModalAuthorId(authorId);
      setModalText(result.text);
      setModalClipboardFallback(Boolean(options.clipboardFallback));
      setModalCopied(false);
      setMenuOpen(false);
      setModalOpen(true);
    },
    [buildExport, includeResolved],
  );

  const copyForAuthor = useCallback(
    async (authorId: string | "all", labelForNotice?: string) => {
      const result = buildExport(authorId, includeResolved);
      if (result.commentCount === 0) {
        setMenuOpen(true);
        return;
      }

      setMenuOpen(false);
      try {
        await navigator.clipboard.writeText(result.text);
        flashCopied(labelForNotice ?? "Copied");
      } catch {
        // Fallback: open preview modal with text ready for manual Cmd/Ctrl+C.
        openPreviewModal(authorId, { clipboardFallback: true });
      }
    },
    [buildExport, flashCopied, includeResolved, openPreviewModal],
  );

  // Sync modal textarea when switching reviewer or resolved toggle inside modal.
  const modalExport = useMemo(
    () => buildExport(modalAuthorId, includeResolved),
    [buildExport, includeResolved, modalAuthorId],
  );

  const handleModalSelectAuthor = (nextAuthorId: string | "all") => {
    setModalAuthorId(nextAuthorId);
    setModalText(buildExport(nextAuthorId, includeResolved).text);
    setModalClipboardFallback(false);
    setModalCopied(false);
  };

  const handleToggleIncludeResolved = (checked: boolean) => {
    setIncludeResolved(checked);
    if (modalOpen) {
      setModalText(buildExport(modalAuthorId, checked).text);
      setModalCopied(false);
    }
  };

  const handleCopyFromModal = async () => {
    if (!modalText.trim()) return;
    try {
      await navigator.clipboard.writeText(modalText);
      setModalClipboardFallback(false);
      setModalCopied(true);
      if (modalCopyResetTimerRef.current) {
        clearTimeout(modalCopyResetTimerRef.current);
      }
      modalCopyResetTimerRef.current = setTimeout(() => {
        setModalCopied(false);
      }, 2000);
      flashCopied("Copied");
    } catch {
      setModalClipboardFallback(true);
      textareaRef.current?.focus();
      textareaRef.current?.select();
    }
  };

  // Auto-select textarea if opened due to clipboard fallback.
  useEffect(() => {
    if (!modalOpen || !modalClipboardFallback) return;
    const raf = requestAnimationFrame(() => {
      textareaRef.current?.focus();
      textareaRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [modalClipboardFallback, modalOpen]);

  // Close dropdown on outside click or Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  // Close preview modal on Escape.
  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setModalOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [modalOpen]);

  // Clear timers on unmount.
  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
      if (modalCopyResetTimerRef.current) {
        clearTimeout(modalCopyResetTimerRef.current);
      }
    };
  }, []);

  if (linkScopedComments.length === 0) {
    return null;
  }

  const totalMatchingAll = includeResolved
    ? linkScopedComments.length
    : linkScopedComments.filter((c) => c.status === "open").length;

  const directCount = directAuthor
    ? includeResolved
      ? directAuthor.totalCount
      : directAuthor.openCount
    : 0;

  const isCopied = copiedNotice !== null;

  const buttonTooltip = directAuthor
    ? `Copy ${directAuthor.authorName}’s comments & your replies${includeResolved ? " (including resolved)" : ""}`
    : `Copy reviewer comments & your replies${includeResolved ? " (including resolved)" : ""}`;

  const defaultPreviewAuthor: string | "all" = directAuthor
    ? directAuthor.authorId
    : scopeParticipants.length === 1
      ? scopeParticipants[0].authorId
      : "all";

  return (
    <>
      <div ref={containerRef} className="relative inline-flex items-center">
        {directAuthor ? (
          <div
            className={cn(
              "inline-flex h-7 items-center overflow-hidden rounded-md border text-xs font-medium transition-colors",
              isCopied
                ? "border-[#129472]/35 bg-[#EAF9F3] text-[#0E7A5E]"
                : "border-border bg-background text-foreground",
            )}
          >
            <button
              type="button"
              data-testid="feedback-copy-comments-button"
              title={buttonTooltip}
              aria-label={buttonTooltip}
              onClick={() => {
                if (directCount === 0) {
                  setMenuOpen(true);
                } else {
                  void copyForAuthor(directAuthor.authorId, "Copied");
                }
              }}
              className={cn(
                "inline-flex h-full cursor-pointer items-center gap-1.5 px-2 transition-colors",
                !isCopied && "hover:bg-accent/70",
              )}
            >
              {isCopied ? (
                <Check className="size-3.5 text-[#129472]" />
              ) : (
                <Copy className="size-3.5 text-muted-foreground" />
              )}
              <span
                className={cn(
                  isDesktopSplit ? "max-xl:hidden" : "max-sm:hidden",
                )}
              >
                {isCopied ? copiedNotice : "Copy comments"}
              </span>
            </button>
            <button
              type="button"
              data-testid="feedback-copy-menu-toggle"
              aria-label="Copy comments options"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              title="More copy & preview options"
              onClick={() => setMenuOpen((v) => !v)}
              className={cn(
                "inline-flex h-full cursor-pointer items-center border-l px-1.5 transition-colors",
                isCopied
                  ? "border-[#129472]/25 text-[#0E7A5E] hover:bg-[#DCF4EA]"
                  : "border-border text-muted-foreground hover:bg-accent/70 hover:text-foreground",
              )}
            >
              <ChevronDown className="size-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            data-testid="feedback-copy-comments-button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={buttonTooltip}
            aria-label={buttonTooltip}
            onClick={() => setMenuOpen((v) => !v)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors",
              isCopied
                ? "border-[#129472]/35 bg-[#EAF9F3] text-[#0E7A5E]"
                : menuOpen
                  ? "border-border bg-accent text-foreground"
                  : "border-border bg-background text-foreground hover:bg-accent/70",
            )}
          >
            {isCopied ? (
              <Check className="size-3.5 text-[#129472]" />
            ) : (
              <Copy className="size-3.5 text-muted-foreground" />
            )}
            <span
              className={cn(
                isDesktopSplit ? "max-xl:hidden" : "max-sm:hidden",
              )}
            >
              {isCopied ? copiedNotice : "Copy comments"}
            </span>
            {!compact && <ChevronDown className="size-3 text-muted-foreground" />}
          </button>
        )}

        {/* Dropdown menu */}
        {menuOpen && (
          <div
            role="menu"
            data-testid="feedback-copy-menu"
            className="absolute top-full right-0 z-40 mt-1.5 w-64 rounded-lg border border-border bg-background p-1.5 shadow-lg"
          >
            <div className="px-2 py-1">
              <p className="text-[11px] font-semibold text-foreground">
                Copy comments &amp; replies
              </p>
              <p className="text-[10px] text-muted-foreground">
                Ready to paste into a text or email
              </p>
            </div>

            <label className="mx-1 my-1 flex cursor-pointer items-center gap-2 rounded-md bg-muted/50 px-2 py-1.5 text-[11px] text-foreground select-none hover:bg-muted/80">
              <input
                type="checkbox"
                data-testid="feedback-copy-include-resolved"
                checked={includeResolved}
                onChange={(e) => handleToggleIncludeResolved(e.target.checked)}
                className="size-3.5 cursor-pointer accent-[#129472]"
              />
              <span>Include resolved comments</span>
            </label>

            <div className="my-1 border-t border-border" />

            <div className="max-h-56 space-y-0.5 overflow-y-auto">
              {scopeParticipants.map((p) => {
                const palette = getReviewerPalette(p.authorId);
                const count = includeResolved ? p.totalCount : p.openCount;
                return (
                  <button
                    key={p.authorId}
                    type="button"
                    role="menuitem"
                    disabled={count === 0}
                    data-testid={`feedback-copy-reviewer-${p.authorId}`}
                    data-reviewer-name={p.authorName}
                    onClick={() => void copyForAuthor(p.authorId, "Copied")}
                    className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        aria-hidden="true"
                        className={cn("size-2 shrink-0 rounded-full", palette.dot)}
                      />
                      <span className="truncate">{p.authorName}</span>
                    </span>
                    <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                      {count}
                      {includeResolved && p.resolvedCount > 0
                        ? ` (${p.resolvedCount} done)`
                        : ""}
                    </span>
                  </button>
                );
              })}

              {scopeParticipants.length > 1 && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={totalMatchingAll === 0}
                  data-testid="feedback-copy-reviewer-all"
                  onClick={() => void copyForAuthor("all", "Copied")}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Users className="size-3 shrink-0 text-muted-foreground" />
                    <span>All reviewers</span>
                  </span>
                  <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">
                    {totalMatchingAll}
                  </span>
                </button>
              )}
            </div>

            <div className="my-1 border-t border-border" />

            <button
              type="button"
              role="menuitem"
              data-testid="feedback-export-preview-button"
              onClick={() => openPreviewModal(defaultPreviewAuthor)}
              className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <Eye className="size-3.5" />
              <span>Preview &amp; edit before copying…</span>
            </button>
          </div>
        )}
      </div>

      {/* Preview / Edit / Fallback Modal */}
      {modalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Export review comments"
          data-testid="feedback-export-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setModalOpen(false)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
              <div className="min-w-0">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  Copy review comments &amp; replies
                </h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Paste directly into a message or email so reviewers can read
                  your follow-ups without hunting for resolved threads.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                aria-label="Close export dialog"
                className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <X className="size-4" />
              </button>
            </div>

            {/* Scope controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-5 py-2.5">
              <div className="flex flex-wrap items-center gap-1.5">
                {scopeParticipants.length > 1 && (
                  <>
                    {scopeParticipants.map((p) => {
                      const palette = getReviewerPalette(p.authorId);
                      const isSelected = modalAuthorId === p.authorId;
                      return (
                        <button
                          key={p.authorId}
                          type="button"
                          aria-pressed={isSelected}
                          data-testid={`feedback-export-modal-reviewer-${p.authorId}`}
                          onClick={() => handleModalSelectAuthor(p.authorId)}
                          className={cn(
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                            isSelected
                              ? "border-[#4F46E5]/40 bg-[#EEF2FF] text-[#3647A8]"
                              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                          )}
                        >
                          <span
                            aria-hidden="true"
                            className={cn("size-2 rounded-full", palette.dot)}
                          />
                          <span>{p.authorName}</span>
                        </button>
                      );
                    })}
                    <button
                      type="button"
                      aria-pressed={modalAuthorId === "all"}
                      data-testid="feedback-export-modal-reviewer-all"
                      onClick={() => handleModalSelectAuthor("all")}
                      className={cn(
                        "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                        modalAuthorId === "all"
                          ? "border-[#4F46E5]/40 bg-[#EEF2FF] text-[#3647A8]"
                          : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                      )}
                    >
                      <Users className="size-3" />
                      <span>All reviewers</span>
                    </button>
                  </>
                )}
                {scopeParticipants.length === 1 && (
                  <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        "size-2 rounded-full",
                        getReviewerPalette(scopeParticipants[0].authorId).dot,
                      )}
                    />
                    {scopeParticipants[0].authorName}
                  </span>
                )}
              </div>

              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-foreground select-none">
                <input
                  type="checkbox"
                  data-testid="feedback-export-modal-include-resolved"
                  checked={includeResolved}
                  onChange={(e) =>
                    handleToggleIncludeResolved(e.target.checked)
                  }
                  className="size-3.5 cursor-pointer accent-[#129472]"
                />
                <span>Include resolved</span>
              </label>
            </div>

            {modalClipboardFallback && (
              <div
                role="status"
                className="border-b border-[#F5C6D2] bg-[#FDEBF0] px-5 py-2 text-xs text-[#A83353]"
              >
                Couldn’t access your clipboard automatically — press ⌘C / Ctrl+C
                to copy the text below.
              </div>
            )}

            {/* Text preview */}
            <div className="flex min-h-0 flex-1 flex-col p-5">
              {modalExport.commentCount === 0 ? (
                <div className="flex flex-1 items-center justify-center rounded-lg border border-dashed border-border py-12 text-center text-xs text-muted-foreground">
                  No comments match this selection.
                  {!includeResolved && " Try enabling “Include resolved”."}
                </div>
              ) : (
                <textarea
                  ref={textareaRef}
                  data-testid="feedback-export-textarea"
                  value={modalText}
                  onChange={(e) => setModalText(e.target.value)}
                  rows={14}
                  aria-label="Exported review comments"
                  className="min-h-[260px] w-full flex-1 resize-y rounded-lg border border-border bg-muted/20 p-3 font-mono text-xs leading-relaxed text-foreground focus:border-[#129472] focus:outline-none"
                />
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-3">
              <span className="text-xs text-muted-foreground tabular-nums">
                {modalExport.commentCount}{" "}
                {modalExport.commentCount === 1 ? "comment" : "comments"}
                {modalExport.resolvedCount > 0
                  ? ` · ${modalExport.resolvedCount} resolved`
                  : ""}
                {modalExport.replyCount > 0
                  ? ` · ${modalExport.replyCount} ${modalExport.replyCount === 1 ? "reply" : "replies"}`
                  : ""}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="cursor-pointer rounded-md border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  Close
                </button>
                <button
                  type="button"
                  data-testid="feedback-export-modal-copy"
                  disabled={!modalText.trim()}
                  onClick={() => void handleCopyFromModal()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  {modalCopied ? (
                    <>
                      <Check className="size-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" />
                      Copy to clipboard
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
