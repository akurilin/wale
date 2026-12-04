import { convertToModelMessages, isStepCount, streamText } from "ai";
import { readDocumentMeta } from "@/lib/document/storage";
import { buildDocumentCapabilities } from "./document-tools";
import { resolveAssistantModel } from "./model";
import { buildChatSystemPrompt } from "./prompt";
import {
  buildSharedCapabilities,
  createUsageRecorder,
  MAX_ASSISTANT_TOOL_STEPS,
} from "./runtime";
import type { AssistantRequest } from "./types";

/**
 * Converts a validated sidebar assistant request into a streaming model call.
 * Composes per-document editing capabilities with the shared cross-surface
 * assistant runtime (model resolution, web tools, prompt, and usage ledger).
 */
export async function runAssistant(request: AssistantRequest) {
  const messages = await convertToModelMessages(request.messages);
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

  // Respect the document's saved model selection if a caller omits `model`.
  let selectedModel: string | undefined;
  if (!request.model && request.document) {
    const meta = await readDocumentMeta(request.document.id, {
      temporary: request.document.temporary,
    }).catch(() => undefined);
    selectedModel = meta?.selectedModel;
  }

  const { model, modelId } = resolveAssistantModel({
    requestedModel: request.model,
    selectedModel,
  });

  return streamText({
    model,
    messages,
    instructions: buildChatSystemPrompt({
      modelId,
      capabilityInstructions,
      documentContext: request.documentContext,
    }),
    tools,
    stopWhen: tools ? isStepCount(MAX_ASSISTANT_TOOL_STEPS) : undefined,
    onEnd: createUsageRecorder({
      document: request.document,
      modelId,
    }),
  });
}
