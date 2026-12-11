import { createUIMessageStreamResponse } from "ai";
import { redactMemoryInputs } from "@/lib/assistant/memory";
import { withAuth } from "@/lib/auth/server";
import { runAssistant } from "@/lib/assistant/run-assistant";
import { isAbortError } from "@/lib/assistant/runtime";
import { describeAssistantStreamError } from "@/lib/assistant/stream-errors";
import {
  AssistantRequestError,
  parseAssistantRequest,
} from "@/lib/assistant/types";
import { DocumentNotFoundError } from "@/lib/document/errors";

export const maxDuration = 120;

// Prevent Next.js compression middleware and reverse proxies (Render/Cloudflare)
// from gzip-buffering SSE chunks so output tokens reach the browser immediately.
const SSE_STREAM_HEADERS = {
  "cache-control": "private, no-cache, no-store, no-transform",
  "x-accel-buffering": "no",
};

/**
 * Validates a chat request and forwards it into the assistant streaming
 * runtime. Client payload problems are mapped to 400s so only true server-side
 * failures bubble up as unhandled errors.
 */
export const POST = withAuth(async (req: Request) => {
  try {
    const request = await parseAssistantRequest(await req.json());
    const result = await runAssistant(request, { abortSignal: req.signal });

    // Drain a tee branch server-side so `onAbort` still fires and records
    // completed-step usage even if the HTTP response stream cancels immediately
    // on client disconnect.
    void result.consumeStream();

    // Re-encode the model stream as the UI message protocol assistant-ui reads.
    // onError replaces the SDK's generic "An error occurred." with the real
    // cause (e.g. OpenRouter out of credits) in the chat error bubble.
    return createUIMessageStreamResponse({
      headers: SSE_STREAM_HEADERS,
      stream: result.toUIMessageStream({ onError: describeAssistantStreamError })
        .pipeThrough(redactMemoryInputs()),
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

    if (error instanceof DocumentNotFoundError) {
      return Response.json(
        {
          error: "Article not found or deleted.",
        },
        {
          status: 404,
        },
      );
    }

    if (isAbortError(error, req.signal)) {
      return new Response(null, { status: 499 });
    }

    throw error;
  }
});
