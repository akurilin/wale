"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  Link2,
  MessageSquareText,
  RefreshCw,
  X,
} from "lucide-react";
import type { DocumentShareState, ShareLinkSummary } from "@/lib/share/types";

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Owner modal for managing the single review link for an article.
 * Any number of reviewers can open the same link; each enters their name and
 * receives their own isolated copy that locks lazily on their first comment.
 */
export function ShareLinksModal({
  docId,
  docTitle,
  disabledReason,
  onBeforeCreate,
  onOpenFeedbackPage,
  onClose,
}: {
  docId: string;
  docTitle: string;
  disabledReason?: string | null;
  /** Flushes unsaved edits and returns the acknowledged server revision. */
  onBeforeCreate?: () => Promise<string | undefined>;
  onOpenFeedbackPage?: () => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<DocumentShareState | null>(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [confirmAction, setConfirmAction] = useState<
    "revoke" | "replace" | null
  >(null);
  const [mutating, setMutating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ docId });
      const res = await fetch(`/api/share-links?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as DocumentShareState;
      setState(body);
    } catch {
      setError("Could not load share link.");
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      // Fallback if clipboard API is unavailable
    }
  };

  const handleCreateOrReplace = async (replace: boolean) => {
    if (creating || mutating || disabledReason) return;
    if (replace) setMutating(true);
    else setCreating(true);
    setError(null);
    try {
      await onBeforeCreate?.();
      const res = await fetch("/api/share-links", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ docId, replace }),
      });
      const body = (await res.json()) as {
        link?: ShareLinkSummary;
        error?: string;
      };
      if (!res.ok || !body.link) {
        setError(body.error ?? "Failed to create share link.");
        return;
      }
      setConfirmAction(null);
      setState((prev) => ({
        activeLink: body.link!,
        hasRevokedLink: prev ? prev.hasRevokedLink || replace : replace,
        totalOpen: prev?.totalOpen ?? 0,
        totalResolved: prev?.totalResolved ?? 0,
        totalReviewers: prev?.totalReviewers ?? 0,
      }));
      void copyUrl(body.link.shareUrl);
    } catch {
      setError("Could not save current edits before creating a share link.");
    } finally {
      setCreating(false);
      setMutating(false);
    }
  };

  const handleRevoke = async (linkId: string) => {
    if (mutating) return;
    setMutating(true);
    setError(null);
    try {
      const res = await fetch(`/api/share-links/${linkId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revoke: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { state?: DocumentShareState };
      setConfirmAction(null);
      if (body.state) {
        setState(body.state);
      } else {
        await loadState();
      }
    } catch {
      setError("Failed to revoke review link.");
    } finally {
      setMutating(false);
    }
  };

  const activeLink = state?.activeLink ?? null;
  const totalOpen = state?.totalOpen ?? 0;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Share for review"
      data-testid="share-links-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[82vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              Share for review — {docTitle}
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Share one link with a person or a group. Each reviewer enters
              their name (no account needed) and gets their own private
              copy&mdash;staying live with your edits until they post their
              first comment.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share dialog"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        {error && (
          <div className="border-b border-border bg-destructive/10 px-5 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        {/* Body */}
        <div className="px-5 py-4">
          {loading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Loading review link…
            </p>
          ) : activeLink ? (
            <div
              data-testid="active-share-link-card"
              data-link-id={activeLink.id}
              className="space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#E3F7F0] px-2 py-0.5 text-[11px] font-medium text-[#0E6E54]">
                    <span
                      aria-hidden="true"
                      className="size-1.5 rounded-full bg-[#129472]"
                    />
                    Active link
                  </span>
                  <span
                    suppressHydrationWarning
                    className="text-[11px] text-muted-foreground"
                  >
                    Created {formatTimestamp(activeLink.createdAt)}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  {activeLink.reviewerCount > 0 ? (
                    <>
                      {activeLink.reviewerCount}{" "}
                      {activeLink.reviewerCount === 1
                        ? "reviewer"
                        : "reviewers"}{" "}
                      · {activeLink.openCount} open
                      {activeLink.resolvedCount > 0
                        ? `, ${activeLink.resolvedCount} resolved`
                        : ""}
                    </>
                  ) : (
                    "Waiting for reviewers"
                  )}
                </span>
              </div>

              <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2">
                <code
                  data-testid="share-link-url"
                  className="min-w-0 flex-1 truncate font-mono text-xs text-foreground"
                >
                  {activeLink.shareUrl}
                </code>
                <button
                  type="button"
                  data-testid="copy-share-link"
                  onClick={() => void copyUrl(activeLink.shareUrl)}
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md bg-[#129472] px-2.5 py-1 text-xs font-medium text-white transition-opacity hover:opacity-90"
                >
                  {copied ? (
                    <>
                      <Check className="size-3.5" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy className="size-3.5" />
                      Copy link
                    </>
                  )}
                </button>
                <a
                  href={activeLink.shareUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Open reviewer view in new tab"
                  className="flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                >
                  <ExternalLink className="size-3.5" />
                </a>
              </div>

              {disabledReason && (
                <p className="text-xs text-[#D44466]">{disabledReason}</p>
              )}

              {/* Revoke / Regenerate controls */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                {confirmAction === "replace" ? (
                  <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-muted/35 px-3 py-2 text-xs">
                    <span className="text-muted-foreground">
                      Replace URL? Current reviewers lose access to the old link
                      and replies on existing threads will close (all feedback
                      stays saved).
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="regenerate-share-link-confirm"
                        disabled={mutating || Boolean(disabledReason)}
                        onClick={() => void handleCreateOrReplace(true)}
                        className="cursor-pointer rounded-md bg-[#129472] px-2.5 py-1 text-[11px] font-medium text-white hover:opacity-90 disabled:opacity-50"
                      >
                        {mutating ? "Replacing…" : "Replace link"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : confirmAction === "revoke" ? (
                  <div className="flex w-full items-center justify-between gap-2 rounded-lg border border-[#F5C6D2] bg-[#FDEBF0]/60 px-3 py-2 text-xs">
                    <span className="text-[#A83353]">
                      Revoke public access? Existing feedback will be preserved.
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        data-testid="revoke-share-link-confirm"
                        disabled={mutating}
                        onClick={() => void handleRevoke(activeLink.id)}
                        className="cursor-pointer rounded-md bg-[#D44466] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#B83252] disabled:opacity-50"
                      >
                        {mutating ? "Revoking…" : "Confirm revoke"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="cursor-pointer rounded-md border border-border bg-background px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                ) : (
                  <>
                    <button
                      type="button"
                      data-testid="regenerate-share-link"
                      disabled={Boolean(disabledReason)}
                      onClick={() => setConfirmAction("replace")}
                      title="Generate a fresh URL and invalidate the current one (keeps collected feedback)"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RefreshCw className="size-3" />
                      New link URL
                    </button>
                    <button
                      type="button"
                      data-testid="revoke-share-link"
                      onClick={() => setConfirmAction("revoke")}
                      title="Revoke public access (preserves collected comments)"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:border-[#F5C6D2] hover:bg-[#FDEBF0] hover:text-[#D44466]"
                    >
                      <Ban className="size-3" />
                      Revoke link
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div
              data-testid="no-active-share-link"
              className="flex flex-col items-center py-4 text-center"
            >
              {disabledReason ? (
                <p className="text-xs text-[#D44466]">{disabledReason}</p>
              ) : (
                <>
                  <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                    {state?.hasRevokedLink
                      ? "Your previous review link was revoked. Existing feedback is preserved, and you can generate a fresh link whenever you’re ready."
                      : "No review link yet. Create one to share this article with one person or a group."}
                  </p>
                  <button
                    type="button"
                    data-testid="create-share-link-button"
                    disabled={creating}
                    onClick={() => void handleCreateOrReplace(false)}
                    className="mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <Link2 className="size-3.5" />
                    {creating
                      ? "Creating…"
                      : state?.hasRevokedLink
                        ? "Create new review link"
                        : "Create review link"}
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        {onOpenFeedbackPage && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3">
            <span className="text-xs text-muted-foreground">
              {totalOpen > 0
                ? `${totalOpen} open reviewer ${totalOpen === 1 ? "comment" : "comments"}`
                : state && state.totalReviewers > 0
                  ? `${state.totalReviewers} ${state.totalReviewers === 1 ? "reviewer" : "reviewers"} · all resolved`
                  : "Review all participants on one page"}
            </span>
            <button
              type="button"
              data-testid="open-feedback-page-from-modal"
              onClick={() => {
                onClose();
                onOpenFeedbackPage();
              }}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
            >
              <MessageSquareText className="size-3.5 text-[#4F46E5]" />
              Review feedback
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
