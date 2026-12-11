"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { KEEPALIVE_BODY_LIMIT_BYTES, SessionExpiredError } from "./api";
import type { Checklist } from "./envelope";
import type { SaveStatus } from "./use-document-sync";
import { useRefreshOnFocus } from "./use-refresh-on-focus";

const UNAUTHORIZED = 401;
const EMPTY_CHECKLIST: Checklist = { tasks: [] };

export function useChecklist(docId: string, initial = EMPTY_CHECKLIST) {
  const [value, setValue] = useState(initial);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const saved = useRef(initial);
  const latest = useRef(initial);
  const generation = useRef(0);
  const saving = useRef<Promise<void> | null>(null);

  // Serialize edits and send only changed rows. A quick series of checkmarks
  // during a save gets folded into the next request.
  const save = useCallback(async () => {
    if (saving.current) return saving.current;
    if (latest.current === saved.current) return;

    async function flush() {
      while (latest.current !== saved.current) {
        const next = latest.current;
        const previous = saved.current;
        const savedTasks = new Set(previous.tasks);
        const ids = new Set(next.tasks.map((task) => task.id));
        const body = JSON.stringify({
          tasks: next.tasks.filter((task) => !savedTasks.has(task)),
          removed: previous.tasks
            .filter((task) => !ids.has(task.id))
            .map((task) => task.id),
        });
        const params = new URLSearchParams({ id: docId });
        const response = await fetch(`/api/document/checklist?${params}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          keepalive:
            new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES,
          body,
        });
        if (response.status === UNAUTHORIZED) throw new SessionExpiredError();
        if (!response.ok) throw new Error("Checklist save failed");
        saved.current = next;
      }
    }

    setStatus("saving");
    saving.current = flush();
    try {
      await saving.current;
      setStatus("saved");
    } catch (error) {
      setStatus(error instanceof SessionExpiredError ? "expired" : "error");
      throw error;
    } finally {
      saving.current = null;
    }
  }, [docId]);

  const autosave = useCallback(() => {
    void save().catch(() => {
      // The top bar offers Retry and keeps unsaved changes in memory.
    });
  }, [save]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.hidden) autosave();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      autosave();
    };
  }, [autosave]);

  function update(next: Checklist) {
    generation.current++;
    latest.current = next;
    setValue(next);
    autosave();
  }

  /**
   * Pulls the server copy after the assistant changed the checklist. Local
   * edits are flushed first; if the writer edits again while the fetch is in
   * flight, their newer local copy wins and is saved on top.
   */
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      await save();
    } catch {
      return;
    }
    const params = new URLSearchParams({ id: docId });
    const response = await fetch(`/api/document/checklist?${params}`, {
      cache: "no-store",
    });
    if (!response.ok) return;
    const { checklist } = (await response.json()) as { checklist: Checklist };
    if (request !== generation.current || latest.current !== saved.current) return;
    latest.current = checklist;
    saved.current = checklist;
    setValue(checklist);
  }, [docId, save]);

  useRefreshOnFocus(refresh);

  return { value, update, save, autosave, refresh, status };
}
