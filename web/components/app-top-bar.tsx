"use client";

import {
  History,
  ListChecks,
  LogOut,
  MessageSquare,
  MessageSquareOff,
  Settings,
  Share2,
  Users,
} from "lucide-react";
import { WaleLogo } from "@/components/wale-logo";
import type { SaveStatus } from "@/lib/document/use-document-sync";
import type { DocumentWordStats } from "@/lib/document/word-count";
import { cn } from "@/lib/utils";

/**
 * VS Code-inspired pane icon: rounded frame with left or right panel section
 * filled when open and outlined when collapsed.
 */
function SidebarPaneIcon({
  side,
  active,
}: {
  side: "left" | "right";
  active: boolean;
}) {
  return (
    <svg
      viewBox="0 0 18 16"
      fill="none"
      aria-hidden="true"
      className="size-[17px]"
    >
      <rect
        x="1.25"
        y="1.25"
        width="15.5"
        height="13.5"
        rx="2.75"
        stroke="currentColor"
        strokeWidth="1.4"
      />
      {side === "left" ? (
        active ? (
          <path
            d="M1.25 4C1.25 2.48122 2.48122 1.25 4 1.25H6.5V14.75H4C2.48122 14.75 1.25 13.5188 1.25 12V4Z"
            fill="currentColor"
          />
        ) : (
          <line
            x1="6.5"
            y1="1.5"
            x2="6.5"
            y2="14.5"
            stroke="currentColor"
            strokeWidth="1.4"
          />
        )
      ) : active ? (
        <path
          d="M11.5 1.25H14C15.5188 1.25 16.75 2.48122 16.75 4V12C16.75 13.5188 15.5188 14.75 14 14.75H11.5V1.25Z"
          fill="currentColor"
        />
      ) : (
        <line
          x1="11.5"
          y1="1.5"
          x2="11.5"
          y2="14.5"
          stroke="currentColor"
          strokeWidth="1.4"
        />
      )}
    </svg>
  );
}

const READING_WPM = 225;

function formatWordCountDisplay(
  stats: DocumentWordStats,
  selectionStats?: DocumentWordStats | null,
): { label: string; tooltip: string } {
  const totalWords = stats.words.toLocaleString();
  const totalChars = stats.characters.toLocaleString();
  const wordUnit = stats.words === 1 ? "word" : "words";
  const charUnit = stats.characters === 1 ? "character" : "characters";
  const readingNote =
    stats.words > 0
      ? ` · ~${Math.max(1, Math.ceil(stats.words / READING_WPM))} min read`
      : "";

  if (selectionStats && selectionStats.words > 0) {
    const selectedWords = selectionStats.words.toLocaleString();
    const selectedChars = selectionStats.characters.toLocaleString();
    return {
      label: `${selectedWords} / ${totalWords} ${wordUnit}`,
      tooltip: `${selectedWords} of ${totalWords} ${wordUnit} selected · ${selectedChars} of ${totalChars} ${charUnit}${readingNote}`,
    };
  }

  return {
    label: `${totalWords} ${wordUnit}`,
    tooltip: `${totalWords} ${wordUnit} · ${totalChars} ${charUnit}${readingNote}`,
  };
}

/**
 * Persistent top application bar inspired by VS Code's title bar.
 * Houses the document identity on the left and unified layout panel toggles
 * on the right, giving the app one consistent place for workspace chrome.
 */
