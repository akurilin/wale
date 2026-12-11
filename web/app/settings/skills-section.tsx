"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import {
  type AppSettings,
  type AssistantSkill,
  isValidSkillCommand,
  MAX_ASSISTANT_SKILLS,
  MAX_SKILL_PROMPT_CHARS,
  normalizeSkillCommand,
} from "@/lib/settings/types";
import { cn } from "@/lib/utils";

const SETTINGS_ENDPOINT = "/api/settings";
const NUMBER_FORMAT = new Intl.NumberFormat("en-US");

type SkillRowDraft = {
  id: string;
  command: string;
  prompt: string;
  commandTouched: boolean;
  promptTouched: boolean;
};

type SaveStatus = { kind: "info" | "error"; text: string } | null;

function createRowId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `skill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function toDraftRows(skills: ReadonlyArray<AssistantSkill>): SkillRowDraft[] {
  return skills.map((skill) => ({
    id: skill.id,
    command: skill.command,
    prompt: skill.prompt,
    commandTouched: false,
    promptTouched: false,
  }));
}

function areSkillsEqual(
  rows: ReadonlyArray<SkillRowDraft>,
  saved: ReadonlyArray<AssistantSkill>,
): boolean {
  if (rows.length !== saved.length) return false;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const target = saved[i];
    if (
      row.id !== target.id ||
      normalizeSkillCommand(row.command) !== target.command ||
      row.prompt.trim() !== target.prompt
    ) {
      return false;
    }
  }
  return true;
}

type RowValidation = {
  commandError: string | null;
  promptError: string | null;
  showCommandError: boolean;
  showPromptError: boolean;
};

/**
 * Settings card for managing reusable assistant slash-command skills stored in
 * workspace settings (`app_settings.settings.skills`).
 */
export function SkillsSection({
  initialSkills,
  onSettingsSaved,
}: {
  initialSkills: AssistantSkill[];
  onSettingsSaved?: (settings: AppSettings) => void;
}) {
  const [savedSkills, setSavedSkills] = useState<AssistantSkill[]>(initialSkills);
  const [rows, setRows] = useState<SkillRowDraft[]>(() =>
    toDraftRows(initialSkills),
  );
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<SaveStatus>(null);
  const [pendingFocusId, setPendingFocusId] = useState<string | null>(null);
  const commandInputRefs = useRef<Map<string, HTMLInputElement>>(new Map());

  useEffect(() => {
    if (!pendingFocusId) return;
    const input = commandInputRefs.current.get(pendingFocusId);
    if (input) {
      input.focus();
      setPendingFocusId(null);
    }
  }, [pendingFocusId, rows]);

  const validations = useMemo<Map<string, RowValidation>>(() => {
    const commandCounts = new Map<string, number>();
    for (const row of rows) {
      const normalized = normalizeSkillCommand(row.command);
      if (normalized) {
        commandCounts.set(normalized, (commandCounts.get(normalized) ?? 0) + 1);
      }
    }

    const result = new Map<string, RowValidation>();
    for (const row of rows) {
      const normalized = normalizeSkillCommand(row.command);
      const trimmedPrompt = row.prompt.trim();

      let commandError: string | null = null;
      let commandErrorImmediate = false;
      if (!normalized) {
        commandError = "Command is required.";
      } else if (!isValidSkillCommand(normalized)) {
        commandError =
          "Use 1–48 lowercase letters, numbers, hyphens, or underscores.";
        commandErrorImmediate = true;
      } else if ((commandCounts.get(normalized) ?? 0) > 1) {
        commandError = `Duplicate command "/${normalized}".`;
        commandErrorImmediate = true;
      }

      let promptError: string | null = null;
      let promptErrorImmediate = false;
      if (!trimmedPrompt) {
        promptError = "Instructions are required.";
      } else if (trimmedPrompt.length > MAX_SKILL_PROMPT_CHARS) {
        promptError = `Exceeds ${NUMBER_FORMAT.format(MAX_SKILL_PROMPT_CHARS)} characters.`;
        promptErrorImmediate = true;
      }

      // Show empty-field errors once the user blurs the field or edits the
      // sibling field in the same row, while format/duplicate/limit errors
      // show immediately as you type.
      const showCommandError = Boolean(
        commandError &&
          (commandErrorImmediate ||
            row.commandTouched ||
            trimmedPrompt.length > 0),
      );
      const showPromptError = Boolean(
        promptError && (promptErrorImmediate || row.promptTouched),
      );

      result.set(row.id, {
        commandError,
        promptError,
        showCommandError,
        showPromptError,
      });
    }

    return result;
  }, [rows]);

  const hasErrors = useMemo(() => {
    for (const v of validations.values()) {
      if (v.commandError || v.promptError) return true;
    }
    return false;
  }, [validations]);

  const isDirty = useMemo(
    () => !areSkillsEqual(rows, savedSkills),
    [rows, savedSkills],
  );
  const canAdd = rows.length < MAX_ASSISTANT_SKILLS && !saving;
  const canSave = isDirty && !hasErrors && !saving;

  const updateRow = (id: string, patch: Partial<SkillRowDraft>) => {
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
    if (status) setStatus(null);
  };

  const handleAddSkill = () => {
    if (!canAdd) return;
    const id = createRowId();
    setRows((prev) => [
      ...prev.map((row) => ({
        ...row,
        commandTouched: true,
        promptTouched: true,
      })),
      {
        id,
        command: "",
        prompt: "",
        commandTouched: false,
        promptTouched: false,
      },
    ]);
    setPendingFocusId(id);
    if (status) setStatus(null);
  };

  const handleRemoveSkill = (id: string) => {
    setRows((prev) => prev.filter((row) => row.id !== id));
    if (status) setStatus(null);
  };

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setStatus(null);

    const payload: AssistantSkill[] = rows.map((row) => ({
      id: row.id,
      command: normalizeSkillCommand(row.command),
      prompt: row.prompt.trim(),
    }));

    try {
      const res = await fetch(SETTINGS_ENDPOINT, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ skills: payload }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        settings?: AppSettings;
        error?: string;
      };

      if (!res.ok || !body.settings) {
        setStatus({
          kind: "error",
          text: body.error ?? "Couldn't save skills. Try again.",
        });
        return;
      }

      setSavedSkills(body.settings.skills);
      setRows(toDraftRows(body.settings.skills));
      onSettingsSaved?.(body.settings);
      setStatus({ kind: "info", text: "Saved" });
    } catch {
      setStatus({
        kind: "error",
        text: "Couldn't save skills. Try again.",
      });
    } finally {
      setSaving(false);
    }
  };

  const secondaryButtonClass =
    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors enabled:hover:bg-secondary disabled:cursor-default disabled:opacity-50";

  return (
    <section aria-labelledby="assistant-skills-heading" className="mt-10">
      <h2
        id="assistant-skills-heading"
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        Skills
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        Reusable slash commands you can run in the assistant chat, like{" "}
        <code className="rounded bg-secondary/80 px-1 py-0.5 font-mono text-xs text-foreground">
          /copyedit
        </code>{" "}
        or{" "}
        <code className="rounded bg-secondary/80 px-1 py-0.5 font-mono text-xs text-foreground">
          /fact-check
        </code>
        . Type{" "}
        <code className="rounded bg-secondary/80 px-1 py-0.5 font-mono text-xs text-foreground">
          /
        </code>{" "}
        at the start of a message to pick a skill.
      </p>

      <div
        data-testid="skills-card"
        className="mt-5 rounded-xl border border-border bg-card p-5 shadow-[0_4px_20px_rgba(38,76,115,0.05)]"
      >
        {rows.length === 0 ? (
          <div
            data-testid="skills-empty"
            className="rounded-lg border border-dashed border-border bg-secondary/35 px-4 py-6 text-center"
          >
            <p className="text-sm font-medium text-foreground">No skills yet</p>
            <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-muted-foreground">
              Add reusable editorial passes such as{" "}
              <code className="font-mono text-foreground">/copyedit</code> or{" "}
              <code className="font-mono text-foreground">/fact-check</code> so
              you can invoke consistent instructions in one keystroke.
            </p>
          </div>
        ) : (
          <div>
            <div className="mb-2 hidden grid-cols-[190px_minmax(0,1fr)_32px] items-center gap-3 px-0.5 text-[11px] font-medium tracking-wide text-muted-foreground uppercase sm:grid">
              <span>Slash command</span>
              <span>Skill instructions</span>
              <span className="sr-only">Actions</span>
            </div>

            <div className="divide-y divide-border/70">
              {rows.map((row) => {
                const validation = validations.get(row.id);
                const commandError = validation?.showCommandError
                  ? validation.commandError
                  : null;
                const promptError = validation?.showPromptError
                  ? validation.promptError
                  : null;

                return (
                  <div
                    key={row.id}
                    data-testid="skill-row"
                    className="grid grid-cols-[190px_minmax(0,1fr)_32px] items-start gap-3 py-3.5 first:pt-0 last:pb-0 max-sm:grid-cols-[minmax(0,1fr)_32px] max-sm:gap-2.5"
                  >
                    <div className="min-w-0 max-sm:col-start-1 max-sm:row-start-1">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground sm:hidden">
                        Slash command
                      </span>

                      <div
                        className={cn(
                          "flex items-center rounded-lg border bg-background transition-colors focus-within:ring-2",
                          commandError
                            ? "border-[#D44466] focus-within:border-[#D44466] focus-within:ring-[#D44466]/20"
                            : "border-input focus-within:border-ring focus-within:ring-ring/20",
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className="select-none pr-0.5 pl-2.5 font-mono text-sm text-muted-foreground"
                        >
                          /
                        </span>
                        <input
                          ref={(el) => {
                            if (el) {
                              commandInputRefs.current.set(row.id, el);
                            } else {
                              commandInputRefs.current.delete(row.id);
                            }
                          }}
                          type="text"
                          value={row.command}
                          onChange={(e) =>
                            updateRow(row.id, {
                              command: e.target.value.replace(/^\/+/, ""),
                            })
                          }
                          onBlur={() =>
                            updateRow(row.id, { commandTouched: true })
                          }
                          placeholder="copyedit"
                          aria-label="Slash command"
                          data-testid="skill-command-input"
                          aria-invalid={Boolean(commandError) || undefined}
                          spellCheck={false}
                          autoCapitalize="none"
                          autoCorrect="off"
                          className="w-full min-w-0 bg-transparent py-2 pr-2.5 font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/60"
                        />
                      </div>

                      {commandError && (
                        <p
                          role="alert"
                          data-testid="skill-command-error"
                          className="mt-1 text-[11px] leading-snug text-[#D44466]"
                        >
                          {commandError}
                        </p>
                      )}
                    </div>

                    <div className="min-w-0 max-sm:col-span-2 max-sm:row-start-2">
                      <span className="mb-1 block text-xs font-medium text-muted-foreground sm:hidden">
                        Skill instructions
                      </span>
                      <textarea
                        value={row.prompt}
                        onChange={(e) =>
                          updateRow(row.id, { prompt: e.target.value })
                        }
                        onBlur={() =>
                          updateRow(row.id, { promptTouched: true })
                        }
                        onKeyDown={(e) => {
                          if (
                            (e.metaKey || e.ctrlKey) &&
                            e.key === "Enter" &&
                            canSave
                          ) {
                            e.preventDefault();
                            void handleSave();
                          }
                        }}
                        rows={3}
                        placeholder="Tighten prose, fix grammar, and cut filler while preserving my voice…"
                        aria-label="Skill instructions"
                        data-testid="skill-prompt-input"
                        aria-invalid={Boolean(promptError) || undefined}
                        className={cn(
                          "block min-h-[78px] w-full resize-y rounded-lg border bg-background px-3 py-2 text-sm leading-relaxed text-foreground transition-colors placeholder:text-muted-foreground/65 focus:outline-none focus:ring-2",
                          promptError
                            ? "border-[#D44466] focus:border-[#D44466] focus:ring-[#D44466]/20"
                            : "border-input focus:border-ring focus:ring-ring/20",
                        )}
                      />

                      {promptError && (
                        <p
                          role="alert"
                          data-testid="skill-prompt-error"
                          className="mt-1 text-[11px] leading-snug text-[#D44466]"
                        >
                          {promptError}
                        </p>
                      )}
                    </div>

                    <button
                      type="button"
                      aria-label="Remove skill"
                      title="Remove skill"
                      data-testid="skill-remove-button"
                      disabled={saving}
                      onClick={() => handleRemoveSkill(row.id)}
                      className="mt-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-secondary hover:text-[#B8334F] disabled:cursor-default disabled:opacity-50 max-sm:col-start-2 max-sm:row-start-1 max-sm:mt-6"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <button
              type="button"
              data-testid="skills-add-button"
              disabled={!canAdd}
              onClick={handleAddSkill}
              className={secondaryButtonClass}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              Add skill
            </button>

            {rows.length > 0 && (
              <span className="tabular-nums text-muted-foreground">
                {rows.length} / {MAX_ASSISTANT_SKILLS} skills
              </span>
            )}

            {status && (
              <span
                role={status.kind === "error" ? "alert" : "status"}
                data-testid="skills-status"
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

          <button
            type="button"
            data-testid="skills-save-button"
            disabled={!canSave}
            onClick={() => void handleSave()}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground transition-colors enabled:hover:bg-primary/90 disabled:cursor-default disabled:opacity-50"
          >
            {saving ? "Saving…" : "Save"}
          </button>
        </div>
      </div>

      <p className="mt-3 px-1 text-xs text-muted-foreground">
        Commands are stored lowercase without spaces. Skill instructions apply
        only to the turn where you invoke the slash command.
      </p>
    </section>
  );
}
