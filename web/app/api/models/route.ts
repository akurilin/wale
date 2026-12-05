import { NextResponse } from "next/server";
import { listToolCapableModels } from "@/lib/assistant/model-catalog";
import { withAuth } from "@/lib/auth/server";

/** HTTP 502 Bad Gateway, returned when OpenRouter's catalog can't be fetched. */
const BAD_GATEWAY = 502;

/**
 * Lists the OpenRouter models the assistant can use, for the model picker.
 * Only models that support tool calling are included, because the assistant
 * reads and edits the document through tools. For example, it returns
 * `{ id: "anthropic/claude-haiku-5.5", displayName: "Anthropic: Claude Haiku 5.5", contextLength: 200000, maxOutputTokens: 64000 }`.
 */
export const GET = withAuth(async () => {
  try {
    const models = await listToolCapableModels();
    return NextResponse.json({ models });
  } catch (error) {
    const message =
      error instanceof Error && error.message.startsWith("OpenRouter returned ")
        ? error.message
        : "Failed to fetch models from OpenRouter.";
    return NextResponse.json({ error: message }, { status: BAD_GATEWAY });
  }
});
