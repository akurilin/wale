"use client";

import { useCallback, useEffect, useState } from "react";
import { AssistantRuntimeProvider } from "@assistant-ui/react";
import {
  AssistantChatTransport,
  useChatRuntime,
} from "@assistant-ui/react-ai-sdk";
import type { PlateEditor } from "platejs/react";
import { Thread } from "@/components/assistant-ui/thread";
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
 * Hosts the assistant-ui runtime for the current editor session.
 * Flushes the latest Plate content to Postgres before sending so server-side
 * assistant tools always operate on the canonical document state.
 */
export const Assistant = ({
  editor,
  docId,
  useTempStorage,
  selectionText,
  onFlushDocument,
}: {
  editor: PlateEditor;
  docId: string;
  useTempStorage: boolean;
  selectionText?: string;
  onFlushDocument: () => Promise<void>;
}) => {
  const [modelId, setModelId] = useState(DEFAULT_MODEL_ID);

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

  const runtime = useChatRuntime({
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

  useChatPersistence(runtime, docId, useTempStorage);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread
        selectionText={selectionText}
        modelId={modelId}
        onModelChange={handleModelChange}
      />
    </AssistantRuntimeProvider>
  );
};
