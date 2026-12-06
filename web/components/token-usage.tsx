"use client";

import { useEffect, useState } from "react";
import type { DocumentMeta } from "@/lib/document/envelope";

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

/**
 * Shows cumulative token usage and actual cost for the current document.
 * Refresh after either assistant finishes or the writer returns to this tab.
 */
export function TokenUsage({
  docId,
  useTempStorage,
  initialUsage,
  usageVersion,
}: {
  initialUsage: DocumentMeta["usage"];
  usageVersion: number;
  docId: string;
  useTempStorage: boolean;
}) {
  const [usage, setUsage] = useState(initialUsage);

  useEffect(() => {
    const params = new URLSearchParams({ id: docId });
    if (useTempStorage) params.set("tmp", "true");
    const url = `/api/document/usage?${params.toString()}`;

    let cancelled = false;

    const refresh = async () => {
      if (document.hidden) return;
      try {
        const res = await fetch(url);
        if (res.ok && !cancelled) {
          const meta = (await res.json()) as DocumentMeta;
          setUsage(meta.usage);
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
  }, [docId, useTempStorage, usageVersion]);

  if (!usage || Object.keys(usage).length === 0) return null;

  let totalInput = 0;
  let totalOutput = 0;
  for (const tokens of Object.values(usage)) {
    totalInput += tokens.inputTokens;
    totalOutput += tokens.outputTokens;
  }

  const totalCost = computeCost(usage);

  return (
    <div className="max-lg:hidden fixed bottom-4 left-1/2 z-10 -translate-x-1/2 rounded-lg border bg-background/80 px-3 py-2 text-xs text-muted-foreground shadow-sm backdrop-blur-sm">
      <div className="flex items-center gap-3">
        <span title="Input tokens">{formatTokens(totalInput)} in</span>
        <span title="Output tokens">{formatTokens(totalOutput)} out</span>
        {totalCost > 0 && (
          <span className="font-medium" title="Cost reported by OpenRouter">
            ${totalCost < 0.01 ? totalCost.toFixed(4) : totalCost.toFixed(2)}
          </span>
        )}
      </div>
    </div>
  );
}
