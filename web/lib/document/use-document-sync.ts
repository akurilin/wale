"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Value } from "platejs";
import type { PlateEditor } from "platejs/react";
import {
  archiveConflictDraft,
  DocumentConflictError,
  DocumentDeletedError,
  fetchDocumentFromApi,
  saveDocumentToApi,
  SessionExpiredError,
} from "./api";
import type { CommentAction, DocumentComment } from "./comments";
import { replaceEditorDocument } from "./replace-editor-document";
import { canonicalJsonString } from "./canonical-json";

const AUTOSAVE_DEBOUNCE_MS = 600;
const POLL_INTERVAL_MS = 3_000;

export type SaveStatus = "saved" | "saving" | "error" | "expired" | "conflict";

export type ExternalSyncSource = "sync" | "agent" | "restore" | "conflict";

export type DocumentConflict = {
  archived: Promise<string | null>;
  serverDoc: Value;
  serverRevision: string;
};

type SyncBroadcastMessage = {
  type: "saved";
  revision: string;
};

function createSyncChannel(docId: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  try {
    return new BroadcastChannel(
      `wale:doc-sync:prod:${docId}`,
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
 *   visible-tab polling (for other devices and server-side assistant writes).
 */
export function useDocumentSync({
  editor,
  initialCanonical,
  onCommentsSaved,
  initialRevision,
  docId,
  pauseExternalSync = false,
  isExternalSyncDeferred,
  onBeforeExternalSync,
  onExternalSync,
}: {
  editor: PlateEditor;
  initialCanonical: string;
  onCommentsSaved: (actions: CommentAction[], created: DocumentComment[]) => void;
  initialRevision: string;
  docId: string;
  pauseExternalSync?: boolean;
  // Read at pull time (unlike the render-time `pauseExternalSync`), so callers
  // can hold server changes back based on refs. Bypassed by
  // `syncFromServer({ ignoreDeferral: true })`.
  isExternalSyncDeferred?: () => boolean;
  onBeforeExternalSync?: (
    prevDoc: Value,
    nextDoc: Value,
    meta: { source: ExternalSyncSource },
  ) => void;
  onExternalSync?: (doc: Value, meta: { source: ExternalSyncSource }) => void;
}) {
  const lastSavedRef = useRef(initialCanonical);
  // The next PUT takes the actions corresponding to its snapshot. Retain them
  // until acknowledged so Retry and Keep mine can also commit the threads.
  const pendingComments = useRef<CommentAction[]>([]);
  const baseRevisionRef = useRef<string>(initialRevision);
  const [conflictError, setConflictError] = useState(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSavePromiseRef = useRef<Promise<void> | null>(null);
  const pendingKeepaliveRef = useRef(false);
  const epochRef = useRef(0);
  const syncInFlightRef = useRef<Promise<void> | null>(null);
  const syncQueuedRef = useRef(false);
  const pendingAgentSyncRef = useRef(false);
  const pendingIgnoreDeferralRef = useRef(false);
  const channelRef = useRef<BroadcastChannel | null>(null);
  const pauseExternalSyncRef = useRef(pauseExternalSync);
  pauseExternalSyncRef.current = pauseExternalSync;
  const isExternalSyncDeferredRef = useRef(isExternalSyncDeferred);
  isExternalSyncDeferredRef.current = isExternalSyncDeferred;
  const onBeforeExternalSyncRef = useRef(onBeforeExternalSync);
  onBeforeExternalSyncRef.current = onBeforeExternalSync;
  const onExternalSyncRef = useRef(onExternalSync);
  onExternalSyncRef.current = onExternalSync;

  const [saveStatus, setSaveStatus] = useState<SaveStatus>("saved");
  const saveStatusRef = useRef<SaveStatus>("saved");
  saveStatusRef.current = saveStatus;

  const [conflict, setConflict] = useState<DocumentConflict | null>(null);
  const conflictRef = useRef<DocumentConflict | null>(null);
  conflictRef.current = conflict;
  const [deleted, setDeleted] = useState(false);
  const deletedRef = useRef(false);
  deletedRef.current = deleted;
  const resolvingConflictRef = useRef(false);

  const clearPendingTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const markDeleted = useCallback(() => {
    clearPendingTimer();
    deletedRef.current = true;
    setDeleted(true);
    setConflict(null);
    conflictRef.current = null;
  }, [clearPendingTimer]);

  const broadcastSaved = useCallback((revision: string) => {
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
      revision: string,
      {
        broadcast = false,
        source = "sync",
      }: { broadcast?: boolean; source?: ExternalSyncSource } = {},
    ) => {
      clearPendingTimer();
      epochRef.current += 1;
      conflictRef.current = null;
      setConflict(null);
      setConflictError(false);
      pendingComments.current = [];
      baseRevisionRef.current = revision;
      lastSavedRef.current = canonicalJsonString(doc);
      const prevDoc = editor.children;
      onBeforeExternalSyncRef.current?.(prevDoc, doc, { source });
      replaceEditorDocument(editor, doc);
      lastSavedRef.current = canonicalJsonString(editor.children);
      setSaveStatus("saved");
      onExternalSyncRef.current?.(doc, { source });
      if (broadcast) {
        broadcastSaved(revision);
      }
    },
    [broadcastSaved, clearPendingTimer, editor],
  );

  // The rejected PUT already archived its payload. Back up any typing that
  // happened during that request as soon as the editor becomes read-only.
  const enterConflict = useCallback(
    (err: DocumentConflictError, sent: string) => {
      clearPendingTimer();
      const draft = editor.children;
      const current = canonicalJsonString(draft);
      const archived = current === sent
        ? Promise.resolve(sent)
        : archiveConflictDraft(docId, draft).then(
            () => current,
            () => null,
          );
      const next = {
        serverDoc: err.serverDoc,
        serverRevision: err.serverRevision,
        archived,
      };
      conflictRef.current = next;
      setConflict(next);
      setConflictError(false);
      setSaveStatus("conflict");
    },
    [clearPendingTimer, docId, editor],
  );

  const save = useCallback(
    async ({ keepalive = false, comment }: {
      keepalive?: boolean;
      comment?: CommentAction;
    } = {}) => {
      if (comment) pendingComments.current.push(comment);
      clearPendingTimer();

      if (deletedRef.current) {
        return;
      }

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
            const actions = pendingComments.current.slice();
            if (!actions.length && canonical === lastSavedRef.current) {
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
                content,
                {
                  baseRevision: baseRevisionRef.current,
                  keepalive: useKeepalive,
                  commentActions: actions.length ? actions : undefined,
                },
              );
              baseRevisionRef.current = result.revision;
              lastSavedRef.current = canonical;
              if (actions.length) {
                pendingComments.current.splice(0, actions.length);
                onCommentsSaved(actions, result.created);
              }
              broadcastSaved(result.revision);
            } catch (err) {
              if (err instanceof DocumentConflictError) {
                enterConflict(err, canonical);
              } else if (err instanceof DocumentDeletedError) {
                markDeleted();
              }
              throw err;
            }

            if (!pendingComments.current.length && editor.children === content) {
              setSaveStatus("saved");
              break;
            }
          }
        } catch (err) {
          if (err instanceof DocumentConflictError) {
            // Conflict state was already set above; keep live draft intact.
          } else if (err instanceof DocumentDeletedError) {
            // Deleted state was already set above; keep live draft readable/copyable.
            return;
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
    [broadcastSaved, clearPendingTimer, docId, editor, enterConflict, onCommentsSaved],
  );

  const handleChange = useCallback(
    (canonical: string) => {
      epochRef.current += 1;

      // While deleted or conflicted, keep the user's edits safely in the editor
      // and pause automatic PUTs.
      if (deletedRef.current) {
        clearPendingTimer();
        return;
      }
      if (conflictRef.current) {
        clearPendingTimer();
        setSaveStatus("conflict");
        return;
      }

      if (!pendingComments.current.length && canonical === lastSavedRef.current) {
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

  const syncFromServer = useCallback(
    async ({
      source = "sync",
      ignoreDeferral = false,
    }: { source?: ExternalSyncSource; ignoreDeferral?: boolean } = {}) => {
      if (source === "agent") {
        pendingAgentSyncRef.current = true;
      }
      // Like the source, remember the bypass so a call coalesced into an
      // in-flight poll still gets it on the queued re-run.
      if (ignoreDeferral) {
        pendingIgnoreDeferralRef.current = true;
      }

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
            const effectiveSource: ExternalSyncSource =
              pendingAgentSyncRef.current ? "agent" : source;
            pendingAgentSyncRef.current = false;
            const ignoreDeferral = pendingIgnoreDeferralRef.current;
            pendingIgnoreDeferralRef.current = false;
            const isDeferred = () =>
              !ignoreDeferral && (isExternalSyncDeferredRef.current?.() ?? false);

            // A deferred pass skips (rather than stops) so a queued
            // `ignoreDeferral` call behind it still runs.
            if (isDeferred()) continue;

            // Never pull while deleted, review mode is active, conflicted,
            // debouncing, saving, or locally dirty.
            if (
              deletedRef.current ||
              pauseExternalSyncRef.current ||
              pendingComments.current.length > 0 ||
              conflictRef.current !== null ||
              debounceTimerRef.current !== null ||
              activeSavePromiseRef.current !== null ||
              canonicalJsonString(editor.children) !== lastSavedRef.current
            ) {
              return;
            }

            const pollEpoch = epochRef.current;
            let fetched: { doc: Value; revision: string } | null = null;
            try {
              fetched = await fetchDocumentFromApi(docId, baseRevisionRef.current);
            } catch (err) {
              if (err instanceof SessionExpiredError) {
                setSaveStatus("expired");
                return;
              }
              if (err instanceof DocumentDeletedError) {
                markDeleted();
                return;
              }
              // Silently skip transient network failures
              return;
            }
            // An unchanged poll may have an assistant or tab refresh queued behind it.
            if (!fetched) continue;
            if (isDeferred()) continue;

            if (
              pauseExternalSyncRef.current ||
              epochRef.current !== pollEpoch ||
              pendingComments.current.length > 0 ||
              conflictRef.current !== null ||
              debounceTimerRef.current !== null ||
              activeSavePromiseRef.current !== null ||
              canonicalJsonString(editor.children) !== lastSavedRef.current
            ) {
              return;
            }

            // Plate may normalize the document locally. An unchanged ETag
            // means we can leave selection and undo history alone.
            if (fetched.revision !== baseRevisionRef.current) {
              applyServerDoc(fetched.doc, fetched.revision, {
                source: effectiveSource,
              });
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
    },
    [applyServerDoc, editor, docId],
  );

  // Both Restore and Load latest replace the editor. Retry a failed backup
  // or archive any changes made by editor commands while typing was locked.
  const preserveDraft = useCallback(async () => {
    const active = conflictRef.current;
    if (!active) return save();
    const archived = await active.archived;
    if (archived !== canonicalJsonString(editor.children)) {
      await archiveConflictDraft(docId, editor.children);
    }
  }, [docId, editor, save]);

  const loadLatestFromConflict = useCallback(async () => {
    if (!conflictRef.current || resolvingConflictRef.current) return;
    resolvingConflictRef.current = true;
    setConflictError(false);
    try {
      const latest = await fetchDocumentFromApi(docId);
      if (!latest) throw new Error("Could not load latest article.");
      await preserveDraft();
      applyServerDoc(latest.doc, latest.revision, { source: "conflict" });
    } catch (err) {
      if (err instanceof SessionExpiredError) setSaveStatus("expired");
      else setConflictError(true);
    } finally {
      resolvingConflictRef.current = false;
    }
  }, [applyServerDoc, preserveDraft, docId]);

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
    const actions = pendingComments.current.slice();
    const canonical = canonicalJsonString(content);
    epochRef.current += 1;
    setSaveStatus("saving");

    try {
      const result = await saveDocumentToApi(docId, content, {
        baseRevision: activeConflict.serverRevision,
        conflictOverride: true,
        commentActions: actions.length ? actions : undefined,
      });

      if (actions.length) {
        pendingComments.current.splice(0, actions.length);
        onCommentsSaved(actions, result.created);
      }
      conflictRef.current = null;
      setConflict(null);
      setConflictError(false);
      baseRevisionRef.current = result.revision;
      lastSavedRef.current = canonical;
      broadcastSaved(result.revision);

      if (pendingComments.current.length || editor.children !== content) {
        save().catch(() => {});
      } else {
        setSaveStatus("saved");
      }
    } catch (err) {
      if (err instanceof DocumentConflictError) {
        enterConflict(err, canonical);
      } else if (err instanceof SessionExpiredError) {
        setSaveStatus("expired");
      } else {
        console.error("Failed to overwrite with local draft:", err);
        setSaveStatus("conflict");
      }
    } finally {
      resolvingConflictRef.current = false;
    }
  }, [broadcastSaved, clearPendingTimer, docId, editor, enterConflict, onCommentsSaved, save]);

  // Same-browser cross-tab notification channel
  useEffect(() => {
    const channel = createSyncChannel(docId);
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
  }, [docId, syncFromServer]);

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
      !deletedRef.current &&
      (pendingComments.current.length > 0 ||
        canonicalJsonString(editor.children) !== lastSavedRef.current ||
        activeSavePromiseRef.current !== null ||
        conflictRef.current !== null ||
        saveStatusRef.current === "error" ||
        saveStatusRef.current === "expired" ||
        saveStatusRef.current === "conflict");

    const flushOnLeave = () => {
      if (conflictRef.current) {
        // Retry an interrupted backup without touching the live document.
        void preserveDraft().catch(() => {});
      } else if (pendingComments.current.length || canonicalJsonString(editor.children) !== lastSavedRef.current) {
        save({ keepalive: true }).catch(() => {});
      }
    };

    const syncOnReturn = () => {
      if (saveStatusRef.current === "expired") {
        if (conflictRef.current) {
          setSaveStatus("conflict");
          return;
        }
        if (pendingComments.current.length || canonicalJsonString(editor.children) !== lastSavedRef.current) {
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
  }, [preserveDraft, clearPendingTimer, editor, save, syncFromServer]);

  // Poll for external writes (other devices, sidebar assistant tool edits)
  useEffect(() => {
    const interval = setInterval(() => {
      if (
        document.visibilityState === "visible" &&
        !deletedRef.current &&
        saveStatusRef.current !== "expired"
      ) {
        void syncFromServer();
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [syncFromServer]);

  const hasLocalEdits = useCallback(
    () =>
      conflictRef.current !== null ||
      debounceTimerRef.current !== null ||
      activeSavePromiseRef.current !== null ||
      canonicalJsonString(editor.children) !== lastSavedRef.current,
    [editor],
  );

  const getRevision = useCallback(() => baseRevisionRef.current, []);

  return {
    saveStatus,
    conflict,
    conflictError,
    deleted,
    handleChange,
    save,
    getRevision,
    syncFromServer,
    applyServerDoc,
    preserveDraft,
    loadLatestFromConflict,
    keepLocalDraft,
    hasLocalEdits,
  };
}
