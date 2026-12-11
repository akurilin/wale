import {
  type AssistantModelTier,
  DEFAULT_DEEP_MODEL_ID,
  DEFAULT_FAST_MODEL_ID,
  DEFAULT_MODEL_TIER,
  isAssistantModelTier,
} from "@/lib/assistant/model-ids";

export type AssistantModelSettings = {
  fastModelId: string;
  deepModelId: string;
};

export type AssistantSkill = {
  id: string;
  command: string;
  prompt: string;
};

export const SKILL_COMMAND_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/;
export const MAX_ASSISTANT_SKILLS = 50;
export const MAX_SKILL_PROMPT_CHARS = 8_000;

export type AppSettings = {
  assistantModels: AssistantModelSettings;
  skills: AssistantSkill[];
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  assistantModels: {
    fastModelId: DEFAULT_FAST_MODEL_ID,
    deepModelId: DEFAULT_DEEP_MODEL_ID,
  },
  skills: [],
};

function normalizeModelId(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
}

/**
 * Strips any leading `/`, trims surrounding whitespace, and lowercases a
 * slash command slug for validation and storage.
 */
export function normalizeSkillCommand(value: string): string {
  return value.trim().replace(/^\/+/, "").trim().toLowerCase();
}

/** Returns true when a normalized command slug matches the allowed format. */
export function isValidSkillCommand(command: string): boolean {
  return SKILL_COMMAND_PATTERN.test(command);
}

/**
 * Matches a leading `/<command>` at the start of a trimmed user message
 * (followed by end-of-string or whitespace, case-insensitive).
 */
export function matchInvokedSkill(
  text: string,
  skills: ReadonlyArray<AssistantSkill>,
): AssistantSkill | undefined {
  if (skills.length === 0) return undefined;
  const match = text.trimStart().match(/^\/([a-z0-9][a-z0-9_-]{0,47})(?=$|\s)/i);
  if (!match) return undefined;
  const invokedCommand = match[1].toLowerCase();
  return skills.find((skill) => skill.command.toLowerCase() === invokedCommand);
}

function normalizeSkills(raw: unknown): AssistantSkill[] {
  if (!Array.isArray(raw)) return [];

  const result: AssistantSkill[] = [];
  const seenCommands = new Set<string>();

  for (const entry of raw) {
    if (result.length >= MAX_ASSISTANT_SKILLS) break;
    if (!entry || typeof entry !== "object") continue;

    const record = entry as Record<string, unknown>;
    if (
      typeof record.command !== "string" ||
      typeof record.prompt !== "string"
    ) {
      continue;
    }

    const command = normalizeSkillCommand(record.command);
    if (!isValidSkillCommand(command) || seenCommands.has(command)) continue;

    const prompt = record.prompt.trim();
    if (prompt.length === 0 || prompt.length > MAX_SKILL_PROMPT_CHARS) continue;

    const id =
      typeof record.id === "string" && record.id.trim().length > 0
        ? record.id.trim()
        : `skill-${command}`;

    seenCommands.add(command);
    result.push({ id, command, prompt });
  }

  return result;
}

/**
 * Normalizes untrusted or partial JSON settings into a complete `AppSettings`
 * object with sane defaults for any omitted fields.
 */
export function normalizeAppSettings(raw: unknown): AppSettings {
  const record =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawModels =
    record.assistantModels && typeof record.assistantModels === "object"
      ? (record.assistantModels as Record<string, unknown>)
      : {};

  return {
    assistantModels: {
      fastModelId: normalizeModelId(
        rawModels.fastModelId,
        DEFAULT_FAST_MODEL_ID,
      ),
      deepModelId: normalizeModelId(
        rawModels.deepModelId,
        DEFAULT_DEEP_MODEL_ID,
      ),
    },
    skills: normalizeSkills(record.skills),
  };
}

/** Returns the OpenRouter model ID configured for the given tier. */
export function getModelIdForTier(
  tier: AssistantModelTier,
  settings: AppSettings,
): string {
  return tier === "deep"
    ? settings.assistantModels.deepModelId
    : settings.assistantModels.fastModelId;
}

/**
 * Resolves a document's active assistant tier. Prefers the saved
 * `selectedModelTier`, falling back to matching legacy `selectedModel` against
 * the configured Deep model so existing documents keep their intent.
 */
export function resolveDocumentModelTier(
  meta: {
    selectedModelTier?: AssistantModelTier;
    selectedModel?: string;
  },
  settings: AppSettings,
): AssistantModelTier {
  if (isAssistantModelTier(meta.selectedModelTier)) {
    return meta.selectedModelTier;
  }
  if (
    meta.selectedModel &&
    meta.selectedModel === settings.assistantModels.deepModelId
  ) {
    return "deep";
  }
  return DEFAULT_MODEL_TIER;
}
