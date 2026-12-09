import type { AssistantModelTier } from "@/lib/assistant/model-ids";
import type { HugoMeta } from "./hugo-meta-schema";

/**
 * Per-model usage accumulator stored with each document. `costUsd` is the
 * actual spend OpenRouter reported for those requests, so the editor can show
 * exact cost for any model without keeping a price table. `lastInputTokens`
 * and `peakInputTokens` track single-step context footprints separately from
 * cumulative `inputTokens` across turns. `cacheTrackedInputTokens` counts only
 * input tokens from steps that actually reported cache telemetry so cumulative
 * cache rates are never diluted by older unmeasured usage.
 */
export type ModelUsage = {
  inputTokens: number;
  outputTokens: number;
  costUsd?: number;
  lastInputTokens?: number;
  peakInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheTrackedInputTokens?: number;
};

/**
 * Aggregated usage snapshot for the most recently completed assistant reply
 * (summed across every model step in that turn, sidebar or margin comment).
 */
export type LastReplyUsage = {
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  steps: number;
  cacheTrackedInputTokens: number;
  cacheReadTokens: number;
  /** Present only when the provider reported explicit cache-write tokens. */
  cacheWriteTokens?: number;
  recordedAt: string;
};

export type ArticleTask = {
  id: string;
  text: string;
  done: boolean;
};

export type Checklist = {
  tasks: ArticleTask[];
};

/**
 * Metadata stored beside the Plate document in the `documents.meta` column:
 * assistant settings, usage, the article checklist and Hugo front matter.
 */
export type DocumentMeta = {
  usage: Record<string, ModelUsage>;
  lastReplyUsage?: LastReplyUsage;
  selectedModel?: string;
  selectedModelTier?: AssistantModelTier;
  checklist?: Checklist;
  hugo?: HugoMeta;
};
