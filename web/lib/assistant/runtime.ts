import type { ProviderMetadata, ToolSet } from "ai";
import { updateDocumentMeta } from "@/lib/document/storage";
import type { AssistantDocumentHandle } from "./types";
import { buildMemoryCapabilities } from "./memory";
import { buildWebCapabilities } from "./web-tools";

/**
 * Shared tool-loop step ceiling across both the sidebar chat and inline
 * comment assistants so multi-step web research + edits behave consistently.
 */
export const MAX_ASSISTANT_TOOL_STEPS = 20;

/**
 * Returns every cross-surface assistant capability (tools + co-located prompt
 * instructions). Adding a global capability here wires it into both the
 * sidebar chat and inline comment assistants automatically.
 */
export async function buildSharedCapabilities(includeMemory = true) {
  const memory = includeMemory ? await buildMemoryCapabilities() : undefined;
  const web = buildWebCapabilities();
  return {
    tools: {
      ...web.tools,
      ...memory?.tools,
    },
    instructions: [...web.instructions, ...(memory?.instructions ?? [])],
  };
}

/**
 * Returns a new tool record with keys sorted lexicographically by UTF-16 code
 * unit so varying registration orders (such as MCP tool listings) cannot shift
 * serialized tool schemas and bust provider prompt caches.
 */
export function sortToolSet<T extends ToolSet>(tools: T): T {
  const entries = Object.entries(tools).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return Object.fromEntries(entries) as T;
}

/**
 * Reads the dollar cost OpenRouter attached to one model step via usage
 * accounting (`providerMetadata.openrouter.usage.cost`). Returns 0 when the
 * step carries no cost, such as with the mock model.
 */
export function getOpenRouterCost(
  metadata: ProviderMetadata | undefined,
): number {
  const usage = metadata?.openrouter?.usage as { cost?: unknown } | undefined;
  return typeof usage?.cost === "number" ? usage.cost : 0;
}

export type AssistantUsageSummary = {
  inputTokens?: number;
  outputTokens?: number;
};

export type AssistantStepUsage = {
  inputTokens?: number;
  outputTokens?: number;
  inputTokenDetails?: {
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    noCacheTokens?: number;
  };
  raw?: unknown;
};

