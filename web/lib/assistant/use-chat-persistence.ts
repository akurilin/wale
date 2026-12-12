"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { AssistantRuntime } from "@assistant-ui/react";
import {
  createEmptyChatThread,
  DEFAULT_CHAT_SESSION_TITLE,
  deriveChatThreadTitle,
  EMPTY_CHAT_SESSION,
  getActiveSessionMessages,
  getFirstExchangeText,
  normalizePersistedChatSession,
  type PersistedChatSession,
  type PersistedChatSessions,
  type PersistedChatThread,
} from "./chat-session";
import {
  documentToolCompletion,
  type DocumentToolCompletion,
} from "./document-tool-effects";

const SESSION_TITLE_URL = "/api/chat/title";

// Fetch spec cap on in-flight `keepalive` request bodies (64 KiB).
const KEEPALIVE_BODY_LIMIT_BYTES = 64 * 1024;

/**
 * Watches a single mounted `AssistantSession` thread runtime:
 * - Imports alternate regeneration branches when present in `initialSession`.
 * - Reports running transitions, live document/comment tool completions, and
 *   settled `PersistedChatSession` snapshots up to `useMultiSessionPersistence`.
 */
export function useChatSessionSync({
  runtime,
  initialSession,
  requestContextsRef,
  onSessionChange,
  onRunComplete,
  onRunningChange,
  onDocumentToolComplete,
}: {
  runtime: AssistantRuntime;
  initialSession: PersistedChatSession;
  requestContextsRef?: { current: Record<string, string> };
  onSessionChange: (session: PersistedChatSession) => void;
  onRunComplete?: () => void;
  onRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (completion: DocumentToolCompletion) => void;
}) {
  const lastReportedJsonRef = useRef<string>(JSON.stringify(initialSession));
  const pendingImportRef = useRef<PersistedChatSession | null>(
    initialSession.messages.length >
      getActiveSessionMessages(initialSession).length
      ? initialSession
      : null,
  );
  const wasRunningRef = useRef(false);
  const seenToolCallIdsRef = useRef<Set<string> | null>(null);

  const onSessionChangeRef = useRef(onSessionChange);
  onSessionChangeRef.current = onSessionChange;
  const onRunCompleteRef = useRef(onRunComplete);
  onRunCompleteRef.current = onRunComplete;
  const onRunningChangeRef = useRef(onRunningChange);
  onRunningChangeRef.current = onRunningChange;
  const onDocumentToolCompleteRef = useRef(onDocumentToolComplete);
  onDocumentToolCompleteRef.current = onDocumentToolComplete;

  useEffect(() => {
    const syncThreadState = () => {
      if (pendingImportRef.current) {
        const toImport = pendingImportRef.current;
        try {
          runtime.thread.importExternalState(toImport);
          pendingImportRef.current = null;
          lastReportedJsonRef.current = JSON.stringify(toImport);
          return;
        } catch {
          // Inner thread runtime is still EMPTY_THREAD_CORE; wait for bind notification.
          return;
        }
      }

      const state = runtime.thread.getState();

      const live =
        seenToolCallIdsRef.current !== null &&
        (state.isRunning || wasRunningRef.current);
      seenToolCallIdsRef.current ??= new Set<string>();
      const seen = seenToolCallIdsRef.current;
      if (state.isRunning && !wasRunningRef.current) {
        wasRunningRef.current = true;
        onRunningChangeRef.current?.(true);
      }

      // Remember history silently. A live result can arrive mid-stream or
      // in the final update, and must reach the editor before onRunComplete.
      for (const message of state.messages) {
        if (message.role !== "assistant") continue;
        for (const part of message.content) {
          if (
            part.type !== "tool-call" ||
            part.result === undefined ||
            seen.has(part.toolCallId)
          ) {
            continue;
          }
          seen.add(part.toolCallId);
          if (!live) continue;
          const completion = documentToolCompletion(part.toolName, part.args, part.result);
          if (completion) onDocumentToolCompleteRef.current?.(completion);
        }
      }

      if (state.isRunning) return;
      if (wasRunningRef.current) {
        wasRunningRef.current = false;
        onRunningChangeRef.current?.(false);
        onRunCompleteRef.current?.();
      }

      let rawExternalState: unknown;
      try {
        rawExternalState = runtime.thread.exportExternalState();
      } catch {
        return;
      }

      const baseSession = normalizePersistedChatSession(rawExternalState);
      if (baseSession.messages.length === 0) {
        return;
      }

      let requestContexts: Record<string, string> | undefined;
      const liveContexts = requestContextsRef?.current;
      if (liveContexts) {
        const knownIds = new Set(
          baseSession.messages.map((item) => item.message.id),
        );
        const filtered: Record<string, string> = {};
        for (const [messageId, value] of Object.entries(liveContexts)) {
          if (knownIds.has(messageId) && value.length > 0) {
            filtered[messageId] = value;
          }
        }
        if (Object.keys(filtered).length > 0) {
          requestContexts = filtered;
        }
      }

      const session: PersistedChatSession = requestContexts
        ? { ...baseSession, requestContexts }
        : baseSession;

      const serialized = JSON.stringify(session);
      if (serialized === lastReportedJsonRef.current) {
        return;
      }

      lastReportedJsonRef.current = serialized;
      onSessionChangeRef.current(session);
    };

    const unsubscribe = runtime.thread.subscribe(syncThreadState);
    syncThreadState();
    return () => {
      unsubscribe();
      if (wasRunningRef.current) {
        wasRunningRef.current = false;
        onRunningChangeRef.current?.(false);
      }
    };
  }, [runtime]);
}

