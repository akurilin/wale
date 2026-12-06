import { MOCK_MODEL_ID } from "./model-ids";

/** Public OpenRouter catalog; listing models needs no API key. */
const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";

/** Cache the catalog for an hour in memory and in Next.js fetch cache. */
const CATALOG_CACHE_SECONDS = 3600;
const CATALOG_CACHE_TTL_MS = CATALOG_CACHE_SECONDS * 1000;
const CATALOG_FETCH_TIMEOUT_MS = 10_000;

/** OpenRouter variants for its async batch API, which can't stream replies. */
const BATCH_VARIANT_SUFFIX = ":batch";

/** Conservative defaults when a model omits limits or the catalog is unreachable. */
export const DEFAULT_MODEL_CONTEXT_LENGTH = 128_000;
export const DEFAULT_MODEL_MAX_OUTPUT_TOKENS = 8_192;

/**
 * Default upper cap on effective context per request even for 1M-token models,
 * preventing runaway OpenRouter bills and long-context quality degradation.
 * Overridable via `WALE_MAX_CONTEXT_TOKENS`.
 */
export const DEFAULT_MAX_CONTEXT_TOKENS = 160_000;

const MIN_USABLE_INPUT_TOKENS = 512;
const MAX_OUTPUT_RESERVE_TOKENS = 16_384;

type RawOpenRouterModel = {
  id: string;
  name: string;
  context_length?: number | null;
  supported_parameters?: string[];
  pricing?: {
    prompt?: string | number | null;
    completion?: string | number | null;
  } | null;
  top_provider?: {
    context_length?: number | null;
    max_completion_tokens?: number | null;
  } | null;
};

type RawOpenRouterModelsResponse = {
  data?: RawOpenRouterModel[];
};

export type CatalogModel = {
  id: string;
  displayName: string;
  contextLength: number;
  maxOutputTokens: number;
  supportsReasoningEffort?: boolean;
  inputPricePerMillion?: number;
  outputPricePerMillion?: number;
};

export type ModelContextLimits = {
  modelId: string;
  contextLength: number;
  maxOutputTokens: number;
  effectiveContextTokens: number;
  outputReserveTokens: number;
  usableInputTokens: number;
  supportsReasoningEffort: boolean;
};

type CatalogCacheEntry = {
  fetchedAt: number;
  models: CatalogModel[];
  byId: Map<string, CatalogModel>;
};

let catalogCache: CatalogCacheEntry | null = null;
let inFlightFetch: Promise<CatalogCacheEntry> | null = null;

function parsePositiveInt(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function getConfiguredMaxContextTokens(): number {
  return (
    parsePositiveInt(process.env.WALE_MAX_CONTEXT_TOKENS) ??
    DEFAULT_MAX_CONTEXT_TOKENS
  );
}

function normalizePositiveLimit(
  value: number | null | undefined,
  fallback: number,
): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : fallback;
}

