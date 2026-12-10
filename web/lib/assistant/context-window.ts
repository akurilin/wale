import type {
  JSONValue,
  ModelMessage,
  SystemModelMessage,
  ToolResultPart,
  ToolSet,
} from "ai";
import type { ModelContextLimits } from "./model-catalog";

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

function stripCacheControlFromProviderOptions(
  providerOptions: MessageProviderOptions | undefined,
): MessageProviderOptions | undefined {
  if (!providerOptions?.openrouter) return providerOptions;
  const openrouter = providerOptions.openrouter;
  if (!("cacheControl" in openrouter) && !("cache_control" in openrouter)) {
    return providerOptions;
  }

  const {
    cacheControl: _cc,
    cache_control: _ccSnake,
    ...restOpenrouter
  } = openrouter;
  const { openrouter: _or, ...restProviders } = providerOptions;

  const hasRestOpenrouter = Object.keys(restOpenrouter).length > 0;
  const hasRestProviders = Object.keys(restProviders).length > 0;
  if (!hasRestOpenrouter && !hasRestProviders) {
    return undefined;
  }

  return {
    ...restProviders,
    ...(hasRestOpenrouter ? { openrouter: restOpenrouter } : {}),
  };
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

function stripMessageCacheControl(message: ModelMessage): ModelMessage {
  const nextProviderOptions = stripCacheControlFromProviderOptions(
    message.providerOptions,
  );

  if (message.role === "tool") {
    let partsChanged = false;
    const nextContent = message.content.map((part) => {
      if (part.type !== "tool-result") return part;
      const cleanedPartOptions = stripCacheControlFromProviderOptions(
        part.providerOptions,
      );
      if (cleanedPartOptions === part.providerOptions) return part;
      partsChanged = true;
      return cleanedPartOptions
        ? { ...part, providerOptions: cleanedPartOptions }
        : (() => {
            const { providerOptions: _removed, ...rest } = part;
            return rest;
          })();
    });

    if (!partsChanged && nextProviderOptions === message.providerOptions) {
      return message;
    }

    const { providerOptions: _old, ...rest } = message;
    return {
      ...rest,
      content: partsChanged ? nextContent : message.content,
      ...(nextProviderOptions ? { providerOptions: nextProviderOptions } : {}),
    };
  }

  if (nextProviderOptions === message.providerOptions) {
    return message;
  }

  const { providerOptions: _old, ...rest } = message;
  return nextProviderOptions
    ? ({ ...rest, providerOptions: nextProviderOptions } as ModelMessage)
    : (rest as ModelMessage);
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
 * Strips any older breakpoints first so repeated `prepareStep` calls never
 * accumulate past Anthropic's 4-breakpoint limit.
 */
export function applyAnthropicCacheBreakpoints(
  messages: ReadonlyArray<ModelMessage>,
): ModelMessage[] {
  if (messages.length === 0) return [];

  const cleaned = messages.map(stripMessageCacheControl);
  const indicesToMark = new Set<number>();

  let lastUserIndex = -1;
  for (let i = cleaned.length - 1; i >= 0; i--) {
    if (cleaned[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }

  if (lastUserIndex > 0) {
    indicesToMark.add(lastUserIndex - 1);
  }
  indicesToMark.add(cleaned.length - 1);

  return cleaned.map((message, index) =>
    indicesToMark.has(index) ? markMessageWithCacheControl(message) : message,
  );
}

/** Conservative chars-per-token divisor for Markdown + JSON tool payloads. */
const CHARS_PER_TOKEN = 3.5;

/** Fixed per-message framing overhead in estimated tokens. */
const MESSAGE_OVERHEAD_TOKENS = 6;

/** Baseline schema overhead per mounted tool definition. */
const TOOL_DEFINITION_BASE_TOKENS = 140;

/**
 * Number of recent user turns whose web-tool outputs stay verbatim under normal
 * budget conditions, and the epoch step size used to advance the cutoff without
 * invalidating provider prompt caches on every single turn.
 */
const KEEP_RECENT_TURNS = 2;
const PRUNE_EPOCH_TURNS = 4;

/** Pressure thresholds as fractions of `limits.usableInputTokens`. */
const PRESSURE_PRUNE_RATIO = 0.65;
const MID_TURN_AGGRESSIVE_RATIO = 0.85;
const MID_TURN_HARD_CEILING_RATIO = 0.95;

const MAX_PRUNED_WEBPAGE_PREVIEW_CHARS = 300;
const MAX_PRUNED_WEBPAGE_LINKS = 15;
const MAX_PRUNED_MAP_LINKS = 20;

const URL_RE = /https?:\/\/[^\s"'<>)\]]+/gi;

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeUrlCandidate(raw: string): string {
  return raw.replace(/[.,!?;:]+$/, "");
}

/**
 * Collects all http(s) URLs explicitly mentioned in user or assistant text
 * messages so pruned web results never drop a URL the conversation relied on.
 */
function collectReferencedUrls(messages: ReadonlyArray<ModelMessage>): Set<string> {
  const urls = new Set<string>();
  const scanText = (text: string) => {
    for (const match of text.matchAll(URL_RE)) {
      const normalized = normalizeUrlCandidate(match[0]);
      if (normalized) urls.add(normalized);
    }
  };

  for (const message of messages) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (typeof message.content === "string") {
      scanText(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === "text") {
        scanText(part.text);
      }
    }
  }

  return urls;
}

function getJsonToolOutput(part: ToolResultPart): Record<string, unknown> | null {
  if (part.output.type !== "json") return null;
  if (!isPlainRecord(part.output.value)) return null;
  if (part.output.value.pruned === true) return null;
  return part.output.value;
}

function stubSupersededReadDocument(
  part: ToolResultPart,
  value: Record<string, unknown>,
): ToolResultPart {
  const stub: Record<string, JSONValue> = {
    pruned: true,
    reason: "superseded",
    note: "Superseded by a newer read_document result. Call read_document for current canonical text.",
  };
  if (typeof value.revision === "string") {
    stub.revision = value.revision;
  }
  if (Array.isArray(value.blocks)) {
    stub.blockCount = value.blocks.length;
  }
  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

function stubSupersededReadComments(
  part: ToolResultPart,
  value: Record<string, unknown>,
): ToolResultPart {
  const stub: Record<string, JSONValue> = {
    pruned: true,
    reason: "superseded",
    note: "Superseded by a newer read_comments result. Call read_comments for current comments.",
  };
  if (Array.isArray(value.comments)) {
    stub.commentCount = value.comments.length;
  }
  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

function stubEditDocument(
  part: ToolResultPart,
  value: Record<string, unknown>,
): ToolResultPart | null {
  if (!Array.isArray(value.updatedBlocks) || value.updatedBlocks.length === 0) {
    return null;
  }
  const stub: Record<string, JSONValue> = {
    ok: value.ok === true,
    pruned: true,
    updatedBlockCount: value.updatedBlocks.length,
    note: "Earlier edit_document block snapshots omitted. Call read_document if you need current block text.",
  };
  if (typeof value.revision === "string") {
    stub.revision = value.revision;
  }
  if (typeof value.conflict === "string") {
    stub.conflict = value.conflict;
  }
  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

function selectPreservedStringLinks(
  links: unknown,
  referencedUrls: ReadonlySet<string>,
  maxLinks: number,
): { kept: string[]; total: number } {
  if (!Array.isArray(links)) return { kept: [], total: 0 };
  const valid = links.filter((item): item is string => typeof item === "string");
  const kept: string[] = [];
  const seen = new Set<string>();

  for (const href of valid) {
    if (referencedUrls.has(href) && !seen.has(href)) {
      seen.add(href);
      kept.push(href);
    }
  }
  for (const href of valid) {
    if (kept.length >= maxLinks) break;
    if (!seen.has(href)) {
      seen.add(href);
      kept.push(href);
    }
  }
  return { kept, total: valid.length };
}

function stubReadWebpage(
  part: ToolResultPart,
  value: Record<string, unknown>,
  referencedUrls: ReadonlySet<string>,
): ToolResultPart | null {
  if (value.ok !== true) return null;
  const markdown = typeof value.markdown === "string" ? value.markdown : "";
  const { kept: links, total: totalLinks } = selectPreservedStringLinks(
    value.links,
    referencedUrls,
    MAX_PRUNED_WEBPAGE_LINKS,
  );
  if (
    markdown.length <= MAX_PRUNED_WEBPAGE_PREVIEW_CHARS &&
    totalLinks <= MAX_PRUNED_WEBPAGE_LINKS
  ) {
    return null;
  }

  const preview =
    markdown.length > MAX_PRUNED_WEBPAGE_PREVIEW_CHARS
      ? `${markdown.slice(0, MAX_PRUNED_WEBPAGE_PREVIEW_CHARS).trimEnd()}…`
      : markdown;

  const stub: Record<string, JSONValue> = {
    ok: true,
    pruned: true,
    url: typeof value.url === "string" ? value.url : "",
    title: typeof value.title === "string" ? value.title : "",
    description: typeof value.description === "string" ? value.description : "",
    ...(value.cacheState === "hit" || value.cacheState === "miss"
      ? { cacheState: value.cacheState }
      : {}),
    ...(typeof value.cachedAt === "string" ? { cachedAt: value.cachedAt } : {}),
    markdownPreview: preview,
    omittedChars: Math.max(0, markdown.length - preview.length),
    links,
    totalLinks,
    note: "Earlier webpage content omitted. Call read_webpage to re-fetch if needed.",
  };

  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

function stubWebSearch(
  part: ToolResultPart,
  value: Record<string, unknown>,
): ToolResultPart | null {
  if (value.ok !== true || !Array.isArray(value.results)) return null;

  let hadMarkdown = false;
  const compactResults: JSONValue[] = value.results
    .filter(isPlainRecord)
    .map((item) => {
      if (typeof item.markdown === "string" && item.markdown.length > 0) {
        hadMarkdown = true;
      }
      return {
        title: typeof item.title === "string" ? item.title : "",
        url: typeof item.url === "string" ? item.url : "",
        description:
          typeof item.description === "string" ? item.description : "",
      };
    });

  if (!hadMarkdown) return null;

  const stub: Record<string, JSONValue> = {
    ok: true,
    pruned: true,
    query: typeof value.query === "string" ? value.query : "",
    results: compactResults,
    note: "Scraped search result bodies omitted while preserving all titles and URLs.",
  };

  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

function stubMapWebsite(
  part: ToolResultPart,
  value: Record<string, unknown>,
  referencedUrls: ReadonlySet<string>,
): ToolResultPart | null {
  if (value.ok !== true || !Array.isArray(value.links)) return null;
  if (value.links.length <= MAX_PRUNED_MAP_LINKS) return null;

  const entries = value.links.filter(isPlainRecord);
  const kept: JSONValue[] = [];
  const seen = new Set<string>();

  const pushEntry = (entry: Record<string, unknown>) => {
    const url = typeof entry.url === "string" ? entry.url : "";
    if (!url || seen.has(url)) return;
    seen.add(url);
    const compact: Record<string, JSONValue> = { url };
    if (typeof entry.title === "string" && entry.title) {
      compact.title = entry.title;
    }
    if (typeof entry.description === "string" && entry.description) {
      compact.description = entry.description;
    }
    kept.push(compact);
  };

  for (const entry of entries) {
    const url = typeof entry.url === "string" ? entry.url : "";
    if (url && referencedUrls.has(url)) {
      pushEntry(entry);
    }
  }
  for (const entry of entries) {
    if (kept.length >= MAX_PRUNED_MAP_LINKS) break;
    pushEntry(entry);
  }

  const stub: Record<string, JSONValue> = {
    ok: true,
    pruned: true,
    url: typeof value.url === "string" ? value.url : "",
    links: kept,
    totalLinks: entries.length,
    note: "Earlier website map truncated while keeping top and referenced URLs.",
  };

  return {
    ...part,
    output: { type: "json", value: stub },
  };
}

type ToolResultLocator = {
  messageIndex: number;
  partIndex: number;
};

function applyTier1PruningPass({
  messages,
  oldTurnCutoffIndex,
  referencedUrls,
  pruneCurrentTurnEarlierSteps,
  preserveEdits = false,
}: {
  messages: ReadonlyArray<ModelMessage>;
  oldTurnCutoffIndex: number;
  referencedUrls: ReadonlySet<string>;
  pruneCurrentTurnEarlierSteps: boolean;
  preserveEdits?: boolean;
}): { messages: ModelMessage[]; prunedCount: number } {
  let latestReadDocument: ToolResultLocator | null = null;
  let latestReadComments: ToolResultLocator | null = null;
  let lastToolMessageIndex = -1;

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (message.role !== "tool") continue;
    lastToolMessageIndex = i;

    for (let j = 0; j < message.content.length; j++) {
      const part = message.content[j];
      if (part.type !== "tool-result") continue;
      if (part.toolName === "read_document") {
        latestReadDocument = { messageIndex: i, partIndex: j };
      } else if (part.toolName === "read_comments") {
        latestReadComments = { messageIndex: i, partIndex: j };
      }
    }
  }

  let prunedCount = 0;
  const nextMessages = messages.map((message, messageIndex): ModelMessage => {
    if (message.role !== "tool") return message;

    const isBeforeTurnCutoff = messageIndex < oldTurnCutoffIndex;
    const isEarlierStepInTurn =
      pruneCurrentTurnEarlierSteps && messageIndex < lastToolMessageIndex;
    const allowHeavyToolPruning = isBeforeTurnCutoff || isEarlierStepInTurn;

    let messageChanged = false;
    const nextContent = message.content.map((part, partIndex) => {
      if (part.type !== "tool-result") return part;
      const jsonValue = getJsonToolOutput(part);
      if (!jsonValue) return part;

      // Always immediately stub superseded document/comment snapshots so stale
      // revisions and block IDs never linger in context.
      if (
        part.toolName === "read_document" &&
        latestReadDocument &&
        (latestReadDocument.messageIndex !== messageIndex ||
          latestReadDocument.partIndex !== partIndex)
      ) {
        messageChanged = true;
        prunedCount++;
        return stubSupersededReadDocument(part, jsonValue);
      }

      if (
        part.toolName === "read_comments" &&
        latestReadComments &&
        (latestReadComments.messageIndex !== messageIndex ||
          latestReadComments.partIndex !== partIndex)
      ) {
        messageChanged = true;
        prunedCount++;
        return stubSupersededReadComments(part, jsonValue);
      }

      if (!allowHeavyToolPruning) {
        return part;
      }

      let replacement: ToolResultPart | null = null;
      if (!preserveEdits && part.toolName === "edit_document") {
        replacement = stubEditDocument(part, jsonValue);
      } else if (part.toolName === "read_webpage") {
        replacement = stubReadWebpage(part, jsonValue, referencedUrls);
      } else if (part.toolName === "web_search") {
        replacement = stubWebSearch(part, jsonValue);
      } else if (part.toolName === "map_website") {
        replacement = stubMapWebsite(part, jsonValue, referencedUrls);
      }

      if (replacement) {
        messageChanged = true;
        prunedCount++;
        return replacement;
      }

      return part;
    });

    if (!messageChanged) return message;
    return {
      ...message,
      content: nextContent,
    };
  });

  return { messages: nextMessages, prunedCount };
}

export type PruningPolicy = "current" | "append-only" | "selective";

export type PruneContextResult = {
  messages: ModelMessage[];
  prunedCount: number;
  estimatedPromptTokens: number;
  changed: boolean;
};

/**
 * Applies deterministic, zero-LLM Tier-1 tool-output pruning to a model-facing
 * message list without mutating persisted chat history:
 * 1. Immediately stubs superseded `read_document` and `read_comments` snapshots.
 * 2. Shrinks older `edit_document` and Firecrawl results in epoch batches so
 *    provider KV prompt caches remain stable between epochs.
 * 3. Escalates to pruning all completed turns (and earlier steps under
 *    `aggressive`) when projected prompt tokens cross budget pressure thresholds.
 */
export function pruneModelMessagesForContext({
  messages,
  instructions,
  tools,
  limits,
  aggressive = false,
  policy = "current",
}: {
  messages: ReadonlyArray<ModelMessage>;
  instructions?: string;
  tools?: ToolSet;
  limits: ModelContextLimits;
  aggressive?: boolean;
  policy?: PruningPolicy;
}): PruneContextResult {
  // Compare retention policies only with headroom. Under pressure all arms
  // use the same production safeguards, including mid-turn escalation.
  if (!aggressive && policy !== "current") {
    const estimatedPromptTokens = estimatePromptTokens({ messages, instructions, tools });
    if (estimatedPromptTokens <= limits.usableInputTokens * PRESSURE_PRUNE_RATIO) {
      if (policy === "append-only") {
        return { messages: [...messages], prunedCount: 0, estimatedPromptTokens, changed: false };
      }
    } else {
      policy = "current";
    }
  }

  const userTurnIndices: number[] = [];
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].role === "user") {
      userTurnIndices.push(i);
    }
  }

  const referencedUrls = collectReferencedUrls(messages);
  const completedTurnCount = Math.max(0, userTurnIndices.length - 1);
  const epochTurnCutoff =
    Math.floor(
      Math.max(0, userTurnIndices.length - KEEP_RECENT_TURNS) /
        PRUNE_EPOCH_TURNS,
    ) * PRUNE_EPOCH_TURNS;

  const initialCutoffIndex =
    aggressive && completedTurnCount > 0
      ? userTurnIndices[userTurnIndices.length - 1]
      : epochTurnCutoff > 0
        ? userTurnIndices[epochTurnCutoff]
        : 0;

  let pass = applyTier1PruningPass({
    messages,
    oldTurnCutoffIndex: initialCutoffIndex,
    referencedUrls,
    pruneCurrentTurnEarlierSteps: aggressive,
    preserveEdits: !aggressive && policy === "selective",
  });

  let estimated = estimatePromptTokens({
    instructions,
    messages: pass.messages,
    tools,
  });

  // Under budget pressure, advance pruning up to the current user turn even
  // before the next epoch boundary.
  const pressureLimit = Math.floor(
    limits.usableInputTokens * PRESSURE_PRUNE_RATIO,
  );
  if (
    !aggressive &&
    estimated > pressureLimit &&
    completedTurnCount > 0 &&
    userTurnIndices[userTurnIndices.length - 1] > initialCutoffIndex
  ) {
    const escalated = applyTier1PruningPass({
      messages: pass.messages,
      oldTurnCutoffIndex: userTurnIndices[userTurnIndices.length - 1],
      referencedUrls,
      pruneCurrentTurnEarlierSteps: false,
    });
    pass = {
      messages: escalated.messages,
      prunedCount: pass.prunedCount + escalated.prunedCount,
    };
    estimated = estimatePromptTokens({
      instructions,
      messages: pass.messages,
      tools,
    });
  }

  return {
    messages: pass.messages,
    prunedCount: pass.prunedCount,
    estimatedPromptTokens: estimated,
    changed: pass.prunedCount > 0,
  };
}

/**
 * Builds an AI SDK `prepareStep` hook that keeps multi-step tool loops bounded
 * within `limits.usableInputTokens`:
 * - Stubs superseded `read_document` / `read_comments` snapshots immediately.
 * - Escalates to aggressive pruning of earlier-step web/edit outputs above 85%.
 * - Disables further tool calls (`activeTools: []`) at >= 95% so the model
 *   produces a clean final reply instead of overflowing the context window.
 */
export function createPrepareStepPruner<TOOLS extends ToolSet>({
  limits,
  tools,
  initialInstructions,
  enableAnthropicCacheBreakpoints = false,
  policy,
}: {
  limits: ModelContextLimits;
  tools: TOOLS | undefined;
  initialInstructions: string;
  enableAnthropicCacheBreakpoints?: boolean;
  policy?: PruningPolicy;
}) {
  let previousEstimatedTokens = 0;

  return ({
    stepNumber,
    steps,
    messages,
  }: {
    stepNumber: number;
    steps: ReadonlyArray<{ usage?: { inputTokens?: number } }>;
    messages: Array<ModelMessage>;
  }) => {
    if (stepNumber === 0) {
      previousEstimatedTokens = estimatePromptTokens({
        instructions: initialInstructions,
        messages,
        tools,
      });
      return undefined;
    }

    // Calibrate our local estimator against the latest real provider count.
    const lastStepInput = steps.at(-1)?.usage?.inputTokens;
    const calibrationRatio =
      typeof lastStepInput === "number" &&
      lastStepInput > 0 &&
      previousEstimatedTokens > 0
        ? Math.min(2.0, Math.max(0.5, lastStepInput / previousEstimatedTokens))
        : 1;

    let result = pruneModelMessagesForContext({
      messages,
      instructions: initialInstructions,
      tools,
      limits,
      aggressive: false,
      policy,
    });

    let calibratedTokens = Math.ceil(
      result.estimatedPromptTokens * calibrationRatio,
    );

    if (calibratedTokens > limits.usableInputTokens * MID_TURN_AGGRESSIVE_RATIO) {
      const aggressiveResult = pruneModelMessagesForContext({
        messages: result.messages,
        instructions: initialInstructions,
        tools,
        limits,
        aggressive: true,
      });
      result = {
        messages: aggressiveResult.messages,
        prunedCount: result.prunedCount + aggressiveResult.prunedCount,
        estimatedPromptTokens: aggressiveResult.estimatedPromptTokens,
        changed: result.changed || aggressiveResult.changed,
      };
      calibratedTokens = Math.ceil(
        result.estimatedPromptTokens * calibrationRatio,
      );
    }

    previousEstimatedTokens = result.estimatedPromptTokens;

    const finalMessages = enableAnthropicCacheBreakpoints
      ? applyAnthropicCacheBreakpoints(result.messages)
      : result.messages;
    const shouldReturnMessages =
      result.changed || enableAnthropicCacheBreakpoints;

    const hitHardCeiling =
      calibratedTokens >= limits.usableInputTokens * MID_TURN_HARD_CEILING_RATIO;

    if (hitHardCeiling) {
      return {
        ...(shouldReturnMessages ? { messages: finalMessages } : {}),
        activeTools: [] as Array<keyof TOOLS & string>,
      };
    }

    if (shouldReturnMessages) {
      return {
        messages: finalMessages,
      };
    }

    return undefined;
  };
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
