"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";
import {
  EMPTY_CHAT_SESSION,
  getActiveSessionMessages,
  normalizePersistedChatSession,
  type PersistedChatSession,
} from "./chat-session";

// Fetch spec cap on in-flight `keepalive` request bodies (64 KiB).
const KEEPALIVE_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Persists a document's AI chat session to Postgres via `/api/files/messages?id=<docId>`
 * and exposes an explicit `resetSession` action to clear Postgres and start fresh.
 *
 * Initial messages are seeded synchronously into `useChatRuntime({ messages })`
 * from SSR so page reloads render with zero empty-state flash. This hook:
 *   1. Imports any alternate regeneration branches once the inner thread runtime binds.
 *   2. Reconciles against a fresh `GET /api/files/messages` on mount (guards against
 *      stale browser Back/Forward cache entries).
 *   3. Saves finalized changes whenever the thread settles (`!isRunning`), serializing
 *      writes in a queue so a slow PUT can never overwrite a subsequent DELETE reset.
 */
const DOCUMENT_MUTATING_TOOLS = new Set([
  "edit_document",
  "add_comment",
  "reply_to_comment",
  "resolve_comment",
  "delete_comment",
]);

function collectCompletedDocumentToolIds(
  messages: readonly { role?: string; content?: readonly unknown[] }[],
): Array<{ toolCallId: string; toolName: string }> {
  const completed: Array<{ toolCallId: string; toolName: string }> = [];
  for (const msg of messages) {
    if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
    for (const part of msg.content) {
      if (!part || typeof part !== "object") continue;
      const candidate = part as {
        type?: unknown;
        toolCallId?: unknown;
        toolName?: unknown;
        result?: unknown;
      };
      if (
        candidate.type === "tool-call" &&
        typeof candidate.toolCallId === "string" &&
        typeof candidate.toolName === "string" &&
        DOCUMENT_MUTATING_TOOLS.has(candidate.toolName) &&
        candidate.result !== undefined
      ) {
        completed.push({
          toolCallId: candidate.toolCallId,
          toolName: candidate.toolName,
        });
      }
    }
  }
  return completed;
}

