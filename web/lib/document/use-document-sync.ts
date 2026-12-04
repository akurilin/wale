"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Value } from "platejs";
import type { PlateEditor } from "platejs/react";
import {
  DocumentConflictError,
  fetchDocumentFromApi,
  saveDocumentToApi,
  SessionExpiredError,
} from "./api";
import { canonicalJsonString } from "./canonical-json";

const AUTOSAVE_DEBOUNCE_MS = 600;
const POLL_INTERVAL_MS = 1000;

export type SaveStatus = "saved" | "saving" | "error" | "expired" | "conflict";

export type DocumentConflict = {
  serverDoc: Value;
  serverRevision: string;
};

type SyncBroadcastMessage = {
  type: "saved";
  revision: string;
};

type CapturedPoint = {
  blockId: string;
  offset: number;
};

function getTextLength(node: unknown): number {
  if (!node || typeof node !== "object") return 0;
  if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
    return (node as { text: string }).text.length;
  }
  if ("children" in node && Array.isArray((node as { children?: unknown[] }).children)) {
    let total = 0;
    for (const child of (node as { children: unknown[] }).children) {
      total += getTextLength(child);
    }
    return total;
  }
  return 0;
}

/** Computes a linear character offset within a top-level block for a Slate point. */
function captureBlockPoint(
  children: Value,
  point: { path: number[]; offset: number },
): CapturedPoint | null {
  const blockIndex = point.path[0];
  const block = children[blockIndex] as
    | { id?: unknown; children?: unknown[] }
    | undefined;
  if (!block || typeof block.id !== "string") return null;

  let offset = 0;
  let current: unknown = block;
  for (let depth = 1; depth < point.path.length; depth++) {
    const idx = point.path[depth];
    if (
      !current ||
      typeof current !== "object" ||
      !("children" in current) ||
      !Array.isArray((current as { children?: unknown[] }).children)
    ) {
      return null;
    }
    const siblings = (current as { children: unknown[] }).children;
    for (let i = 0; i < idx && i < siblings.length; i++) {
      offset += getTextLength(siblings[i]);
    }
    current = siblings[idx];
  }

  return { blockId: block.id, offset: offset + point.offset };
}

/** Resolves a `{ blockId, offset }` back to a valid Slate point in `children`. */
function resolveBlockPoint(
  children: Value,
  captured: CapturedPoint,
): { path: number[]; offset: number } | null {
  const blockIndex = children.findIndex(
    (node) =>
      typeof node === "object" &&
      node !== null &&
      "id" in node &&
      (node as { id?: unknown }).id === captured.blockId,
  );
  if (blockIndex === -1) return null;

  let remaining = Math.max(0, captured.offset);
  let lastTextPoint: { path: number[]; offset: number } | null = null;

  const walk = (
    node: unknown,
    path: number[],
  ): { path: number[]; offset: number } | null => {
    if (!node || typeof node !== "object") return null;
    if ("text" in node && typeof (node as { text?: unknown }).text === "string") {
      const len = (node as { text: string }).text.length;
      lastTextPoint = { path, offset: len };
      if (remaining <= len) {
        return { path, offset: remaining };
      }
      remaining -= len;
      return null;
    }
    if ("children" in node && Array.isArray((node as { children?: unknown[] }).children)) {
      const list = (node as { children: unknown[] }).children;
      for (let i = 0; i < list.length; i++) {
        const hit = walk(list[i], [...path, i]);
        if (hit) return hit;
      }
    }
    return null;
  };

  return walk(children[blockIndex], [blockIndex]) ?? lastTextPoint;
}

/**
 * Replaces the Plate document from an external source (another tab, assistant,
 * or revision restore) without polluting local undo history, clearing stale
 * undo/redo entries and restoring the user's selection when their block still
 * exists.
 */
