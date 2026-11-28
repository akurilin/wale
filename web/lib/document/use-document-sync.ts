"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Value } from "platejs";
import type { PlateEditor } from "platejs/react";
import { getDocumentApiUrl, saveDocumentToApi } from "./api";
import { canonicalJsonString } from "./canonical-json";

const POLL_INTERVAL_MS = 1000;

/**
 * Keeps the Plate editor synchronized with Postgres and tracks unsaved changes.
 */
export function useDocumentSync({
  editor,
  initialValue,
  docId,
  useTempStorage,
}: {
  editor: PlateEditor;
  initialValue: Value;
  docId: string;
  useTempStorage: boolean;
}) {
  const lastSavedRef = useRef<string>(canonicalJsonString(initialValue));
  const [isDirty, setIsDirty] = useState(false);

  const handleChange = useCallback((value: Value) => {
    setIsDirty(canonicalJsonString(value) !== lastSavedRef.current);
  }, []);

  const save = useCallback(async () => {
    const content = editor.children;
    const canonical = canonicalJsonString(content);
    lastSavedRef.current = canonical;
    setIsDirty(false);
    await saveDocumentToApi(docId, useTempStorage, content);
  }, [editor, docId, useTempStorage]);

  const markClean = useCallback(() => {
    lastSavedRef.current = canonicalJsonString(editor.children);
    setIsDirty(false);
  }, [editor]);

  // Cmd+S / Ctrl+S manual save shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        save().catch((err) => console.error("Document save failed:", err));
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [save]);

  // Poll for external writes (e.g., assistant tool edits)
  useEffect(() => {
    const interval = setInterval(async () => {
      try {
        const res = await fetch(getDocumentApiUrl(docId, useTempStorage));
        if (!res.ok) return;
        const doc = (await res.json()) as Value;
        const canonical = canonicalJsonString(doc);
        if (canonical !== lastSavedRef.current) {
          lastSavedRef.current = canonical;
          editor.tf.setValue(doc);
          setIsDirty(false);
        }
      } catch {
        // Silently skip failed polls
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [editor, docId, useTempStorage]);

  return {
    isDirty,
    handleChange,
    save,
    markClean,
  };
}