export function useChatPersistence({
  runtime,
  docId,
  useTempStorage,
  initialSession,
  skipInitialFetch = false,
  onRunComplete,
  onRunningChange,
  onDocumentToolComplete,
}: {
  runtime: AssistantRuntime;
  docId: string;
  useTempStorage: boolean;
  initialSession: PersistedChatSession;
  skipInitialFetch?: boolean;
  onRunComplete?: () => void;
  onRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (toolName: string) => void;
}): {
  resetSession: () => Promise<boolean>;
  isResetting: boolean;
} {
  const [isResetting, setIsResetting] = useState(false);

  const lastPersistedJsonRef = useRef<string>(JSON.stringify(initialSession));
  const pendingImportRef = useRef<PersistedChatSession | null>(
    initialSession.messages.length >
      getActiveSessionMessages(initialSession).length
      ? initialSession
      : null,
  );
  const hasLocalActivityRef = useRef(false);
  const isResettingRef = useRef(false);
  const wasRunningRef = useRef(false);
  const seenToolCallIdsRef = useRef<Set<string> | null>(null);
  const onRunCompleteRef = useRef(onRunComplete);
  onRunCompleteRef.current = onRunComplete;
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;
  const onDocumentToolCompleteRef = useRef(onDocumentToolComplete);
  onDocumentToolCompleteRef.current = onDocumentToolComplete;
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  const buildUrl = useCallback(() => {
    const params = new URLSearchParams({ id: docId });
    if (useTempStorage) params.set("tmp", "true");
    return `/api/files/messages?${params.toString()}`;
  }, [docId, useTempStorage]);

  // Reconcile against Postgres on mount in case the page came from browser back/forward cache.
  useEffect(() => {
    if (skipInitialFetch) return;

    let cancelled = false;

    fetch(buildUrl(), { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { session?: unknown; messages?: unknown } | null) => {
        if (
          cancelled ||
          isResettingRef.current ||
          hasLocalActivityRef.current ||
          !body
        ) {
          return;
        }

        const fetched = normalizePersistedChatSession(
          body.session !== undefined ? body.session : body.messages,
        );
        const fetchedJson = JSON.stringify(fetched);
        if (fetchedJson === lastPersistedJsonRef.current) return;

        lastPersistedJsonRef.current = fetchedJson;
        try {
          runtime.thread.importExternalState(fetched);
          pendingImportRef.current = null;
        } catch {
          // Inner thread runtime has not finished mounting yet; apply on first bind.
          pendingImportRef.current = fetched;
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [buildUrl, runtime, skipInitialFetch]);

  // Subscribe to thread state updates to apply deferred imports and persist settled sessions.
  useEffect(() => {
    const syncThreadState = () => {
      if (isResettingRef.current) return;

      if (pendingImportRef.current) {
        const toImport = pendingImportRef.current;
        try {
          runtime.thread.importExternalState(toImport);
          pendingImportRef.current = null;
          lastPersistedJsonRef.current = JSON.stringify(toImport);
          return;
        } catch {
          // Inner thread runtime is still EMPTY_THREAD_CORE; wait for bind notification.
          return;
        }
      }

      const state = runtime.thread.getState();

      // Seed seen tool call IDs before any live run so historical completed
      // tool calls loaded from Postgres never trigger live sync/flash cues.
      if (seenToolCallIdsRef.current === null) {
        const initialSeen = new Set<string>();
        for (const item of collectCompletedDocumentToolIds(state.messages)) {
          initialSeen.add(item.toolCallId);
        }
        seenToolCallIdsRef.current = initialSeen;
      }

      if (state.isRunning) {
        if (!wasRunningRef.current) {
          wasRunningRef.current = true;
          onRunningChangeRef.current?.(true);
        }
        hasLocalActivityRef.current = true;

        // Detect newly completed document/comment tool calls mid-stream so the
        // editor updates and flashes immediately instead of waiting for the
        // entire reply to finish streaming.
        const seen = seenToolCallIdsRef.current;
        for (const item of collectCompletedDocumentToolIds(state.messages)) {
          if (!seen.has(item.toolCallId)) {
            seen.add(item.toolCallId);
            onDocumentToolCompleteRef.current?.(item.toolName);
          }
        }
        return;
      }

      if (wasRunningRef.current) {
        const seen = seenToolCallIdsRef.current;
        for (const item of collectCompletedDocumentToolIds(state.messages)) {
          if (!seen.has(item.toolCallId)) {
            seen.add(item.toolCallId);
            onDocumentToolCompleteRef.current?.(item.toolName);
          }
        }
        wasRunningRef.current = false;
        onRunningChangeRef.current?.(false);
        onRunCompleteRef.current?.();
      } else {
        // Keep seen IDs synced across external session imports while idle.
        const seen = seenToolCallIdsRef.current;
        for (const item of collectCompletedDocumentToolIds(state.messages)) {
          seen.add(item.toolCallId);
        }
      }

      let rawExternalState: unknown;
      try {
        rawExternalState = runtime.thread.exportExternalState();
      } catch {
        return;
      }

      const session = normalizePersistedChatSession(rawExternalState);
      if (session.messages.length === 0) {
        return;
      }

      const serialized = JSON.stringify(session);
      if (serialized === lastPersistedJsonRef.current) {
        return;
      }

      hasLocalActivityRef.current = true;
      const previousPersistedJson = lastPersistedJsonRef.current;
      lastPersistedJsonRef.current = serialized;

      const url = buildUrl();
      const body = JSON.stringify({ session });
      // `keepalive` lets a save finish if the page unloads mid-request, but
      // browsers reject keepalive bodies over 64 KB outright. Sessions with
      // tool output (e.g. a full `read_document`) pass that after a turn or
      // two, so larger saves go out as ordinary requests.
      const keepalive =
        new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES;
      writeQueueRef.current = writeQueueRef.current
        .catch(() => {})
        .then(async () => {
          if (isResettingRef.current) return;
          try {
            const res = await fetch(url, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body,
              keepalive,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          } catch (err) {
            console.error("Failed to save chat session:", err);
            // Forget this attempt so the next thread update saves it again.
            if (lastPersistedJsonRef.current === serialized) {
              lastPersistedJsonRef.current = previousPersistedJson;
            }
          }
        });
    };

    const unsubscribe = runtime.thread.subscribe(syncThreadState);
    syncThreadState();
    return unsubscribe;
  }, [buildUrl, runtime]);

  const resetSession = useCallback(async (): Promise<boolean> => {
    if (isResettingRef.current) return false;
    isResettingRef.current = true;
    hasLocalActivityRef.current = true;
    pendingImportRef.current = null;
    setIsResetting(true);

    try {
      try {
        if (runtime.thread.getState().isRunning) {
          runtime.thread.cancelRun();
        }
      } catch {
        // Ignore if inner thread is not bound
      }

      const url = buildUrl();
      let ok = false;

      const deleteTask = writeQueueRef.current
        .catch(() => {})
        .then(async () => {
          const res = await fetch(url, { method: "DELETE" });
          ok = res.ok;
        });
      writeQueueRef.current = deleteTask;
      await deleteTask;

      if (ok) {
        lastPersistedJsonRef.current = JSON.stringify(EMPTY_CHAT_SESSION);
        return true;
      }

      isResettingRef.current = false;
      setIsResetting(false);
      return false;
    } catch {
      isResettingRef.current = false;
      setIsResetting(false);
      return false;
    }
  }, [buildUrl, runtime]);

  return { resetSession, isResetting };
}