function replaceEditorDocument(editor: PlateEditor, nextDoc: Value): void {
  const prevSelection = editor.selection;
  const capturedAnchor = prevSelection
    ? captureBlockPoint(editor.children, prevSelection.anchor)
    : null;
  const capturedFocus = prevSelection
    ? captureBlockPoint(editor.children, prevSelection.focus)
    : null;

  editor.tf.withoutSaving(() => {
    editor.tf.setValue(nextDoc);
  });

  if (editor.history) {
    editor.history.undos = [];
    editor.history.redos = [];
  }

  if (capturedAnchor && capturedFocus) {
    const nextAnchor = resolveBlockPoint(editor.children, capturedAnchor);
    const nextFocus = resolveBlockPoint(editor.children, capturedFocus);
    if (nextAnchor && nextFocus) {
      try {
        editor.tf.withoutSaving(() => {
          editor.tf.select({ anchor: nextAnchor, focus: nextFocus });
        });
      } catch {
        // Ignore if selection cannot be restored cleanly
      }
    }
  }
}

function createSyncChannel(
  docId: string,
  useTempStorage: boolean,
): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(
      `wale:doc-sync:${useTempStorage ? "tmp" : "prod"}:${docId}`,
    );
  } catch {
    return null;
  }
}

/**
 * Keeps the Plate editor automatically synchronized with Postgres:
 * - Debounces saves (~600ms after typing pauses)
 * - Serializes and coalesces PUT requests with `If-Match` optimistic concurrency
 *   control so a stale tab or device can never silently clobber newer edits
 * - On conflict (409), keeps the user's live draft on screen (and snapshotted in
 *   Version History on the server), pauses autosave, and exposes Load latest /
 *   Keep mine resolution actions
 * - Flushes immediately on `Cmd+S`, document switch, assistant calls, or tab hide
 * - Warns on tab close (`beforeunload`) when edits are unsaved, conflicted, or failed
 * - Stays fresh across tabs via BroadcastChannel, focus/visibility/pageshow, and
 *   single-flight 1s polling (for other devices and server-side assistant writes).
 */