export type AssistantStepWithMetadata = {
  providerMetadata?: ProviderMetadata;
  usage?: AssistantStepUsage;
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Extracts verified cache telemetry for one model step.
 *
 * `@openrouter/ai-sdk-provider` normalizes a *missing* `cached_tokens` field
 * to `0` inside `inputTokenDetails.cacheReadTokens`, so we check OpenRouter's
 * raw `prompt_tokens_details.cached_tokens` or `providerMetadata.openrouter`
 * `usage.cachedTokens` to distinguish a genuine `0` cache read from missing
 * telemetry. Non-OpenRouter / mock steps without `raw` fall back to explicit
 * `inputTokenDetails.cacheReadTokens`.
 */
function extractStepCacheTelemetry(step: AssistantStepWithMetadata): {
  hasCacheReadTelemetry: boolean;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
} {
  const details = step.usage?.inputTokenDetails;
  const raw = isPlainObject(step.usage?.raw) ? step.usage.raw : undefined;
  const rawPromptDetails = isPlainObject(raw?.prompt_tokens_details)
    ? raw.prompt_tokens_details
    : undefined;
  const openrouterUsage = isPlainObject(step.providerMetadata?.openrouter?.usage)
    ? step.providerMetadata.openrouter.usage
    : undefined;

  const rawCachedTokens =
    typeof rawPromptDetails?.cached_tokens === "number"
      ? rawPromptDetails.cached_tokens
      : typeof openrouterUsage?.cachedTokens === "number"
        ? openrouterUsage.cachedTokens
        : undefined;

  let hasCacheReadTelemetry = false;
  let cacheReadTokens = 0;

  if (rawCachedTokens !== undefined) {
    hasCacheReadTelemetry = true;
    cacheReadTokens = Math.max(0, rawCachedTokens);
  } else if (
    raw === undefined &&
    openrouterUsage === undefined &&
    typeof details?.cacheReadTokens === "number"
  ) {
    hasCacheReadTelemetry = true;
    cacheReadTokens = Math.max(0, details.cacheReadTokens);
  }

  const rawCacheWriteTokens =
    typeof details?.cacheWriteTokens === "number"
      ? details.cacheWriteTokens
      : typeof rawPromptDetails?.cache_write_tokens === "number"
        ? rawPromptDetails.cache_write_tokens
        : undefined;

  const cacheWriteTokens =
    rawCacheWriteTokens !== undefined
      ? Math.max(0, rawCacheWriteTokens)
      : undefined;

  return {
    hasCacheReadTelemetry,
    cacheReadTokens,
    cacheWriteTokens,
  };
}

/**
 * Persists aggregate token counts, per-step context footprints, verified cache
 * read/write telemetry, last-reply snapshot, and per-step OpenRouter spend
 * into the document's metadata envelope. Logs write failures without failing
 * the reply.
 */
export async function recordDocumentUsage({
  document,
  modelId,
  usage,
  steps,
  recordLastReply = true,
}: {
  document: AssistantDocumentHandle;
  modelId: string;
  usage: AssistantUsageSummary;
  steps: ReadonlyArray<AssistantStepWithMetadata>;
  /** Set false for internal helper calls (such as compaction) so totals accrue without overwriting the user-facing "Last reply" snapshot. */
  recordLastReply?: boolean;
}): Promise<void> {
  const inputTokens = usage.inputTokens ?? 0;
  const outputTokens = usage.outputTokens ?? 0;
  if (inputTokens === 0 && outputTokens === 0) return;

  // A tool-using reply spans several model steps, each billed separately.
  const costUsd = steps.reduce(
    (sum, step) => sum + getOpenRouterCost(step.providerMetadata),
    0,
  );

  let lastStepInputTokens: number | undefined;
  let peakStepInputTokens = 0;
  let replyCacheTrackedInputTokens = 0;
  let replyCacheReadTokens = 0;
  let replyCacheWriteTokens = 0;
  let hasReplyCacheWrite = false;

  for (const step of steps) {
    const stepIn = step.usage?.inputTokens;
    if (typeof stepIn === "number" && stepIn > 0) {
      lastStepInputTokens = stepIn;
      if (stepIn > peakStepInputTokens) {
        peakStepInputTokens = stepIn;
      }
    }

    const telemetry = extractStepCacheTelemetry(step);
    if (telemetry.hasCacheReadTelemetry && typeof stepIn === "number" && stepIn > 0) {
      replyCacheTrackedInputTokens += stepIn;
      replyCacheReadTokens += Math.min(stepIn, telemetry.cacheReadTokens);
    }
    if (telemetry.cacheWriteTokens !== undefined) {
      hasReplyCacheWrite = true;
      replyCacheWriteTokens += telemetry.cacheWriteTokens;
    }
  }

  const recordedAt = new Date().toISOString();

  try {
    await updateDocumentMeta(
      document.id,
      (meta) => {
        const existing = meta.usage[modelId];
        const nextPeak = Math.max(
          existing?.peakInputTokens ?? 0,
          peakStepInputTokens,
        );
        const nextCacheRead =
          (existing?.cacheReadTokens ?? 0) + replyCacheReadTokens;
        const nextCacheTrackedInput =
          (existing?.cacheTrackedInputTokens ?? 0) +
          replyCacheTrackedInputTokens;
        const hasCumulativeCacheWrite =
          hasReplyCacheWrite || existing?.cacheWriteTokens !== undefined;
        const nextCacheWrite =
          (existing?.cacheWriteTokens ?? 0) + replyCacheWriteTokens;

        meta.usage[modelId] = {
          inputTokens: (existing?.inputTokens ?? 0) + inputTokens,
          outputTokens: (existing?.outputTokens ?? 0) + outputTokens,
          costUsd: (existing?.costUsd ?? 0) + costUsd,
          ...(lastStepInputTokens !== undefined
            ? { lastInputTokens: lastStepInputTokens }
            : existing?.lastInputTokens !== undefined
              ? { lastInputTokens: existing.lastInputTokens }
              : {}),
          ...(nextPeak > 0 ? { peakInputTokens: nextPeak } : {}),
          ...(nextCacheRead > 0 || nextCacheTrackedInput > 0
            ? { cacheReadTokens: nextCacheRead }
            : {}),
          ...(hasCumulativeCacheWrite
            ? { cacheWriteTokens: nextCacheWrite }
            : {}),
          ...(nextCacheTrackedInput > 0
            ? { cacheTrackedInputTokens: nextCacheTrackedInput }
            : {}),
        };

        if (recordLastReply) {
          meta.lastReplyUsage = {
            modelId,
            inputTokens,
            outputTokens,
            costUsd,
            steps: Math.max(1, steps.length),
            cacheTrackedInputTokens: replyCacheTrackedInputTokens,
            cacheReadTokens: replyCacheReadTokens,
            ...(hasReplyCacheWrite
              ? { cacheWriteTokens: replyCacheWriteTokens }
              : {}),
            recordedAt,
          };
        }
      },
    );
  } catch (err) {
    console.error("Failed to update document usage metadata:", err);
  }
}

/**
 * Returns whether an error (or its causal chain) represents an abort, or the
 * associated request signal has already been aborted.
 */
export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  let current: unknown = error;
  for (let depth = 0; depth < 4 && current != null; depth++) {
    if (
      typeof current === "object" &&
      "name" in current &&
      (current as { name?: unknown }).name === "AbortError"
    ) {
      return true;
    }
    current =
      typeof current === "object" && "cause" in current
        ? (current as { cause?: unknown }).cause
        : undefined;
  }
  return false;
}