function parsePricePerMillion(
  raw: string | number | null | undefined,
): number | undefined {
  if (raw === null || raw === undefined || raw === "") return undefined;
  const parsed = typeof raw === "number" ? raw : Number.parseFloat(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return undefined;
  return parsed * 1_000_000;
}

function buildCacheEntry(rawModels: RawOpenRouterModel[]): CatalogCacheEntry {
  const models: CatalogModel[] = [];
  const byId = new Map<string, CatalogModel>();

  for (const raw of rawModels) {
    if (
      !raw?.id ||
      !raw.supported_parameters?.includes("tools") ||
      raw.id.endsWith(BATCH_VARIANT_SUFFIX)
    ) {
      continue;
    }

    const contextLength = normalizePositiveLimit(
      raw.top_provider?.context_length ?? raw.context_length,
      DEFAULT_MODEL_CONTEXT_LENGTH,
    );
    const maxOutputTokens = normalizePositiveLimit(
      raw.top_provider?.max_completion_tokens,
      DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
    );
    const inputPricePerMillion = parsePricePerMillion(raw.pricing?.prompt);
    const outputPricePerMillion = parsePricePerMillion(raw.pricing?.completion);
    const supportsReasoningEffort =
      raw.supported_parameters?.includes("reasoning_effort") ?? false;

    const entry: CatalogModel = {
      id: raw.id,
      displayName: raw.name || raw.id,
      contextLength,
      maxOutputTokens,
      supportsReasoningEffort,
      ...(inputPricePerMillion !== undefined ? { inputPricePerMillion } : {}),
      ...(outputPricePerMillion !== undefined ? { outputPricePerMillion } : {}),
    };

    models.push(entry);
    byId.set(entry.id, entry);
  }

  models.sort((a, b) => a.displayName.localeCompare(b.displayName));

  return {
    fetchedAt: Date.now(),
    models,
    byId,
  };
}

async function fetchCatalogFromOpenRouter(): Promise<CatalogCacheEntry> {
  const res = await fetch(OPENROUTER_MODELS_URL, {
    next: { revalidate: CATALOG_CACHE_SECONDS },
    signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new Error(`OpenRouter returned ${res.status}.`);
  }

  const body = (await res.json()) as RawOpenRouterModelsResponse;
  if (!Array.isArray(body?.data)) {
    throw new Error("OpenRouter returned an unexpected models payload.");
  }

  const entry = buildCacheEntry(body.data);
  catalogCache = entry;
  return entry;
}

async function loadCatalog(options?: {
  allowStaleOnError?: boolean;
}): Promise<CatalogCacheEntry> {
  const now = Date.now();
  if (catalogCache && now - catalogCache.fetchedAt < CATALOG_CACHE_TTL_MS) {
    return catalogCache;
  }

  if (!inFlightFetch) {
    inFlightFetch = fetchCatalogFromOpenRouter().finally(() => {
      inFlightFetch = null;
    });
  }

  try {
    return await inFlightFetch;
  } catch (error) {
    if (options?.allowStaleOnError && catalogCache) {
      return catalogCache;
    }
    throw error;
  }
}

/**
 * Lists all tool-capable OpenRouter models sorted by display name, including
 * each model's context window and max completion token limits.
 */
export async function listToolCapableModels(): Promise<CatalogModel[]> {
  const entry = await loadCatalog({ allowStaleOnError: false });
  return entry.models;
}

/**
 * Computes effective input/output token budgets from raw model limits and the
 * configured `WALE_MAX_CONTEXT_TOKENS` cap.
 */
export function computeModelContextLimits(
  modelId: string,
  rawContextLength: number,
  rawMaxOutputTokens: number,
  maxContextCap: number = getConfiguredMaxContextTokens(),
  supportsReasoningEffort: boolean = false,
): ModelContextLimits {
  const contextLength = normalizePositiveLimit(
    rawContextLength,
    DEFAULT_MODEL_CONTEXT_LENGTH,
  );
  const maxOutputTokens = normalizePositiveLimit(
    rawMaxOutputTokens,
    DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
  );
  const effectiveContextTokens = Math.min(contextLength, maxContextCap);

  // Reserve room for the reply while scaling down smoothly for small test caps.
  const proportionalReserve = Math.floor(effectiveContextTokens * 0.25);
  const outputReserveTokens = Math.min(
    maxOutputTokens,
    MAX_OUTPUT_RESERVE_TOKENS,
    proportionalReserve,
  );
  const usableInputTokens = Math.max(
    MIN_USABLE_INPUT_TOKENS,
    effectiveContextTokens - outputReserveTokens,
  );

  return {
    modelId,
    contextLength,
    maxOutputTokens,
    effectiveContextTokens,
    outputReserveTokens,
    usableInputTokens,
    supportsReasoningEffort,
  };
}

/**
 * Resolves the context window limits for `modelId` using the cached OpenRouter
 * catalog. Falls back to stale cached limits or conservative defaults when the
 * catalog cannot be reached, and never calls the network for the mock model.
 */
export async function getModelContextLimits(
  modelId: string,
): Promise<ModelContextLimits> {
  if (modelId === MOCK_MODEL_ID) {
    return computeModelContextLimits(
      modelId,
      DEFAULT_MODEL_CONTEXT_LENGTH,
      DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
    );
  }

  try {
    const entry = await loadCatalog({ allowStaleOnError: true });
    const found = entry.byId.get(modelId);
    if (found) {
      return computeModelContextLimits(
        modelId,
        found.contextLength,
        found.maxOutputTokens,
        undefined,
        found.supportsReasoningEffort ?? false,
      );
    }
  } catch {
    // Fall back to conservative defaults so chat requests still succeed during catalog outages.
  }

  return computeModelContextLimits(
    modelId,
    DEFAULT_MODEL_CONTEXT_LENGTH,
    DEFAULT_MODEL_MAX_OUTPUT_TOKENS,
  );
}
