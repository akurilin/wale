import type {
  ModelMessage,
  SystemModelMessage,
  ToolSet,
} from "ai";

type MessageProviderOptions = NonNullable<ModelMessage["providerOptions"]>;

const ANTHROPIC_EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" as const };

/**
 * Returns true when `modelId` routes to an Anthropic Claude model via
 * OpenRouter, which requires explicit `cacheControl` breakpoints for prompt
 * caching (unlike OpenAI/DeepSeek/Gemini automatic prefix caching).
 */
export function isAnthropicModelId(modelId: string): boolean {
  return modelId.trim().toLowerCase().startsWith("anthropic/");
}

function addEphemeralCacheControl(
  providerOptions: MessageProviderOptions | undefined,
): MessageProviderOptions {
  return {
    ...(providerOptions ?? {}),
    openrouter: {
      ...(providerOptions?.openrouter ?? {}),
      cacheControl: ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
    },
  };
}

function markMessageWithCacheControl(message: ModelMessage): ModelMessage {
  // For multi-tool messages, attach cacheControl only to the last tool-result
  // part so parallel tool results consume 1 Anthropic breakpoint instead of N.
  if (message.role === "tool") {
    let lastToolResultIndex = -1;
    for (let i = message.content.length - 1; i >= 0; i--) {
      if (message.content[i].type === "tool-result") {
        lastToolResultIndex = i;
        break;
      }
    }
    if (lastToolResultIndex === -1) return message;

    return {
      ...message,
      content: message.content.map((part, idx) =>
        idx === lastToolResultIndex && part.type === "tool-result"
          ? {
              ...part,
              providerOptions: addEphemeralCacheControl(part.providerOptions),
            }
          : part,
      ),
    };
  }

  return {
    ...message,
    providerOptions: addEphemeralCacheControl(message.providerOptions),
  };
}

/**
 * Wraps a static system prompt string in an AI SDK `SystemModelMessage` with
 * an OpenRouter/Anthropic ephemeral cache breakpoint (uses 1 of 4 slots).
 */
export function createAnthropicCachedSystemMessage(
  content: string,
): SystemModelMessage {
  return {
    role: "system",
    content,
    providerOptions: addEphemeralCacheControl(undefined),
  };
}

/**
 * Places up to 2 ephemeral cache breakpoints on a conversation (leaving room
 * for the system prompt breakpoint so total slots stay <= 3 of Anthropic's 4):
 * 1. End of completed prior turns (the message just before the latest user
 *    turn, when present) so multi-turn prefixes reliably hit cache.
 * 2. The final message of the current step (latest user message or latest
 *    tool-result part) so multi-step tool loops and the next turn hit cache.
 *
 * Each step starts from the unmarked original transcript and new responses.
 */
export function applyAnthropicCacheBreakpoints(
  messages: ReadonlyArray<ModelMessage>,
): ModelMessage[] {
  if (messages.length === 0) return [];

  const lastUser = messages.findLastIndex(message => message.role === "user");
  return messages.map((message, index) =>
    index === lastUser - 1 || index === messages.length - 1
      ? markMessageWithCacheControl(message)
      : message,
  );
}

/** Conservative chars-per-token divisor for Markdown + JSON tool payloads. */
const CHARS_PER_TOKEN = 3.5;

/** Fixed per-message framing overhead in estimated tokens. */
const MESSAGE_OVERHEAD_TOKENS = 6;

/** Baseline schema overhead per mounted tool definition. */
const TOOL_DEFINITION_BASE_TOKENS = 140;

export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

export function estimateValueTokens(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof value === "string") return estimateTextTokens(value);
  try {
    return estimateTextTokens(JSON.stringify(value));
  } catch {
    return 0;
  }
}

export function estimateModelMessageTokens(message: ModelMessage): number {
  let tokens = MESSAGE_OVERHEAD_TOKENS;
  if (typeof message.content === "string") {
    return tokens + estimateTextTokens(message.content);
  }

  for (const part of message.content) {
    if (part.type === "text" || part.type === "reasoning") {
      tokens += estimateTextTokens(part.text);
    } else if (part.type === "tool-call") {
      tokens += estimateTextTokens(part.toolName) + estimateValueTokens(part.input);
    } else if (part.type === "tool-result") {
      tokens += estimateTextTokens(part.toolName) + estimateValueTokens(part.output);
    } else {
      tokens += estimateValueTokens(part);
    }
  }
  return tokens;
}

export function estimateToolDefinitionsTokens(tools: ToolSet | undefined): number {
  if (!tools) return 0;
  let total = 0;
  for (const [name, definition] of Object.entries(tools)) {
    total += TOOL_DEFINITION_BASE_TOKENS + estimateTextTokens(name);
    if (definition && typeof definition.description === "string") {
      total += estimateTextTokens(definition.description);
    }
  }
  return total;
}

