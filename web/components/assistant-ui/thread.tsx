import { WalkthroughCard, WalkthroughContext } from "./walkthrough";
import { WALKTHROUGH_TOOL } from "@/lib/assistant/walkthrough";
import { MarkdownText } from "@/components/assistant-ui/markdown-text";
import {
  type AssistantModelTier,
  formatShortModelName,
} from "@/lib/assistant/model-ids";
import { cn } from "@/lib/utils";
import {
  ActionBarPrimitive,
  AuiIf,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  type ReasoningMessagePartComponent,
  ThreadPrimitive,
  type ToolCallMessagePartComponent,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import {
  AlertCircleIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  FileDiffIcon,
  FilePlus2Icon,
  FileTextIcon,
  FolderOpenIcon,
  GlobeIcon,
  ListChecksIcon,
  ListPlusIcon,
  LoaderIcon,
  MapIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  SquareIcon,
  TextSelectIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import {
  type FC,
  type PropsWithChildren,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PersistedChatThread } from "@/lib/assistant/chat-session";
import type { AssistantSkill } from "@/lib/settings/types";

/**
 * Two-button tier toggle for switching between the configured Fast workhorse
 * model and Deep strategic model without sifting through a huge model list.
 */
const ModelTierToggle: FC<{
  tier: AssistantModelTier;
  fastModelId: string;
  deepModelId: string;
  onTierChange: (tier: AssistantModelTier) => void;
  onOpenSettings?: () => void;
  usageIndicator?: ReactNode;
}> = ({
  tier,
  fastModelId,
  deepModelId,
  onTierChange,
  onOpenSettings,
  usageIndicator,
}) => {
  const fastName = formatShortModelName(fastModelId);
  const deepName = formatShortModelName(deepModelId);

  return (
    // `relative` anchors the spend popover to this whole row rather than the
    // narrow pill, so it fits inside the panel even at its 360px minimum.
    <div className="relative flex items-center gap-1.5">
      <div
        role="radiogroup"
        aria-label="Assistant model tier"
        className="grid flex-1 grid-cols-2 gap-1 rounded-xl border border-border bg-muted/60 p-1"
      >
        <button
          type="button"
          role="radio"
          aria-checked={tier === "fast"}
          data-testid="model-tier-fast"
          data-model-id={fastModelId}
          onClick={() => onTierChange("fast")}
          title={`Fast model: ${fastModelId} — Everyday edits, grammar, tightening, and margin comments`}
          className={cn(
            "flex min-w-0 cursor-pointer flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition-all",
            tier === "fast"
              ? "bg-background text-foreground shadow-2xs ring-1 ring-border"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="flex items-center gap-1 text-xs font-medium leading-tight">
            <ZapIcon
              className={cn(
                "size-3 shrink-0",
                tier === "fast" ? "text-[#129472]" : "text-muted-foreground/80",
              )}
              aria-hidden="true"
            />
            <span>Fast</span>
          </span>
          <span className="mt-0.5 block w-full truncate text-[10px] leading-tight text-muted-foreground">
            {fastName}
          </span>
        </button>

        <button
          type="button"
          role="radio"
          aria-checked={tier === "deep"}
          data-testid="model-tier-deep"
          data-model-id={deepModelId}
          onClick={() => onTierChange("deep")}
          title={`Deep model: ${deepModelId} — Structural critique, sequencing, and voice passes`}
          className={cn(
            "flex min-w-0 cursor-pointer flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition-all",
            tier === "deep"
              ? "bg-background text-foreground shadow-2xs ring-1 ring-[#E66A86]/45"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span className="flex items-center gap-1 text-xs font-medium leading-tight">
            <SparklesIcon
              className={cn(
                "size-3 shrink-0",
                tier === "deep" ? "text-[#A83353]" : "text-muted-foreground/80",
              )}
              aria-hidden="true"
            />
            <span>Deep</span>
          </span>
          <span className="mt-0.5 block w-full truncate text-[10px] leading-tight text-muted-foreground">
            {deepName}
          </span>
        </button>
      </div>

      {usageIndicator}

      {onOpenSettings && (
        <button
          type="button"
          data-testid="assistant-model-settings-button"
          onClick={onOpenSettings}
          title="Configure Fast and Deep models in Settings"
          aria-label="Configure models"
          className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-border bg-background text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
        >
          <SettingsIcon className="size-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
};

/**
 * Top bar for the right-side assistant panel, mirroring the left-side Documents
 * header. Houses the per-tab session clear control with a quiet inline confirm
 * so users can wipe the active conversation without accidental loss.
 */
export const AssistantHeader: FC<{
  activeSessionId: string;
  canReset: boolean;
  onResetSession: () => Promise<void>;
  isResetting: boolean;
}> = ({ activeSessionId, canReset, onResetSession, isResetting }) => {
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    setConfirming(false);
  }, [activeSessionId]);

  useEffect(() => {
    if (!canReset) setConfirming(false);
  }, [canReset]);

  useEffect(() => {
    if (!confirming) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirming(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [confirming]);

  const handleConfirm = async () => {
    setConfirming(false);
    await onResetSession();
  };

  return (
    <div
      data-testid="assistant-panel-header"
      className="flex shrink-0 items-center justify-between border-b border-border px-3 py-2"
    >
      <span className="text-sm font-medium text-foreground">Assistant</span>
      {confirming ? (
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => setConfirming(false)}
            disabled={isResetting}
            className="cursor-pointer rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={handleConfirm}
            disabled={isResetting}
            data-testid="confirm-reset-session"
            className="cursor-pointer rounded bg-destructive px-2 py-0.5 text-xs font-medium text-white hover:bg-destructive/90 disabled:pointer-events-none disabled:opacity-40"
          >
            Clear
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirming(true)}
          disabled={!canReset || isResetting}
          data-testid="reset-session-button"
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-40"
          title="Clear this chat session and start fresh"
          aria-label="Clear session"
        >
          <RotateCcwIcon className="size-3.5" />
          Clear
        </button>
      )}
    </div>
  );
};

/**
 * Compact horizontal tab strip for switching between concurrent chat sessions
 * on the current article, adding new tabs, closing tabs, and inline renaming.
 */
export const SessionTabBar: FC<{
  sessions: PersistedChatThread[];
  activeSessionId: string;
  runningSessionIds: ReadonlySet<string>;
  onSelectSession: (sessionId: string) => void;
  onAddSession: () => void;
  onCloseSession: (sessionId: string) => void;
  onRenameSession: (sessionId: string, title: string) => void;
}> = ({
  sessions,
  activeSessionId,
  runningSessionIds,
  onSelectSession,
  onAddSession,
  onCloseSession,
  onRenameSession,
}) => {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingId) {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    }
  }, [editingId]);

  const commitRename = () => {
    if (!editingId) return;
    const id = editingId;
    const next = draftTitle;
    setEditingId(null);
    onRenameSession(id, next);
  };

  return (
    <div
      data-testid="chat-session-tabs"
      role="tablist"
      aria-label="Assistant chat sessions"
      className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-muted/35 px-2 py-1.5"
    >
      {sessions.map((thread) => {
        const isActive = thread.id === activeSessionId;
        const isRunning = runningSessionIds.has(thread.id);
        const isEditing = editingId === thread.id;

        return (
          <div
            key={thread.id}
            role="tab"
            aria-selected={isActive}
            data-testid="chat-session-tab"
            data-session-id={thread.id}
            data-running={isRunning ? "true" : "false"}
            onClick={() => {
              if (!isEditing) onSelectSession(thread.id);
            }}
            onDoubleClick={() => {
              setEditingId(thread.id);
              setDraftTitle(thread.title);
            }}
            title={`${thread.title} (double-click to rename)`}
            className={cn(
              "group flex max-w-[150px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors select-none",
              isActive
                ? "bg-background font-medium text-foreground shadow-2xs ring-1 ring-border"
                : "text-muted-foreground hover:bg-background/60 hover:text-foreground",
            )}
          >
            {isRunning && (
              <span
                aria-hidden="true"
                data-testid="session-tab-running-dot"
                className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary"
              />
            )}
            {isEditing ? (
              <input
                ref={editInputRef}
                type="text"
                value={draftTitle}
                aria-label="Rename chat session"
                data-testid="rename-session-input"
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setDraftTitle(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setEditingId(null);
                  }
                }}
                className="w-24 min-w-0 rounded bg-muted/60 px-1 text-xs text-foreground outline-none ring-1 ring-ring"
              />
            ) : (
              <span className="truncate">{thread.title}</span>
            )}
            {!isEditing && (
              <button
                type="button"
                data-testid="close-session-tab"
                aria-label={`Close ${thread.title}`}
                title="Close session"
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseSession(thread.id);
                }}
                className={cn(
                  "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground/70 transition-colors hover:bg-muted hover:text-foreground",
                  isActive ? "opacity-80" : "opacity-0 group-hover:opacity-100",
                )}
              >
                <XIcon className="size-3" aria-hidden="true" />
              </button>
            )}
          </div>
        );
      })}

      <button
        type="button"
        data-testid="add-session-tab"
        aria-label="New chat tab"
        title="New chat session"
        onClick={onAddSession}
        className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      >
        <PlusIcon className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
};

/**
 * Composes the assistant conversation viewport, welcome state, and composer
 * into one cohesive sidebar UI.
 */
export const Thread: FC<{
  selectionText?: string;
  modelTier: AssistantModelTier;
  fastModelId: string;
  deepModelId: string;
  skills?: ReadonlyArray<AssistantSkill>;
  onModelTierChange: (tier: AssistantModelTier) => void;
  onPrepareSendReview?: (review: boolean) => void;
  isReviewing?: boolean;
  onOpenSettings?: () => void;
  usageIndicator?: ReactNode;
}> = ({
  selectionText,
  modelTier,
  fastModelId,
  deepModelId,
  skills = [],
  onModelTierChange,
  onPrepareSendReview,
  isReviewing = false,
  onOpenSettings,
  usageIndicator,
}) => {
  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root @container flex min-h-0 flex-1 flex-col bg-background"
      style={{
        ["--thread-max-width" as string]: "44rem",
        ["--composer-radius" as string]: "24px",
        ["--composer-padding" as string]: "10px",
      }}
    >
      <ThreadPrimitive.Viewport
        turnAnchor="top"
        className="aui-thread-viewport relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth px-4 pt-4"
      >
        <AuiIf condition={(s) => s.thread.isEmpty}>
          <ThreadWelcome />
        </AuiIf>

        <ThreadPrimitive.Messages
          components={{
            UserMessage,
            EditComposer,
            AssistantMessage,
          }}
        />

        <ThreadPrimitive.ViewportFooter className="aui-thread-viewport-footer sticky bottom-0 mx-auto mt-auto flex w-full max-w-(--thread-max-width) flex-col gap-4 overflow-visible rounded-t-(--composer-radius) bg-background pb-4 md:pb-6">
          <ThreadScrollToBottom />
          <Composer
            selectionText={selectionText}
            skills={skills}
            onPrepareSendReview={onPrepareSendReview}
            isReviewing={isReviewing}
          />
          <div className="px-0.5">
            <ModelTierToggle
              tier={modelTier}
              fastModelId={fastModelId}
              deepModelId={deepModelId}
              onTierChange={onModelTierChange}
              onOpenSettings={onOpenSettings}
              usageIndicator={usageIndicator}
            />
          </div>
        </ThreadPrimitive.ViewportFooter>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

/**
 * Gives the user a quick way to jump back to the latest assistant output when
 * the conversation has scrolled upward.
 */
const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom className="absolute -top-12 z-10 self-center rounded-full border bg-background p-2 shadow-sm hover:bg-accent disabled:invisible">
      <ArrowDownIcon className="size-4" />
    </ThreadPrimitive.ScrollToBottom>
  );
};

