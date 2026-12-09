"use client";

import { Download, X } from "lucide-react";
import { useRef, useState } from "react";
import {
  HUGO_FIELD_HINTS,
  HUGO_TAGLINE_MAX,
  hugoMetaPatchSchema,
  slugifyForHugo,
  type HugoMeta,
  type HugoMetaPatch,
} from "@/lib/document/hugo-meta-schema";
import { useSheetKeyboard } from "./use-sheet-keyboard";

export const HUGO_PANEL_ID = "hugo-panel";

const inputClass =
  "w-full rounded-md border bg-background px-2 py-1.5 outline-none focus:border-ring aria-invalid:border-destructive";

/**
 * Hugo front matter for this article plus the export button. Fields save
 * when they lose focus (or on Enter), one PATCH per field, so the assistant
 * can fill in the others at the same time.
 */
export function HugoPanel({
  compact,
  docId,
  title,
  value,
  error,
  onUpdate,
  onOpen,
  onExport,
}: {
  compact: boolean;
  docId: string;
  title: string;
  value: HugoMeta;
  error: string | null;
  onUpdate: (patch: HugoMetaPatch) => void;
  onOpen: () => void;
  onExport: () => void;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useSheetKeyboard(sheet, compact && open);

  return (
    <div
      ref={sheet}
      id={HUGO_PANEL_ID}
      popover="auto"
      role="dialog"
      aria-labelledby="hugo-panel-title"
      onToggle={(event) => {
        const visible = event.newState === "open";
        setOpen(visible);
        if (visible) {
          onOpen();
          return;
        }
        // Escape hides the panel without blurring the field; blur it so its edit saves.
        const active = document.activeElement;
        if (active instanceof HTMLElement && sheet.current?.contains(active)) active.blur();
      }}
      className="fixed inset-auto top-12 right-24 m-0 max-h-[80dvh] w-96 overflow-y-auto overscroll-contain rounded-xl border bg-background px-4 pb-4 text-sm text-foreground shadow-xl max-lg:inset-x-0 max-lg:top-auto max-lg:bottom-0 max-lg:w-full max-lg:rounded-b-none max-lg:pb-[max(1rem,env(safe-area-inset-bottom))] max-lg:text-base max-lg:backdrop:bg-black/15"
    >
      <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background py-2">
        <h2 id="hugo-panel-title" className="font-semibold">Hugo</h2>
        <span className="text-xs text-muted-foreground">Front matter</span>
        <button
          type="button"
          popoverTarget={HUGO_PANEL_ID}
          popoverTargetAction="hide"
          aria-label="Close Hugo settings"
          className="ml-auto grid size-8 cursor-pointer place-items-center rounded-md text-muted-foreground hover:bg-accent max-lg:size-10"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="mt-3 flex flex-col gap-3">
        <TextField
          name="description"
          label="Description"
          hint={HUGO_FIELD_HINTS.description}
          value={value.description}
          multiline
          onCommit={onUpdate}
        />
        <TextField
          name="subtitle"
          label="Subtitle"
          hint={HUGO_FIELD_HINTS.subtitle}
          value={value.subtitle}
          multiline
          onCommit={onUpdate}
        />
        <TextField
          name="tagline"
          label="Tagline"
          hint={HUGO_FIELD_HINTS.tagline}
          value={value.tagline}
          maxLength={HUGO_TAGLINE_MAX}
          onCommit={onUpdate}
        />
        <TextField
          name="tags"
          label="Tags"
          hint="Comma-separated."
          value={value.tags?.join(", ")}
          onCommit={onUpdate}
          toPatch={(text) => ({ tags: text.split(",").map((tag) => tag.trim()).filter(Boolean) })}
        />
        <div className="grid grid-cols-2 gap-3 max-lg:grid-cols-1">
          <TextField
            name="slug"
            label="Slug"
            hint={HUGO_FIELD_HINTS.slug}
            value={value.slug}
            placeholder={slugifyForHugo(title, docId)}
            onCommit={onUpdate}
          />
          <TextField
            name="date"
            label="Date"
            hint={HUGO_FIELD_HINTS.date}
            value={value.date}
            placeholder="Set on first export"
            onCommit={onUpdate}
          />
        </div>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            name="draft"
            checked={value.draft ?? true}
            onChange={(event) => onUpdate({ draft: event.target.checked })}
            className="size-4 cursor-pointer accent-[#129472]"
          />
          Draft
          <span className="text-xs text-muted-foreground">Unpublished until unchecked</span>
        </label>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-xs text-destructive">{error}</p>
      )}

      <button
        type="button"
        data-testid="hugo-export-download"
        onClick={onExport}
        className="mt-4 flex w-full cursor-pointer items-center justify-center gap-2 rounded-md bg-primary px-3 py-2 font-medium text-primary-foreground hover:bg-primary/90"
      >
        <Download className="size-4" aria-hidden="true" />
        Export .zip
      </button>
      <p className="mt-2 text-xs text-muted-foreground">
        Unzip into <code>content/blog/</code>. The slug and date are pinned on the first export, so later exports overwrite the same post.
      </p>
    </div>
  );
}

type TextFieldName = "description" | "subtitle" | "tagline" | "tags" | "slug" | "date";

/**
 * Keeps a local draft while focused and commits on blur/Enter if it changed
 * and passes the shared schema, so assistant updates to the stored value
 * show through whenever the writer isn't typing in that field.
 */
function TextField({
  name,
  label,
  hint,
  value,
  placeholder,
  maxLength,
  multiline,
  onCommit,
  toPatch = (text) => ({ [name]: text }),
}: {
  name: TextFieldName;
  label: string;
  hint: string;
  value: string | undefined;
  placeholder?: string;
  maxLength?: number;
  multiline?: boolean;
  onCommit: (patch: HugoMetaPatch) => void;
  toPatch?: (text: string) => HugoMetaPatch;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const shown = draft ?? value ?? "";
  const hintId = `hugo-${name}-hint`;

  function commit() {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text === (value ?? "")) return;
    const patch = toPatch(text);
    const parsed = hugoMetaPatchSchema.safeParse(patch);
    if (!parsed.success) {
      setInvalid(parsed.error.issues[0]?.message ?? "Invalid value.");
      setDraft(text);
      return;
    }
    setInvalid(null);
    onCommit(parsed.data);
  }

  const shared = {
    name,
    value: shown,
    placeholder,
    maxLength,
    "aria-describedby": hintId,
    "aria-invalid": invalid ? true : undefined,
    className: inputClass,
    onFocus: () => setDraft(shown),
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setDraft(event.target.value),
    onBlur: commit,
    onKeyDown: (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        (event.target as HTMLElement).blur();
      }
    },
  };

  return (
    <label className="flex flex-col gap-1">
      <span className="flex items-baseline justify-between text-xs font-medium">
        {label}
        {maxLength && (
          <span className="tabular-nums text-muted-foreground">{shown.length}/{maxLength}</span>
        )}
      </span>
      {multiline ? <textarea rows={2} {...shared} /> : <input {...shared} />}
      <span id={hintId} className={invalid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
        {invalid ?? hint}
      </span>
    </label>
  );
}
