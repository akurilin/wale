import {
  convertToModelMessages,
  isStepCount,
  type ProviderMetadata,
  streamText,
} from "ai";
import { updateDocumentMeta } from "@/lib/document/storage";
import { buildDocumentTools } from "./document-tools";
import { createModel, defaultModelId } from "./model";
import { buildSystemPrompt } from "./prompt";
import type { AssistantRequest } from "./types";
import { buildWebTools } from "./web-tools";

/**
 * Reads the dollar cost OpenRouter attached to one model step via usage
 * accounting (`providerMetadata.openrouter.usage.cost`). Returns 0 when the
 * step carries no cost, such as with the mock model.
 */
function getOpenRouterCost(metadata: ProviderMetadata | undefined): number {
  const usage = metadata?.openrouter?.usage as { cost?: unknown } | undefined;
  return typeof usage?.cost === "number" ? usage.cost : 0;
}

/**
 * Converts a validated assistant request into a streaming model call.
 * This is the single place where prompt construction, tool wiring, and the
 * model runtime come together before the API route returns a stream response.
 */
export async function runAssistant(request: AssistantRequest) {
  const messages = await convertToModelMessages(request.messages);
  const documentTools = request.document
    ? buildDocumentTools(request.document)
    : undefined;
  const webTools = buildWebTools();
  const tools =
    documentTools || webTools
      ? {
          ...documentTools,
          ...webTools,
        }
      : undefined;

  const modelId = request.model ?? defaultModelId;
  const model = createModel(modelId);

  return streamText({
    model,
    messages,
    instructions: buildSystemPrompt({
      ...request,
      modelId,
      hasDocumentTools: Boolean(documentTools),
      hasWebTools: Boolean(webTools),
    }),
    tools,
    stopWhen: tools ? isStepCount(20) : undefined,
    // `usage` is summed across every step of the tool loop.
    onEnd: ({ usage, steps }) => {
      if (!request.document) return;

      const inputTokens = usage.inputTokens ?? 0;
      const outputTokens = usage.outputTokens ?? 0;
      if (inputTokens === 0 && outputTokens === 0) return;

      // A tool-using reply spans several model steps, each billed separately.
      const costUsd = steps.reduce(
        (sum, step) => sum + getOpenRouterCost(step.providerMetadata),
        0,
      );

      updateDocumentMeta(
        request.document.id,
        { temporary: request.document.temporary },
        (meta) => {
          const existing = meta.usage[modelId];
          meta.usage[modelId] = {
            inputTokens: (existing?.inputTokens ?? 0) + inputTokens,
            outputTokens: (existing?.outputTokens ?? 0) + outputTokens,
            costUsd: (existing?.costUsd ?? 0) + costUsd,
          };
        },
      ).catch((err) => {
        console.error("Failed to update document usage metadata:", err);
      });
    },
  });
}