export function AppTopBar({
  title,
  saveStatus,
  wordStats,
  selectionWordStats,
  leftOpen,
  rightOpen,
  onToggleLeft,
  onToggleRight,
  taskCount,
  commentCount = 0,
  commentsOpen,
  onToggleComments,
  feedbackCount = 0,
  feedbackDisabled = false,
  onOpenFeedback,
  onOpenShare,
  onRetrySave,
  onConflictLoadLatest,
  onConflictKeepMine,
  onOpenHistory,
  onOpenSettings,
}: {
  title?: string;
  saveStatus?: SaveStatus;
  wordStats?: DocumentWordStats;
  selectionWordStats?: DocumentWordStats | null;
  leftOpen: boolean;
  rightOpen: boolean;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  taskCount?: number;
  commentCount?: number;
  commentsOpen?: boolean;
  onToggleComments?: () => void;
  feedbackCount?: number;
  feedbackDisabled?: boolean;
  onOpenFeedback?: () => void;
  onOpenShare?: () => void;
  onRetrySave?: () => void;
  onConflictLoadLatest?: () => void;
  onConflictKeepMine?: () => void;
  onOpenHistory?: () => void;
  onOpenSettings?: () => void;
}) {
  const wordDisplay = wordStats
    ? formatWordCountDisplay(wordStats, selectionWordStats)
    : null;
  return (
    <header
      data-testid="app-top-bar"
      className="flex h-10 max-lg:h-12 max-lg:px-2 shrink-0 items-center justify-between border-b border-border bg-background px-3 select-none"
    >
      {/* Left: brand + active document title + quiet autosave indicator */}
      <div className="flex min-w-0 items-center gap-2 text-sm">
        <span className="inline-flex items-center gap-1.5 font-semibold tracking-tight text-foreground">
          <WaleLogo className="size-5 shadow-2xs" />
          <span className="max-lg:hidden">Wale</span>
        </span>
        {title && (
          <>
            <span className="max-lg:hidden text-muted-foreground/45">/</span>
            <span className="truncate text-muted-foreground" title={title}>
              {title}
            </span>
            {saveStatus && (
              <span
                data-testid="save-status"
                title={
                  saveStatus === "conflict"
                    ? "This document was edited in another tab or session. Your draft is preserved here and in Version History."
                    : undefined
                }
                className={cn(
                  "shrink-0 text-[11px] transition-opacity max-lg:mr-1",
                  saveStatus === "error" ||
                    saveStatus === "expired" ||
                    saveStatus === "conflict"
                    ? "text-[#D44466]"
                    : "text-muted-foreground/65 max-sm:hidden",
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
            )}
          </>
        )}
      </div>

      {/* Right: always-visible word count + VS Code-style layout controls */}
      <div
        role="group"
        aria-label="Layout controls"
        className="flex shrink-0 items-center gap-1 max-lg:gap-0 max-lg:[&_button]:size-10 max-lg:[&_svg]:size-[18px]"
      >
        {wordDisplay && (
          <>
            <span
              data-testid="word-count"
              title={wordDisplay.tooltip}
              aria-label={wordDisplay.tooltip}
              className="max-lg:hidden shrink-0 pr-1 text-[11px] tabular-nums text-muted-foreground/80"
            >
              {wordDisplay.label}
            </span>
            <span
              aria-hidden="true"
              className="max-lg:hidden mx-1 h-4 w-px bg-border"
            />
          </>
        )}

        {taskCount !== undefined && (
          <button
            type="button"
            popoverTarget="article-checklist"
            aria-label={`Checklist (${taskCount} open)`}
            title="Article checklist"
            className="relative flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground lg:gap-1 lg:px-1.5"
          >
            <ListChecks className="size-4" />
            {taskCount > 0 && (
              <span className="min-w-4 rounded-full bg-[#A83353] px-1 text-[10px] leading-4 text-white max-lg:absolute max-lg:top-0 max-lg:right-0">
                {taskCount}
              </span>
            )}
          </button>
        )}

        {onToggleComments && (
          <button
            type="button"
            data-testid="comments-toggle-button"
            aria-label={`Comments (${commentCount})`}
            aria-pressed={commentsOpen}
            title={commentsOpen ? "Hide comments" : "Show comments"}
            onClick={onToggleComments}
            className={cn(
              "relative flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground max-lg:aria-pressed:bg-accent lg:gap-1 lg:px-1.5",
              commentsOpen ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {commentsOpen ? (
              <MessageSquare className="size-[15px]" aria-hidden="true" />
            ) : (
              <>
                <MessageSquare
                  className="size-[15px] lg:hidden"
                  aria-hidden="true"
                />
                <MessageSquareOff
                  className="size-[15px] max-lg:hidden"
                  aria-hidden="true"
                />
              </>
            )}
            {commentCount > 0 && (
              <span
                className={cn(
                  "min-w-4 rounded-full px-1 text-[10px] leading-4 text-white max-lg:absolute max-lg:top-0 max-lg:right-0",
                  commentsOpen
                    ? "bg-[#A83353]"
                    : "bg-[#A83353] lg:bg-muted-foreground/65",
                )}
              >
                {commentCount}
              </span>
            )}
          </button>
        )}

        {onOpenShare && (
          <button
            type="button"
            data-testid="share-button"
            onClick={onOpenShare}
            aria-label="Share for review"
            title="Share read-only review copy"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Share2 className="size-[15px]" aria-hidden="true" />
          </button>
        )}

        {onOpenFeedback && (
          <button
            type="button"
            data-testid="feedback-button"
            disabled={feedbackDisabled}
            onClick={onOpenFeedback}
            aria-label={`Reviewer feedback (${feedbackCount} open)`}
            title={
              feedbackDisabled
                ? "Finish reviewing AI edits before leaving the editor"
                : "Review external comments"
            }
            className="relative flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 lg:gap-1 lg:px-1.5"
          >
            <Users className="size-[15px]" aria-hidden="true" />
            {feedbackCount > 0 && (
              <span
                data-testid="feedback-count-badge"
                className="min-w-4 rounded-full bg-[#4F46E5] px-1 text-[10px] leading-4 text-white max-lg:absolute max-lg:top-0 max-lg:right-0"
              >
                {feedbackCount}
              </span>
            )}
          </button>
        )}

        {onOpenHistory && (
          <button
            type="button"
            data-testid="history-button"
            onClick={onOpenHistory}
            aria-label="Version history"
            title="Version history"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <History className="size-[15px]" aria-hidden="true" />
          </button>
        )}

        <button
          type="button"
          onClick={onToggleLeft}
          aria-pressed={leftOpen}
          aria-label="Toggle documents panel"
          title={`${leftOpen ? "Hide" : "Show"} documents panel (⌘⇧B)`}
          className={cn(
            "flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
            leftOpen ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <SidebarPaneIcon side="left" active={leftOpen} />
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          aria-pressed={rightOpen}
          aria-label="Toggle assistant panel"
          title={`${rightOpen ? "Hide" : "Show"} assistant panel (⌘⌥B)`}
          className={cn(
            "flex size-7 cursor-pointer items-center justify-center rounded-md transition-colors hover:bg-accent hover:text-foreground",
            !title && "max-lg:hidden",
            rightOpen ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <SidebarPaneIcon side="right" active={rightOpen} />
        </button>

        <span
          aria-hidden="true"
          className="max-lg:hidden mx-1 h-4 w-px bg-border"
        />

        {onOpenSettings && (
          <button
            type="button"
            data-testid="settings-button"
            onClick={onOpenSettings}
            aria-label="Settings"
            title="Settings"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <Settings className="size-[15px]" aria-hidden="true" />
          </button>
        )}

        <form method="post" action="/api/auth/logout">
          <button
            type="submit"
            data-testid="sign-out-button"
            aria-label="Sign out"
            title="Sign out"
            className="flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <LogOut className="size-[15px]" aria-hidden="true" />
          </button>
        </form>
      </div>
    </header>
  );
}
