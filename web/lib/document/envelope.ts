import type { AssistantModelTier } from "@/lib/assistant/model-ids";

/**
 * Per-model usage accumulator stored with each document. `costUsd` is the
 * actual spend OpenRouter reported for those requests, so the editor can show
 * exact cost for any model without keeping a price table. `lastInputTokens`
 * and `peakInputTokens` track single-step context footprints separately from
 * cumulative `inputTokens` across turns.
 */
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  lastInputTokens?: number;
  peakInputTokens?: number;
  cacheReadTokens?: number;
};

export type ArticleTask = {
  id: string;
  text: string;
  done: boolean;
};

export type Checklist = {
  tasks: ArticleTask[];
  notes: string;
};

/**
 * Metadata stored beside the Plate document in the `documents.meta` column:
 * assistant settings, usage and the article checklist.
 */
export type DocumentMeta = {
  usage: Record<string, ModelUsage>;
  selectedModel?: string;
  selectedModelTier?: AssistantModelTier;
  checklist?: Checklist;
};
