"use client";

import { useEffect, useRef } from "react";
import { Trash2, X } from "lucide-react";

/**
 * Confirmation dialog for permanently deleting one reviewer's copy and all of
 * their comments. Deletion destroys someone else's work, so the dialog spells
 * out exactly what will be lost and focuses Cancel by default so a stray
 * Enter keypress can't confirm it.
 */
export function DeleteReviewerDialog({
  reviewerName,
  openCount,
  resolvedCount,
  deleting,
  error,
  onConfirm,
  onCancel,
}: {
  reviewerName: string;
  openCount: number;
  resolvedCount: number;
  deleting: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);
  const totalComments = openCount + resolvedCount;

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  // Escape dismisses, unless a delete request is already in flight.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !deleting) {
        e.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [deleting, onCancel]);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-reviewer-title"
      aria-describedby="delete-reviewer-description"
      data-testid="delete-reviewer-dialog"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={() => {
        if (!deleting) onCancel();
      }}
    >
      <div
        className="w-full max-w-sm overflow-hidden rounded-xl border border-border bg-background shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start gap-3 px-5 pt-5">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[#FDEBF0] text-[#D44466]">
            <Trash2 className="size-4" />
          </div>
          <div className="min-w-0 flex-1">
            <h2
              id="delete-reviewer-title"
              className="text-sm font-semibold text-foreground"
            >
              Delete {reviewerName}’s review?
            </h2>
            <p
              id="delete-reviewer-description"
              className="mt-1 text-xs leading-relaxed text-muted-foreground"
            >
              This permanently deletes their review copy and{" "}
              <strong className="font-medium text-foreground">
                {totalComments === 1
                  ? "1 comment"
                  : `all ${totalComments} comments`}
              </strong>
              {totalComments > 0 && (
                <>
                  {" "}
                  ({openCount} open, {resolvedCount} done)
                </>
              )}
              . Other reviewers and your document are not affected. This can’t
              be undone.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={deleting}
            aria-label="Close"
            className="flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50"
          >
            <X className="size-4" />
          </button>
        </div>

        {error && (
          <p className="mx-5 mt-3 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">
            {error}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2 border-t border-border bg-muted/30 px-5 py-3">
          <button
            ref={cancelRef}
            type="button"
            onClick={onCancel}
            disabled={deleting}
            className="cursor-pointer rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            data-testid="delete-reviewer-copy-confirm"
            onClick={onConfirm}
            disabled={deleting}
            className="cursor-pointer rounded-md bg-[#D44466] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#B83252] disabled:opacity-50"
          >
            {deleting ? "Deleting…" : "Delete review"}
          </button>
        </div>
      </div>
    </div>
  );
}
