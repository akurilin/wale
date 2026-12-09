"use client";

import { WalkthroughContext, WalkthroughPlayer } from "@/components/assistant-ui/walkthrough";
import {
  useContext,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type AssistantRuntime,
  AssistantRuntimeProvider,
} from "@assistant-ui/react";
import {
  AssistantChatTransport,
  useChatRuntime,
} from "@assistant-ui/react-ai-sdk";
import type { PlateEditor } from "platejs/react";
import {
  AssistantHeader,
  SessionTabBar,
  Thread,
} from "@/components/assistant-ui/thread";
import {
  getActiveChatThread,
  getActiveSessionMessages,
  type PersistedChatSession,
  type PersistedChatSessions,
} from "@/lib/assistant/chat-session";
import type { AssistantModelTier } from "@/lib/assistant/model-ids";
import { buildRequestContextSuffix } from "@/lib/assistant/request-context";
import {
  useChatSessionSync,
  useMultiSessionPersistence,
} from "@/lib/assistant/use-chat-persistence";
import {
  type AppSettings,
  getModelIdForTier,
} from "@/lib/settings/types";

/**
 * A message another part of the editor hands to the assistant to send right
 * away, e.g. a checklist task's "Send to assistant". `id` makes each request
 * distinct so sending the same task twice sends twice.
 */
export type AssistantPrompt = {
  id: string;
  text: string;
  checklistTaskId?: string;
};

function getSelectionText(editor: PlateEditor): string | undefined {
  if (!editor.selection || editor.api.isCollapsed()) {
    return undefined;
  }

  const text = editor.api.string(editor.selection).trim();
  return text.length > 0 ? text : undefined;
}

/**
 * Isolated chat runtime instance for a single session tab lifecycle.
 * Remounting this component on session clear guarantees a clean `useChat` and
 * `MessageRepository` with zero leftover state from the previous conversation.
 */
