import { constants as http } from "node:http2";

const MAX_BODY_BYTES = 16 * 1024;
export const noCache = { "Cache-Control": "no-store", Pragma: "no-cache" };

export class OAuthError extends Error {
  constructor(
    readonly code: string,
    description: string,
    readonly status: number = http.HTTP_STATUS_BAD_REQUEST,
  ) {
    super(description);
  }
}

export function oauthEndpoint(run: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    try {
      return await run(req);
    } catch (err) {
      if (err instanceof OAuthError) {
        return Response.json(
          { error: err.code, error_description: err.message },
          { status: err.status, headers: noCache },
        );
      }
      console.error("MCP OAuth endpoint failed", err instanceof Error ? err.name : "Unknown error");
      return Response.json(
        { error: "server_error", error_description: "The request could not be completed." },
        { status: http.HTTP_STATUS_INTERNAL_SERVER_ERROR, headers: noCache },
      );
    }
  };
}

// Bound streamed bodies too. Public registration must not buffer arbitrary client metadata.
export async function readOAuthBody(req: Request): Promise<Record<string, unknown>> {
  const reader = req.body?.getReader();
  if (!reader) throw new OAuthError("invalid_request", "Missing request body.");
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_BODY_BYTES) {
      await reader.cancel();
      throw new OAuthError(
        "invalid_request",
        "Request exceeds the size limit.",
        http.HTTP_STATUS_PAYLOAD_TOO_LARGE,
      );
    }
    chunks.push(value);
  }
  const body = Buffer.concat(chunks).toString("utf8");
  const type = req.headers.get("content-type")?.split(";")[0].trim();
  if (type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(body));
  if (type === "application/json") {
    try {
      const data: unknown = JSON.parse(body);
      if (data && typeof data === "object" && !Array.isArray(data)) return data as Record<string, unknown>;
    } catch {
      /* Return an OAuth error for malformed JSON. */
    }
  }
  throw new OAuthError("invalid_request", "Expected a JSON object or URL-encoded form.");
}
