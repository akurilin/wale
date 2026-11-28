"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Value } from "platejs";
import { type PlateEditor, usePlateEditor } from "platejs/react";
import { WaleEditor } from "@/components/editor/wale-editor";
import { waleEditorPlugins } from "@/components/editor/plate-plugins";
import { FileExplorer } from "@/components/file-explorer";
import { TokenUsage } from "@/components/token-usage";
import { UnsavedChangesDialog } from "@/components/unsaved-changes-dialog";
import { useDocumentSync } from "@/lib/document/use-document-sync";
import { Assistant } from "./assistant";

const LAST_DOC_KEY = "wale:lastOpenedDocId";

declare global {
  interface Window {
    waleEditor?: PlateEditor;
  }
}

/**
 * Client-side shell for the writing experience.
 * Owns the Plate instance, wires unified document sync + dirty tracking, and
 * renders the document list, editor, and assistant side by side.
 */
export function EditorPageClient({
  docId,
  initialValue,
  useTempStorage,
}: {
  docId: string;
  initialValue: Value;
  useTempStorage: boolean;
}) {
  const router = useRouter();
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(
    null,
  );
  const [selectionText, setSelectionText] = useState<string | undefined>();
  const didPersist = useRef(false);

  const editor = usePlateEditor({
    plugins: waleEditorPlugins,
    value: initialValue,
    nodeId: {
      filterText: true,
    },
  });

  const handleSelectionChange = useCallback(() => {
    if (!editor.selection || editor.api.isCollapsed()) {
      setSelectionText(undefined);
      return;
    }
    const text = editor.api.string(editor.selection).trim();
    setSelectionText(text.length > 0 ? text : undefined);
  }, [editor]);

  const { isDirty, handleChange, save, markClean } = useDocumentSync({
    editor,
    initialValue,
    docId,
    useTempStorage,
  });

  useEffect(() => {
    if (!didPersist.current) {
      localStorage.setItem(LAST_DOC_KEY, docId);
      didPersist.current = true;
    }
  }, [docId]);

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      window.waleEditor = editor;
    }
    return () => {
      delete window.waleEditor;
    };
  }, [editor]);

  const navigateToDoc = useCallback(
    (targetId: string) => {
      if (targetId === docId) return;

      localStorage.setItem(LAST_DOC_KEY, targetId);
      const params = new URLSearchParams({ doc: targetId });
      if (useTempStorage) params.set("tmp", "true");
      router.push(`/?${params.toString()}`);
    },
    [docId, useTempStorage, router],
  );

  const navigateHome = useCallback(() => {
    localStorage.removeItem(LAST_DOC_KEY);
    router.push(useTempStorage ? "/?tmp=true" : "/");
  }, [useTempStorage, router]);

  const handleSelectDoc = useCallback(
    (targetId: string | null) => {
      if (targetId === null) {
        navigateHome();
        return;
      }
      if (targetId === docId) return;

      if (isDirty) {
        setPendingNavigation(targetId);
      } else {
        navigateToDoc(targetId);
      }
    },
    [docId, isDirty, navigateToDoc, navigateHome],
  );

  const handleDiscardAndNavigate = useCallback(() => {
    const target = pendingNavigation;
    setPendingNavigation(null);
    if (target) {
      markClean();
      navigateToDoc(target);
    }
  }, [pendingNavigation, navigateToDoc, markClean]);

  const handleCancelNavigation = useCallback(() => {
    setPendingNavigation(null);
  }, []);

  return (
    <div className="flex h-screen">
      <div className="w-[220px] border-r border-border">
        <FileExplorer
          activeDocId={docId}
          useTempStorage={useTempStorage}
          onSelectDoc={handleSelectDoc}
        />
      </div>
      <div className="flex-1 overflow-y-auto bg-gray-50 px-4 py-12">
        <div className="paper">
          <WaleEditor
            editor={editor}
            onChange={handleChange}
            onSelectionChange={handleSelectionChange}
          />
        </div>
      </div>
      <TokenUsage docId={docId} useTempStorage={useTempStorage} />
      <div className="w-[400px] border-l border-border">
        <Assistant
          editor={editor}
          docId={docId}
          useTempStorage={useTempStorage}
          selectionText={selectionText}
          onFlushDocument={save}
        />
      </div>
      <UnsavedChangesDialog
        open={pendingNavigation !== null}
        onDiscard={handleDiscardAndNavigate}
        onCancel={handleCancelNavigation}
      />
    </div>
  );
}
