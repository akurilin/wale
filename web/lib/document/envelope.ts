/** Per-model token accumulator stored with each document. */
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
};

/**
 * Metadata stored beside the TipTap document in the `documents.meta` column:
 * token usage per model and the model the user picked for this document.
 */
export type DocumentMeta = {
  usage: Record<string, ModelUsage>;
  selectedModel?: string;
};