/**
 * Owns all concurrent chat sessions for a document and serializes every
 * mutation (message saves, new tabs, tab switches, renames, clears, closes)
 * through a single Postgres write queue so concurrent tabs never clobber
 * each other.
 */
export function useMultiSessionPersistence({
  docId,
  initialChatSessions,
}: {
  docId: string;
  initialChatSessions: PersistedChatSessions;
}) {
  const [sessionsState, setSessionsState] =
    useState<PersistedChatSessions>(initialChatSessions);
  const [remountNonceById, setRemountNonceById] = useState<
    Record<string, number>
  >({});
  const [isResetting, setIsResetting] = useState(false);

  const sessionsRef = useRef<PersistedChatSessions>(initialChatSessions);
  sessionsRef.current = sessionsState;
  const lastPersistedJsonRef = useRef<string>(
    JSON.stringify(initialChatSessions),
  );
  const hasLocalMutationRef = useRef(false);
  const writeQueueRef = useRef<Promise<void>>(Promise.resolve());

  const buildUrl = useCallback(() => {
    const params = new URLSearchParams({ id: docId });
    return `/api/files/messages?${params.toString()}`;
  }, [docId]);

  const enqueuePersist = useCallback(
    (next: PersistedChatSessions): Promise<boolean> => {
      const serialized = JSON.stringify(next);
      if (serialized === lastPersistedJsonRef.current) {
        return Promise.resolve(true);
      }

      const previousPersistedJson = lastPersistedJsonRef.current;
      lastPersistedJsonRef.current = serialized;

      const url = buildUrl();
      const body = JSON.stringify({ sessions: next });
      const keepalive =
        new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES;

      let ok = false;
      const task = writeQueueRef.current
        .catch(() => {})
        .then(async () => {
          try {
            const res = await fetch(url, {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body,
              keepalive,
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            ok = true;
          } catch (err) {
            console.error("Failed to save chat sessions:", err);
            if (lastPersistedJsonRef.current === serialized) {
              lastPersistedJsonRef.current = previousPersistedJson;
            }
          }
        });
      writeQueueRef.current = task;
      return task.then(() => ok);
    },
    [buildUrl],
  );

  // Reconcile against Postgres on mount in case the page came from browser back/forward cache.
  useEffect(() => {
    let cancelled = false;

    fetch(buildUrl(), { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { sessions: PersistedChatSessions } | null) => {
        if (cancelled || hasLocalMutationRef.current || !body) return;

        const fetched = body.sessions;
        const fetchedJson = JSON.stringify(fetched);
        if (fetchedJson === lastPersistedJsonRef.current) return;

        lastPersistedJsonRef.current = fetchedJson;
        sessionsRef.current = fetched;
        setSessionsState(fetched);
        // Bump mount nonce for fetched tabs so useChatRuntime hydrates fresh data
        setRemountNonceById((prev) => {
          const next = { ...prev };
          for (const thread of fetched.sessions) {
            next[thread.id] = (next[thread.id] ?? 0) + 1;
          }
          return next;
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [buildUrl]);

  const commitState = useCallback(
    (updater: (prev: PersistedChatSessions) => PersistedChatSessions) => {
      hasLocalMutationRef.current = true;
      const next = updater(sessionsRef.current);
      if (next === sessionsRef.current) return next;
      sessionsRef.current = next;
      setSessionsState(next);
      void enqueuePersist(next);
      return next;
    },
    [enqueuePersist],
  );

  // Session ids with a title request already sent, so each conversation asks
  // the title model once (cleared when a tab's conversation starts over).
  const titleRequestedIdsRef = useRef<Set<string>>(new Set());

  /**
   * Once a tab's first reply has settled, asks the cheap title model for a
   * 2–4 word summary and swaps it in for the derived first-message title.
   * On failure the derived title simply stays.
   */
  const maybeGenerateTitle = useCallback(
    (thread: PersistedChatThread | undefined) => {
      if (!thread || thread.customTitle || thread.generatedTitle) return;
      if (titleRequestedIdsRef.current.has(thread.id)) return;
      const { userText, assistantText, hasReply } = getFirstExchangeText(
        thread.session,
      );
      if (!userText || !hasReply) return;

      const sessionId = thread.id;
      titleRequestedIdsRef.current.add(sessionId);
      fetch(SESSION_TITLE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ userText, assistantText }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { title?: unknown } | null) => {
          const title =
            typeof body?.title === "string" ? body.title.trim() : "";
          if (!title) return;
          commitState((prev) => {
            const index = prev.sessions.findIndex((t) => t.id === sessionId);
            if (index === -1) return prev;
            const existing = prev.sessions[index];
            // Drop a late title if the user renamed the tab or cleared it and
            // started a different conversation while the request was out.
            if (
              existing.customTitle ||
              existing.generatedTitle ||
              getFirstExchangeText(existing.session).userText !== userText
            ) {
              return prev;
            }
            const nextList = [...prev.sessions];
            nextList[index] = { ...existing, title, generatedTitle: true };
            return { ...prev, sessions: nextList };
          });
        })
        .catch((err) => {
          console.error("Failed to generate chat session title:", err);
        });
    },
    [commitState],
  );

  const updateSessionMessages = useCallback(
    (sessionId: string, session: PersistedChatSession) => {
      const next = commitState((prev) => {
        const index = prev.sessions.findIndex((t) => t.id === sessionId);
        if (index === -1) return prev;

        const existing = prev.sessions[index];
        const nextTitle =
          existing.customTitle || existing.generatedTitle
            ? existing.title
            : deriveChatThreadTitle(session);
        const updatedThread = {
          ...existing,
          title: nextTitle,
          updatedAt: new Date().toISOString(),
          session,
        };
        const nextList = [...prev.sessions];
        nextList[index] = updatedThread;
        return { ...prev, sessions: nextList };
      });
      maybeGenerateTitle(next.sessions.find((t) => t.id === sessionId));
    },
    [commitState, maybeGenerateTitle],
  );

  const selectSession = useCallback(
    (sessionId: string) => {
      commitState((prev) => {
        if (
          prev.activeSessionId === sessionId ||
          !prev.sessions.some((t) => t.id === sessionId)
        ) {
          return prev;
        }
        return { ...prev, activeSessionId: sessionId };
      });
    },
    [commitState],
  );

  const addSession = useCallback(() => {
    const newThread = createEmptyChatThread();
    commitState((prev) => ({
      ...prev,
      activeSessionId: newThread.id,
      sessions: [...prev.sessions, newThread],
    }));
    return newThread.id;
  }, [commitState]);

  const renameSession = useCallback(
    (sessionId: string, rawTitle: string) => {
      const trimmed = rawTitle.trim();
      const next = commitState((prev) => {
        const index = prev.sessions.findIndex((t) => t.id === sessionId);
        if (index === -1) return prev;
        const existing = prev.sessions[index];
        const nextThread = trimmed
          ? {
              ...existing,
              title: trimmed,
              customTitle: true,
              generatedTitle: undefined,
              updatedAt: new Date().toISOString(),
            }
          : {
              ...existing,
              title: deriveChatThreadTitle(existing.session),
              customTitle: undefined,
              generatedTitle: undefined,
              updatedAt: new Date().toISOString(),
            };
        const nextList = [...prev.sessions];
        nextList[index] = nextThread;
        return { ...prev, sessions: nextList };
      });
      // Clearing a custom name hands the tab back to the title model.
      if (!trimmed) {
        titleRequestedIdsRef.current.delete(sessionId);
        maybeGenerateTitle(next.sessions.find((t) => t.id === sessionId));
      }
    },
    [commitState, maybeGenerateTitle],
  );

  const closeSession = useCallback(
    (sessionId: string) => {
      commitState((prev) => {
        const index = prev.sessions.findIndex((t) => t.id === sessionId);
        if (index === -1) return prev;

        // Closing the only tab starts over in a brand-new empty session (new id,
        // so the runtime remounts clean) rather than leaving the pane tabless.
        if (prev.sessions.length === 1) {
          const freshThread = createEmptyChatThread();
          return {
            ...prev,
            activeSessionId: freshThread.id,
            sessions: [freshThread],
          };
        }

        const nextList = prev.sessions.filter((t) => t.id !== sessionId);
        let nextActiveId = prev.activeSessionId;
        if (prev.activeSessionId === sessionId) {
          const fallback = nextList[Math.max(0, index - 1)] ?? nextList[0];
          nextActiveId = fallback.id;
        }
        return {
          ...prev,
          activeSessionId: nextActiveId,
          sessions: nextList,
        };
      });
    },
    [commitState],
  );

  const clearSession = useCallback(
    async (sessionId: string): Promise<boolean> => {
      if (isResetting) return false;
      setIsResetting(true);
      hasLocalMutationRef.current = true;

      try {
        const prev = sessionsRef.current;
        const index = prev.sessions.findIndex((t) => t.id === sessionId);
        if (index === -1) return false;

        const existing = prev.sessions[index];
        const clearedThread = {
          ...existing,
          title: existing.customTitle
            ? existing.title
            : DEFAULT_CHAT_SESSION_TITLE,
          generatedTitle: undefined,
          updatedAt: new Date().toISOString(),
          session: { ...EMPTY_CHAT_SESSION, messages: [] },
        };
        const nextList = [...prev.sessions];
        nextList[index] = clearedThread;
        const next: PersistedChatSessions = {
          ...prev,
          sessions: nextList,
        };

        const ok = await enqueuePersist(next);
        if (!ok) return false;

        sessionsRef.current = next;
        setSessionsState(next);
        titleRequestedIdsRef.current.delete(sessionId);
        setRemountNonceById((map) => ({
          ...map,
          [sessionId]: (map[sessionId] ?? 0) + 1,
        }));
        return true;
      } finally {
        setIsResetting(false);
      }
    },
    [enqueuePersist, isResetting],
  );

  return {
    sessionsState,
    remountNonceById,
    isResetting,
    updateSessionMessages,
    selectSession,
    addSession,
    renameSession,
    closeSession,
    clearSession,
  };
}
