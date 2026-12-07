"use client";

import type { SaveStatus } from "@/lib/document/use-document-sync";
import { cn } from "@/lib/utils";

/**
 * Shared quiet autosave / error / conflict status indicator used in both the
 * main editor top bar and the feedback side-by-side workspace.
 */
export function SaveStatusIndicator({
  saveStatus,
  onRetrySave,
  onConflictLoadLatest,
  onConflictKeepMine,
  className,
}: {
  saveStatus: SaveStatus;
  onRetrySave?: () => void;
  onConflictLoadLatest?: () => void;
  onConflictKeepMine?: () => void;
  className?: string;
}) {
  const isAlert =
    saveStatus === "error" ||
    saveStatus === "expired" ||
    saveStatus === "conflict";

  return (
    <span
      data-testid="save-status"
      title={
        saveStatus === "conflict"
          ? "This document was edited in another tab or session. Your draft is preserved here and in Version History."
          : undefined
      }
      className={cn(
        "shrink-0 text-[11px] transition-opacity",
        isAlert ? "text-[#D44466]" : "text-muted-foreground/65 max-sm:hidden",
        className,
      )}
    >
      {saveStatus === "saving" ? (
        "Saving…"
      ) : saveStatus === "conflict" ? (
        <>
          Updated elsewhere
          {onConflictLoadLatest && (
            <>
              {" — "}
              <button
                type="button"
                data-testid="conflict-load-latest"
                onClick={onConflictLoadLatest}
                className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              >
                Load latest
              </button>
            </>
          )}
          {onConflictKeepMine && (
            <>
              {" · "}
              <button
                type="button"
                data-testid="conflict-keep-mine"
                onClick={onConflictKeepMine}
                className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              >
                Keep mine
              </button>
            </>
          )}
        </>
      ) : saveStatus === "expired" ? (
        <>
          Signed out —{" "}
          <a
            href="/login"
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:text-foreground"
          >
            Sign in
          </a>
        </>
      ) : saveStatus === "error" ? (
        <>
          Save failed
          {onRetrySave && (
            <>
              {" — "}
              <button
                type="button"
                data-testid="retry-save-button"
                onClick={onRetrySave}
                className="cursor-pointer underline underline-offset-2 hover:text-foreground"
              >
                Retry
              </button>
            </>
          )}
        </>
      ) : (
        "Saved"
      )}
    </span>
  );
}
