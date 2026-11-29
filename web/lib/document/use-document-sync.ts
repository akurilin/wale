"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Value } from "platejs";
import type { PlateEditor } from "platejs/react";
import {
  getDocumentApiUrl,
  saveDocumentToApi,
  SessionExpiredError,
} from "./api";
import { canonicalJsonString } from "./canonical-json";

const AUTOSAVE_DEBOUNCE_MS = 600;
const POLL_INTERVAL_MS = 1000;

export type SaveStatus = "saved" | "saving" | "error" | "expired";

/**
 * Keeps the Plate editor automatically synchronized with Postgres (Notion /
 * Google Docs style):
 * - Debounces saves (~600ms after typing pauses)
 * - Flushes immediately on `Cmd+S`, document switch, assistant calls, or tab hide
 * - Polls for external writes (e.g. sidebar assistant edits) only when no
 *   local debounce or save request is in flight, preventing stale overwrites.
 */
export function useDocumentSync({
  editor,
  initialValue,
  docId,
  useTempStorage,
  onExternalSync,
}: {
  editor: PlateEditor;
  initialValue: Value;
  docId: string;
  useTempStorage: boolean;
  onExternalSync?: (doc: Value) => void;
}) {
  const lastSavedRef = useRef<string>(canonicalJsonString(initialValue));
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlightCountRef = useRef(0);
  const epochRef = useRef(0);
  const onExternalSyncRef = useRef(onExternalSync);
  onExternalSyncRef.current = onExternalSync;
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");

  const clearPendingTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const save = useCallback(
    async ({ keepalive = false }: { keepalive?: boolean } = {}) => {
      clearPendingTimer();

      const content = editor.children;
      const canonical = canonicalJsonString(content);
      if (canonical === lastSavedRef.current) {
        setSaveStatus("saved");
        return;
      }

      epochRef.current += 1;
      inFlightCountRef.current += 1;
      setSaveStatus("saving");

      try {
        await saveDocumentToApi(docId, useTempStorage, content, { keepalive });
        lastSavedRef.current = canonical;
        if (canonicalJsonString(editor.children) === canonical) {
          setSaveStatus("saved");
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) {
          setSaveStatus("expired");
        } else {
          console.error("Document save failed:", err);
          setSaveStatus("error");
        }
        throw err;
      } finally {
        inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1);
      }
    },
    [clearPendingTimer, docId, editor, useTempStorage],
  );

  const handleChange = useCallback(
    (value: Value) => {
      epochRef.current += 1;
      const canonical = canonicalJsonString(value);

      if (canonical === lastSavedRef.current) {
        clearPendingTimer();
        setSaveStatus("saved");
        return;
      }

      setSaveStatus("saving");
      clearPendingTimer();
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        save().catch(() => {});
      }, AUTOSAVE_DEBOUNCE_MS);
    },
    [clearPendingTimer, save],
  );

  // Cmd+S / Ctrl+S triggers an immediate silent flush (and blocks browser Save Page)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        save().catch(() => {});
      }
    };

    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [save]);

  // Flush any pending edits when hiding/leaving the tab
  useEffect(() => {
    const flushOnLeave = () => {
      if (canonicalJsonString(editor.children) !== lastSavedRef.current) {
        save({ keepalive: true }).catch(() => {});
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushOnLeave();
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushOnLeave);
    return () => {
      clearPendingTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushOnLeave);
    };
  }, [clearPendingTimer, editor, save]);

  const syncFromServer = useCallback(async () => {
    // Never pull while the user has unsaved local edits or an active PUT
    if (
      debounceTimerRef.current !== null ||
      inFlightCountRef.current > 0 ||
      canonicalJsonString(editor.children) !== lastSavedRef.current
    ) {
      return;
    }

    const pollEpoch = epochRef.current;
    try {
      const res = await fetch(getDocumentApiUrl(docId, useTempStorage), {
        cache: "no-store",
      });
      if (res.status === 401) {
        setSaveStatus("expired");
        return;
      }
      if (!res.ok) return;
      const doc = (await res.json()) as Value;

      if (
        epochRef.current !== pollEpoch ||
        debounceTimerRef.current !== null ||
        inFlightCountRef.current > 0 ||
        canonicalJsonString(editor.children) !== lastSavedRef.current
      ) {
        return;
      }

      const canonical = canonicalJsonString(doc);
      if (canonical !== lastSavedRef.current) {
        lastSavedRef.current = canonical;
        editor.tf.setValue(doc);
        setSaveStatus("saved");
        onExternalSyncRef.current?.(doc);
      }
    } catch {
      // Silently skip failed polls
    }
  }, [editor, docId, useTempStorage]);

  // Retry saving unsaved edits automatically when returning from a re-login tab
  useEffect(() => {
    if (saveStatus !== "expired") return;
    const onFocus = () => {
      if (canonicalJsonString(editor.children) !== lastSavedRef.current) {
        save().catch(() => {});
      } else {
        void syncFromServer();
      }
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [editor, save, saveStatus, syncFromServer]);

  // Poll for external writes (e.g., sidebar assistant tool edits)
  useEffect(() => {
    const interval = setInterval(() => {
      void syncFromServer();
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [syncFromServer]);

  return {
    saveStatus,
    handleChange,
    save,
    syncFromServer,
  };
}
