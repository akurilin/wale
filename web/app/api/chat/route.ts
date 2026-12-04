import { createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { withAuth } from "@/lib/auth/server";
import { runAssistant } from "@/lib/assistant/run-assistant";
import {
  AssistantRequestError,
  parseAssistantRequest,
} from "@/lib/assistant/types";

export const maxDuration = 120;

/**
 * Validates a chat request and forwards it into the assistant streaming
 * runtime. Client payload problems are mapped to 400s so only true server-side
 * failures bubble up as unhandled errors.
 */
export const POST = withAuth(async (req: Request) => {
  try {
    const request = await parseAssistantRequest(await req.json());
    const result = await runAssistant(request);

    // Re-encode the model stream as the UI message protocol assistant-ui reads.
    return createUIMessageStreamResponse({
      stream: toUIMessageStream({ stream: result.stream }),
    });
  } catch (error) {
    if (
      error instanceof AssistantRequestError ||
      error instanceof SyntaxError
    ) {
      return Response.json(
        {
          error: "Invalid assistant request payload.",
        },
        {
          status: 400,
        },
      );
    }

    throw error;
  }
});
