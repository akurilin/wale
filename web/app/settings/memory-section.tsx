"use client";

import { useEffect, useMemo, useState } from "react";
import { Trash2, Undo2 } from "lucide-react";
import type { MemoryState } from "@/lib/assistant/memory";
import { cn } from "@/lib/utils";

const MEMORY_ENDPOINT = "/api/memory";
const UTF8_ENCODER = new TextEncoder();
const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

type MemoryAction = "replace" | "undo" | "clear";
type MemoryStatus = { kind: "info" | "error"; text: string } | null;

type MemoryApiResponse = {
  ok?: boolean;
  message?: string;
  memory?: MemoryState;
};

/**
 * Settings card for viewing, editing, undoing, and permanently clearing
 * workspace-wide assistant memory stored in `memory_revisions`.
 */
export function MemorySection({
  initialMemory,
}: {
  initialMemory: MemoryState;
}) {
  const [memory, setMemory] = useState<MemoryState>(initialMemory);
  const [draft, setDraft] = useState(initialMemory.content);
  const [workingAction, setWorkingAction] = useState<MemoryAction | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [status, setStatus] = useState<MemoryStatus>(null);

  const trimmedDraft = draft.trim();
  const byteLength = useMemo(
    () => UTF8_ENCODER.encode(trimmedDraft).byteLength,
    [trimmedDraft],
  );
  const isOverLimit = byteLength > memory.maxBytes;
  const isDirty = trimmedDraft !== memory.content;
  const working = workingAction !== null;

  useEffect(() => {
    if (!confirmingClear) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      e.preventDefault();
      if (!working) {
        setConfirmingClear(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirmingClear, working]);
  const canSave = isDirty && !isOverLimit && !working;
  const canUndo = memory.canUndo && !working;
  const canClear = (memory.content.length > 0 || memory.canUndo) && !working;

  const runAction = async (action: MemoryAction) => {
    setWorkingAction(action);
    setStatus(null);
    try {
      const payload =
        action === "replace" ? { action, content: draft } : { action };
      const res = await fetch(MEMORY_ENDPOINT, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as MemoryApiResponse;

      if (!res.ok || !body.ok) {
        if (body.memory) {
          setMemory(body.memory);
        }
        setStatus({
          kind: "error",
          text: body.message ?? "Couldn't update memory. Try again.",
        });
        return;
      }

      if (body.memory) {
        setMemory(body.memory);
        setDraft(body.memory.content);
      }
      setConfirmingClear(false);
      setStatus({
        kind: "info",
        text:
          action === "replace"
            ? "Saved"
            : (body.message ?? "Updated memory."),
      });
    } catch {
      setStatus({
        kind: "error",
        text: "Couldn't update memory. Try again.",
      });
    } finally {
      setWorkingAction(null);
    }
  };

  const secondaryButtonClass =
    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors enabled:hover:bg-secondary disabled:cursor-default disabled:opacity-50";

  return (
    <section aria-labelledby="assistant-memory-heading" className="mt-10">
      <h2
        id="assistant-memory-heading"
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        Assistant Memory
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        Workspace-wide author preferences applied across all drafts and chats.
        Edit them directly here, or ask Wale in chat to remember or forget
        standing defaults.
      </p>

      <div
        data-testid="memory-card"
        className="mt-5 rounded-xl border border-border bg-card p-5 shadow-[0_4px_20px_rgba(38,76,115,0.05)]"
      >
        <textarea
          id="assistant-memory-textarea"
          aria-label="Assistant memory"
          data-testid="memory-textarea"
          value={draft}
          onChange={(e) => {
            setDraft(e.target.value);
            if (status) setStatus(null);
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSave) {
              e.preventDefault();
              void runAction("replace");
            }
          }}
          rows={6}
          placeholder="e.g. Use British spelling, keep paragraphs punchy, avoid em-dashes…"
          aria-invalid={isOverLimit || undefined}
          aria-describedby="memory-byte-count"
          className={cn(
            "block min-h-[144px] w-full resize-y rounded-lg border bg-background px-3.5 py-2.5 text-sm leading-relaxed text-foreground transition-colors placeholder:text-muted-foreground/70 focus:outline-none focus:ring-2",
            isOverLimit
              ? "border-[#D44466] focus:border-[#D44466] focus:ring-[#D44466]/20"
              : "border-input focus:border-ring focus:ring-ring/20",
          )}
        />

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span
              id="memory-byte-count"
              data-testid="memory-byte-count"
              className={cn(
                "tabular-nums",
                isOverLimit
                  ? "font-medium text-[#D44466]"
                  : "text-muted-foreground",
              )}
            >
              {NUMBER_FORMAT.format(byteLength)} /{" "}
              {NUMBER_FORMAT.format(memory.maxBytes)} bytes
              {isOverLimit ? " · over limit" : ""}
            </span>
            {status && (
              <span
                role={status.kind === "error" ? "alert" : "status"}
                data-testid="memory-status"
                className={cn(
                  status.kind === "error"
                    ? "text-[#D44466]"
                    : "text-muted-foreground",
                )}
              >
                {status.text}
              </span>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {!confirmingClear && (
              <button
                type="button"
                data-testid="memory-clear"
                disabled={!canClear}
                onClick={() => {
                  setConfirmingClear(true);
                  setStatus(null);
                }}
                className={secondaryButtonClass}
              >
                <Trash2 className="size-3.5" aria-hidden="true" />
                Clear history
              </button>
            )}
            <button
              type="button"
              data-testid="memory-undo"
              disabled={!canUndo}
              onClick={() => void runAction("undo")}
              className={secondaryButtonClass}
            >
              <Undo2 className="size-3.5" aria-hidden="true" />
              {workingAction === "undo" ? "Undoing…" : "Undo last change"}
            </button>
            <button
              type="button"
              data-testid="memory-save"
              disabled={!canSave}
              onClick={() => void runAction("replace")}
              className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors enabled:hover:bg-primary/90 disabled:cursor-default disabled:opacity-50"
            >
              {workingAction === "replace" ? "Saving…" : "Save"}
            </button>
          </div>
        </div>

        {confirmingClear && (
          <div
            data-testid="memory-clear-confirm-banner"
            className="mt-3 flex items-center justify-between gap-3 rounded-md bg-secondary/60 px-3 py-2 text-xs text-foreground max-sm:flex-col max-sm:items-stretch"
          >
            <span>
              Permanently deletes saved memory and its undo history. To clear
              just the current text while keeping undo, empty the box and click
              Save.
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                data-testid="memory-clear-cancel"
                disabled={working}
                onClick={() => setConfirmingClear(false)}
                className={secondaryButtonClass}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="memory-clear-confirm"
                disabled={working}
                onClick={() => void runAction("clear")}
                className={cn(
                  secondaryButtonClass,
                  "border-[#D44466]/40 text-[#B8334F] enabled:hover:bg-[#D44466]/10",
                )}
              >
                {workingAction === "clear" ? "Clearing…" : "Clear history"}
              </button>
            </div>
          </div>
        )}
      </div>

      <p className="mt-3 px-1 text-xs text-muted-foreground">
        Markdown supported. Saving an empty box clears active memory while
        keeping undo; up to 10 revisions are kept.
      </p>
    </section>
  );
}
