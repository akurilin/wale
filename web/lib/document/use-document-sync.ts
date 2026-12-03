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
 * Keeps the Plate editor automatically synchronized with Postgres:
 * - Debounces saves (~600ms after typing pauses)
 * - Serializes and coalesces PUT requests so only one save is in flight at a
 *   time and an older slow request can never overwrite a newer edit
 * - Flushes immediately on `Cmd+S`, document switch, assistant calls, or tab hide
 * - Warns on tab close (`beforeunload`) when edits are unsaved or failed to save
 * - Polls for external writes (e.g. sidebar assistant edits) only when no
 *   local debounce or save request is in flight.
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
  const activeSavePromiseRef = useRef<Promise<void> | null>(null);
  const pendingKeepaliveRef = useRef(false);
  const epochRef = useRef(0);
  const onExternalSyncRef = useRef(onExternalSync);
  onExternalSyncRef.current = onExternalSync;
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const saveStatusRef = useRef<SaveStatus>("saved");
  saveStatusRef.current = saveStatus;

  const clearPendingTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const save = useCallback(
    async ({ keepalive = false }: { keepalive?: boolean } = {}) => {
      clearPendingTimer();
      if (keepalive) {
        pendingKeepaliveRef.current = true;
      }

      // If a PUT is already in flight, let its loop pick up the latest editor
      // state as soon as it completes instead of sending overlapping PUTs.
      if (activeSavePromiseRef.current) {
        return activeSavePromiseRef.current;
      }

      if (canonicalJsonString(editor.children) === lastSavedRef.current) {
        setSaveStatus("saved");
        pendingKeepaliveRef.current = false;
        return;
      }

      let settled = false;
      const run = (async () => {
        try {
          while (true) {
            clearPendingTimer();
            const content = editor.children;
            const canonical = canonicalJsonString(content);
            if (canonical === lastSavedRef.current) {
              setSaveStatus("saved");
              break;
            }

            const useKeepalive = pendingKeepaliveRef.current;
            pendingKeepaliveRef.current = false;

            epochRef.current += 1;
            setSaveStatus("saving");

            await saveDocumentToApi(docId, useTempStorage, content, {
              keepalive: useKeepalive,
            });
            lastSavedRef.current = canonical;

            if (canonicalJsonString(editor.children) === canonical) {
              setSaveStatus("saved");
              break;
            }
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
          settled = true;
          activeSavePromiseRef.current = null;
          pendingKeepaliveRef.current = false;
        }
      })();

      if (!settled) {
        activeSavePromiseRef.current = run;
      }
      return run;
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

  /** Applies an authoritative server document (e.g. after restoring a revision). */
  const applyServerDoc = useCallback(
    (doc: Value) => {
      clearPendingTimer();
      epochRef.current += 1;
      lastSavedRef.current = canonicalJsonString(doc);
      editor.tf.setValue(doc);
      setSaveStatus("saved");
      onExternalSyncRef.current?.(doc);
    },
    [clearPendingTimer, editor],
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

  // Flush any pending edits when hiding/leaving the tab, and warn if unsaved
  useEffect(() => {
    const hasUnsavedChanges = () =>
      canonicalJsonString(editor.children) !== lastSavedRef.current ||
      activeSavePromiseRef.current !== null ||
      saveStatusRef.current === "error" ||
      saveStatusRef.current === "expired";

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

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) {
        flushOnLeave();
        e.preventDefault();
        e.returnValue = "";
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flushOnLeave);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      clearPendingTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flushOnLeave);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [clearPendingTimer, editor, save]);

  const syncFromServer = useCallback(async () => {
    // Never pull while the user has unsaved local edits or an active PUT
    if (
      debounceTimerRef.current !== null ||
      activeSavePromiseRef.current !== null ||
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
        activeSavePromiseRef.current !== null ||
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
    applyServerDoc,
  };
}
