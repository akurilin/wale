/**
 * Per-model usage accumulator stored with each document. `costUsd` is the
 * actual spend OpenRouter reported for those requests, so the editor can show
 * exact cost for any model without keeping a price table.
 */
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
};

/**
 * Metadata stored beside the TipTap document in the `documents.meta` column:
 * token usage per model and the model the user picked for this document.
 */
export type DocumentMeta = {
  usage: Record<string, ModelUsage>;
  selectedModel?: string;
};
