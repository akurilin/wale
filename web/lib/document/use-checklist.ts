"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { KEEPALIVE_BODY_LIMIT_BYTES, SessionExpiredError } from "./api";
import type { Checklist } from "./envelope";
import type { SaveStatus } from "./use-document-sync";

const NOTES_DELAY_MS = 600;
const UNAUTHORIZED = 401;
const EMPTY_CHECKLIST: Checklist = { tasks: [], notes: "" };

export function useChecklist(
  docId: string,
  temporary: boolean,
  initial = EMPTY_CHECKLIST,
  locked = false,
) {
  const [value, setValue] = useState(initial);
  const [status, setStatus] = useState<SaveStatus>("saved");
  const saved = useRef(initial);
  const latest = useRef(initial);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const saving = useRef<Promise<void> | null>(null);
  const lockedRef = useRef(locked);
  lockedRef.current = locked;

  useEffect(() => {
    if (locked) {
      clearTimeout(timer.current);
    }
  }, [locked]);

  // Serialize edits and send only changed rows. A quick series of checkmarks
  // during a save gets folded into the next request.
  const save = useCallback(async () => {
    clearTimeout(timer.current);
    if (lockedRef.current) return;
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
          notes: next.notes === previous.notes ? undefined : next.notes,
        });
        const params = new URLSearchParams({ id: docId });
        if (temporary) params.set("tmp", "true");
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
  }, [docId, temporary]);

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
    if (lockedRef.current) return;
    const typing = next.tasks === latest.current.tasks;
    latest.current = next;
    setValue(next);
    clearTimeout(timer.current);
    if (typing) {
      setStatus("saving");
      timer.current = setTimeout(autosave, NOTES_DELAY_MS);
    } else {
      autosave();
    }
  }

  return { value, update, save, autosave, status };
}
