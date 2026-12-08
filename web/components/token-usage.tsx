"use client";

import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { DocumentMeta, LastReplyUsage } from "@/lib/document/envelope";

const EXPANDED_STORAGE_KEY = "wale:token-usage-expanded";

/**
 * Sums the dollar cost OpenRouter reported across all models used on this
 * document. Usage recorded before cost tracking existed simply adds nothing.
 */
function computeCost(usage: DocumentMeta["usage"]): number {
  return Object.values(usage).reduce(
    (sum, tokens) => sum + (tokens.costUsd ?? 0),
    0,
  );
}

/** Formats a token count with a compact suffix (e.g. 12.5k). */
function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function formatCost(cost: number): string {
  return `$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`;
}

function formatShortModelId(modelId: string): string {
  const slashIndex = modelId.indexOf("/");
  return slashIndex === -1 ? modelId : modelId.slice(slashIndex + 1);
}

function formatCachePercent(
  cacheReadTokens: number,
  cacheTrackedInputTokens: number,
): string | null {
  if (cacheTrackedInputTokens <= 0) return null;
  const pct = Math.round(
    Math.min(100, Math.max(0, (cacheReadTokens / cacheTrackedInputTokens) * 100)),
  );
  return `${pct}% cached`;
}

function computeFreshTokens({
  inputTokens,
  cacheReadTokens,
  cacheWriteTokens,
}: {
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens?: number;
}): number {
  return Math.max(0, inputTokens - cacheReadTokens - (cacheWriteTokens ?? 0));
}

/**
 * Two-state resting token-usage pill for the current document:
 * - Calm (default): compact `in · out · $cost` bar.
 * - Expanded (click to toggle, persisted in localStorage): adds the last
 *   reply's non-overlapping cache breakdown (Cached / Written / Fresh / Out)
 *   and cumulative document totals.
 */
