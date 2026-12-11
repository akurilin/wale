import { APICallError } from "@ai-sdk/provider";

// HTTP statuses OpenRouter returns for failures worth explaining to the user.
const UNAUTHORIZED = 401;
const PAYMENT_REQUIRED = 402;
const FORBIDDEN = 403;
const REQUEST_TIMEOUT = 408;
const TOO_MANY_REQUESTS = 429;
const SERVER_ERROR_MIN = 500;

const RETRY_AFTER_HEADER = "retry-after";
// OpenRouter's 402 reason when concurrent-request cost holds, not the balance,
// are the limit.
const IN_FLIGHT_BUDGET_REASON = "in_flight_budget_exhausted";
const FALLBACK_MESSAGE = "The assistant hit an unexpected error.";

/**
 * User-actionable error raised by Wale's own assistant runtime (for example,
 * context compaction limits) whose message is safe and intended to surface
 * directly in the chat error bubble.
 */
export class AssistantUserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AssistantUserError";
  }
}

/**
 * Turns a model stream error into the text shown in the chat panel's error
 * bubble. Without this the AI SDK masks everything as "An error occurred.",
 * which hides actionable causes like an empty OpenRouter balance or Wale's own
 * context-window compaction errors.
 *
 * `AssistantUserError` messages and provider (`APICallError`) messages are safe
 * to show to the single signed-in user. Anything else stays generic because it
 * may include server internals; the full error is still logged by streamText's
 * default onError.
 *
 * e.g. OpenRouter 402 in_flight_budget_exhausted + Retry-After: 120 →
 *   "OpenRouter refused the request: the cost it reserves for requests still
 *    running hit your in-flight spending limit (...). Retry in about 2 minutes."
 */
export function describeAssistantStreamError(error: unknown): string {
  if (error instanceof AssistantUserError) {
    return error.message;
  }

  if (!APICallError.isInstance(error)) {
    return FALLBACK_MESSAGE;
  }

  const providerMessage = error.message.trim();
  const detail = providerMessage ? ` (${providerMessage})` : "";
  const retryHint = formatRetryAfter(
    error.responseHeaders?.[RETRY_AFTER_HEADER],
  );
  const status = error.statusCode;

  if (status === PAYMENT_REQUIRED) {
    // OpenRouter 402s with this reason while the balance is still positive: it
    // reserves each running request's worst-case cost (prompt + max output)
    // and refuses new ones once those holds exceed the in-flight budget.
    if (readOpenRouterErrorReason(error.data) === IN_FLIGHT_BUDGET_REASON) {
      return (
        "OpenRouter refused the request: the cost it reserves for requests " +
        "still running hit your in-flight spending limit (this is not your " +
        `total balance). Retry ${retryHint ?? "shortly"}.`
      );
    }
    return (
      `OpenRouter refused the request for insufficient credits${detail}. ` +
      "Check https://openrouter.ai/settings/credits."
    );
  }

  if (status === UNAUTHORIZED || status === FORBIDDEN) {
    return `OpenRouter rejected the API key${detail}. Check OPENROUTER_API_KEY.`;
  }

  if (status === TOO_MANY_REQUESTS) {
    return `The model is rate limited${detail}. Retry ${retryHint ?? "shortly"}.`;
  }

  if (
    status === REQUEST_TIMEOUT ||
    (status !== undefined && status >= SERVER_ERROR_MIN)
  ) {
    return `The model provider is having trouble${detail}. Retry ${retryHint ?? "shortly"}.`;
  }

  return `The model request failed${detail}.`;
}

/**
 * Pulls `error.metadata.reason` out of an OpenRouter error body, e.g.
 * { error: { code: 402, metadata: { reason: "in_flight_budget_exhausted" } } }.
 */
function readOpenRouterErrorReason(data: unknown): string | undefined {
  const reason = (data as { error?: { metadata?: { reason?: unknown } } })
    ?.error?.metadata?.reason;
  return typeof reason === "string" ? reason : undefined;
}

/**
 * Converts a Retry-After header (seconds, per RFC 9110) into a short phrase,
 * e.g. "120" → "in about 2 minutes". HTTP-date values are ignored.
 */
function formatRetryAfter(value: string | undefined): string | null {
  const seconds = Number(value);
  if (!value || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  if (seconds < 60) {
    return `in about ${Math.ceil(seconds)} seconds`;
  }
  const minutes = Math.ceil(seconds / 60);
  return `in about ${minutes} minute${minutes === 1 ? "" : "s"}`;
}
