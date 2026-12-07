"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Ban,
  Check,
  Copy,
  ExternalLink,
  Link2,
  MessageSquareText,
  Trash2,
  X,
} from "lucide-react";
import type { ShareLinkSummary } from "@/lib/share/types";
import { cn } from "@/lib/utils";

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
 * Owner modal for creating and managing frozen read-only share links for the
 * active document. Each reviewer opening a link gets their own isolated comment
 * space, and all feedback can be reviewed together on `/d/[docId]/feedback`.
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
  const [links, setLinks] = useState<ShareLinkSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadLinks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ docId });
      const res = await fetch(`/api/share-links?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { links: ShareLinkSummary[] };
      setLinks(body.links ?? []);
    } catch {
      setError("Could not load share links.");
    } finally {
      setLoading(false);
    }
  }, [docId]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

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

  const copyLink = async (link: ShareLinkSummary) => {
    try {
      await navigator.clipboard.writeText(link.shareUrl);
      setCopiedId(link.id);
      setTimeout(() => {
        setCopiedId((curr) => (curr === link.id ? null : curr));
      }, 2000);
    } catch {
      // Fallback if clipboard API is unavailable
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (creating || disabledReason) return;
    setCreating(true);
    setError(null);
    try {
      await onBeforeCreate?.();
      const res = await fetch(`/api/share-links`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          docId,
          label: label.trim() || undefined,
        }),
      });
      const body = (await res.json()) as {
        link?: ShareLinkSummary;
        error?: string;
      };
      if (!res.ok || !body.link) {
        setError(body.error ?? "Failed to create share link.");
        return;
      }
      setLinks((prev) => [body.link!, ...prev]);
      setLabel("");
      void copyLink(body.link);
    } catch {
      setError("Could not save current edits before creating a share link.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (linkId: string) => {
    if (revokingId) return;
    setRevokingId(linkId);
    setError(null);
    try {
      const res = await fetch(`/api/share-links/${linkId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revoke: true }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { link: ShareLinkSummary };
      setLinks((prev) =>
        prev.map((l) => (l.id === body.link.id ? body.link : l)),
      );
      setConfirmRevokeId(null);
    } catch {
      setError("Failed to revoke share link.");
    } finally {
      setRevokingId(null);
    }
  };

  const handleDelete = async (linkId: string) => {
    if (deletingId) return;
    setDeletingId(linkId);
    setError(null);
    try {
      const res = await fetch(`/api/share-links/${linkId}`, {
        method: "DELETE",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setLinks((prev) => prev.filter((l) => l.id !== linkId));
      setConfirmDeleteId(null);
    } catch {
      setError("Failed to delete review link.");
    } finally {
      setDeletingId(null);
    }
  };

  const totalOpen = links.reduce((sum, l) => sum + l.openCount, 0);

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
        className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border bg-background shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              Share for review — {docTitle}
            </h2>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Stays live with your latest saved edits until a reviewer posts the
              first comment, then locks in place. Reviewers enter their name (no
              account needed) and each sees only their own comments.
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

        {/* Create new snapshot form */}
        <form
          onSubmit={handleCreate}
          className="border-b border-border bg-muted/25 px-5 py-3.5"
        >
          {disabledReason ? (
            <p className="text-xs text-[#D44466]">{disabledReason}</p>
          ) : (
            <div className="flex items-center gap-2">
              <input
                type="text"
                autoFocus
                data-testid="share-link-label-input"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                maxLength={100}
                placeholder="Private label (optional, e.g. Draft 1 for Phil)"
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-[#129472] focus:outline-none"
              />
              <button
                type="submit"
                data-testid="create-share-link-button"
                disabled={creating}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Link2 className="size-3.5" />
                {creating ? "Creating…" : "Create review link"}
              </button>
            </div>
          )}
        </form>

        {error && (
          <div className="border-b border-border bg-destructive/10 px-5 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        {/* Existing links */}
        <div className="flex-1 overflow-y-auto px-5 py-3">
          {loading ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              Loading share links…
            </p>
          ) : links.length === 0 ? (
            <p className="py-6 text-center text-xs text-muted-foreground">
              No review links yet. Create one above to share a read-only link
              for this article.
            </p>
          ) : (
            <ul data-testid="share-links-list" className="space-y-2.5">
              {links.map((link) => {
                const isRevoked = link.revokedAt !== null;
                const isLocked = link.lockedAt !== null;
                const isCopied = copiedId === link.id;
                return (
                  <li
                    key={link.id}
                    data-testid={`share-link-item-${link.id}`}
                    data-revoked={isRevoked}
                    data-locked={isLocked}
                    className={cn(
                      "rounded-lg border border-border p-3",
                      isRevoked && "bg-muted/35 opacity-75",
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-xs font-medium text-foreground">
                            {link.label || `Review link · ${formatTimestamp(link.createdAt)}`}
                          </span>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium",
                              isRevoked
                                ? "bg-muted text-muted-foreground"
                                : isLocked
                                  ? "bg-[#EEF2FF] text-[#3647A8]"
                                  : "bg-[#E3F7F0] text-[#0E6E54]",
                            )}
                          >
                            {isRevoked ? "Revoked" : isLocked ? "Locked" : "Live"}
                          </span>
                        </div>
                        <p
                          suppressHydrationWarning
                          className="mt-0.5 text-[11px] text-muted-foreground"
                        >
                          {isLocked ? (
                            <>
                              Locked {formatTimestamp(link.lockedAt!)} ·{" "}
                              {link.participantCount}{" "}
                              {link.participantCount === 1
                                ? "reviewer"
                                : "reviewers"}{" "}
                              · {link.openCount} open
                              {link.resolvedCount > 0
                                ? `, ${link.resolvedCount} resolved`
                                : ""}
                            </>
                          ) : isRevoked ? (
                            <>
                              Created {formatTimestamp(link.createdAt)} · Revoked
                              before feedback
                            </>
                          ) : (
                            <>
                              Created {formatTimestamp(link.createdAt)} · Waiting
                              for first comment
                            </>
                          )}
                        </p>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        {confirmDeleteId === link.id ? (
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              data-testid={`delete-share-link-confirm-${link.id}`}
                              disabled={deletingId === link.id}
                              onClick={() => void handleDelete(link.id)}
                              className="cursor-pointer rounded-md bg-[#D44466] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#B83252] disabled:opacity-50"
                            >
                              {deletingId === link.id
                                ? "Deleting…"
                                : "Confirm delete"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <>
                            {!isRevoked && (
                              <>
                                <button
                                  type="button"
                                  data-testid={`copy-share-link-${link.id}`}
                                  onClick={() => void copyLink(link)}
                                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                                >
                                  {isCopied ? (
                                    <>
                                      <Check className="size-3 text-[#129472]" />
                                      Copied
                                    </>
                                  ) : (
                                    <>
                                      <Copy className="size-3" />
                                      Copy link
                                    </>
                                  )}
                                </button>
                                {confirmRevokeId === link.id ? (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      data-testid={`revoke-share-link-confirm-${link.id}`}
                                      disabled={revokingId === link.id}
                                      onClick={() => void handleRevoke(link.id)}
                                      className="cursor-pointer rounded-md bg-[#D44466] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#B83252] disabled:opacity-50"
                                    >
                                      {revokingId === link.id
                                        ? "Revoking…"
                                        : "Confirm revoke"}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRevokeId(null)}
                                      className="cursor-pointer rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                ) : (
                                  <button
                                    type="button"
                                    data-testid={`revoke-share-link-${link.id}`}
                                    disabled={revokingId === link.id}
                                    onClick={() => {
                                      setConfirmDeleteId(null);
                                      setConfirmRevokeId(link.id);
                                    }}
                                    title="Revoke public access (preserves collected comments)"
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#F5C6D2] hover:bg-[#FDEBF0] hover:text-[#D44466] disabled:opacity-50"
                                  >
                                    <Ban className="size-3" />
                                    Revoke
                                  </button>
                                )}
                              </>
                            )}
                            {confirmRevokeId !== link.id && (
                              <button
                                type="button"
                                data-testid={`delete-share-link-${link.id}`}
                                disabled={deletingId === link.id}
                                onClick={() => {
                                  setConfirmRevokeId(null);
                                  setConfirmDeleteId(link.id);
                                }}
                                title="Delete review snapshot and its comments"
                                aria-label="Delete review"
                                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:border-[#F5C6D2] hover:bg-[#FDEBF0] hover:text-[#D44466] disabled:opacity-50"
                              >
                                <Trash2 className="size-3" />
                                {isRevoked && <span>Delete</span>}
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {!isRevoked && (
                      <div className="mt-2 flex items-center gap-1.5 rounded bg-muted/50 px-2 py-1">
                        <code
                          data-testid={`share-link-url-${link.id}`}
                          className="min-w-0 flex-1 truncate font-mono text-[11px] text-muted-foreground"
                        >
                          {link.shareUrl}
                        </code>
                        <a
                          href={link.shareUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          title="Open reviewer view in new tab"
                          className="shrink-0 text-muted-foreground hover:text-foreground"
                        >
                          <ExternalLink className="size-3" />
                        </a>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Footer */}
        {onOpenFeedbackPage && (
          <div className="flex items-center justify-between border-t border-border px-5 py-3">
            <span className="text-xs text-muted-foreground">
              {totalOpen > 0
                ? `${totalOpen} open reviewer ${totalOpen === 1 ? "comment" : "comments"}`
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