const AssistantSession = ({
  sessionId,
  visible,
  editor,
  docId,
  initialSession,
  initialComposerText,
  queuedPrompt,
  onPromptSent,
  selectionText,
  modelId,
  modelTier,
  fastModelId,
  deepModelId,
  onModelTierChange,
  isReviewing,
  onOpenSettings,
  usageIndicator,
  onFlushDocument,
  onBeforeAssistantRun,
  onSessionChange,
  onAssistantRunEnd,
  onRunningChange,
  onDocumentToolComplete,
  onRegisterRuntime,
}: {
  sessionId: string;
  visible: boolean;
  editor: PlateEditor;
  docId: string;
  initialSession: PersistedChatSession;
  initialComposerText?: string;
  /** Sent once as a user message; dropped if this tab is mid-reply. */
  queuedPrompt?: AssistantPrompt;
  onPromptSent: (promptId: string) => void;
  selectionText?: string;
  modelId: string;
  modelTier: AssistantModelTier;
  fastModelId: string;
  deepModelId: string;
  onModelTierChange: (tier: AssistantModelTier) => void;
  isReviewing?: boolean;
  onOpenSettings?: () => void;
  usageIndicator?: ReactNode;
  onFlushDocument: () => Promise<void>;
  onBeforeAssistantRun?: (review: boolean) => void;
  onSessionChange: (sessionId: string, session: PersistedChatSession) => void;
  onAssistantRunEnd?: () => void;
  onRunningChange: (sessionId: string, running: boolean) => void;
  onDocumentToolComplete?: (
    toolName: string,
    options?: { review?: boolean },
  ) => void;
  onRegisterRuntime: (
    sessionId: string,
    runtime: AssistantRuntime | null,
  ) => void;
}) => {
  const presentation = useContext(WalkthroughContext)?.active;
  const questionContext = useRef<string | undefined>(undefined);
  const initialMessages = useMemo(
    () => getActiveSessionMessages(initialSession),
    // Seed `useChatRuntime` strictly on mount; subsequent updates are owned by
    // the live runtime itself until remounted via key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  // Keep live refs so switching between Fast and Deep mid-conversation always
  // sends the newly selected model and tier even if the chat transport is cached.
  const modelIdRef = useRef(modelId);
  modelIdRef.current = modelId;
  const modelTierRef = useRef(modelTier);
  modelTierRef.current = modelTier;
  const onBeforeAssistantRunRef = useRef(onBeforeAssistantRun);
  onBeforeAssistantRunRef.current = onBeforeAssistantRun;
  const nextRunReviewRef = useRef(false);
  const nextRunChecklistTaskIdRef = useRef<string | undefined>(undefined);
  const requestContextsRef = useRef<Record<string, string>>({
    ...(initialSession.requestContexts ?? {}),
  });
  const handlePrepareSendReview = useCallback((review: boolean) => {
    nextRunReviewRef.current = review;
  }, []);

  const runtime = useChatRuntime({
    messages: initialMessages,
    transport: new AssistantChatTransport({
      prepareSendMessagesRequest: async ({ messages }) => {
        const walkthrough = questionContext.current;
        questionContext.current = undefined;
        const currentSelection = walkthrough ? undefined : getSelectionText(editor);
        const reviewThisRun = nextRunReviewRef.current;
        nextRunReviewRef.current = false;
        const checklistTaskId = nextRunChecklistTaskIdRef.current;
        nextRunChecklistTaskIdRef.current = undefined;
        await onFlushDocument();
        onBeforeAssistantRunRef.current?.(reviewThisRun);

        // Freeze each user turn's request context on first send so later turns
        // replay the exact same prefix for provider prompt caching.
        let lastUserId: string | undefined;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === "user") {
            lastUserId = messages[i].id;
            break;
          }
        }
        if (lastUserId && !requestContextsRef.current[lastUserId]) {
          requestContextsRef.current[lastUserId] = buildRequestContextSuffix({
            walkthrough,
            documentContext: currentSelection
              ? { selectionText: currentSelection }
              : undefined,
            reviewMode: reviewThisRun,
            checklistTaskId,
          });
        }

        const activeRequestContexts: Record<string, string> = {};
        for (const msg of messages) {
          if (msg.role === "user") {
            const frozen = requestContextsRef.current[msg.id];
            if (frozen) {
              activeRequestContexts[msg.id] = frozen;
            }
          }
        }

        return {
          body: {
            mode: "chat",
            walkthroughQuestion: !!walkthrough,
            messages,
            ...(Object.keys(activeRequestContexts).length > 0
              ? { requestContexts: activeRequestContexts }
              : {}),
            model: modelIdRef.current,
            modelTier: modelTierRef.current,
            ...(reviewThisRun ? { reviewMode: true } : {}),
            document: {
              id: docId,
            },
            ...(currentSelection
              ? {
                  documentContext: {
                    selectionText: currentSelection,
                  },
                }
              : {}),
          },
        };
      },
    }),
  });

  useEffect(() => {
    onRegisterRuntime(sessionId, runtime);
    return () => onRegisterRuntime(sessionId, null);
  }, [onRegisterRuntime, runtime, sessionId]);

  const handleSessionChange = useCallback(
    (nextSession: PersistedChatSession) => {
      onSessionChange(sessionId, nextSession);
    },
    [onSessionChange, sessionId],
  );

  const handleRunningChange = useCallback(
    (running: boolean) => {
      onRunningChange(sessionId, running);
    },
    [onRunningChange, sessionId],
  );

  useChatSessionSync({
    runtime,
    initialSession,
    requestContextsRef,
    onSessionChange: handleSessionChange,
    onRunComplete: onAssistantRunEnd,
    onRunningChange: handleRunningChange,
    onDocumentToolComplete,
  });

  // Restore any queued composer draft carried over from a tab switch or clear.
  const appliedInitialDraftRef = useRef(false);
  useEffect(() => {
    if (appliedInitialDraftRef.current || !initialComposerText) return;
    appliedInitialDraftRef.current = true;
    runtime.thread.composer.setText(initialComposerText);
  }, [initialComposerText, runtime]);

  // Send a prompt handed over from elsewhere in the editor (see AssistantPrompt).
  const sentPromptIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (!queuedPrompt || sentPromptIdRef.current === queuedPrompt.id) return;
    sentPromptIdRef.current = queuedPrompt.id;
    if (!runtime.thread.getState().isRunning) {
      nextRunChecklistTaskIdRef.current = queuedPrompt.checklistTaskId;
      runtime.thread.append({
        role: "user",
        content: [{ type: "text", text: queuedPrompt.text }],
      });
    }
    onPromptSent(queuedPrompt.id);
  }, [onPromptSent, queuedPrompt, runtime]);

  return (
    <div
      className={visible ? "flex min-h-0 flex-1 flex-col" : "hidden"}
      inert={!visible}
    >
      <AssistantRuntimeProvider runtime={runtime}>
        {presentation && visible ? (
          <WalkthroughPlayer editor={editor} presentation={presentation}
            ask={(text, context) => {
              questionContext.current = context;
              runtime.thread.append({ role: "user", content: [{ type: "text", text }] });
            }}
          />
        ) : <Thread
          selectionText={selectionText}
          modelTier={modelTier}
          fastModelId={fastModelId}
          deepModelId={deepModelId}
          onModelTierChange={onModelTierChange}
          onPrepareSendReview={handlePrepareSendReview}
          isReviewing={isReviewing}
          onOpenSettings={onOpenSettings}
          usageIndicator={usageIndicator}
        />}
      </AssistantRuntimeProvider>
    </div>
  );
};

