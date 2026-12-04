"use client";

import { useCallback, useEffect, useState } from "react";
import type { Value } from "platejs";
import { RotateCcw, X } from "lucide-react";
import type {
  DocumentRevisionSummary,
  RevisionReason,
} from "@/lib/document/storage";
import { extractRevisionHeader } from "@/lib/document/api";
import { cn } from "@/lib/utils";

const REASON_LABELS: Record<RevisionReason, string> = {
  autosave: "Autosave",
  shrink: "Before large change",
  assistant: "Before AI edit",
  restore: "Before restore",
  conflict: "Conflict snapshot",
};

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
 * Lightweight modal listing saved snapshots for the active document with a
 * readable preview and one-click restore. Restoring creates its own snapshot
 * of the current text first, so every restore is undoable through History.
 */
export function DocumentHistoryModal({
  docId,
  docTitle,
  useTempStorage,
  onClose,
  onBeforeRestore,
  onRestored,
}: {
  docId: string;
  docTitle: string;
  useTempStorage: boolean;
  onClose: () => void;
  onBeforeRestore?: () => Promise<void>;
  onRestored: (doc: Value, revision: string) => void;
}) {
  const [revisions, setRevisions] = useState<DocumentRevisionSummary[]>([]);
  const [loadingList, setLoadingList] = useState(true);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [previewText, setPreviewText] = useState<string>("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const buildUrl = useCallback(
    (revisionId?: number) => {
      const params = new URLSearchParams({ id: docId });
      if (useTempStorage) params.set("tmp", "true");
      if (revisionId !== undefined) {
        params.set("revisionId", String(revisionId));
      }
      return `/api/document/revisions?${params.toString()}`;
    },
    [docId, useTempStorage],
  );

  // Close on Escape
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

  // Load revision list on mount
  useEffect(() => {
    let cancelled = false;
    setLoadingList(true);
    setError(null);

    fetch(buildUrl(), { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { revisions: DocumentRevisionSummary[] };
      })
      .then((body) => {
        if (cancelled) return;
        const list = body.revisions ?? [];
        setRevisions(list);
        setSelectedId(list.length > 0 ? list[0].id : null);
      })
      .catch(() => {
        if (!cancelled) setError("Could not load version history.");
      })
      .finally(() => {
        if (!cancelled) setLoadingList(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buildUrl]);

  // Load selected revision's full readable text
  useEffect(() => {
    if (selectedId === null) {
      setPreviewText("");
      return;
    }

    let cancelled = false;
    setLoadingPreview(true);

    fetch(buildUrl(selectedId), { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return (await res.json()) as { revision: { text: string } };
      })
      .then((body) => {
        if (!cancelled) setPreviewText(body.revision.text);
      })
      .catch(() => {
        if (!cancelled) setPreviewText("");
      })
      .finally(() => {
        if (!cancelled) setLoadingPreview(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buildUrl, selectedId]);

  const handleRestore = async () => {
    if (selectedId === null || restoring) return;
    setRestoring(true);
    setError(null);
    try {
      await onBeforeRestore?.();
      const res = await fetch(buildUrl(), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revisionId: selectedId }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { doc: Value };
      onRestored(body.doc, extractRevisionHeader(res.headers));
      onClose();
    } catch {
      setError("Failed to restore that version. Please try again.");
    } finally {
      setRestoring(false);
    }
  };

  const selectedSummary =
    revisions.find((r) => r.id === selectedId) ?? null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Version history"
      data-testid="history-modal"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={onClose}
    >
      <div
        className="flex h-[min(78vh,640px)] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-border bg-background shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              Version history — {docTitle}
            </h2>
            <p className="text-xs text-muted-foreground">
              Snapshots are saved automatically before AI edits, large changes,
              and periodic autosaves.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close version history"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        {error && (
          <div className="border-b border-border bg-destructive/10 px-4 py-2 text-xs text-destructive">
            {error}
          </div>
        )}

        {/* Body */}
        {loadingList ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">
            Loading history…
          </div>
        ) : revisions.length === 0 ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-1 px-6 text-center">
            <p className="text-sm font-medium text-foreground">
              No saved versions yet
            </p>
            <p className="max-w-sm text-xs text-muted-foreground">
              As you edit this document, Wale saves snapshots automatically
              before AI edits, large changes, and every 10 minutes.
            </p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            {/* Revision list */}
            <div
              data-testid="history-revision-list"
              className="w-64 max-sm:w-full max-sm:max-h-40 shrink-0 overflow-y-auto border-r border-border py-1"
            >
              {revisions.map((rev) => {
                const isSelected = rev.id === selectedId;
                return (
                  <button
                    key={rev.id}
                    type="button"
                    data-testid="history-revision-item"
                    data-revision-id={rev.id}
                    data-revision-reason={rev.reason}
                    onClick={() => setSelectedId(rev.id)}
                    className={cn(
                      "flex w-full cursor-pointer flex-col gap-1 border-b border-border/50 px-3 py-2.5 text-left transition-colors",
                      isSelected
                        ? "bg-accent text-accent-foreground"
                        : "hover:bg-accent/50",
                    )}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {formatTimestamp(rev.createdAt)}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {rev.charCount.toLocaleString()} chars
                      </span>
                    </div>
                    <span className="w-fit rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                      {REASON_LABELS[rev.reason]}
                    </span>
                    {rev.preview && (
                      <p className="line-clamp-2 text-[11px] text-muted-foreground">
                        {rev.preview}
                      </p>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Preview pane */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              <div
                data-testid="history-preview"
                className="flex-1 overflow-y-auto p-5 text-sm leading-relaxed whitespace-pre-wrap text-foreground"
              >
                {loadingPreview ? (
                  <span className="text-muted-foreground">Loading preview…</span>
                ) : previewText.trim().length > 0 ? (
                  previewText
                ) : (
                  <span className="italic text-muted-foreground">
                    (Empty document)
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between border-t border-border px-4 py-2.5">
                <span className="text-xs text-muted-foreground">
                  {selectedSummary
                    ? `${REASON_LABELS[selectedSummary.reason]} · ${selectedSummary.charCount.toLocaleString()} characters`
                    : ""}
                </span>
                <button
                  type="button"
                  data-testid="restore-revision-button"
                  disabled={selectedId === null || restoring}
                  onClick={handleRestore}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-[#129472] px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <RotateCcw className="size-3.5" aria-hidden="true" />
                  {restoring ? "Restoring…" : "Restore this version"}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
