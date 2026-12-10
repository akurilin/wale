import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createMockAssistantModel, createMockTitleModel } from "./mock-model";
import {
  type AssistantReasoningEffort,
  DEFAULT_FAST_MODEL_ID,
  DEFAULT_MODEL_ID,
  MOCK_MODEL_ID,
} from "./model-ids";

// Tests and local debugging can swap in a deterministic mock model so the
// assistant pipeline can be exercised without calling a live provider.
const useMockAssistantModel =
  process.env.WALE_ASSISTANT_MODEL === MOCK_MODEL_ID;

/**
 * All models are reached through OpenRouter, so any model on
 * https://openrouter.ai/models can be picked per document with one key.
 * The provider reads OPENROUTER_API_KEY from the environment on each request,
 * so a missing key fails the chat request rather than app startup.
 */
const openrouter = createOpenRouter();

/** The model used when a request doesn't name one. */
export const defaultModelId = useMockAssistantModel
  ? MOCK_MODEL_ID
  : DEFAULT_MODEL_ID;

/**
 * Resolves the effective model ID from an optional per-request override, an
 * optional saved document model selection, and the global default.
 */
export function resolveAssistantModelId({
  requestedModel,
  selectedModel,
}: {
  requestedModel?: string;
  selectedModel?: string;
} = {}): string {
  if (useMockAssistantModel) {
    return MOCK_MODEL_ID;
  }

  return requestedModel?.trim() || selectedModel?.trim() || DEFAULT_MODEL_ID;
}

/**
 * Resolves the effective model ID and runtime instance from an optional
 * per-request override, an optional saved document model selection, an optional
 * reasoning effort, and the global default. When the deterministic mock model
 * is active, `modelId` always reports `MOCK_MODEL_ID` so prompts and usage
 * records stay accurate.
 */
export function resolveAssistantModel({
  requestedModel,
  selectedModel,
  reasoningEffort,
  provider = openrouter,
}: {
  requestedModel?: string;
  selectedModel?: string;
  reasoningEffort?: AssistantReasoningEffort;
  provider?: typeof openrouter;
} = {}) {
  const modelId = resolveAssistantModelId({ requestedModel, selectedModel });
  if (useMockAssistantModel) {
    return {
      modelId: MOCK_MODEL_ID,
      model: createMockAssistantModel(),
    };
  }

  return {
    modelId,
    model: provider(modelId, {
      usage: { include: true },
      ...(reasoningEffort ? { reasoning: { effort: reasoningEffort } } : {}),
    }),
  };
}

/**
 * Creates a model instance for the given OpenRouter model ID (for example
 * "anthropic/claude-haiku-5.5"). Usage accounting is switched on so each
 * response reports its actual dollar cost, which run-assistant records per
 * document. When the mock model is active the ID is ignored.
 */
export function createModel(
  modelId?: string,
  reasoningEffort?: AssistantReasoningEffort,
) {
  return resolveAssistantModel({ requestedModel: modelId, reasoningEffort })
    .model;
}

/**
 * Cheap, fast model that writes the short titles on assistant session tabs.
 * Fixed rather than the workspace's Fast tier so a pricier Fast pick doesn't
 * make every new tab cost more.
 */
export const SESSION_TITLE_MODEL_ID = DEFAULT_FAST_MODEL_ID;

/** Model instance for session tab titles (the deterministic mock in tests). */
export function createSessionTitleModel() {
  return useMockAssistantModel
    ? createMockTitleModel()
    : openrouter(SESSION_TITLE_MODEL_ID);
}
