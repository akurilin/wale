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

export type AppSettings = {
  assistantModels: AssistantModelSettings;
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  assistantModels: {
    fastModelId: DEFAULT_FAST_MODEL_ID,
    deepModelId: DEFAULT_DEEP_MODEL_ID,
  },
};

function normalizeModelId(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : fallback;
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