/**
 * Hosts concurrent assistant chat sessions for the current document.
 * Renders a shared header + session tab strip, keeps active and streaming
 * sessions mounted concurrently, preserves per-tab composer drafts across tab
 * switches and clears, and persists all tabs to Postgres.
 */
export const Assistant = ({
  editor,
  docId,
  initialChatSessions,
  initialSettings,
  initialModelTier,
  selectionText,
  isReviewing,
  onFlushDocument,
  onBeforeAssistantRun,
  onAssistantRunEnd,
  onAssistantRunningChange,
  onDocumentToolComplete,
  onOpenSettings,
  usageIndicator,
  prompt,
  onPromptSent,
}: {
  editor: PlateEditor;
  docId: string;
  initialChatSessions: PersistedChatSessions;
  initialSettings: AppSettings;
  initialModelTier: AssistantModelTier;
  selectionText?: string;
  isReviewing?: boolean;
  onFlushDocument: () => Promise<void>;
  onBeforeAssistantRun?: (review: boolean) => void;
  onAssistantRunEnd?: () => void;
  onAssistantRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (
    toolName: string,
    options?: { review?: boolean },
  ) => void;
  onOpenSettings?: () => void;
  /** Spend indicator shown beside the model toggle of the visible tab. */
  usageIndicator?: ReactNode;
  /**
   * Message to send on the user's behalf in the active tab (see
   * AssistantPrompt). Callers send only while the assistant is idle; the
   * owner clears it in `onPromptSent` so a remounted tab never resends it.
   */
  prompt?: AssistantPrompt | null;
  onPromptSent: (promptId: string) => void;
}) => {
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [modelTier, setModelTier] =
    useState<AssistantModelTier>(initialModelTier);
  const [runningSessionIds, setRunningSessionIds] = useState<Set<string>>(
    () => new Set(),
  );

  const runtimesByIdRef = useRef<Map<string, AssistantRuntime>>(new Map());
  const draftsBySessionIdRef = useRef<Map<string, string>>(new Map());
  const onAssistantRunningChangeRef = useRef(onAssistantRunningChange);
  onAssistantRunningChangeRef.current = onAssistantRunningChange;

  const {
    sessionsState,
    remountNonceById,
    isResetting,
    updateSessionMessages,
    selectSession,
    addSession,
    renameSession,
    closeSession,
    clearSession,
  } = useMultiSessionPersistence({
    docId,
    initialChatSessions,
  });

  useEffect(() => {
    setSettings(initialSettings);
  }, [initialSettings]);

  // Re-sync workspace model settings if the user edited them in another tab.
  useEffect(() => {
    const refreshSettings = () => {
      if (document.visibilityState !== "visible") return;
      const url = "/api/settings";
      fetch(url, { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { settings?: AppSettings } | null) => {
          if (data?.settings) setSettings(data.settings);
        })
        .catch(() => {});
    };

    document.addEventListener("visibilitychange", refreshSettings);
    window.addEventListener("focus", refreshSettings);
    return () => {
      document.removeEventListener("visibilitychange", refreshSettings);
      window.removeEventListener("focus", refreshSettings);
    };
  }, []);

  const activeModelId = getModelIdForTier(modelTier, settings);
  const activeThread = getActiveChatThread(sessionsState);

  const handleModelTierChange = useCallback(
    (tier: AssistantModelTier) => {
      setModelTier(tier);
      const nextModelId = getModelIdForTier(tier, settings);

      const params = new URLSearchParams({ id: docId });

      fetch(`/api/document/usage?${params.toString()}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedModelTier: tier,
          selectedModel: nextModelId,
        }),
      }).catch(() => {});
    },
    [docId, settings],
  );

  const registerRuntime = useCallback(
    (sessionId: string, runtime: AssistantRuntime | null) => {
      if (runtime) {
        runtimesByIdRef.current.set(sessionId, runtime);
      } else {
        runtimesByIdRef.current.delete(sessionId);
      }
    },
    [],
  );

  const captureDraft = useCallback((sessionId: string): string => {
    const runtime = runtimesByIdRef.current.get(sessionId);
    if (!runtime) return draftsBySessionIdRef.current.get(sessionId) ?? "";
    try {
      const text = runtime.thread.composer.getState().text;
      draftsBySessionIdRef.current.set(sessionId, text);
      return text;
    } catch {
      return draftsBySessionIdRef.current.get(sessionId) ?? "";
    }
  }, []);

  // Tracks running tabs and tells the page when the assistant as a whole goes
  // busy or idle. Computed from a ref, not inside a setState updater, so the
  // page can safely set its own state in response.
  const runningSessionIdsRef = useRef<Set<string>>(new Set());
  const handleRunningChange = useCallback(
    (sessionId: string, running: boolean) => {
      const prev = runningSessionIdsRef.current;
      if (prev.has(sessionId) === running) return;
      const next = new Set(prev);
      if (running) {
        next.add(sessionId);
      } else {
        next.delete(sessionId);
      }
      runningSessionIdsRef.current = next;
      setRunningSessionIds(next);
      if (prev.size > 0 !== next.size > 0) {
        onAssistantRunningChangeRef.current?.(next.size > 0);
      }
    },
    [],
  );

  const handleSelectSession = useCallback(
    (nextSessionId: string) => {
      if (nextSessionId === activeThread.id) return;
      captureDraft(activeThread.id);
      selectSession(nextSessionId);
    },
    [activeThread.id, captureDraft, selectSession],
  );

  const handleAddSession = useCallback(() => {
    captureDraft(activeThread.id);
    addSession();
  }, [activeThread.id, addSession, captureDraft]);

  const handleCloseSession = useCallback(
    (sessionId: string) => {
      const runtime = runtimesByIdRef.current.get(sessionId);
      try {
        if (runtime?.thread.getState().isRunning) {
          runtime.thread.cancelRun();
        }
      } catch {
        // Ignore if inner thread is not bound
      }
      if (sessionId !== activeThread.id) {
        captureDraft(activeThread.id);
      }
      draftsBySessionIdRef.current.delete(sessionId);
      handleRunningChange(sessionId, false);
      closeSession(sessionId);
    },
    [activeThread.id, captureDraft, closeSession, handleRunningChange],
  );

  const handleResetActiveSession = useCallback(async () => {
    const targetId = activeThread.id;
    const draftText = captureDraft(targetId);
    const runtime = runtimesByIdRef.current.get(targetId);
    try {
      if (runtime?.thread.getState().isRunning) {
        runtime.thread.cancelRun();
      }
    } catch {
      // Ignore if inner thread is not bound
    }
    draftsBySessionIdRef.current.set(targetId, draftText);
    handleRunningChange(targetId, false);
    await clearSession(targetId);
  }, [activeThread.id, captureDraft, clearSession, handleRunningChange]);

  const presenting = !!useContext(WalkthroughContext)?.active;
  const canResetActive =
    activeThread.session.messages.length > 0 ||
    runningSessionIds.has(activeThread.id);

  // Keep the active tab plus any background streaming tabs mounted concurrently.
  const mountedThreads = sessionsState.sessions.filter(
    (thread) =>
      thread.id === activeThread.id || runningSessionIds.has(thread.id),
  );

  return (
    <div className="flex h-full flex-col bg-background">
      {!presenting && <>
      <AssistantHeader
        activeSessionId={activeThread.id}
        canReset={canResetActive}
        onResetSession={handleResetActiveSession}
        isResetting={isResetting}
      />
      <SessionTabBar
        sessions={sessionsState.sessions}
        activeSessionId={activeThread.id}
        runningSessionIds={runningSessionIds}
        onSelectSession={handleSelectSession}
        onAddSession={handleAddSession}
        onCloseSession={handleCloseSession}
        onRenameSession={renameSession}
      />
      </>}
      {mountedThreads.map((thread) => {
        const isActive = thread.id === activeThread.id;
        const mountKey = `${thread.id}:${remountNonceById[thread.id] ?? 0}`;
        return (
          <AssistantSession
            key={mountKey}
            sessionId={thread.id}
            visible={isActive}
            editor={editor}
            docId={docId}
            initialSession={thread.session}
            initialComposerText={draftsBySessionIdRef.current.get(thread.id)}
            queuedPrompt={isActive ? (prompt ?? undefined) : undefined}
            onPromptSent={onPromptSent}
            selectionText={selectionText}
            modelId={activeModelId}
            modelTier={modelTier}
            fastModelId={settings.assistantModels.fastModelId}
            deepModelId={settings.assistantModels.deepModelId}
            onModelTierChange={handleModelTierChange}
            isReviewing={isReviewing}
            onOpenSettings={onOpenSettings}
            // Only the visible tab hosts the indicator, so concurrently
            // mounted background tabs don't duplicate it or its polling.
            usageIndicator={isActive ? usageIndicator : undefined}
            onFlushDocument={onFlushDocument}
            onBeforeAssistantRun={onBeforeAssistantRun}
            onSessionChange={updateSessionMessages}
            onAssistantRunEnd={onAssistantRunEnd}
            onRunningChange={handleRunningChange}
            onDocumentToolComplete={onDocumentToolComplete}
            onRegisterRuntime={registerRuntime}
          />
        );
      })}
    </div>
  );
};
