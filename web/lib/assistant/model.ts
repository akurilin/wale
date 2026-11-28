import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createMockAssistantModel } from "./mock-model";
import { DEFAULT_MODEL_ID, MOCK_MODEL_ID } from "./model-ids";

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
 * Creates a model instance for the given OpenRouter model ID (for example
 * "anthropic/claude-haiku-5.5"). Usage accounting is switched on so each
 * response reports its actual dollar cost, which run-assistant records per
 * document. When the mock model is active the ID is ignored.
 */
export function createModel(modelId?: string) {
  if (useMockAssistantModel) {
    return createMockAssistantModel();
  }
  return openrouter(modelId ?? DEFAULT_MODEL_ID, { usage: { include: true } });
}