/**
 * Empty-state copy shown before the thread has any messages.
 */
const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mx-auto my-auto flex w-full max-w-(--thread-max-width) grow flex-col">
      <div className="aui-thread-welcome-center flex w-full grow flex-col items-center justify-center">
        <div className="aui-thread-welcome-message flex size-full flex-col justify-center px-4">
          <h1 className="font-semibold text-2xl">Hello there!</h1>
          <p className="text-muted-foreground text-xl">
            How can I help you today?
          </p>
        </div>
      </div>
    </div>
  );
};

/**
 * Shows a compact indicator inside the composer when the user has text selected
 * in the editor, so they know the selection will be sent as additional context.
 */
const SelectionChip: FC<{ text: string }> = ({ text }) => {
  const lines = text.split("\n").filter((l) => l.trim().length > 0).length;

  return (
    <div className="flex items-center gap-1.5 rounded-lg bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground">
      <TextSelectIcon className="size-3 shrink-0" />
      <span className="min-w-0 truncate">
        {lines <= 1 ? `"${text}"` : `${lines} lines selected`}
      </span>
    </div>
  );
};

/**
 * Wraps the assistant-ui composer with the local visual styling used in the
 * sidebar and a slash-command skill autocomplete popover.
 */
const Composer: FC<{
  selectionText?: string;
  skills: ReadonlyArray<AssistantSkill>;
  onPrepareSendReview?: (review: boolean) => void;
  isReviewing: boolean;
}> = ({ selectionText, skills, onPrepareSendReview, isReviewing }) => {
  const composerText = useAuiState((s) => s.composer.text);
  const aui = useAui();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [selectionState, setSelectionState] = useState<{
    query: string | null;
    index: number;
  }>({ query: null, index: 0 });
  const [dismissedForText, setDismissedForText] = useState<string | null>(null);

  const slashMatch =
    !isReviewing && skills.length > 0
      ? composerText.match(/^\/([a-z0-9_-]*)$/i)
      : null;
  const slashQuery = slashMatch ? slashMatch[1].toLowerCase() : null;

  const matchingSkills = useMemo(() => {
    if (slashQuery === null) return [];
    if (!slashQuery) return [...skills];
    const prefixMatches: AssistantSkill[] = [];
    const substringMatches: AssistantSkill[] = [];
    for (const skill of skills) {
      const cmd = skill.command.toLowerCase();
      if (cmd.startsWith(slashQuery)) {
        prefixMatches.push(skill);
      } else if (cmd.includes(slashQuery)) {
        substringMatches.push(skill);
      }
    }
    return [...prefixMatches, ...substringMatches];
  }, [skills, slashQuery]);

  // Re-open the popover automatically if the user edits the `/` prefix after
  // dismissing it with Escape.
  useEffect(() => {
    if (dismissedForText !== null && composerText !== dismissedForText) {
      setDismissedForText(null);
    }
  }, [composerText, dismissedForText]);

  const isMenuOpen =
    slashQuery !== null &&
    matchingSkills.length > 0 &&
    dismissedForText !== composerText;
  const rawActiveIndex =
    selectionState.query === slashQuery ? selectionState.index : 0;
  const clampedActiveIndex =
    matchingSkills.length > 0
      ? Math.min(rawActiveIndex, matchingSkills.length - 1)
      : 0;

  useEffect(() => {
    if (!isMenuOpen) return;
    optionRefs.current[clampedActiveIndex]?.scrollIntoView({
      block: "nearest",
    });
  }, [isMenuOpen, clampedActiveIndex]);

  const selectSkill = (skill: AssistantSkill) => {
    const nextText = `/${skill.command} `;
    aui.composer.setText(nextText);
    setDismissedForText(null);
    setSelectionState({ query: null, index: 0 });
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextText.length, nextText.length);
      }
    });
  };

  return (
    <ComposerPrimitive.Root className="aui-composer-root relative flex w-full flex-col">
      {isMenuOpen && (
        <div
          role="listbox"
          aria-label="Slash commands"
          data-testid="skill-autocomplete-menu"
          className="absolute right-0 bottom-full left-0 z-30 mb-2 overflow-hidden rounded-xl border border-border bg-popover shadow-[0_12px_32px_rgba(27,40,56,0.14)]"
        >
          <div className="flex items-center justify-between border-b border-border/70 px-3 py-1.5 text-[11px] font-medium text-muted-foreground">
            <span>Skills</span>
            <span className="text-[10px] font-normal text-muted-foreground/80">
              ↑↓ navigate · ↵ select · esc close
            </span>
          </div>
          <div className="max-h-56 overflow-y-auto py-1">
            {matchingSkills.map((skill, index) => {
              const active = index === clampedActiveIndex;
              const preview = skill.prompt.replace(/\s+/g, " ").trim();
              return (
                <button
                  key={skill.id}
                  ref={(el) => {
                    optionRefs.current[index] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-testid="skill-autocomplete-option"
                  data-skill-command={skill.command}
                  onMouseEnter={() =>
                    setSelectionState({ query: slashQuery, index })
                  }
                  onMouseDown={(e) => {
                    e.preventDefault();
                  }}
                  onClick={() => selectSkill(skill)}
                  className={cn(
                    "flex w-full cursor-pointer flex-col gap-0.5 px-3 py-2 text-left",
                    active
                      ? "bg-secondary text-foreground"
                      : "text-foreground hover:bg-secondary/60",
                  )}
                >
                  <span className="font-mono text-xs font-medium text-foreground">
                    /{skill.command}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {preview}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div
        className={cn(
          "flex w-full flex-col gap-2 rounded-(--composer-radius) border bg-background p-(--composer-padding) transition-shadow focus-within:border-ring/75 focus-within:ring-2 focus-within:ring-ring/20",
          isReviewing && "opacity-70",
        )}
      >
        {selectionText && !isReviewing && <SelectionChip text={selectionText} />}
        <ComposerPrimitive.Input
          ref={inputRef}
          placeholder={
            isReviewing
              ? "Finish reviewing changes to continue…"
              : "Send a message... (⌘↵ to review as diff)"
          }
          disabled={isReviewing}
          onKeyDown={(e) => {
            if (isMenuOpen && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectionState((prev) => {
                  const current = prev.query === slashQuery ? prev.index : 0;
                  return {
                    query: slashQuery,
                    index: (current + 1) % matchingSkills.length,
                  };
                });
                return;
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectionState((prev) => {
                  const current = prev.query === slashQuery ? prev.index : 0;
                  return {
                    query: slashQuery,
                    index:
                      (current - 1 + matchingSkills.length) %
                      matchingSkills.length,
                  };
                });
                return;
              }
              if (
                e.key === "Tab" ||
                (e.key === "Enter" &&
                  !e.shiftKey &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey)
              ) {
                const chosen = matchingSkills[clampedActiveIndex];
                if (chosen) {
                  e.preventDefault();
                  selectSkill(chosen);
                  return;
                }
              }
              if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setDismissedForText(composerText);
                return;
              }
            }
            if (
              e.key === "Enter" &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              const review = (e.metaKey || e.ctrlKey) && !e.altKey;
              onPrepareSendReview?.(review);
            }
          }}
          className="aui-composer-input max-h-32 min-h-10 w-full resize-none bg-transparent px-1.75 py-1 text-sm outline-none placeholder:text-muted-foreground/80 disabled:cursor-not-allowed"
          rows={1}
          aria-label="Message input"
        />
        <ComposerAction
          onPrepareSendReview={onPrepareSendReview}
          isReviewing={isReviewing}
        />
      </div>
    </ComposerPrimitive.Root>
  );
};

/**
 * Swaps the composer actions between send (immediate `Enter` or diff-review
 * `⌘↵`) and cancel depending on whether the assistant is currently streaming.
 */
const ComposerAction: FC<{
  onPrepareSendReview?: (review: boolean) => void;
  isReviewing: boolean;
}> = ({ onPrepareSendReview, isReviewing }) => {
  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-end gap-1.5">
      <AuiIf condition={(s) => !s.thread.isRunning}>
        <ComposerPrimitive.Send
          data-testid="send-review-button"
          disabled={isReviewing}
          onClick={() => onPrepareSendReview?.(true)}
          title="Send and review changes as a diff (⌘↵ / Ctrl+↵)"
          aria-label="Send and review changes"
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-muted/40 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-[#129472]/45 hover:bg-[#d6f5ea]/75 hover:text-[#0a5c46] disabled:pointer-events-none disabled:opacity-40"
        >
          <FileDiffIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Review</span>
          <kbd className="hidden rounded bg-background/80 px-1 py-0.5 font-sans text-[10px] text-muted-foreground/90 sm:inline">
            ⌘↵
          </kbd>
        </ComposerPrimitive.Send>
        <ComposerPrimitive.Send
          disabled={isReviewing}
          onClick={() => onPrepareSendReview?.(false)}
          title="Send message (Enter)"
          className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-40"
          aria-label="Send message"
        >
          <ArrowUpIcon className="size-4" />
        </ComposerPrimitive.Send>
      </AuiIf>
      <AuiIf condition={(s) => s.thread.isRunning}>
        <ComposerPrimitive.Cancel
          className="flex size-8 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground hover:bg-primary/90"
          aria-label="Stop generating"
        >
          <SquareIcon className="size-3 fill-current" />
        </ComposerPrimitive.Cancel>
      </AuiIf>
    </div>
  );
};

/**
 * Renders request-level assistant errors inline with the affected message.
 */
const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root mt-2 rounded-md border border-destructive bg-destructive/10 p-3 text-destructive text-sm">
        <ErrorPrimitive.Message className="aui-message-error-message break-words" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

function formatCompactUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host.replace(/^www\./, "")}${path}`;
  } catch {
    return rawUrl;
  }
}

const WEB_TOOL_NAMES = new Set(["web_search", "read_webpage", "map_website"]);

function formatFirecrawlCachedCopy(
  result: unknown,
): { shortLabel: string; tooltip: string } | null {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return null;
  }
  const record = result as Record<string, unknown>;
  if (
    record.ok !== true ||
    record.cacheState !== "hit" ||
    typeof record.cachedAt !== "string"
  ) {
    return null;
  }

  const timestamp = Date.parse(record.cachedAt);
  if (Number.isNaN(timestamp)) return null;

  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  const shortTime = sameDay
    ? date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });

  return {
    shortLabel: `cached ${shortTime}`,
    tooltip: `Firecrawl served a cached copy from ${date.toLocaleString()}`,
  };
}

// Keep the pill consistent as the first response turns into a multi-step run.
const ACTIVITY_PILL_CLASS =
  "inline-flex max-w-full items-center gap-1.5 rounded-full border border-border/70 bg-muted/40 px-2.5 py-1 text-xs text-muted-foreground";
const FAILED_ACTIVITY_PILL_CLASS =
  "border-destructive/35 bg-destructive/10 text-destructive/90";
const ActivitySpinner = () => (
  <LoaderIcon className="size-3 shrink-0 animate-spin text-primary" />
);

const TOOL_INSPECTOR_MAX_CHARS = 4_000;

function getInspectableToolArgs(toolName: string, args: unknown): unknown {
  if (toolName === "update_memory") {
    if (
      args &&
      typeof args === "object" &&
      !Array.isArray(args) &&
      typeof (args as { action?: unknown }).action === "string"
    ) {
      return { action: (args as { action: string }).action };
    }
    return undefined;
  }
  if (args === undefined || args === null) return undefined;
  if (
    typeof args === "object" &&
    !Array.isArray(args) &&
    Object.keys(args as Record<string, unknown>).length === 0
  ) {
    return undefined;
  }
  return args;
}

function formatToolPayload(
  value: unknown,
  maxChars = TOOL_INSPECTOR_MAX_CHARS,
): { text: string; truncated: boolean } {
  let raw: string;
  if (typeof value === "string") {
    raw = value;
  } else {
    try {
      raw = JSON.stringify(value, null, 2) ?? String(value);
    } catch {
      raw = String(value);
    }
  }
  if (raw.length <= maxChars) {
    return { text: raw, truncated: false };
  }
  return {
    text: `${raw.slice(0, maxChars).trimEnd()}\n… (truncated)`,
    truncated: true,
  };
}

/**
 * Lazy detail drawer for an expanded ToolStatusPill. Only mounted when the
 * user expands the pill so large tool payloads are never stringified while
 * collapsed.
 */
const ToolCallInspector: FC<{
  toolName: string;
  args: unknown;
  result: unknown;
  failed: boolean;
  errorMessage?: string;
}> = ({ toolName, args, result, failed, errorMessage }) => {
  const formattedArgs = useMemo(
    () => (args !== undefined ? formatToolPayload(args) : null),
    [args],
  );
  const formattedResult = useMemo(
    () => (result !== undefined ? formatToolPayload(result) : null),
    [result],
  );
  const failureBanner = failed
    ? (errorMessage ??
      (result === undefined
        ? "Tool call did not complete."
        : "Tool call failed."))
    : null;

  return (
    <div
      data-testid="tool-call-inspector"
      className={cn(
        "mt-1.5 max-h-56 w-full min-w-0 space-y-2 overflow-y-auto border-l-2 py-0.5 pr-1 pl-2.5 text-[11px] leading-relaxed",
        failed ? "border-destructive/40" : "border-border",
      )}
    >
      <div className="font-mono text-[10px] text-muted-foreground/70">
        {toolName}
      </div>
      {failureBanner && (
        <div
          data-testid="tool-call-inspector-error"
          className="wrap-break-word rounded-md border border-destructive/30 bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
        >
          {failureBanner}
        </div>
      )}
      {formattedArgs && (
        <div data-testid="tool-call-inspector-input" className="min-w-0">
          <div className="mb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground/75 uppercase">
            Input
          </div>
          <pre className="max-w-full overflow-x-auto rounded-md bg-muted/50 px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap wrap-break-word text-foreground/85">
            {formattedArgs.text}
          </pre>
        </div>
      )}
      {formattedResult && (
        <div data-testid="tool-call-inspector-output" className="min-w-0">
          <div className="mb-0.5 text-[10px] font-medium tracking-wide text-muted-foreground/75 uppercase">
            Output
          </div>
          <pre className="max-w-full overflow-x-auto rounded-md bg-muted/50 px-2 py-1.5 font-mono text-[11px] leading-snug whitespace-pre-wrap wrap-break-word text-foreground/85">
            {formattedResult.text}
          </pre>
        </div>
      )}
    </div>
  );
};

/**
 * Compact inline status pill for live tool calls (document edits, comments,
 * web research, and any fallback tool) so the user always sees what Wale is
 * doing instead of a blank screen while multi-step tools run. Clickable to
 * expand a bounded inspector of arguments, results, and failure details.
 */
const ToolStatusPill: ToolCallMessagePartComponent = ({
  toolName,
  args,
  result,
  isError,
  status,
}) => {
  const [expanded, setExpanded] = useState(false);
  const activeDocId = useContext(WalkthroughContext)?.docId;
  const isRunning = status?.type === "running";
  const failed = isToolCallFailed({ result, isRunning, isError, status });
  const cachedCopy =
    !isRunning && !failed && toolName === "read_webpage"
      ? formatFirecrawlCachedCopy(result)
      : null;
  const errorTooltip = failed
    ? extractToolErrorMessage(result, status)
    : undefined;
  const { label, Icon } = describeToolCall(
    toolName,
    args,
    result,
    isRunning,
    activeDocId,
    failed,
  );

  const inspectableArgs = getInspectableToolArgs(toolName, args);
  const canExpand =
    inspectableArgs !== undefined || result !== undefined || failed;

  return (
    <div className="w-full min-w-0">
      <button
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev);
        }}
        data-testid={
          WEB_TOOL_NAMES.has(toolName)
            ? `web-tool-${toolName}`
            : `tool-status-${toolName}`
        }
        data-status={isRunning ? "running" : "complete"}
        data-failed={failed ? "true" : undefined}
        data-cache-state={cachedCopy ? "hit" : undefined}
        title={errorTooltip ?? cachedCopy?.tooltip}
        className={cn(
          ACTIVITY_PILL_CLASS,
          "transition-colors",
          canExpand && "cursor-pointer",
          failed
            ? cn(
                FAILED_ACTIVITY_PILL_CLASS,
                canExpand && "hover:bg-destructive/15",
              )
            : canExpand && "hover:bg-muted/70 hover:text-foreground",
        )}
      >
        {isRunning ? (
          <ActivitySpinner />
        ) : failed ? (
          <AlertCircleIcon className="size-3 shrink-0" />
        ) : (
          <Icon className="size-3 shrink-0" />
        )}
        <span className="min-w-0 truncate">{label}</span>
        {cachedCopy && (
          <span
            data-testid="web-tool-cache-hint"
            className="shrink-0 text-[11px] text-muted-foreground/75"
          >
            · {cachedCopy.shortLabel}
          </span>
        )}
        {canExpand &&
          (expanded ? (
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          ) : (
            <ChevronRightIcon className="size-3 shrink-0 opacity-70" />
          ))}
      </button>
      {canExpand && expanded && (
        <ToolCallInspector
          toolName={toolName}
          args={inspectableArgs}
          result={result}
          failed={failed}
          errorMessage={errorTooltip}
        />
      )}
    </div>
  );
};

function extractToolResultTitle(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const title = (result as { title?: unknown }).title;
  return typeof title === "string" ? title.trim() : "";
}

function extractToolErrorMessage(
  result: unknown,
  status?: { readonly type?: string; readonly error?: unknown },
): string | undefined {
  if (typeof result === "string" && result.trim()) {
    return result.trim();
  }
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const record = result as {
      error?: unknown;
      conflict?: unknown;
      message?: unknown;
    };
    if (typeof record.error === "string" && record.error.trim()) {
      return record.error.trim();
    }
    if (typeof record.conflict === "string" && record.conflict.trim()) {
      return record.conflict.trim();
    }
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim();
    }
  }
  if (typeof status?.error === "string" && status.error.trim()) {
    return status.error.trim();
  }
  return undefined;
}

function isToolCallFailed({
  result,
  isRunning,
  isError,
  status,
}: {
  result: unknown;
  isRunning: boolean;
  isError?: boolean;
  status?: { readonly type?: string };
}): boolean {
  if (isRunning) return false;
  if (isError === true) return true;
  if (status?.type === "incomplete") return true;
  // All Wale tools run server-side, so a settled call with no result (including
  // one assistant-ui marks `requires-action` after reload) never completed.
  if (result === undefined) return true;
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return false;
  }
  const record = result as {
    ok?: unknown;
    error?: unknown;
    conflict?: unknown;
  };
  if (record.ok === false) return true;
  if (
    record.ok !== true &&
    ((record.error != null && record.error !== false && record.error !== "") ||
      (typeof record.conflict === "string" &&
        record.conflict.trim().length > 0))
  ) {
    return true;
  }
  return false;
}

function extractToolTargetDocId(args: unknown, result: unknown): string {
  if (result && typeof result === "object") {
    const id = (result as { documentId?: unknown }).documentId;
    if (typeof id === "string" && id.trim()) return id;
  }
  if (args && typeof args === "object") {
    const id = (args as { documentId?: unknown }).documentId;
    if (typeof id === "string" && id.trim()) return id;
  }
  return "";
}

/**
 * Human label + icon for a tool call, shared by the per-call pill and the
 * collapsed activity summary (which shows the live step while streaming).
 */
function describeToolCall(
  toolName: string,
  args: unknown,
  result: unknown,
  isRunning: boolean,
  activeDocId?: string,
  failedOverride?: boolean,
): { label: string; Icon: typeof CheckIcon } {
  const record =
    args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  const failed = failedOverride ?? isToolCallFailed({ result, isRunning });
  const resultTitle = extractToolResultTitle(result);
  const argTitle = typeof record.title === "string" ? record.title.trim() : "";
  const title = resultTitle || argTitle;
  const targetDocId = extractToolTargetDocId(args, result);
  const isOtherDoc = Boolean(targetDocId && activeDocId && targetDocId !== activeDocId);

  let label = isRunning
    ? `Running ${toolName}…`
    : failed
      ? `Couldn’t run ${toolName}`
      : `Used ${toolName}`;
  let Icon = CheckIcon;

  if (toolName === "update_memory") {
    label = isRunning
      ? "Updating memory…"
      : failed
        ? "Couldn’t update memory"
        : "Memory update";
  } else if (toolName === "web_search") {
    Icon = SearchIcon;
    const query = typeof record.query === "string" ? record.query : "";
    label = isRunning
      ? query
        ? `Searching “${query}”…`
        : "Searching the web…"
      : failed
        ? query
          ? `Couldn’t search “${query}”`
          : "Couldn’t search the web"
        : query
          ? `Searched “${query}”`
          : "Searched the web";
  } else if (toolName === "read_webpage") {
    Icon = GlobeIcon;
    const url = typeof record.url === "string" ? formatCompactUrl(record.url) : "";
    label = isRunning
      ? url
        ? `Reading ${url}…`
        : "Reading webpage…"
      : failed
        ? url
          ? `Couldn’t read ${url}`
          : "Couldn’t read webpage"
        : url
          ? `Read ${url}`
          : "Read webpage";
  } else if (toolName === "map_website") {
    Icon = MapIcon;
    const url = typeof record.url === "string" ? formatCompactUrl(record.url) : "";
    label = isRunning
      ? url
        ? `Mapping ${url}…`
        : "Mapping website…"
      : failed
        ? url
          ? `Couldn’t map ${url}`
          : "Couldn’t map website"
        : url
          ? `Mapped ${url}`
          : "Mapped website";
  } else if (toolName === "list_articles") {
    Icon = FolderOpenIcon;
    label = isRunning
      ? "Listing articles…"
      : failed
        ? "Couldn’t list articles"
        : "Listed articles";
  } else if (toolName === "search_articles") {
    Icon = SearchIcon;
    const query = typeof record.query === "string" ? record.query.trim() : "";
    const scoped = Array.isArray(record.documentIds)
      ? record.documentIds.length
      : 0;
    const scopeLabel =
      scoped === 1
        ? "1 article"
        : scoped > 1
          ? `${scoped} articles`
          : "articles";
    label = isRunning
      ? query
        ? `Searching ${scopeLabel} for “${query}”…`
        : `Searching ${scopeLabel}…`
      : failed
        ? "Couldn’t search articles"
        : query
          ? `Searched ${scopeLabel} for “${query}”`
          : `Searched ${scopeLabel}`;
  } else if (toolName === "create_article") {
    Icon = FilePlus2Icon;
    label = isRunning
      ? title
        ? `Creating “${title}”…`
        : "Creating article…"
      : failed
        ? "Couldn’t create article"
        : title
          ? `Created “${title}”`
          : "Created article";
  } else if (toolName === "rename_article") {
    Icon = PencilIcon;
    label = isRunning
      ? title
        ? `Renaming to “${title}”…`
        : "Renaming article…"
      : failed
        ? "Couldn’t rename article"
        : title
          ? `Renamed to “${title}”`
          : "Renamed article";
  } else if (toolName === "restore_article") {
    Icon = FilePlus2Icon;
    label = isRunning ? "Restoring article…" : failed ? "Couldn’t restore article" :
      title ? `Restored “${title}”` : "Restored article";
  } else if (toolName === "delete_article") {
    Icon = Trash2Icon;
    label = isRunning
      ? "Deleting article…"
      : failed
        ? "Couldn’t delete article"
        : title
          ? `Deleted “${title}”`
          : "Deleted article";
  } else if (toolName === "read_document") {
    Icon = FileTextIcon;
    label = isRunning
      ? "Reading document…"
      : failed
        ? "Couldn’t read document"
        : isOtherDoc && title
          ? `Read “${title}”`
          : "Read document";
  } else if (toolName === "edit_document") {
    if (record.review === true) {
      Icon = FileDiffIcon;
      label = isRunning
        ? "Proposing edits…"
        : failed
          ? "Couldn’t propose edits"
          : "Proposed edits for review";
    } else {
      Icon = PencilIcon;
      label = isRunning
        ? "Editing document…"
        : failed
          ? "Couldn’t edit document"
          : isOtherDoc && title
            ? `Edited “${title}”`
            : "Edited document";
    }
  } else if (toolName === "read_comments") {
    Icon = MessageSquareIcon;
    label = isRunning
      ? "Reading comments…"
      : failed
        ? "Couldn’t read comments"
        : "Read comments";
  } else if (toolName === "read_feedback") {
    Icon = MessageSquareIcon;
    label = isRunning
      ? "Reading feedback…"
      : failed
        ? "Couldn’t read feedback"
        : "Read feedback";
  } else if (toolName === "add_comment") {
    Icon = MessageSquarePlusIcon;
    label = isRunning
      ? "Adding comment…"
      : failed
        ? "Couldn’t add comment"
        : "Added comment";
  } else if (toolName === "reply_to_comment") {
    Icon = MessageSquareIcon;
    label = isRunning
      ? "Replying to comment…"
      : failed
        ? "Couldn’t reply to comment"
        : "Replied to comment";
  } else if (toolName === "resolve_comment") {
    Icon = CheckIcon;
    label = isRunning
      ? "Resolving comment…"
      : failed
        ? "Couldn’t resolve comment"
        : "Resolved comment";
  } else if (toolName === "delete_comment") {
    Icon = Trash2Icon;
    label = isRunning
      ? "Deleting comment…"
      : failed
        ? "Couldn’t delete comment"
        : "Deleted comment";
  } else if (toolName === "read_checklist") {
    Icon = ListChecksIcon;
    label = isRunning
      ? "Reading checklist…"
      : failed
        ? "Couldn’t read checklist"
        : "Read checklist";
  } else if (toolName === "add_checklist_tasks") {
    Icon = ListPlusIcon;
    const count = Array.isArray(record.tasks) ? record.tasks.length : 1;
    const noun = count === 1 ? "task" : `${count} tasks`;
    label = isRunning
      ? `Adding ${noun}…`
      : failed
        ? `Couldn’t add ${noun}`
        : `Added ${noun} to checklist`;
  } else if (toolName === "update_checklist_task") {
    Icon = ListChecksIcon;
    const verb =
      record.done === true ? ["Completing", "Completed", "complete"]
      : record.done === false ? ["Reopening", "Reopened", "reopen"]
      : ["Updating", "Updated", "update"];
    label = isRunning
      ? `${verb[0]} task…`
      : failed
        ? `Couldn’t ${verb[2]} task`
        : `${verb[1]} task`;
  } else if (toolName === "delete_checklist_task") {
    Icon = Trash2Icon;
    label = isRunning
      ? "Removing task…"
      : failed
        ? "Couldn’t remove task"
        : "Removed task";
  } else if (toolName === "read_hugo_metadata") {
    Icon = FileTextIcon;
    label = isRunning
      ? "Reading Hugo settings…"
      : failed
        ? "Couldn’t read Hugo settings"
        : "Read Hugo settings";
  } else if (toolName === "update_hugo_metadata") {
    Icon = PencilIcon;
    const fields = Object.keys(record)
      .filter((key) => key !== "documentId")
      .join(", ");
    label = isRunning
      ? "Updating Hugo settings…"
      : failed
        ? "Couldn’t update Hugo settings"
        : `Updated Hugo ${fields || "settings"}`;
  }

  return { label, Icon };
}

/**
 * Adjacent reasoning + tool-call parts coalesce into one "activity" run so a
 * long agentic turn reads as a single collapsible line instead of a wall of
 * pills. Text parts break the run, so prose stays interleaved in order.
 */
const ACTIVITY_GROUP = "group-activity";
const groupActivityParts = groupPartByType({
  [`tool-call:${WALKTHROUGH_TOOL}`]: [],
  reasoning: [ACTIVITY_GROUP],
  "tool-call": [ACTIVITY_GROUP],
});
const ACTIVITY_PART_TYPES: ReadonlySet<string> = new Set(["reasoning", "tool-call"]);
const PENDING_LABEL = "Thinking…";

/** Summary nouns per step kind, e.g. "3 thoughts · 1 read · 2 edits". */
type ActivityKind =
  | "thought"
  | "read"
  | "search"
  | "edit"
  | "comment"
  | "task"
  | "tool";
const ACTIVITY_NOUNS: Record<ActivityKind, [singular: string, plural: string]> = {
  thought: ["thought", "thoughts"],
  read: ["read", "reads"],
  search: ["search", "searches"],
  edit: ["edit", "edits"],
  comment: ["comment", "comments"],
  task: ["task update", "task updates"],
  tool: ["tool call", "tool calls"],
};
const TOOL_ACTIVITY_KIND: Record<string, ActivityKind> = {
  list_articles: "read",
  search_articles: "search",
  create_article: "edit",
  rename_article: "edit",
  delete_article: "edit",
  restore_article: "edit",
  read_document: "read",
  read_comments: "read",
  read_feedback: "read",
  read_webpage: "read",
  map_website: "read",
  web_search: "search",
  edit_document: "edit",
  add_comment: "comment",
  reply_to_comment: "comment",
  resolve_comment: "comment",
  delete_comment: "comment",
  read_checklist: "read",
  add_checklist_tasks: "task",
  update_checklist_task: "task",
  delete_checklist_task: "task",
  read_hugo_metadata: "read",
  update_hugo_metadata: "edit",
};

type ActivityStep =
  | { kind: "thought"; isRunning: boolean }
  | {
      kind: Exclude<ActivityKind, "thought">;
      isRunning: boolean;
      failed: boolean;
      toolName: string;
      args: unknown;
    };

/**
 * Turns a run's raw parts into the steps the user actually sees. Completed
 * reasoning with no text renders nothing (see ReasoningPart), so it is not
 * counted as a step either.
 */
function toActivitySteps(
  parts: readonly { type: string; [key: string]: unknown }[],
): ActivityStep[] {
  const steps: ActivityStep[] = [];
  for (const part of parts) {
    const status = part.status as { type?: string } | undefined;
    const isRunning = status?.type === "running";
    if (part.type === "reasoning") {
      const text = typeof part.text === "string" ? part.text.trim() : "";
      if (isRunning || text.length > 0) steps.push({ kind: "thought", isRunning });
    } else if (part.type === "tool-call") {
      const toolName = String(part.toolName);
      steps.push({
        kind: TOOL_ACTIVITY_KIND[toolName] ?? "tool",
        isRunning,
        failed: isToolCallFailed({
          result: part.result,
          isRunning,
          isError: part.isError === true,
          status,
        }),
        toolName,
        args: part.args,
      });
    }
  }
  return steps;
}

/** Steps of the activity run at the end of the message (empty if it ends in text). */
function trailingActivitySteps(
  parts: readonly { type: string; [key: string]: unknown }[],
): ActivityStep[] {
  let start = parts.length;
  while (start > 0 && ACTIVITY_PART_TYPES.has(parts[start - 1]!.type)) start--;
  return toActivitySteps(parts.slice(start));
}

/**
 * Whether the trailing activity run already shows a live status, so a separate
 * pending row would duplicate it. True when it collapses into a group header
 * (2+ steps, which shows "Thinking…" between steps) or its lone step is running
 * (that pill has its own spinner).
 */
function activityShowsLiveStatus(
  parts: readonly { type: string; [key: string]: unknown }[],
): boolean {
  const steps = trailingActivitySteps(parts);
  return steps.length > 1 || steps.at(-1)?.isRunning === true;
}

function summarizeActivity(steps: readonly ActivityStep[]): string {
  const counts = new Map<ActivityKind, number>();
  for (const step of steps) counts.set(step.kind, (counts.get(step.kind) ?? 0) + 1);
  return [...counts]
    .map(([kind, n]) => `${n} ${ACTIVITY_NOUNS[kind][n === 1 ? 0 : 1]}`)
    .join(" · ");
}

/**
 * One collapsible line for a run of reasoning/tool steps, like Claude Desktop:
 *
 *   collapsed:  [≡] 6 steps  3 thoughts · 1 read · 2 edits  ›
 *   streaming:  [⟳] Editing document…  4 steps  ›
 *   expanded:   header ⌄ + the individual Thought / tool pills underneath
 *
 * Children stay mounted while collapsed (just hidden) so each Thought keeps
 * its own expanded state and the pills remain queryable in tests.
 */
const ActivityGroup: FC<PropsWithChildren<{ indices: readonly number[] }>> = ({
  indices,
  children,
}) => {
  const [expanded, setExpanded] = useState(false);
  const parts = useAuiState((s) => s.message.parts);
  const messageRunning = useAuiState((s) => s.message.status?.type === "running");
  const steps = toActivitySteps(indices.map((i) => parts[i]!));

  // A lone step gains nothing from a summary row: show it as-is.
  if (steps.length <= 1) return <div className="my-1.5">{children}</div>;

  const running = steps.findLast((step) => step.isRunning);
  // The tail group stays live between steps (a tool finished, the model hasn't
  // streamed its next part yet) instead of a separate pending row below it.
  const isLive =
    running !== undefined ||
    (messageRunning && indices.includes(parts.length - 1));
  const runningLabel = !isLive
    ? null
    : !running || running.kind === "thought"
      ? PENDING_LABEL
      : describeToolCall(running.toolName, running.args, undefined, true).label;
  const stepCount = `${steps.length} steps`;
  const failedCount = steps.filter(
    (step) => step.kind !== "thought" && step.failed,
  ).length;
  const hasFailures = !isLive && failedCount > 0;

  return (
    <div
      data-testid="assistant-activity-group"
      data-status={isLive ? "running" : "complete"}
      data-failed={hasFailures ? "true" : undefined}
      data-expanded={expanded}
      className="my-1.5"
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className={cn(
          ACTIVITY_PILL_CLASS,
          "cursor-pointer transition-colors hover:bg-muted/70 hover:text-foreground",
          hasFailures && "border-destructive/30",
        )}
      >
        {isLive ? (
          <ActivitySpinner />
        ) : hasFailures ? (
          <AlertCircleIcon className="size-3 shrink-0 text-destructive/80" />
        ) : (
          <ListChecksIcon className="size-3 shrink-0 text-primary/80" />
        )}
        <span className="shrink-0 font-medium">{runningLabel ?? stepCount}</span>
        <span className="min-w-0 truncate text-muted-foreground/75">
          {runningLabel ? stepCount : summarizeActivity(steps)}
        </span>
        {hasFailures && (
          <span className="shrink-0 text-destructive/85">
            · {failedCount} failed
          </span>
        )}
        {expanded ? (
          <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
        ) : (
          <ChevronRightIcon className="size-3 shrink-0 opacity-70" />
        )}
      </button>
      <div
        hidden={!expanded}
        className="mt-1.5 ml-3 flex flex-col items-start gap-1.5 border-l-2 border-border pl-3 [&>*]:my-0"
      >
        {children}
      </div>
    </div>
  );
};

// Before any details arrive, the pill has nothing to expand.
const AssistantPendingRow: FC<{ label?: string }> = ({
  label = PENDING_LABEL,
}) => (
  <div className="my-1.5">
    <div data-testid="assistant-pending-indicator" className={ACTIVITY_PILL_CLASS}>
      <ActivitySpinner />
      <span className="font-medium">{label}</span>
    </div>
  </div>
);

/** Reveal reasoning once the model has streamed text to show. */
const ReasoningPart: ReasoningMessagePartComponent = ({ text, status }) => {
  const isRunning = status?.type === "running";
  const trimmed = text.trim();
  const [expanded, setExpanded] = useState(false);

  if (!isRunning && trimmed.length === 0) {
    return null;
  }

  const canExpand = trimmed.length > 0;

  return (
    <div
      data-testid="assistant-reasoning"
      data-status={isRunning ? "running" : "complete"}
      className="my-1.5"
    >
      <button
        type="button"
        disabled={!canExpand}
        aria-expanded={canExpand ? expanded : undefined}
        onClick={() => {
          if (canExpand) setExpanded((prev) => !prev);
        }}
        className={cn(
          ACTIVITY_PILL_CLASS,
          "transition-colors",
          canExpand && "cursor-pointer hover:bg-muted/70 hover:text-foreground",
        )}
      >
        {isRunning ? (
          <ActivitySpinner />
        ) : (
          <SparklesIcon className="size-3 shrink-0 text-primary/80" />
        )}
        <span className="font-medium">{isRunning ? PENDING_LABEL : "Thought"}</span>
        {canExpand &&
          (expanded ? (
            <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
          ) : (
            <ChevronRightIcon className="size-3 shrink-0 opacity-70" />
          ))}
      </button>
      {canExpand && expanded && (
        <div className="mt-1.5 max-h-48 overflow-y-auto border-l-2 border-border pl-2.5 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
          {trimmed}
        </div>
      )}
    </div>
  );
};

/**
 * Covers the brief gap when a reasoning part finishes (`reasoning-end`) before
 * the model's first text or tool-call chunk arrives, where assistant-ui's built-in
 * `ConditionalEmpty` does not activate because the last part is `reasoning`.
 */
const AssistantTrailingPending: FC = () => {
  const showPending = useAuiState((s) => {
    if (s.message.status?.type !== "running") return false;
    const parts = s.message.parts;
    if (parts.length === 0) return false;
    const last = parts[parts.length - 1];
    return (
      last?.type === "reasoning" &&
      last.status?.type !== "running" &&
      !activityShowsLiveStatus(parts)
    );
  });

  if (!showPending) return null;
  return <AssistantPendingRow label="Responding…" />;
};

/**
 * assistant-ui's trailing "indicator" render (message running, last part is a
 * tool call or nothing yet). Defers to the activity group when it already
 * shows the live state, so a turn never has two "Thinking…" rows.
 */
const AssistantIndicator: FC = () => {
  const covered = useAuiState((s) => activityShowsLiveStatus(s.message.parts));
  return covered ? null : <AssistantPendingRow />;
};

/**
 * Defines the presentation of assistant-authored messages, including markdown
 * rendering, live reasoning/tool indicators, and per-message controls.
 */
const AssistantMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      className="aui-assistant-message-root relative mx-auto w-full max-w-(--thread-max-width) py-3"
      data-role="assistant"
    >
      <div className="aui-assistant-message-content wrap-break-word px-2 text-foreground leading-relaxed">
        <MessagePrimitive.GroupedParts groupBy={groupActivityParts}>
          {({ part, children }) => {
            switch (part.type) {
              case ACTIVITY_GROUP:
                return (
                  <ActivityGroup indices={"indices" in part ? part.indices : []}>
                    {children}
                  </ActivityGroup>
                );
              case "text":
                return <MarkdownText />;
              case "reasoning":
                return <ReasoningPart {...part} />;
              case "tool-call":
                if (part.toolName === WALKTHROUGH_TOOL) {
                  return <WalkthroughCard {...part} />;
                }
                return part.toolUI ?? <ToolStatusPill {...part} />;
              case "indicator":
                return <AssistantIndicator />;
              default:
                // Images, files, sources etc. use assistant-ui's defaults.
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <AssistantTrailingPending />
        <MessageError />
      </div>

      <div className="aui-assistant-message-footer mt-1 ml-2 flex min-h-6 items-center">
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

/**
 * Exposes lightweight assistant message actions without adding another custom
 * state layer on top of assistant-ui's primitives.
 */
const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root -ml-1 flex gap-1 text-muted-foreground"
    >
      <ActionBarPrimitive.Copy className="hover:bg-accent rounded p-1">
        <AuiIf condition={(s) => s.message.isCopied}>
          <CheckIcon className="size-4" />
        </AuiIf>
        <AuiIf condition={(s) => !s.message.isCopied}>
          <CopyIcon className="size-4" />
        </AuiIf>
      </ActionBarPrimitive.Copy>
      <ActionBarPrimitive.Reload className="hover:bg-accent rounded p-1">
        <RefreshCwIcon className="size-4" />
      </ActionBarPrimitive.Reload>
    </ActionBarPrimitive.Root>
  );
};

/**
 * Defines the layout for user-authored messages in the thread.
 */
const UserMessage: FC = () => {
  return (
    <MessagePrimitive.Root
      className="aui-user-message-root mx-auto grid w-full max-w-(--thread-max-width) auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 py-3 [&:where(>*)]:col-start-2"
      data-role="user"
    >
      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content wrap-break-word rounded-2xl bg-muted px-4 py-2.5 text-foreground">
          <MessagePrimitive.Parts />
        </div>
      </div>

      <BranchPicker className="col-span-full col-start-1 row-start-3 -mr-1 justify-end" />
    </MessagePrimitive.Root>
  );
};

/**
 * Renders the inline message editor used when assistant-ui allows editing a
 * previously sent user message.
 */
const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root className="aui-edit-composer-wrapper mx-auto flex w-full max-w-(--thread-max-width) flex-col px-2 py-3">
      <ComposerPrimitive.Root className="aui-edit-composer-root ml-auto flex w-full max-w-[85%] flex-col rounded-2xl bg-muted">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input min-h-14 w-full resize-none bg-transparent p-4 text-foreground text-sm outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-3 mb-3 flex items-center gap-2 self-end">
          <ComposerPrimitive.Cancel className="px-3 py-1.5 text-sm rounded-md hover:bg-accent">
            Cancel
          </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send className="px-3 py-1.5 text-sm rounded-md bg-primary text-primary-foreground hover:bg-primary/90">
            Update
          </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

/**
 * Lets the user step through alternate branches for a single message when the
 * assistant runtime exposes regenerations.
 */
const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root mr-2 -ml-2 inline-flex items-center text-muted-foreground text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous className="hover:bg-accent rounded p-0.5">
        <ChevronLeftIcon className="size-4" />
      </BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next className="hover:bg-accent rounded p-0.5">
        <ChevronRightIcon className="size-4" />
      </BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
