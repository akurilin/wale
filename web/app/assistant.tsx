"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { DEFAULT_MODEL_ID } from "@/lib/assistant/model-ids";
import { useChatPersistence } from "@/lib/assistant/use-chat-persistence";
import type { DocumentMeta } from "@/lib/document/envelope";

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
  skipInitialFetch,
  selectionText,
  modelId,
  onModelChange,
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
  skipInitialFetch: boolean;
  selectionText?: string;
  modelId: string;
  onModelChange: (id: string) => void;
  onFlushDocument: () => Promise<void>;
  onAssistantRunEnd?: () => void;
  onAssistantRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (toolName: string) => void;
  onSessionReset: () => void;
}) => {
  const initialMessages = useMemo(
    () => getActiveSessionMessages(initialSession),
    [initialSession],
  );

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
            model: modelId,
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

  const handleResetSession = useCallback(async () => {
    const didReset = await resetSession();
    if (didReset) {
      onSessionReset();
    }
  }, [onSessionReset, resetSession]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread
        selectionText={selectionText}
        modelId={modelId}
        onModelChange={onModelChange}
        onResetSession={handleResetSession}
        isResetting={isResetting}
      />
    </AssistantRuntimeProvider>
  );
};

/**
 * Hosts the assistant-ui runtime for the current document.
 * Preserves the selected model across session resets while remounting the
 * underlying chat runtime whenever the user starts a fresh session.
 */
export const Assistant = ({
  editor,
  docId,
  useTempStorage,
  initialChatSession,
  selectionText,
  onFlushDocument,
  onAssistantRunEnd,
  onAssistantRunningChange,
  onDocumentToolComplete,
}: {
  editor: PlateEditor;
  docId: string;
  useTempStorage: boolean;
  initialChatSession: PersistedChatSession;
  selectionText?: string;
  onFlushDocument: () => Promise<void>;
  onAssistantRunEnd?: () => void;
  onAssistantRunningChange?: (running: boolean) => void;
  onDocumentToolComplete?: (toolName: string) => void;
}) => {
  const [modelId, setModelId] = useState(DEFAULT_MODEL_ID);
  const [sessionState, setSessionState] = useState<{
    key: number;
    session: PersistedChatSession;
    skipInitialFetch: boolean;
  }>(() => ({
    key: 0,
    session: initialChatSession,
    skipInitialFetch: false,
  }));

  useEffect(() => {
    const params = new URLSearchParams({ id: docId });
    if (useTempStorage) params.set("tmp", "true");

    fetch(`/api/document/usage?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((meta: DocumentMeta | null) => {
        if (meta?.selectedModel) setModelId(meta.selectedModel);
      })
      .catch(() => {});
  }, [docId, useTempStorage]);

  const handleModelChange = useCallback(
    (id: string) => {
      setModelId(id);

      const params = new URLSearchParams({ id: docId });
      if (useTempStorage) params.set("tmp", "true");

      fetch(`/api/document/usage?${params.toString()}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ selectedModel: id }),
      }).catch(() => {});
    },
    [docId, useTempStorage],
  );

  const handleSessionReset = useCallback(() => {
    setSessionState((prev) => ({
      key: prev.key + 1,
      session: EMPTY_CHAT_SESSION,
      skipInitialFetch: true,
    }));
  }, []);

  return (
    <AssistantSession
      key={sessionState.key}
      editor={editor}
      docId={docId}
      useTempStorage={useTempStorage}
      initialSession={sessionState.session}
      skipInitialFetch={sessionState.skipInitialFetch}
      selectionText={selectionText}
      modelId={modelId}
      onModelChange={handleModelChange}
      onFlushDocument={onFlushDocument}
      onAssistantRunEnd={onAssistantRunEnd}
      onAssistantRunningChange={onAssistantRunningChange}
      onDocumentToolComplete={onDocumentToolComplete}
      onSessionReset={handleSessionReset}
    />
  );
};
