import { convertToModelMessages, isStepCount, streamText } from "ai";
import { readDocumentMeta } from "@/lib/document/storage";
import { readAppSettings } from "@/lib/settings/storage";
import {
  DEFAULT_APP_SETTINGS,
  getModelIdForTier,
  resolveDocumentModelTier,
} from "@/lib/settings/types";
import {
  createPrepareStepPruner,
  pruneModelMessagesForContext,
} from "./context-window";
import { buildDocumentCapabilities } from "./document-tools";
import { resolveAssistantModel, resolveAssistantModelId } from "./model";
import { getModelContextLimits } from "./model-catalog";
import {
  type AssistantModelTier,
  DEFAULT_MODEL_TIER,
  getReasoningEffortForTier,
} from "./model-ids";
import {
  appendRequestContextToLastUserMessage,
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
  const rawMessages = await convertToModelMessages(request.messages);
  const documentCapabilities = request.document
    ? buildDocumentCapabilities(request.document)
    : undefined;
  const sharedCapabilities = buildSharedCapabilities();

  const mergedTools = {
    ...documentCapabilities?.tools,
    ...sharedCapabilities.tools,
  };
  const tools = Object.keys(mergedTools).length > 0 ? mergedTools : undefined;
  const capabilityInstructions = [
    ...(documentCapabilities?.instructions ?? []),
    ...sharedCapabilities.instructions,
  ];

  // Respect the request's tier/model override, falling back to the document's
  // saved tier resolved against workspace settings.
  let tier: AssistantModelTier | undefined = request.modelTier;
  let selectedModel: string | undefined;
  if (!request.model || !tier) {
    const temporary = request.document?.temporary ?? false;
    const settings = await readAppSettings({ temporary }).catch(
      () => DEFAULT_APP_SETTINGS,
    );
    const meta =
      !tier && request.document
        ? await readDocumentMeta(request.document.id, { temporary }).catch(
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
  const limits = await getModelContextLimits(modelId);
  const reasoningEffort = limits.supportsReasoningEffort
    ? getReasoningEffortForTier(tier)
    : undefined;
  const { model } = resolveAssistantModel({
    requestedModel: modelId,
    reasoningEffort,
  });
  const instructions = buildChatSystemPrompt({
    modelId,
    capabilityInstructions,
  });

  // Append per-request dynamic metadata (timestamp, selection, excerpt) to the
  // latest user message rather than the system prompt so prompt caching stays warm.
  const messagesWithRequestContext = appendRequestContextToLastUserMessage(
    rawMessages,
    buildRequestContextSuffix({ documentContext: request.documentContext }),
  );

  // Deterministically prune superseded/aged tool outputs in the model-facing
  // projection while leaving persisted chat history untouched.
  const pruned = pruneModelMessagesForContext({
    messages: messagesWithRequestContext,
    instructions,
    tools,
    limits,
  });

  return streamText({
    model,
    messages: pruned.messages,
    instructions,
    tools,
    stopWhen: tools ? isStepCount(MAX_ASSISTANT_TOOL_STEPS) : undefined,
    prepareStep: tools
      ? createPrepareStepPruner({
          limits,
          tools,
          initialInstructions: instructions,
        })
      : undefined,
    onEnd: createUsageRecorder({
      document: request.document,
      modelId,
    }),
  });
}
