"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import {
  AssistantChatTransport,
  useChatRuntime,
} from "@assistant-ui/react-ai-sdk";
import type { PlateEditor } from "platejs/react";
import { Thread } from "@/components/assistant-ui/thread";
import {
  EMPTY_CHAT_SESSION,
  getActiveSessionMessages,
  type PersistedChatSession,
} from "@/lib/assistant/chat-session";
import type { AssistantModelTier } from "@/lib/assistant/model-ids";
import { useChatPersistence } from "@/lib/assistant/use-chat-persistence";
import {
  type AppSettings,
  getModelIdForTier,
} from "@/lib/settings/types";

function getSelectionText(editor: PlateEditor): string | undefined {
  if (!editor.selection || editor.api.isCollapsed()) {
    return undefined;
  }

  const text = editor.api.string(editor.selection).trim();
  return text.length > 0 ? text : undefined;
}

/**
 * Isolated chat runtime instance for a single session lifecycle.
 * Remounting this component on session reset guarantees a clean `useChat` and
 * `MessageRepository` with zero leftover state from the previous conversation.
 */
const AssistantSession = ({
  editor,
  docId,
  useTempStorage,
  initialSession,
  initialComposerText,
  skipInitialFetch,
  selectionText,
  modelId,
  modelTier,
  fastModelId,
  deepModelId,
  onModelTierChange,
  onOpenSettings,
  onFlushDocument,
  onAssistantRunEnd,
  onAssistantRunningChange,
  onDocumentToolComplete,
  onSessionReset,
}: {
  editor: PlateEditor;
  docId: string;
  useTempStorage: boolean;
  initialSession: PersistedChatSession;
  initialComposerText?: string;
  skipInitialFetch: boolean;
  selectionText?: string;
  modelId: string;
  modelTier: AssistantModelTier;
  fastModelId: string;
  deepModelId: string;
  onModelTierChange: (tier: AssistantModelTier) => void;
  onOpenSettings?: () => void;
  onFlushDocument: () => Promise<void>;
  onAssistantRunEnd?: () => void;
  onAssistantRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (toolName: string) => void;
  onSessionReset: (draftText: string) => void;
}) => {
  const initialMessages = useMemo(
    () => getActiveSessionMessages(initialSession),
    [initialSession],
  );
  // Keep live refs so switching between Fast and Deep mid-conversation always
  // sends the newly selected model and tier even if the chat transport is cached.
  const modelIdRef = useRef(modelId);
  modelIdRef.current = modelId;
  const modelTierRef = useRef(modelTier);
  modelTierRef.current = modelTier;

  const runtime = useChatRuntime({
    messages: initialMessages,
    transport: new AssistantChatTransport({
      prepareSendMessagesRequest: async ({ messages }) => {
        const currentSelection = getSelectionText(editor);
        await onFlushDocument();

        return {
          body: {
            mode: "chat",
            messages,
            model: modelIdRef.current,
            modelTier: modelTierRef.current,
            document: {
              id: docId,
              temporary: useTempStorage,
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

  const { resetSession, isResetting } = useChatPersistence({
    runtime,
    docId,
    useTempStorage,
    initialSession,
    skipInitialFetch,
    onRunComplete: onAssistantRunEnd,
    onRunningChange: onAssistantRunningChange,
    onDocumentToolComplete,
  });

  // Restore any queued composer draft carried over from a session reset.
  const appliedInitialDraftRef = useRef(false);
  useEffect(() => {
    if (appliedInitialDraftRef.current || !initialComposerText) return;
    appliedInitialDraftRef.current = true;
    runtime.thread.composer.setText(initialComposerText);
  }, [initialComposerText, runtime]);

  const handleResetSession = useCallback(async () => {
    const didReset = await resetSession();
    if (didReset) {
      const draftText = runtime.thread.composer.getState().text;
      onSessionReset(draftText);
    }
  }, [onSessionReset, resetSession, runtime]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread
        selectionText={selectionText}
        modelTier={modelTier}
        fastModelId={fastModelId}
        deepModelId={deepModelId}
        onModelTierChange={onModelTierChange}
        onOpenSettings={onOpenSettings}
        onResetSession={handleResetSession}
        isResetting={isResetting}
      />
    </AssistantRuntimeProvider>
  );
};

/**
 * Hosts the assistant-ui runtime for the current document.
 * Preserves the active Fast/Deep tier across session resets while remounting
 * the underlying chat runtime whenever the user starts a fresh session.
 */
export const Assistant = ({
  editor,
  docId,
  useTempStorage,
  initialChatSession,
  initialSettings,
  initialModelTier,
  selectionText,
  onFlushDocument,
  onAssistantRunEnd,
  onAssistantRunningChange,
  onDocumentToolComplete,
  onOpenSettings,
}: {
  editor: PlateEditor;
  docId: string;
  useTempStorage: boolean;
  initialChatSession: PersistedChatSession;
  initialSettings: AppSettings;
  initialModelTier: AssistantModelTier;
  selectionText?: string;
  onFlushDocument: () => Promise<void>;
  onAssistantRunEnd?: () => void;
  onAssistantRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (toolName: string) => void;
  onOpenSettings?: () => void;
}) => {
  const [settings, setSettings] = useState<AppSettings>(initialSettings);
  const [modelTier, setModelTier] =
    useState<AssistantModelTier>(initialModelTier);
  const [sessionState, setSessionState] = useState<{
    key: number;
    session: PersistedChatSession;
    skipInitialFetch: boolean;
    initialComposerText: string;
  }>(() => ({
    key: 0,
    session: initialChatSession,
    skipInitialFetch: false,
    initialComposerText: "",
  }));

  useEffect(() => {
    setSettings(initialSettings);
  }, [initialSettings]);

  // Re-sync workspace model settings if the user edited them in another tab.
  useEffect(() => {
    const refreshSettings = () => {
      if (document.visibilityState !== "visible") return;
      const url = useTempStorage ? "/api/settings?tmp=true" : "/api/settings";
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
  }, [useTempStorage]);

  const activeModelId = getModelIdForTier(modelTier, settings);

  const handleModelTierChange = useCallback(
    (tier: AssistantModelTier) => {
      setModelTier(tier);
      const nextModelId = getModelIdForTier(tier, settings);

      const params = new URLSearchParams({ id: docId });
      if (useTempStorage) params.set("tmp", "true");

      fetch(`/api/document/usage?${params.toString()}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          selectedModelTier: tier,
          selectedModel: nextModelId,
        }),
      }).catch(() => {});
    },
    [docId, settings, useTempStorage],
  );

  const handleSessionReset = useCallback((draftText: string) => {
    setSessionState((prev) => ({
      key: prev.key + 1,
      session: EMPTY_CHAT_SESSION,
      skipInitialFetch: true,
      initialComposerText: draftText,
    }));
  }, []);

  return (
    <AssistantSession
      key={sessionState.key}
      editor={editor}
      docId={docId}
      useTempStorage={useTempStorage}
      initialSession={sessionState.session}
      initialComposerText={sessionState.initialComposerText}
      skipInitialFetch={sessionState.skipInitialFetch}
      selectionText={selectionText}
      modelId={activeModelId}
      modelTier={modelTier}
      fastModelId={settings.assistantModels.fastModelId}
      deepModelId={settings.assistantModels.deepModelId}
      onModelTierChange={handleModelTierChange}
      onOpenSettings={onOpenSettings}
      onFlushDocument={onFlushDocument}
      onAssistantRunEnd={onAssistantRunEnd}
      onAssistantRunningChange={onAssistantRunningChange}
      onDocumentToolComplete={onDocumentToolComplete}
      onSessionReset={handleSessionReset}
    />
  );
};
