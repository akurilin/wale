"use client";

import { useCallback, useRef, useState } from "react";
import { SessionExpiredError } from "./api";
import { applyHugoMetaPatch, EMPTY_HUGO_META, type HugoMeta, type HugoMetaPatch } from "./hugo-meta-schema";

import { useRefreshOnFocus } from "./use-refresh-on-focus";

const UNAUTHORIZED = 401;
const SERVER_ERROR = 500;

/**
 * Client copy of the article's Hugo front matter. Each committed field is
 * PATCHed on its own, so the server merges it under the row lock and never
 * overwrites a field the assistant filled in meanwhile. Saves run one at a
 * time; fields committed during a save ride along in the next request.
 */
export function useHugoMeta(docId: string, initial: HugoMeta = EMPTY_HUGO_META) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<HugoMetaPatch>({});
  const generation = useRef(0);
  const saving = useRef<Promise<void> | null>(null);

  const url = `/api/document/hugo?${new URLSearchParams({ id: docId })}`;

  const save = useCallback(async () => {
    if (saving.current) return saving.current;
    if (!Object.keys(pending.current).length) return;

    async function flush() {
      let validationError: Error | undefined;
      while (Object.keys(pending.current).length > 0) {
        const patch = pending.current;
        pending.current = {};
        let response: Response;
        try {
          response = await fetch(url, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(patch),
          });
        } catch (error) {
          pending.current = { ...patch, ...pending.current };
          throw error;
        }
        if (!response.ok) {
          const body = (await response.json().catch(() => ({}))) as { error?: string };
          const error = new Error(body.error ?? "Couldn't save Hugo settings.");
          if (response.status === UNAUTHORIZED || response.status >= SERVER_ERROR) {
            pending.current = { ...patch, ...pending.current };
            throw response.status === UNAUTHORIZED ? new SessionExpiredError() : error;
          }
          // Discard rejected fields and drain any edits made while the server was validating them.
          validationError = error;
          continue;
        }
        const { hugo } = (await response.json()) as { hugo: HugoMeta };
        setValue(applyHugoMetaPatch(hugo, pending.current));
      }
      if (validationError) throw validationError;
    }

    saving.current = flush();
    try {
      await saving.current;
      setError(null);
    } catch (err) {
      setError(
        err instanceof SessionExpiredError
          ? "Session expired. Sign in again to save."
          : err instanceof Error
            ? err.message
            : String(err),
      );
      throw err;
    } finally {
      saving.current = null;
    }
  }, [url]);

  const update = useCallback(
    (patch: HugoMetaPatch) => {
      generation.current++;
      pending.current = { ...pending.current, ...patch };
      setValue((local) => applyHugoMetaPatch(local, patch));
      void save().catch(() => {
        // Shown inline in the Hugo panel.
      });
    },
    [save],
  );

  /** Pulls the server copy after an export pinned the slug/date or the assistant edited it. */
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      await save();
    } catch {
      if (Object.keys(pending.current).length) return;
    }
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) return;
    const { hugo } = (await response.json()) as { hugo: HugoMeta };
    if (request === generation.current) setValue(hugo);
  }, [save, url]);

  useRefreshOnFocus(refresh);

  return { value, update, save, refresh, error };
}
