"use client";

import { ChevronRight, Plus, SendHorizontal, X } from "lucide-react";
import { useRef, useState } from "react";
import type { ArticleTask, Checklist } from "@/lib/document/envelope";
import { useSheetKeyboard } from "./use-sheet-keyboard";

// Per-row icon buttons: always shown on touch screens, revealed on hover on desktop.
const rowAction =
  "grid size-9 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100";

export function ArticleChecklist({
  compact,
  value,
  onChange,
  onOpen,
  onClose,
  onSendToAssistant,
  assistantBusy,
}: {
  compact: boolean;
  value: Checklist;
  onChange: (value: Checklist) => void;
  onOpen: () => void;
  onClose: () => void;
  /** Hands an open task to the assistant as a chat message. */
  onSendToAssistant: (task: ArticleTask) => void;
  /** While the assistant is replying, sending a task is disabled. */
  assistantBusy: boolean;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  useSheetKeyboard(sheet, compact && open);

  const pending = value.tasks.filter((task) => !task.done);
  const completed = value.tasks.filter((task) => task.done);

  function addTask() {
    const text = draft.trim();
    if (!text) return;
    const task = { id: crypto.randomUUID(), text, done: false };
    onChange({ ...value, tasks: [...value.tasks, task] });
    setDraft("");
    input.current?.focus();
  }

  function taskRow(task: ArticleTask) {
    return (
      <li key={task.id} className="group flex items-start gap-2">
        <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3 py-2 max-lg:py-3">
          <input
            type="checkbox"
            checked={task.done}
            className="mt-0.5 size-4 shrink-0 cursor-pointer accent-[#129472] max-lg:size-5"
            onChange={() => {
              const tasks = value.tasks.map((item) =>
                item.id === task.id ? { ...item, done: !item.done } : item,
              );
              onChange({ ...value, tasks });
            }}
          />
          <span className={task.done ? "text-muted-foreground line-through" : ""}>
            {task.text}
          </span>
        </label>
        {!task.done && (
          <button
            type="button"
            aria-label={`Send ${task.text} to assistant`}
            title={assistantBusy ? "Assistant is busy, try again when it's done" : "Send to assistant"}
            disabled={assistantBusy}
            className={`${rowAction} hover:text-primary disabled:cursor-default disabled:hover:text-muted-foreground`}
            onClick={() => {
              // Hide here rather than via popoverTarget: sending starts a run
              // that disables this button mid-click, and the browser skips a
              // disabled button's popover action.
              sheet.current?.hidePopover();
              onSendToAssistant(task);
            }}
          >
            {/* Dim the icon, not the button: the button's hover-reveal opacity would win. */}
            <SendHorizontal className={assistantBusy ? "size-4 opacity-40" : "size-4"} />
          </button>
        )}
        <button
          type="button"
          aria-label={`Remove ${task.text}`}
          className={`${rowAction} hover:text-destructive`}
          onClick={() => onChange({
            ...value,
            tasks: value.tasks.filter((item) => item.id !== task.id),
          })}
        >
          <X className="size-4" />
        </button>
      </li>
    );
  }

  return (
    <div
      ref={sheet}
      id="article-checklist"
      popover="auto"
      role="dialog"
      aria-labelledby="checklist-title"
      onToggle={(event) => {
        const visible = event.newState === "open";
        setOpen(visible);
        if (visible) {
          onOpen();
          if (!compact) input.current?.focus();
        } else {
          onClose();
        }
      }}
      className="fixed inset-auto top-12 right-24 m-0 max-h-[80dvh] w-88 overflow-y-auto overscroll-contain rounded-xl border bg-background px-4 pb-4 text-sm wrap-anywhere text-foreground shadow-xl max-lg:inset-x-0 max-lg:top-auto max-lg:bottom-0 max-lg:w-full max-lg:rounded-b-none max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:text-base max-lg:backdrop:bg-black/15"
    >
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background py-2">
        <h2 id="checklist-title" className="font-semibold">Checklist</h2>
        {pending.length > 0 && (
          <span className="text-xs text-muted-foreground">{pending.length} left</span>
        )}
        <button
          type="button"
          popoverTarget="article-checklist"
          popoverTargetAction="hide"
          aria-label="Close checklist"
          className="ml-auto grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent max-lg:size-10"
        >
          <X className="size-4" />
        </button>
      </div>
      <ul className="mt-2">{pending.map(taskRow)}</ul>
      <form
        className="flex items-center gap-2 rounded-lg border px-2 focus-within:border-ring"
        onSubmit={(event) => {
          event.preventDefault();
          addTask();
        }}
      >
        <input
          ref={input}
          aria-label="New task"
          placeholder="Add a task…"
          className="min-w-0 flex-1 py-2 outline-none"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button
          type="submit"
          aria-label="Add task"
          disabled={!draft.trim()}
          className="grid size-8 cursor-pointer place-items-center rounded-md text-primary hover:bg-accent disabled:cursor-default disabled:text-muted-foreground max-lg:size-10"
        >
          <Plus className="size-4" />
        </button>
      </form>
      {completed.length > 0 && (
        <details className="group/completed mt-2">
          <summary className="flex cursor-pointer items-center gap-1 py-2 text-xs text-muted-foreground">
            <ChevronRight className="size-4 group-open/completed:rotate-90" />
            Completed ({completed.length})
          </summary>
          <ul>{completed.map(taskRow)}</ul>
        </details>
      )}
    </div>
  );
}
