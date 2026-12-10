import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import { convertToModelMessages, isStepCount, streamText } from "ai";
import { readDocumentMeta } from "@/lib/document/storage";
import { readAppSettings } from "@/lib/settings/storage";
import {
  DEFAULT_APP_SETTINGS,
  getModelIdForTier,
  resolveDocumentModelTier,
} from "@/lib/settings/types";
import {
  applyAnthropicCacheBreakpoints,
  createAnthropicCachedSystemMessage,
  createPrepareStepPruner,
  isAnthropicModelId,
  pruneModelMessagesForContext,
  type PruningPolicy,
} from "./context-window";
import { buildDocumentCapabilities } from "./document-tools";
import { resolveAssistantModel, resolveAssistantModelId } from "./model";
import { getModelContextLimits, type ModelContextLimits } from "./model-catalog";
import {
  type AssistantModelTier,
  DEFAULT_MODEL_TIER,
  getReasoningEffortForTier,
} from "./model-ids";
import {
  applyRequestContextsToUserMessages,
  buildChatSystemPrompt,
  buildRequestContextSuffix,
} from "./prompt";
import {
  buildSharedCapabilities,
  createUsageRecorder,
  MAX_ASSISTANT_TOOL_STEPS,
} from "./runtime";
import type { AssistantRequest } from "./types";

/**
 * Converts a validated sidebar assistant request into a streaming model call.
 * Composes per-document editing capabilities with the shared cross-surface
 * assistant runtime (model resolution, web tools, prompt, context pruning, and
 * usage ledger).
 */
export async function runAssistant(request: AssistantRequest) {
  return streamText(await prepareAssistantCall(request));
}

// Share the exact prompt and tool loop with the benchmark. Policy and limits
// are internal options, never fields in the public assistant request.
export async function prepareAssistantCall(
  request: AssistantRequest,
  options: {
    policy?: PruningPolicy;
    limits?: ModelContextLimits;
    provider?: OpenRouterProvider;
  } = {},
) {
  const { policy } = options;
  const rawMessages = await convertToModelMessages(request.messages);
  const documentCapabilities = request.document
    ? buildDocumentCapabilities(request.document)
    : undefined;
  const sharedCapabilities = buildSharedCapabilities();

  // During playback only expose document reading, even for an explicit edit request.
  const discussing = request.walkthroughQuestion && documentCapabilities;
  const mergedTools = discussing ? {
    read_document: documentCapabilities.tools.read_document,
  } : {
    ...documentCapabilities?.tools,
    ...sharedCapabilities.tools,
  };
  const tools = Object.keys(mergedTools).length > 0 ? mergedTools : undefined;
  const capabilityInstructions = discussing ? [
    "The writer is asking about the current walkthrough step. Answer concisely in plain text, using the step and conversation as context. Read the live document if needed. Editing and new walkthroughs are unavailable until they exit.",
  ] : [
    ...(documentCapabilities?.instructions ?? []),
    ...sharedCapabilities.instructions,
  ];

  // Respect the request's tier/model override, falling back to the document's
  // saved tier resolved against workspace settings.
  let tier: AssistantModelTier | undefined = request.modelTier;
  let selectedModel: string | undefined;
  if (!request.model || !tier) {
    const settings = await readAppSettings().catch(
      () => DEFAULT_APP_SETTINGS,
    );
    const meta =
      !tier && request.document
        ? await readDocumentMeta(request.document.id).catch(
            () => undefined,
          )
        : undefined;
    if (!tier) {
      if (
        request.model &&
        request.model === settings.assistantModels.deepModelId &&
        settings.assistantModels.deepModelId !==
          settings.assistantModels.fastModelId
      ) {
        tier = "deep";
      } else if (meta) {
        tier = resolveDocumentModelTier(meta, settings);
      } else {
        tier = DEFAULT_MODEL_TIER;
      }
    }
    if (!request.model) {
      selectedModel = getModelIdForTier(tier, settings);
    }
  }

  const modelId = resolveAssistantModelId({
    requestedModel: request.model,
    selectedModel,
  });
  const limits = options.limits ?? (await getModelContextLimits(modelId));
  const reasoningEffort = limits.supportsReasoningEffort
    ? getReasoningEffortForTier(tier)
    : undefined;
  const { model } = resolveAssistantModel({
    requestedModel: modelId,
    reasoningEffort,
    provider: options.provider,
  });
  const instructionsText = buildChatSystemPrompt({
    modelId,
    capabilityInstructions,
  });

  // Replay each user turn's frozen request-context block (and attach a fresh
  // one only when missing on the latest turn) so multi-turn prefixes stay
  // byte-identical for provider prompt caching across turns.
  const messagesWithRequestContext = applyRequestContextsToUserMessages({
    messages: rawMessages,
    uiMessages: request.messages,
    requestContexts: request.requestContexts,
    fallbackLatestContext: buildRequestContextSuffix({
      documentContext: request.documentContext,
      reviewMode: request.reviewMode,
    }),
  });

  // Deterministically prune superseded/aged tool outputs in the model-facing
  // projection while leaving persisted chat history untouched.
  const pruned = pruneModelMessagesForContext({
    messages: messagesWithRequestContext,
    policy,
    instructions: instructionsText,
    tools,
    limits,
  });

  const enableAnthropicCache = isAnthropicModelId(modelId);
  const instructions = enableAnthropicCache
    ? createAnthropicCachedSystemMessage(instructionsText)
    : instructionsText;
  const preparedMessages = enableAnthropicCache
    ? applyAnthropicCacheBreakpoints(pruned.messages)
    : pruned.messages;

  return {
    model,
    messages: preparedMessages,
    instructions,
    tools,
    // Cap each step's reply at the output budget the pruner already reserves.
    // Without it OpenRouter assumes a huge worst-case reply when sizing its
    // in-flight spend hold, and refuses requests with a 402 even when the
    // account has credits left.
    maxOutputTokens: limits.outputReserveTokens,
    stopWhen: tools ? isStepCount(MAX_ASSISTANT_TOOL_STEPS) : undefined,
    prepareStep: tools
      ? createPrepareStepPruner({
          limits,
          tools,
          initialInstructions: instructionsText,
          policy,
          enableAnthropicCacheBreakpoints: enableAnthropicCache,
        })
      : undefined,
    onEnd: createUsageRecorder({
      document: request.document,
      modelId,
    }),
  };
}
