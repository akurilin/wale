/**
 * OpenRouter model ID used when a document has no saved model choice.
 * Lives in its own module so client components can import it without pulling
 * in the server-only OpenRouter provider. Any ID from
 * https://openrouter.ai/models that supports tool calling works here.
 */
export const DEFAULT_MODEL_ID = "anthropic/claude-haiku-5.5";

/** Model ID reported when the deterministic test model is active. */
export const MOCK_MODEL_ID = "mock-document-edit";
