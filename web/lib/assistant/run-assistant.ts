import { createContextManager } from "./compaction";
import type { OpenRouterProvider } from "@openrouter/ai-sdk-provider";
import { convertToModelMessages, isStepCount, streamText } from "ai";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { documentExists, readDocumentMeta } from "@/lib/document/storage";
import { readAppSettings } from "@/lib/settings/storage";
import {
  type AppSettings,
  DEFAULT_APP_SETTINGS,
  getModelIdForTier,
  matchInvokedSkill,
  resolveDocumentModelTier,
} from "@/lib/settings/types";
import {
  createAnthropicCachedSystemMessage,
  isAnthropicModelId,
} from "./context-window";
import {
  buildDocumentCapabilities,
  buildWalkthroughReaderTool,
} from "./document-tools";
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
  createAbortUsageRecorder,
  createUsageRecorder,
  MAX_ASSISTANT_TOOL_STEPS,
  sortToolSet,
} from "./runtime";
import type { AssistantRequest } from "./types";

/**
 * Converts a validated sidebar assistant request into a streaming model call.
 * Composes per-document editing capabilities with the shared cross-surface
 * assistant runtime (model resolution, web tools, prompt, context compaction, and
 * usage ledger).
 */
export async function runAssistant(
  request: AssistantRequest,
  options: { abortSignal?: AbortSignal } = {},
) {
  return streamText(await prepareAssistantCall(request, options));
}

// Share the exact prompt and tool loop with the benchmark. Provider, limits,
// and abortSignal are internal options, never fields in the public assistant request.
export async function prepareAssistantCall(
  request: AssistantRequest,
  options: {
    limits?: ModelContextLimits;
    includeMemory?: boolean;
    provider?: OpenRouterProvider;
    abortSignal?: AbortSignal;
    maxSteps?: number;
  } = {},
) {
  options.abortSignal?.throwIfAborted();
  const rawMessages = await convertToModelMessages(request.messages, {
    ignoreIncompleteToolCalls: true,
  });
  if (request.document && !(await documentExists(request.document.id))) {
    throw new DocumentNotFoundError(request.document.id);
  }
  const documentCapabilities = request.document
    ? buildDocumentCapabilities({
        surface: "app", document: request.document,
        reviewMode: request.reviewMode === true,
      })
    : undefined;

  // During playback only expose a host-bound document reader, even for an explicit edit request.
  const discussing = request.walkthroughQuestion && request.document && documentCapabilities;
  const sharedCapabilities = await buildSharedCapabilities(!discussing && options.includeMemory !== false);
  const mergedTools = discussing ? {
    ...buildWalkthroughReaderTool(request.document!),
  } : {
    ...documentCapabilities?.tools,
    ...sharedCapabilities.tools,
  };
  const tools =
    Object.keys(mergedTools).length > 0 ? sortToolSet(mergedTools) : undefined;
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
  let loadedSettings: AppSettings | undefined;
  if (!request.model || !tier) {
    loadedSettings = await readAppSettings().catch(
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
        request.model === loadedSettings.assistantModels.deepModelId &&
        loadedSettings.assistantModels.deepModelId !==
          loadedSettings.assistantModels.fastModelId
      ) {
        tier = "deep";
      } else if (meta) {
        tier = resolveDocumentModelTier(meta, loadedSettings);
      } else {
        tier = DEFAULT_MODEL_TIER;
      }
    }
    if (!request.model) {
      selectedModel = getModelIdForTier(tier, loadedSettings);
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

  // Resolve any slash-command skill on the server when the caller didn't
  // attach a frozen request context for the latest user turn (e.g. direct API
  // callers).
  let fallbackSkill: { command: string; prompt: string } | undefined;
  const lastUserUiMessage = [...request.messages]
    .reverse()
    .find((message) => message.role === "user");
  const hasFrozenLatestContext = Boolean(
    lastUserUiMessage?.id &&
      request.requestContexts?.[lastUserUiMessage.id]?.trim(),
  );
  if (!hasFrozenLatestContext && lastUserUiMessage) {
    const lastUserText = lastUserUiMessage.parts
      .filter(
        (part): part is Extract<(typeof lastUserUiMessage.parts)[number], { type: "text" }> =>
          part.type === "text" && typeof part.text === "string",
      )
      .map((part) => part.text)
      .join("\n");
    if (lastUserText.trimStart().startsWith("/")) {
      const settings =
        loadedSettings ??
        (await readAppSettings().catch(() => DEFAULT_APP_SETTINGS));
      const matched = matchInvokedSkill(lastUserText, settings.skills);
      if (matched) {
        fallbackSkill = { command: matched.command, prompt: matched.prompt };
      }
    }
  }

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
      skill: fallbackSkill,
    }),
    activeDocumentId: request.document?.id,
  });

  const enableAnthropicCache = isAnthropicModelId(modelId);
  const instructions = enableAnthropicCache
    ? createAnthropicCachedSystemMessage(instructionsText)
    : instructionsText;
  const maxSteps = options.maxSteps ?? MAX_ASSISTANT_TOOL_STEPS;
  options.abortSignal?.throwIfAborted();
  return {
    model,
    messages: messagesWithRequestContext,
    instructions,
    tools,
    abortSignal: options.abortSignal,
    // Cap each step's reply at the output budget reserved for generation.
    // Without it OpenRouter assumes a huge worst-case reply when sizing its
    // in-flight spend hold, and refuses requests with a 402 even when the
    // account has credits left.
    maxOutputTokens: limits.outputReserveTokens,
    stopWhen: tools ? isStepCount(maxSteps) : undefined,
    prepareStep: createContextManager({
      document: request.document,
      conversation: request.messages[0]?.id,
      limits,
      tools,
      maxSteps,
      instructions: instructionsText,
      cache: enableAnthropicCache,
      provider: options.provider,
      abortSignal: options.abortSignal,
    }),
    onEnd: createUsageRecorder({
      document: request.document,
      modelId,
    }),
    onAbort: createAbortUsageRecorder({
      document: request.document,
      modelId,
    }),
  };
}