export function estimatePromptTokens({
  instructions,
  messages,
  tools,
}: {
  instructions?: string;
  messages: ReadonlyArray<ModelMessage>;
  tools?: ToolSet;
}): number {
  let total = instructions ? estimateTextTokens(instructions) : 0;
  total += estimateToolDefinitionsTokens(tools);
  for (const message of messages) {
    total += estimateModelMessageTokens(message);
  }
  return total;
}

function snapCutEnd(text: string, targetIndex: number): number {
  const clamped = Math.max(0, Math.min(text.length, targetIndex));
  const newline = text.lastIndexOf("\n", clamped);
  if (newline > clamped - 120 && newline > 0) {
    return newline;
  }
  const space = text.lastIndexOf(" ", clamped);
  if (space > clamped - 40 && space > 0) {
    return space;
  }
  return clamped;
}

function snapCutStart(text: string, targetIndex: number): number {
  const clamped = Math.max(0, Math.min(text.length, targetIndex));
  const newline = text.indexOf("\n", clamped);
  if (newline !== -1 && newline < clamped + 120) {
    return newline + 1;
  }
  const space = text.indexOf(" ", clamped);
  if (space !== -1 && space < clamped + 40) {
    return space + 1;
  }
  return clamped;
}

function mergeRanges(
  ranges: Array<[number, number]>,
): Array<[number, number]> {
  const sorted = ranges
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const [start, end] of sorted) {
    const prev = merged.at(-1);
    if (prev && start <= prev[1] + 80) {
      prev[1] = Math.max(prev[1], end);
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

function findHighlightSpan(
  essayMarkdown: string,
  highlightedText: string,
): { start: number; end: number } | null {
  const trimmed = highlightedText.trim();
  if (!trimmed) return null;

  const exactIndex = essayMarkdown.indexOf(trimmed);
  if (exactIndex !== -1) {
    return { start: exactIndex, end: exactIndex + trimmed.length };
  }

  const lowerIndex = essayMarkdown.toLowerCase().indexOf(trimmed.toLowerCase());
  if (lowerIndex !== -1) {
    return { start: lowerIndex, end: lowerIndex + trimmed.length };
  }

  return null;
}

/**
 * Fits an essay's Markdown representation within a token budget for inline
 * margin comments. When the manuscript exceeds the budget, preserves the
 * opening (title/intro), a generous window around the highlighted passage, and
 * the closing so long manuscripts never overflow on the first comment.
 */
export function fitEssayMarkdownToBudget({
  essayMarkdown,
  highlightedText,
  maxTokens,
}: {
  essayMarkdown: string;
  highlightedText: string;
  maxTokens: number;
}): { markdown: string; truncated: boolean } {
  const maxChars = Math.max(800, Math.floor(maxTokens * CHARS_PER_TOKEN));
  if (essayMarkdown.length <= maxChars) {
    return { markdown: essayMarkdown, truncated: false };
  }

  const span = findHighlightSpan(essayMarkdown, highlightedText);
  const ranges: Array<[number, number]> = [];

  if (span) {
    const headChars = Math.floor(maxChars * 0.2);
    const tailChars = Math.floor(maxChars * 0.1);
    const aroundChars = Math.max(400, maxChars - headChars - tailChars);

    const spanCenter = Math.floor((span.start + span.end) / 2);
    const windowStart = Math.max(
      0,
      Math.min(
        span.start,
        spanCenter - Math.floor(aroundChars / 2),
      ),
    );
    const windowEnd = Math.min(
      essayMarkdown.length,
      Math.max(span.end, windowStart + aroundChars),
    );

    if (headChars > 0) {
      ranges.push([0, snapCutEnd(essayMarkdown, headChars)]);
    }
    ranges.push([
      windowStart === 0 ? 0 : Math.min(span.start, snapCutStart(essayMarkdown, windowStart)),
      windowEnd === essayMarkdown.length
        ? essayMarkdown.length
        : Math.max(span.end, snapCutEnd(essayMarkdown, windowEnd)),
    ]);
    if (tailChars > 0) {
      ranges.push([
        snapCutStart(essayMarkdown, essayMarkdown.length - tailChars),
        essayMarkdown.length,
      ]);
    }
  } else {
    const headChars = Math.floor(maxChars * 0.7);
    const tailChars = Math.max(200, maxChars - headChars);
    ranges.push([0, snapCutEnd(essayMarkdown, headChars)]);
    ranges.push([
      snapCutStart(essayMarkdown, essayMarkdown.length - tailChars),
      essayMarkdown.length,
    ]);
  }

  const merged = mergeRanges(ranges);
  const segments: string[] = [];
  for (let i = 0; i < merged.length; i++) {
    const [start, end] = merged[i];
    if (i === 0 && start > 0) {
      segments.push("...[earlier essay section omitted to fit context window]...");
    }
    if (i > 0) {
      segments.push("...[essay section omitted to fit context window]...");
    }
    segments.push(essayMarkdown.slice(start, end).trim());
    if (i === merged.length - 1 && end < essayMarkdown.length) {
      segments.push("...[later essay section omitted to fit context window]...");
    }
  }

  return {
    markdown: segments.filter(Boolean).join("\n\n"),
    truncated: true,
  };
}
