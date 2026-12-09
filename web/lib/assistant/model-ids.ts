/**
 * Two-tier assistant model selection:
 * - "fast": everyday editing (grammar, tightening, quick margin comments)
 * - "deep": big-picture editorial thinking (structure, sequencing, voice)
 */
export type AssistantModelTier = "fast" | "deep";

/** OpenRouter reasoning effort mapped automatically from each assistant tier. */
export type AssistantReasoningEffort = "medium" | "high";

export const DEFAULT_FAST_MODEL_ID = "anthropic/claude-haiku-5.5";
export const DEFAULT_DEEP_MODEL_ID = "anthropic/claude-opus-5.5";
export const DEFAULT_MODEL_TIER: AssistantModelTier = "fast";

/** Give cheaper Fast models more reasoning budget for everyday edits. */
export function getReasoningEffortForTier(
  tier: AssistantModelTier,
): AssistantReasoningEffort {
  return tier === "deep" ? "medium" : "high";
}

/**
 * OpenRouter model ID used when a document has no saved model choice.
 * Lives in its own module so client components can import it without pulling
 * in the server-only OpenRouter provider. Any ID from
 * https://openrouter.ai/models that supports tool calling works here.
 */
export const DEFAULT_MODEL_ID = DEFAULT_FAST_MODEL_ID;

/** Model ID reported when the deterministic test model is active. */
export const MOCK_MODEL_ID = "mock-document-edit";

export function isAssistantModelTier(value: unknown): value is AssistantModelTier {
  return value === "fast" || value === "deep";
}

/**
 * Returns a concise human-readable model label for tight spaces like the
 * Fast / Deep toggle (e.g. "Anthropic: Claude Opus 5.5" -> "Claude Opus 5.5").
 */
export function formatShortModelName(
  modelId: string,
  displayName?: string,
): string {
  if (displayName) {
    const stripped = displayName.replace(/^[^:]+:\s*/, "").trim();
    if (stripped.length > 0) return stripped;
  }

  const slug = modelId.includes("/") ? modelId.split("/").slice(1).join("/") : modelId;
  return slug
    .replace(/:[^:]+$/, "")
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => {
      if (/^\d+(\.\d+)*$/.test(part)) return part;
      if (/^gpt$/i.test(part)) return "GPT";
      if (/^glm$/i.test(part)) return "GLM";
      if (/^deepseek$/i.test(part)) return "DeepSeek";
      if (/^minimax$/i.test(part)) return "MiniMax";
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}