export function useDocumentSync({
  editor,
  initialValue,
  initialRevision,
  docId,
  useTempStorage,
  onExternalSync,
}: {
  editor: PlateEditor;
  initialValue: Value;
  initialRevision: string;
  docId: string;
  useTempStorage: boolean;
  onExternalSync?: (doc: Value) => void;
}) {
  const lastSavedRef = useRef<string>(canonicalJsonString(initialValue));
  const baseRevisionRef = useRef<string>(initialRevision);
  const lastConflictSnapshotRef = useRef<string | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSavePromiseRef = useRef<Promise<void> | null>(null);
  const pendingKeepaliveRef = useRef(false);
  const epochRef = useRef(0);
  const syncInFlightRef = useRef<Promise<void> | null>(null);
  const syncQueuedRef = useRef(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const onExternalSyncRef = useRef(onExternalSync);
  onExternalSyncRef.current = onExternalSync;

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const saveStatusRef = useRef<SaveStatus>("saved");
  saveStatusRef.current = saveStatus;

  const [conflict, setConflict] = useState<DocumentConflict | null>(null);
  const conflictRef = useRef<DocumentConflict | null>(null);
  conflictRef.current = conflict;
  const resolvingConflictRef = useRef(false);

  const clearPendingTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const broadcastSaved = useCallback((revision: string | null) => {
    if (!revision || !channelRef.current) return;
    try {
      const msg: SyncBroadcastMessage = { type: "saved", revision };
      channelRef.current.postMessage(msg);
    } catch {
      // Ignore BroadcastChannel postMessage failures
    }
  }, []);

  const applyServerDoc = useCallback(
    (
      doc: Value,
      revision?: string | null,
      { broadcast = false }: { broadcast?: boolean } = {},
    ) => {
      clearPendingTimer();
      epochRef.current += 1;
      conflictRef.current = null;
      setConflict(null);
      lastConflictSnapshotRef.current = null;
      if (revision) {
        baseRevisionRef.current = revision;
      }
      lastSavedRef.current = canonicalJsonString(doc);
      replaceEditorDocument(editor, doc);
      lastSavedRef.current = canonicalJsonString(editor.children);
      setSaveStatus("saved");
      onExternalSyncRef.current?.(doc);
      if (broadcast && revision) {
        broadcastSaved(revision);
      }
    },
    [broadcastSaved, clearPendingTimer, editor],
  );

  const save = useCallback(
    async ({ keepalive = false }: { keepalive?: boolean } = {}) => {
      clearPendingTimer();

      if (conflictRef.current) {
        throw new DocumentConflictError(
          conflictRef.current.serverDoc,
          conflictRef.current.serverRevision,
        );
      }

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
            if (conflictRef.current) {
              throw new DocumentConflictError(
                conflictRef.current.serverDoc,
                conflictRef.current.serverRevision,
              );
            }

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

            try {
              const result = await saveDocumentToApi(
                docId,
                useTempStorage,
                content,
                {
                  baseRevision: baseRevisionRef.current,
                  keepalive: useKeepalive,
                },
              );
              if (result.revision) {
                baseRevisionRef.current = result.revision;
              }
              lastSavedRef.current = canonical;
              lastConflictSnapshotRef.current = null;
              broadcastSaved(result.revision);
            } catch (err) {
              if (err instanceof DocumentConflictError) {
                clearPendingTimer();
                lastConflictSnapshotRef.current = canonical;
                const nextConflict: DocumentConflict = {
                  serverDoc: err.serverDoc,
                  serverRevision: err.serverRevision,
                };
                conflictRef.current = nextConflict;
                setConflict(nextConflict);
                setSaveStatus("conflict");
                throw err;
              }
              throw err;
            }

            if (canonicalJsonString(editor.children) === canonical) {
              setSaveStatus("saved");
              break;
            }
          }
        } catch (err) {
          if (err instanceof DocumentConflictError) {
            // Conflict state was already set above; keep live draft intact.
          } else if (err instanceof SessionExpiredError) {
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
    [broadcastSaved, clearPendingTimer, docId, editor, useTempStorage],
  );

  const handleChange = useCallback(
    (value: Value) => {
      epochRef.current += 1;

      // While conflicted, keep the user's edits safely in the editor and pause
      // automatic PUTs until they choose "Load latest" or "Keep mine".
      if (conflictRef.current) {
        clearPendingTimer();
        setSaveStatus("conflict");
        return;
      }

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

  const syncFromServer = useCallback(async () => {
    // Coalesce concurrent poll/focus/visibility/BroadcastChannel syncs into a
    // single in-flight GET so an older slow response can never overwrite a newer one.
    if (syncInFlightRef.current) {
      syncQueuedRef.current = true;
      return syncInFlightRef.current;
    }

    let settled = false;
    const run = (async () => {
      try {
        do {
          syncQueuedRef.current = false;

          // Never pull while conflicted, debouncing, saving, or locally dirty.
          if (
            conflictRef.current !== null ||
            debounceTimerRef.current !== null ||
            activeSavePromiseRef.current !== null ||
            canonicalJsonString(editor.children) !== lastSavedRef.current
          ) {
            return;
          }

          const pollEpoch = epochRef.current;
          let fetched: { doc: Value; revision: string | null } | null = null;
          try {
            fetched = await fetchDocumentFromApi(docId, useTempStorage);
          } catch (err) {
            if (err instanceof SessionExpiredError) {
              setSaveStatus("expired");
              return;
            }
            // Silently skip transient network failures
            return;
          }
          if (!fetched) return;

          if (
            epochRef.current !== pollEpoch ||
            conflictRef.current !== null ||
            debounceTimerRef.current !== null ||
            activeSavePromiseRef.current !== null ||
            canonicalJsonString(editor.children) !== lastSavedRef.current
          ) {
            return;
          }

          const canonical = canonicalJsonString(fetched.doc);
          if (canonical === lastSavedRef.current) {
            if (fetched.revision) {
              baseRevisionRef.current = fetched.revision;
            }
          } else {
            epochRef.current += 1;
            if (fetched.revision) {
              baseRevisionRef.current = fetched.revision;
            }
            lastSavedRef.current = canonical;
            replaceEditorDocument(editor, fetched.doc);
            lastSavedRef.current = canonicalJsonString(editor.children);
            setSaveStatus("saved");
            onExternalSyncRef.current?.(fetched.doc);
          }
        } while (syncQueuedRef.current);
      } finally {
        settled = true;
        syncInFlightRef.current = null;
      }
    })();

    if (!settled) {
      syncInFlightRef.current = run;
    }
    return run;
  }, [editor, docId, useTempStorage]);

  /**
   * Resolves a conflict by loading the latest server version. If the user typed
   * additional text after the initial 409, snapshots that draft on the server
   * first (via a guaranteed-stale PUT) so nothing is ever lost in History.
   */
  const loadLatestFromConflict = useCallback(async () => {
    const activeConflict = conflictRef.current;
    if (!activeConflict || resolvingConflictRef.current) return;
    resolvingConflictRef.current = true;

    let latestDoc = activeConflict.serverDoc;
    let latestRevision: string | null = activeConflict.serverRevision;

    try {
      const fetched = await fetchDocumentFromApi(docId, useTempStorage);
      if (fetched) {
        latestDoc = fetched.doc;
        latestRevision = fetched.revision ?? latestRevision;
      }

      const currentCanonical = canonicalJsonString(editor.children);
      if (
        currentCanonical !== lastConflictSnapshotRef.current &&
        latestRevision &&
        latestRevision !== baseRevisionRef.current
      ) {
        // Trigger a server-side conflict snapshot of any edits typed after 409.
        try {
          await saveDocumentToApi(docId, useTempStorage, editor.children, {
            baseRevision: baseRevisionRef.current,
          });
        } catch (err) {
          if (err instanceof DocumentConflictError) {
            latestDoc = err.serverDoc;
            latestRevision = err.serverRevision;
          }
        }
      }

      applyServerDoc(latestDoc, latestRevision);
    } catch (err) {
      if (err instanceof SessionExpiredError) {
        setSaveStatus("expired");
        return;
      }
      // Fall back to the serverDoc already captured in the 409 response.
      applyServerDoc(latestDoc, latestRevision);
    } finally {
      resolvingConflictRef.current = false;
    }
  }, [applyServerDoc, docId, editor, useTempStorage]);

  /**
   * Resolves a conflict by keeping the local editor draft. Sends the reviewed
   * server revision with `conflictOverride: true` so the server snapshots the
   * displaced version in Version History before saving. If another edit landed
   * meanwhile, refreshes the conflict state instead of blindly overwriting.
   */
  const keepLocalDraft = useCallback(async () => {
    const activeConflict = conflictRef.current;
    if (!activeConflict || resolvingConflictRef.current) return;
    resolvingConflictRef.current = true;

    clearPendingTimer();
    const content = editor.children;
    const canonical = canonicalJsonString(content);
    epochRef.current += 1;
    setSaveStatus("saving");

    try {
      const result = await saveDocumentToApi(docId, useTempStorage, content, {
        baseRevision: activeConflict.serverRevision,
        conflictOverride: true,
      });

      conflictRef.current = null;
      setConflict(null);
      lastConflictSnapshotRef.current = null;
      if (result.revision) {
        baseRevisionRef.current = result.revision;
      }
      lastSavedRef.current = canonical;
      broadcastSaved(result.revision);

      if (canonicalJsonString(editor.children) !== canonical) {
        save().catch(() => {});
      } else {
        setSaveStatus("saved");
      }
    } catch (err) {
      if (err instanceof DocumentConflictError) {
        lastConflictSnapshotRef.current = canonical;
        const nextConflict: DocumentConflict = {
          serverDoc: err.serverDoc,
          serverRevision: err.serverRevision,
        };
        conflictRef.current = nextConflict;
        setConflict(nextConflict);
        setSaveStatus("conflict");
      } else if (err instanceof SessionExpiredError) {
        setSaveStatus("expired");
      } else {
        console.error("Failed to overwrite with local draft:", err);
        setSaveStatus("conflict");
      }
    } finally {
      resolvingConflictRef.current = false;
    }
  }, [broadcastSaved, clearPendingTimer, docId, editor, save, useTempStorage]);

  // Same-browser cross-tab notification channel
  useEffect(() => {
    const channel = createSyncChannel(docId, useTempStorage);
    channelRef.current = channel;
    if (!channel) return;

    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data as Partial<SyncBroadcastMessage> | null;
      if (
        data?.type === "saved" &&
        typeof data.revision === "string" &&
        data.revision !== baseRevisionRef.current
      ) {
        void syncFromServer();
      }
    };

    channel.addEventListener("message", onMessage);
    return () => {
      channel.removeEventListener("message", onMessage);
      channel.close();
      channelRef.current = null;
    };
  }, [docId, syncFromServer, useTempStorage]);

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

  // Sync immediately on mount, tab visibility return, focus, and bfcache pageshow;
  // flush pending edits on hide/unload and warn on close if unsaved/conflicted.
  useEffect(() => {
    void syncFromServer();

    const hasUnsavedChanges = () =>
      canonicalJsonString(editor.children) !== lastSavedRef.current ||
      activeSavePromiseRef.current !== null ||
      conflictRef.current !== null ||
      saveStatusRef.current === "error" ||
      saveStatusRef.current === "expired" ||
      saveStatusRef.current === "conflict";

    const flushOnLeave = () => {
      const currentCanonical = canonicalJsonString(editor.children);
      if (conflictRef.current) {
        // Snapshot any extra edits typed after a conflict using the stale base
        // revision so the server records them in History without overwriting.
        if (currentCanonical !== lastConflictSnapshotRef.current) {
          lastConflictSnapshotRef.current = currentCanonical;
          saveDocumentToApi(docId, useTempStorage, editor.children, {
            baseRevision: baseRevisionRef.current,
            keepalive: true,
          }).catch(() => {});
        }
        return;
      }

      if (currentCanonical !== lastSavedRef.current) {
        save({ keepalive: true }).catch(() => {});
      }
    };

    const syncOnReturn = () => {
      if (saveStatusRef.current === "expired") {
        if (
          !conflictRef.current &&
          canonicalJsonString(editor.children) !== lastSavedRef.current
        ) {
          save().catch(() => {});
        } else {
          void syncFromServer();
        }
        return;
      }
      void syncFromServer();
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushOnLeave();
      } else if (document.visibilityState === "visible") {
        syncOnReturn();
      }
    };

    const onFocus = () => {
      syncOnReturn();
    };

    const onPageShow = () => {
      syncOnReturn();
    };

    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasUnsavedChanges()) {
        flushOnLeave();
        e.preventDefault();
        e.returnValue = "";
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("pagehide", flushOnLeave);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      clearPendingTimer();
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("pagehide", flushOnLeave);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [clearPendingTimer, docId, editor, save, syncFromServer, useTempStorage]);

  // Poll for external writes (other devices, sidebar assistant tool edits)
  useEffect(() => {
    const interval = setInterval(() => {
      void syncFromServer();
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [syncFromServer]);

  return {
    saveStatus,
    conflict,
    handleChange,
    save,
    syncFromServer,
    applyServerDoc,
    loadLatestFromConflict,
    keepLocalDraft,
  };
}
