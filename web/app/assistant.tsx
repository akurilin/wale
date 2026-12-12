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
import type { UIMessage } from "ai";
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
import type { DocumentToolCompletion } from "@/lib/assistant/document-tool-effects";
import {
  useChatSessionSync,
  useMultiSessionPersistence,
} from "@/lib/assistant/use-chat-persistence";
import {
  type AppSettings,
  type AssistantSkill,
  getModelIdForTier,
  matchInvokedSkill,
} from "@/lib/settings/types";

/**
 * A message another part of the editor hands to the assistant to send on the
 * user's behalf, e.g. a checklist task's "Send to assistant". `id` makes each
 * request distinct so sending the same task twice sends twice.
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

function getUIMessageText(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is Extract<UIMessage["parts"][number], { type: "text" }> =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text)
    .join("\n");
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
  onClaimPrompt,
  selectionText,
  modelId,
  modelTier,
  fastModelId,
  deepModelId,
  skills,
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
  /**
   * Sent once as a user message; if this tab is mid-reply, queued until the
   * thread becomes idle and sent then.
   */
  queuedPrompt?: AssistantPrompt;
  /**
   * Synchronously claims `promptId` before sending; returns `false` if the
   * prompt was already sent or dismissed (e.g. tab cleared or closed).
   */
  onClaimPrompt: (sessionId: string, promptId: string) => boolean;
  selectionText?: string;
  modelId: string;
  modelTier: AssistantModelTier;
  fastModelId: string;
  deepModelId: string;
  skills: ReadonlyArray<AssistantSkill>;
  onModelTierChange: (tier: AssistantModelTier) => void;
  isReviewing?: boolean;
  onOpenSettings?: () => void;
  usageIndicator?: ReactNode;
  onFlushDocument: () => Promise<void>;
  onBeforeAssistantRun?: (review: boolean) => void;
  onSessionChange: (sessionId: string, session: PersistedChatSession) => void;
  onAssistantRunEnd?: () => void;
  onRunningChange: (sessionId: string, running: boolean) => void;
  onDocumentToolComplete?: (completion: DocumentToolCompletion) => void;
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
  const skillsRef = useRef(skills);
  skillsRef.current = skills;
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
        let lastUserMessage: UIMessage | undefined;
        for (let i = messages.length - 1; i >= 0; i--) {
          if (messages[i].role === "user") {
            lastUserMessage = messages[i];
            break;
          }
        }
        const lastUserId = lastUserMessage?.id;
        if (lastUserId && !requestContextsRef.current[lastUserId]) {
          const invokedSkill = lastUserMessage
            ? matchInvokedSkill(
                getUIMessageText(lastUserMessage),
                skillsRef.current,
              )
            : undefined;
          requestContextsRef.current[lastUserId] = buildRequestContextSuffix({
            walkthrough,
            documentContext: currentSelection
              ? { selectionText: currentSelection }
              : undefined,
            reviewMode: reviewThisRun,
            checklistTaskId,
            skill: invokedSkill
              ? { command: invokedSkill.command, prompt: invokedSkill.prompt }
              : undefined,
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
  // If this tab is mid-reply (or still binding), wait until it becomes idle
  // rather than dropping the prompt.
  const sentPromptIdRef = useRef<string | null>(null);
  const onClaimPromptRef = useRef(onClaimPrompt);
  onClaimPromptRef.current = onClaimPrompt;
  useEffect(() => {
    if (!queuedPrompt || sentPromptIdRef.current === queuedPrompt.id) return;

    const trySend = (): boolean => {
      if (sentPromptIdRef.current === queuedPrompt.id) return true;
      const state = runtime.thread.getState();
      if (state.isRunning || state.isLoading) return false;
      if (!onClaimPromptRef.current(sessionId, queuedPrompt.id)) {
        sentPromptIdRef.current = queuedPrompt.id;
        return true;
      }
      sentPromptIdRef.current = queuedPrompt.id;
      nextRunChecklistTaskIdRef.current = queuedPrompt.checklistTaskId;
      runtime.thread.append({
        role: "user",
        content: [{ type: "text", text: queuedPrompt.text }],
      });
      return true;
    };

    if (trySend()) return;

    let active = true;
    const unsubscribe = runtime.thread.subscribe(() => {
      if (!active) return;
      if (trySend()) {
        active = false;
        unsubscribe();
      }
    });
    // Re-check once after subscribing in case the thread became idle between
    // the initial check and registering the listener.
    if (trySend()) {
      active = false;
      unsubscribe();
    }
    return () => {
      active = false;
      unsubscribe();
    };
  }, [queuedPrompt, runtime, sessionId]);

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
          skills={skills}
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
  onAbandonReview,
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
  onAbandonReview: () => void;
  onDocumentToolComplete?: (completion: DocumentToolCompletion) => void;
  onOpenSettings?: () => void;
  /** Spend indicator shown beside the model toggle of the visible tab. */
  usageIndicator?: ReactNode;
  /**
   * Message to send on the user's behalf in the active tab (see
   * AssistantPrompt). Bound to the tab that was active when it arrived; if
   * that tab is mid-reply, it waits until the tab becomes idle rather than
   * dropping the prompt (and is discarded if that tab is cleared or closed).
   * The owner clears it in `onPromptSent` so a remounted tab never resends it.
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
  const onPromptSentRef = useRef(onPromptSent);
  onPromptSentRef.current = onPromptSent;

  // Track prompt IDs already sent or dismissed so a prompt is never sent twice
  // or re-bound to a different or remounted session.
  const consumedPromptIdsRef = useRef<Set<string>>(new Set());
  const [promptBinding, setPromptBinding] = useState<{
    promptId: string;
    sessionId: string;
  } | null>(null);
  const promptBindingRef = useRef<{
    promptId: string;
    sessionId: string;
  } | null>(null);
  promptBindingRef.current = promptBinding;
  // Keep a background tab mounted across the microtask between calling
  // `runtime.thread.append` and `useChat` reporting `isRunning: true`.
  const [launchingPromptSessionId, setLaunchingPromptSessionId] = useState<
    string | null
  >(null);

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
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const activeThreadIdRef = useRef(activeThread.id);
  activeThreadIdRef.current = activeThread.id;

  // Bind each new prompt to the session that was active when it arrived, or
  // clear the binding once the prompt is gone or its target session disappears.
  useEffect(() => {
    if (!prompt || consumedPromptIdsRef.current.has(prompt.id)) {
      if (promptBindingRef.current !== null) {
        promptBindingRef.current = null;
        setPromptBinding(null);
      }
      return;
    }

    const existing = promptBindingRef.current;
    if (existing?.promptId === prompt.id) {
      if (!sessionsState.sessions.some((t) => t.id === existing.sessionId)) {
        consumedPromptIdsRef.current.add(prompt.id);
        promptBindingRef.current = null;
        setPromptBinding(null);
        onPromptSentRef.current(prompt.id);
      }
      return;
    }

    const next = { promptId: prompt.id, sessionId: activeThread.id };
    promptBindingRef.current = next;
    setPromptBinding(next);
  }, [activeThread.id, prompt, sessionsState.sessions]);

  const handleClaimPrompt = useCallback(
    (sessionId: string, promptId: string): boolean => {
      if (consumedPromptIdsRef.current.has(promptId)) return false;
      consumedPromptIdsRef.current.add(promptId);
      if (promptBindingRef.current?.promptId === promptId) {
        promptBindingRef.current = null;
        setPromptBinding(null);
      }
      setLaunchingPromptSessionId(sessionId);
      onPromptSentRef.current(promptId);
      return true;
    },
    [],
  );

  const dismissPromptForSession = useCallback((sessionId: string) => {
    setLaunchingPromptSessionId((cur) => (cur === sessionId ? null : cur));
    const current = promptBindingRef.current;
    if (current?.sessionId === sessionId) {
      consumedPromptIdsRef.current.add(current.promptId);
      promptBindingRef.current = null;
      setPromptBinding(null);
      onPromptSentRef.current(current.promptId);
      return;
    }
    const unbound = promptRef.current;
    if (
      !current &&
      unbound &&
      sessionId === activeThreadIdRef.current &&
      !consumedPromptIdsRef.current.has(unbound.id)
    ) {
      consumedPromptIdsRef.current.add(unbound.id);
      onPromptSentRef.current(unbound.id);
    }
  }, []);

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
      if (running) {
        setLaunchingPromptSessionId((cur) => (cur === sessionId ? null : cur));
      }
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

  const cancelSessionRun = useCallback(
    (sessionId: string) => {
      // Closing or clearing a tab can unmount it before run completion.
      // Other running tabs still need the shared review snapshot.
      const running = runningSessionIdsRef.current;
      if (running.size === 1 && running.has(sessionId)) onAbandonReview();
      const runtime = runtimesByIdRef.current.get(sessionId);
      try {
        if (runtime?.thread.getState().isRunning) runtime.thread.cancelRun();
      } catch {
        // Ignore if inner thread is not bound
      }
      handleRunningChange(sessionId, false);
    },
    [handleRunningChange, onAbandonReview],
  );

  const handleCloseSession = useCallback(
    (sessionId: string) => {
      dismissPromptForSession(sessionId);
      cancelSessionRun(sessionId);
      if (sessionId !== activeThread.id) {
        captureDraft(activeThread.id);
      }
      draftsBySessionIdRef.current.delete(sessionId);
      closeSession(sessionId);
    },
    [
      activeThread.id,
      captureDraft,
      closeSession,
      dismissPromptForSession,
      cancelSessionRun,
    ],
  );

  const handleResetActiveSession = useCallback(async () => {
    const targetId = activeThread.id;
    dismissPromptForSession(targetId);
    captureDraft(targetId);
    cancelSessionRun(targetId);
    await clearSession(targetId);
  }, [
    activeThread.id,
    captureDraft,
    clearSession,
    dismissPromptForSession,
    cancelSessionRun,
  ]);

  const presenting = !!useContext(WalkthroughContext)?.active;
  const canResetActive =
    activeThread.session.messages.length > 0 ||
    runningSessionIds.has(activeThread.id);

  const activePromptSessionId =
    prompt && promptBinding?.promptId === prompt.id
      ? promptBinding.sessionId
      : null;

  // Keep the active tab, any background streaming tabs, and any tab holding
  // or launching a queued prompt mounted concurrently.
  const mountedThreads = sessionsState.sessions.filter(
    (thread) =>
      thread.id === activeThread.id ||
      runningSessionIds.has(thread.id) ||
      thread.id === activePromptSessionId ||
      thread.id === launchingPromptSessionId,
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
            queuedPrompt={
              thread.id === activePromptSessionId
                ? (prompt ?? undefined)
                : undefined
            }
            onClaimPrompt={handleClaimPrompt}
            selectionText={selectionText}
            modelId={activeModelId}
            modelTier={modelTier}
            fastModelId={settings.assistantModels.fastModelId}
            deepModelId={settings.assistantModels.deepModelId}
            skills={settings.skills}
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
