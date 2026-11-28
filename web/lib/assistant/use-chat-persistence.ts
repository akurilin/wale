"use client";

import { useEffect, useRef } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";

/**
 * Persists chat messages per document by loading from and saving to Postgres
 * via `/api/files/messages?id=<docId>`.
 */
export function useChatPersistence(
  runtime: AssistantRuntime,
  docId: string,
  useTempStorage: boolean,
): void {
  const loadedDocRef = useRef<string | null>(null);

  useEffect(() => {
    if (loadedDocRef.current === docId) return;

    let cancelled = false;

    const params = new URLSearchParams({ id: docId });
    if (useTempStorage) params.set("tmp", "true");

    fetch(`/api/files/messages?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { messages: unknown[] } | null) => {
        if (cancelled || !body?.messages?.length) return;
        loadedDocRef.current = docId;
        try {
          runtime.thread.importExternalState(body.messages);
        } catch {
          // If import fails (format mismatch), silently start fresh
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [runtime, docId, useTempStorage]);

  useEffect(() => {
    const saveMessages = () => {
      let externalState: unknown;
      try {
        externalState = runtime.thread.exportExternalState();
      } catch {
        return;
      }

      if (
        !externalState ||
        (Array.isArray(externalState) && externalState.length === 0)
      ) {
        return;
      }

      const params = new URLSearchParams({ id: docId });
      if (useTempStorage) params.set("tmp", "true");

      fetch(`/api/files/messages?${params.toString()}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messages: externalState }),
      }).catch(() => {});
    };

    const unsubscribe = runtime.thread.unstable_on("runEnd", saveMessages);
    return unsubscribe;
  }, [runtime, docId, useTempStorage]);
}