/**
 * Sums token usage across completed steps (used when a run is aborted before
 * `onEnd` provides a combined `totalUsage`).
 */
export function sumStepUsage(
  steps: ReadonlyArray<AssistantStepWithMetadata>,
): AssistantUsageSummary {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const step of steps) {
    inputTokens += step.usage?.inputTokens ?? 0;
    outputTokens += step.usage?.outputTokens ?? 0;
  }
  return { inputTokens, outputTokens };
}

/**
 * Builds an AI SDK `onEnd` callback for either `streamText` or `generateText`
 * so both assistant surfaces share one usage-recording path.
 */
export function createUsageRecorder({
  document,
  modelId,
  recordLastReply = true,
}: {
  document: AssistantDocumentHandle | undefined;
  modelId: string;
  recordLastReply?: boolean;
}) {
  return ({
    usage,
    steps,
  }: {
    usage: AssistantUsageSummary;
    steps: ReadonlyArray<AssistantStepWithMetadata>;
  }) => {
    if (!document) return;
    return recordDocumentUsage({
      document,
      modelId,
      usage,
      steps,
      recordLastReply,
    });
  };
}

/**
 * Builds an AI SDK `onAbort` callback for `streamText` (and abort recovery in
 * `generateText`) so token usage and OpenRouter spend from steps completed
 * before cancellation are still recorded.
 */
export function createAbortUsageRecorder({
  document,
  modelId,
  recordLastReply = true,
}: {
  document: AssistantDocumentHandle | undefined;
  modelId: string;
  recordLastReply?: boolean;
}) {
  return ({
    steps,
  }: {
    steps: ReadonlyArray<AssistantStepWithMetadata>;
  }) => {
    if (!document || steps.length === 0) return;
    const usage = sumStepUsage(steps);
    return recordDocumentUsage({
      document,
      modelId,
      usage,
      steps,
      recordLastReply,
    });
  };
}
