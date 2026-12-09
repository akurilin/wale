"use client";

import { useCallback, useRef, useState } from "react";
import { SessionExpiredError } from "./api";
import type { HugoMeta, HugoMetaPatch } from "./hugo-meta-schema";

const UNAUTHORIZED = 401;

/**
 * Client copy of the article's Hugo front matter. Each committed field is
 * PATCHed on its own, so the server merges it under the row lock and never
 * overwrites a field the assistant filled in meanwhile. Saves run one at a
 * time; fields committed during a save ride along in the next request.
 */
export function useHugoMeta(docId: string, initial: HugoMeta = {}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<HugoMetaPatch>({});
  const saving = useRef<Promise<void> | null>(null);

  const url = `/api/document/hugo?${new URLSearchParams({ id: docId })}`;

  const save = useCallback(async () => {
    if (saving.current) return saving.current;

    async function flush() {
      while (Object.keys(pending.current).length > 0) {
        const patch = pending.current;
        pending.current = {};
        const response = await fetch(url, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        if (response.status === UNAUTHORIZED) throw new SessionExpiredError();
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error ?? "Couldn't save Hugo settings.");
        }
        const { hugo } = (await response.json()) as { hugo: HugoMeta };
        // Fields committed while this request was in flight stay local until their own save.
        setValue((local) => ({ ...hugo, ...pick(local, pending.current) }));
      }
    }

    saving.current = flush();
    try {
      await saving.current;
      setError(null);
    } catch (err) {
      setError(
        err instanceof SessionExpiredError
          ? "Session expired. Sign in again to save."
          : err instanceof Error ? err.message : String(err),
      );
      throw err;
    } finally {
      saving.current = null;
    }
  }, [url]);

  const update = useCallback(
    (patch: HugoMetaPatch) => {
      pending.current = { ...pending.current, ...patch };
      setValue((local) => applyLocal(local, patch));
      void save().catch(() => {
        // Shown inline in the Hugo panel.
      });
    },
    [save],
  );

  /** Pulls the server copy after an export pinned the slug/date or the assistant edited it. */
  const refresh = useCallback(async () => {
    await save().catch(() => {});
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const { hugo } = (await response.json()) as { hugo: HugoMeta };
    setValue((local) => ({ ...hugo, ...pick(local, pending.current) }));
  }, [save, url]);

  return { value, update, save, refresh, error };
}

/** Mirrors the server's patch rules closely enough for display until the save returns. */
function applyLocal(current: HugoMeta, patch: HugoMetaPatch): HugoMeta {
  const next: Record<string, unknown> = { ...current };
  for (const [key, raw] of Object.entries(patch)) {
    const empty = raw === null || raw === "" || (Array.isArray(raw) && raw.length === 0);
    if (empty) delete next[key];
    else next[key] = raw;
  }
  return next as HugoMeta;
}

function pick(value: HugoMeta, keys: HugoMetaPatch): HugoMeta {
  return Object.fromEntries(
    Object.keys(keys).map((key) => [key, value[key as keyof HugoMeta]]),
  ) as HugoMeta;
}
