import type { ProviderMetadata } from "ai";
import { updateDocumentMeta } from "@/lib/document/storage";
import type { AssistantDocumentHandle } from "./types";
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
export function buildSharedCapabilities() {
  const web = buildWebCapabilities();
  return {
    tools: {
      ...web.tools,
    },
    instructions: [...web.instructions],
  };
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
  inputTokenDetails?: {
    cacheReadTokens?: number;
  };
};

export type AssistantStepWithMetadata = {
  providerMetadata?: ProviderMetadata;
  usage?: AssistantStepUsage;
};

/**
 * Persists aggregate token counts, per-step context footprints, cache reads,
 * and per-step OpenRouter spend into the document's metadata envelope. Logs
 * write failures without failing the reply.
 */
export async function recordDocumentUsage({
  document,
  modelId,
  usage,
  steps,
}: {
  document: AssistantDocumentHandle;
  modelId: string;
  usage: AssistantUsageSummary;
  steps: ReadonlyArray<AssistantStepWithMetadata>;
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
  let cacheReadTokens = 0;

  for (const step of steps) {
    const stepIn = step.usage?.inputTokens;
    if (typeof stepIn === "number" && stepIn > 0) {
      lastStepInputTokens = stepIn;
      if (stepIn > peakStepInputTokens) {
        peakStepInputTokens = stepIn;
      }
    }
    const stepCacheRead = step.usage?.inputTokenDetails?.cacheReadTokens;
    if (typeof stepCacheRead === "number" && stepCacheRead > 0) {
      cacheReadTokens += stepCacheRead;
    }
  }

  try {
    await updateDocumentMeta(
      document.id,
      { temporary: document.temporary },
      (meta) => {
        const existing = meta.usage[modelId];
        const nextPeak = Math.max(
          existing?.peakInputTokens ?? 0,
          peakStepInputTokens,
        );
        const nextCacheRead = (existing?.cacheReadTokens ?? 0) + cacheReadTokens;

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
          ...(nextCacheRead > 0 ? { cacheReadTokens: nextCacheRead } : {}),
        };
      },
    );
  } catch (err) {
    console.error("Failed to update document usage metadata:", err);
  }
}

/**
 * Builds an AI SDK `onEnd` callback for either `streamText` or `generateText`
 * so both assistant surfaces share one usage-recording path.
 */
export function createUsageRecorder({
  document,
  modelId,
}: {
  document: AssistantDocumentHandle | undefined;
  modelId: string;
}) {
  return ({
    usage,
    steps,
  }: {
    usage: AssistantUsageSummary;
    steps: ReadonlyArray<AssistantStepWithMetadata>;
  }) => {
    if (!document) return;
    return recordDocumentUsage({ document, modelId, usage, steps });
  };
}