export function TokenUsage({
  docId,
  initialUsage,
  initialLastReplyUsage,
  usageVersion,
}: {
  initialUsage: DocumentMeta["usage"];
  initialLastReplyUsage?: LastReplyUsage;
  usageVersion: number;
  docId: string;
}) {
  const [usage, setUsage] = useState(initialUsage);
  const [lastReplyUsage, setLastReplyUsage] = useState<
    LastReplyUsage | undefined
  >(initialLastReplyUsage);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    try {
      setExpanded(window.localStorage.getItem(EXPANDED_STORAGE_KEY) === "1");
    } catch {
      // Ignore storage failures in restricted browsing contexts.
    }
  }, []);

  useEffect(() => {
    setUsage(initialUsage);
    setLastReplyUsage(initialLastReplyUsage);
  }, [docId, initialUsage, initialLastReplyUsage]);

  useEffect(() => {
    const params = new URLSearchParams({ id: docId });
    const url = `/api/document/usage?${params.toString()}`;

    let cancelled = false;

    const refresh = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(url);
        if (res.ok && !cancelled) {
          const meta = (await res.json()) as Pick<
            DocumentMeta,
            "usage" | "lastReplyUsage"
          >;
          setUsage(meta.usage);
          setLastReplyUsage(meta.lastReplyUsage);
        }
      } catch {
        // Keep the last known totals on transient errors.
      }
    };

    if (usageVersion) void refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [docId, usageVersion]);

  if (!usage || Object.keys(usage).length === 0) return null;

  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheTrackedInput = 0;
  let totalCacheWrite = 0;
  let hasCumulativeCacheWrite = false;

  const modelEntries = Object.entries(usage);
  for (const [, tokens] of modelEntries) {
    totalInput += tokens.inputTokens;
    totalOutput += tokens.outputTokens;
    totalCacheRead += tokens.cacheReadTokens ?? 0;
    totalCacheTrackedInput += tokens.cacheTrackedInputTokens ?? 0;
    if (tokens.cacheWriteTokens !== undefined) {
      hasCumulativeCacheWrite = true;
      totalCacheWrite += tokens.cacheWriteTokens;
    }
  }

  const totalCost = computeCost(usage);
  const cumulativeCachePct = formatCachePercent(
    totalCacheRead,
    totalCacheTrackedInput,
  );
  const lastReplyCachePct = lastReplyUsage
    ? formatCachePercent(
        lastReplyUsage.cacheReadTokens,
        lastReplyUsage.cacheTrackedInputTokens,
      )
    : null;

  const toggleExpanded = () => {
    setExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(EXPANDED_STORAGE_KEY, next ? "1" : "0");
      } catch {
        // Ignore storage failures.
      }
      return next;
    });
  };

  if (!expanded) {
    return (
      <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={false}
        aria-label="Expand token usage and cache details"
        data-testid="token-usage-pill"
        data-expanded="false"
        className="max-lg:hidden fixed bottom-4 left-1/2 z-10 -translate-x-1/2 cursor-pointer rounded-lg border bg-background/80 px-3 py-2 text-xs text-muted-foreground shadow-sm backdrop-blur-sm transition-colors hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-center gap-3">
          <span title="Total input tokens">{formatTokens(totalInput)} in</span>
          <span title="Total output tokens">{formatTokens(totalOutput)} out</span>
          {totalCost > 0 && (
            <span className="font-medium" title="Cost reported by OpenRouter">
              {formatCost(totalCost)}
            </span>
          )}
          <ChevronUpIcon
            className="size-3 opacity-50"
            aria-hidden="true"
          />
        </span>
      </button>
    );
  }

  const lastReplyFresh = lastReplyUsage
    ? computeFreshTokens({
        inputTokens: lastReplyUsage.inputTokens,
        cacheReadTokens: lastReplyUsage.cacheReadTokens,
        cacheWriteTokens: lastReplyUsage.cacheWriteTokens,
      })
    : 0;
  const cumulativeFresh = computeFreshTokens({
    inputTokens: totalCacheTrackedInput,
    cacheReadTokens: totalCacheRead,
    cacheWriteTokens: hasCumulativeCacheWrite ? totalCacheWrite : undefined,
  });

  return (
    <div
      data-testid="token-usage-pill"
      data-expanded="true"
      className="max-lg:hidden fixed bottom-4 left-1/2 z-10 w-[312px] -translate-x-1/2 rounded-xl border bg-background/95 text-xs text-muted-foreground shadow-md backdrop-blur-sm"
    >
      <button
        type="button"
        onClick={toggleExpanded}
        aria-expanded={true}
        aria-label="Collapse token usage details"
        className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-t-xl px-3 py-2 text-left transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex items-center gap-2.5">
          <span className="font-medium text-foreground">
            {formatTokens(totalInput)} in
          </span>
          <span>{formatTokens(totalOutput)} out</span>
          {totalCost > 0 && (
            <span className="font-medium text-foreground">
              {formatCost(totalCost)}
            </span>
          )}
        </span>
        <ChevronDownIcon className="size-3.5 shrink-0 opacity-60" aria-hidden="true" />
      </button>

      <div className="space-y-2.5 border-t border-border/70 px-3 py-2.5">
        {lastReplyUsage && (
          <div data-testid="token-usage-last-reply" className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">Last reply</span>
              <span className="flex items-center gap-1.5 truncate">
                <span
                  className="truncate text-[11px] text-muted-foreground"
                  title={lastReplyUsage.modelId}
                >
                  {formatShortModelId(lastReplyUsage.modelId)}
                </span>
                {lastReplyCachePct && (
                  <span
                    data-testid="last-reply-cache-pct"
                    className="shrink-0 rounded-full bg-emerald-500/12 px-1.5 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-400"
                  >
                    {lastReplyCachePct}
                  </span>
                )}
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1.5 rounded-md bg-muted/40 px-2 py-1.5 text-[11px]">
              <div>
                <div className="text-[10px] text-muted-foreground/80">Cached</div>
                <div className="font-medium text-foreground">
                  {lastReplyUsage.cacheTrackedInputTokens > 0
                    ? formatTokens(lastReplyUsage.cacheReadTokens)
                    : "—"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground/80">Written</div>
                <div className="font-medium text-foreground">
                  {lastReplyUsage.cacheWriteTokens !== undefined
                    ? formatTokens(lastReplyUsage.cacheWriteTokens)
                    : "—"}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground/80">Fresh</div>
                <div className="font-medium text-foreground">
                  {formatTokens(lastReplyFresh)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-muted-foreground/80">Out</div>
                <div className="font-medium text-foreground">
                  {formatTokens(lastReplyUsage.outputTokens)}
                </div>
              </div>
            </div>

            {(lastReplyUsage.steps > 1 || lastReplyUsage.costUsd > 0) && (
              <div className="flex items-center justify-between text-[10px] text-muted-foreground/80">
                <span>
                  {lastReplyUsage.steps}{" "}
                  {lastReplyUsage.steps === 1 ? "step" : "steps"}
                </span>
                {lastReplyUsage.costUsd > 0 && (
                  <span>{formatCost(lastReplyUsage.costUsd)}</span>
                )}
              </div>
            )}
          </div>
        )}

        <div
          data-testid="token-usage-cumulative"
          className={
            lastReplyUsage
              ? "space-y-1.5 border-t border-border/60 pt-2"
              : "space-y-1.5"
          }
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">Document total</span>
            {cumulativeCachePct && (
              <span
                data-testid="cumulative-cache-pct"
                title={
                  totalCacheTrackedInput < totalInput
                    ? `Measured across ${formatTokens(totalCacheTrackedInput)} of ${formatTokens(totalInput)} input tokens`
                    : "Percentage of input tokens served from prompt cache"
                }
                className="text-[11px] text-muted-foreground"
              >
                {cumulativeCachePct}
              </span>
            )}
          </div>

          {totalCacheTrackedInput > 0 && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px]">
              <span>Cached {formatTokens(totalCacheRead)}</span>
              {hasCumulativeCacheWrite && (
                <span>Written {formatTokens(totalCacheWrite)}</span>
              )}
              <span>Fresh {formatTokens(cumulativeFresh)}</span>
            </div>
          )}

          {modelEntries.length > 1 && (
            <div className="space-y-1 pt-1">
              {modelEntries.map(([modelId, tokens]) => {
                const modelPct = formatCachePercent(
                  tokens.cacheReadTokens ?? 0,
                  tokens.cacheTrackedInputTokens ?? 0,
                );
                return (
                  <div
                    key={modelId}
                    className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground/90"
                  >
                    <span className="truncate" title={modelId}>
                      {formatShortModelId(modelId)}
                    </span>
                    <span className="shrink-0 tabular-nums">
                      {modelPct ? `${modelPct} · ` : ""}
                      {tokens.costUsd && tokens.costUsd > 0
                        ? formatCost(tokens.costUsd)
                        : `${formatTokens(tokens.inputTokens)} in`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
