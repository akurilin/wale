"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { TRange, Value } from "platejs";
import { type PlateEditor, usePlateEditor } from "platejs/react";
import { AppTopBar } from "@/components/app-top-bar";
import { CommentInteractionProvider } from "@/components/editor/comment-context";
import { CommentRail } from "@/components/editor/comment-rail";
import { waleEditorPlugins } from "@/components/editor/plate-plugins";
import { WaleEditor } from "@/components/editor/wale-editor";
import { FileExplorer } from "@/components/file-explorer";
import { TokenUsage } from "@/components/token-usage";
import { UnsavedChangesDialog } from "@/components/unsaved-changes-dialog";
import {
  applyDraftCommentMark,
  clearDraftCommentMark,
  commitCommentMark,
  getActiveCommentIds,
  getCommentText,
  removeCommentMark,
  replaceCommentedRange,
} from "@/lib/document/comment-editor-ops";
import type { DocumentComment } from "@/lib/document/comments";
import { useDocumentSync } from "@/lib/document/use-document-sync";
import { Assistant } from "./assistant";

const LAST_DOC_KEY = "wale:lastOpenedDocId";
const LAYOUT_STORAGE_KEY = "wale:layout";

declare global {
  interface Window {
    waleEditor?: PlateEditor;
  }
}

type DraftCommentState = {
  range: TRange;
  quotedText: string;
};

/**
 * Client-side shell for Wale's essay writing experience:
 * Top layout bar | Documents sidebar | Essay paper + Margin comments | Assistant chat.
 */
export function EditorPageClient({
  docId,
  initialTitle,
  initialValue,
  initialComments,
  useTempStorage,
}: {
  docId: string;
  initialTitle: string;
  initialValue: Value;
  initialComments: DocumentComment[];
  useTempStorage: boolean;
}) {
  const router = useRouter();
  const paperRef = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState(initialTitle);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(
    null,
  );
  const [selectionText, setSelectionText] = useState<string | undefined>();
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const didPersist = useRef(false);

  // Restore saved panel layout after mount (avoids SSR hydration mismatch)
  useEffect(() => {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as {
        leftOpen?: boolean;
        rightOpen?: boolean;
      };
      if (typeof parsed.leftOpen === "boolean") setLeftOpen(parsed.leftOpen);
      if (typeof parsed.rightOpen === "boolean") setRightOpen(parsed.rightOpen);
    } catch {
      // Ignore malformed stored layout
    }
  }, []);

  const toggleLeft = useCallback(() => {
    setLeftOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(
          LAYOUT_STORAGE_KEY,
          JSON.stringify({ leftOpen: next, rightOpen }),
        );
      } catch {}
      return next;
    });
  }, [rightOpen]);

  const toggleRight = useCallback(() => {
    setRightOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(
          LAYOUT_STORAGE_KEY,
          JSON.stringify({ leftOpen, rightOpen: next }),
        );
      } catch {}
      return next;
    });
  }, [leftOpen]);

  // Inline comments state
  const [comments, setComments] = useState<DocumentComment[]>(initialComments);
  const [activeAnchorIds, setActiveAnchorIds] = useState<Set<string>>(() =>
    getActiveCommentIds(initialValue),
  );
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null);
  const [draftComment, setDraftComment] = useState<DraftCommentState | null>(
    null,
  );
  const [askingCommentIds, setAskingCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [layoutVersion, setLayoutVersion] = useState(0);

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

  const handleEditorChange = useCallback(
    (value: Value) => {
      handleChange(value);
      setActiveAnchorIds(getActiveCommentIds(value));
      setLayoutVersion((v) => v + 1);
    },
    [handleChange],
  );

  const anchoredComments = useMemo(
    () =>
      comments.filter(
        (c) => c.status === "open" && activeAnchorIds.has(c.id),
      ),
    [comments, activeAnchorIds],
  );

  const tmpSuffix = useTempStorage ? "?tmp=true" : "";

  const startDraftComment = useCallback(() => {
    if (!editor.selection || editor.api.isCollapsed()) return;
    const quotedText = editor.api.string(editor.selection).trim();
    if (!quotedText) return;

    const range: TRange = {
      anchor: { ...editor.selection.anchor },
      focus: { ...editor.selection.focus },
    };

    clearDraftCommentMark(editor);
    applyDraftCommentMark(editor, range);
    setDraftComment({ range, quotedText });
    setActiveCommentId(null);
    setLayoutVersion((v) => v + 1);
  }, [editor]);

  const cancelDraftComment = useCallback(() => {
    clearDraftCommentMark(editor);
    setDraftComment(null);
    setLayoutVersion((v) => v + 1);
  }, [editor]);

  const askWaleInComment = useCallback(
    async (commentId: string, pendingText?: string) => {
      setAskingCommentIds((prev) => new Set(prev).add(commentId));
      try {
        if (pendingText && pendingText.trim()) {
          const replyRes = await fetch(
            `/api/comments/${commentId}${tmpSuffix}`,
            {
              method: "PATCH",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ message: pendingText.trim() }),
            },
          );
          if (replyRes.ok) {
            const { comment } = (await replyRes.json()) as {
              comment: DocumentComment;
            };
            setComments((prev) =>
              prev.map((c) => (c.id === comment.id ? comment : c)),
            );
          }
        }

        await save();
        const highlightedText = getCommentText(editor, commentId);

        const chatRes = await fetch(
          `/api/comments/${commentId}/chat${tmpSuffix}`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ highlightedText }),
          },
        );

        if (chatRes.ok) {
          const { comment, appliedEdit } = (await chatRes.json()) as {
            comment: DocumentComment;
            appliedEdit: {
              previousText: string;
              newText: string;
              summary?: string;
            } | null;
          };

          setComments((prev) =>
            prev.map((c) => (c.id === comment.id ? comment : c)),
          );

          if (appliedEdit && typeof appliedEdit.newText === "string") {
            const replaced = replaceCommentedRange(
              editor,
              commentId,
              appliedEdit.newText,
            );
            if (replaced) {
              setActiveAnchorIds(getActiveCommentIds(editor.children));
              setLayoutVersion((v) => v + 1);
              await save();
            }
          }
        }
      } finally {
        setAskingCommentIds((prev) => {
          const next = new Set(prev);
          next.delete(commentId);
          return next;
        });
      }
    },
    [editor, save, tmpSuffix],
  );

  const submitDraftComment = useCallback(
    async (message: string, askWale: boolean) => {
      if (!draftComment) return;

      const res = await fetch(`/api/comments${tmpSuffix}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          docId,
          quotedText: draftComment.quotedText,
          initialMessage: message,
        }),
      });

      if (!res.ok) return;

      const { comment } = (await res.json()) as { comment: DocumentComment };
      commitCommentMark(editor, draftComment.range, comment.id);

      setDraftComment(null);
      setComments((prev) => [...prev, comment]);
      setActiveAnchorIds(getActiveCommentIds(editor.children));
      setActiveCommentId(comment.id);
      setLayoutVersion((v) => v + 1);

      await save();

      if (askWale) {
        await askWaleInComment(comment.id);
      }
    },
    [draftComment, docId, editor, save, tmpSuffix, askWaleInComment],
  );

  const replyToComment = useCallback(
    async (commentId: string, text: string) => {
      const res = await fetch(`/api/comments/${commentId}${tmpSuffix}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: text }),
      });

      if (res.ok) {
        const { comment } = (await res.json()) as { comment: DocumentComment };
        setComments((prev) =>
          prev.map((c) => (c.id === comment.id ? comment : c)),
        );
        setLayoutVersion((v) => v + 1);
      }
    },
    [tmpSuffix],
  );

  const editCommentMessage = useCallback(
    async (commentId: string, messageId: string, content: string) => {
      // Optimistically update message text immediately
      setComments((prev) =>
        prev.map((c) =>
          c.id === commentId
            ? {
                ...c,
                messages: c.messages.map((m) =>
                  m.id === messageId ? { ...m, content } : m,
                ),
              }
            : c,
        ),
      );
      setLayoutVersion((v) => v + 1);

      const res = await fetch(`/api/comments/${commentId}${tmpSuffix}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ messageId, content }),
      });

      if (res.ok) {
        const { comment } = (await res.json()) as { comment: DocumentComment };
        setComments((prev) =>
          prev.map((c) => (c.id === comment.id ? comment : c)),
        );
      }
    },
    [tmpSuffix],
  );

  const resolveComment = useCallback(
    async (commentId: string) => {
      removeCommentMark(editor, commentId);
      setActiveAnchorIds(getActiveCommentIds(editor.children));
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      if (activeCommentId === commentId) setActiveCommentId(null);
      setLayoutVersion((v) => v + 1);

      await Promise.all([
        save(),
        fetch(`/api/comments/${commentId}${tmpSuffix}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ status: "resolved" }),
        }),
      ]);
    },
    [activeCommentId, editor, save, tmpSuffix],
  );

  const deleteCommentThread = useCallback(
    async (commentId: string) => {
      removeCommentMark(editor, commentId);
      setActiveAnchorIds(getActiveCommentIds(editor.children));
      setComments((prev) => prev.filter((c) => c.id !== commentId));
      if (activeCommentId === commentId) setActiveCommentId(null);
      setLayoutVersion((v) => v + 1);

      await Promise.all([
        save(),
        fetch(`/api/comments/${commentId}${tmpSuffix}`, {
          method: "DELETE",
        }),
      ]);
    },
    [activeCommentId, editor, save, tmpSuffix],
  );

  const handleUndoEdit = useCallback(() => {
    editor.tf.undo();
    setActiveAnchorIds(getActiveCommentIds(editor.children));
    setLayoutVersion((v) => v + 1);
    void save();
  }, [editor, save]);

  // Global keyboard shortcuts:
  // - Cmd+Option+M: add comment on selection
  // - Cmd+Option+B: toggle right assistant panel
  // - Cmd+B (when editor is not focused): toggle left documents panel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && e.altKey && key === "m") {
        e.preventDefault();
        startDraftComment();
        return;
      }

      if (mod && e.altKey && key === "b") {
        e.preventDefault();
        toggleRight();
        return;
      }

      if (mod && e.shiftKey && key === "b") {
        e.preventDefault();
        toggleLeft();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [startDraftComment, toggleLeft, toggleRight]);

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

  const commentInteraction = useMemo(
    () => ({
      activeCommentId,
      hoveredCommentId,
      selectComment: setActiveCommentId,
      hoverComment: setHoveredCommentId,
      startDraftComment,
    }),
    [activeCommentId, hoveredCommentId, startDraftComment],
  );

  const hasMarginRail = anchoredComments.length > 0 || draftComment !== null;

  return (
    <div className="flex h-screen flex-col">
      <AppTopBar
        title={title}
        isDirty={isDirty}
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onToggleLeft={toggleLeft}
        onToggleRight={toggleRight}
      />

      <div className="flex min-h-0 flex-1">
        {leftOpen && (
          <div className="w-[220px] shrink-0 border-r border-border bg-sidebar">
            <FileExplorer
              activeDocId={docId}
              useTempStorage={useTempStorage}
              onSelectDoc={handleSelectDoc}
              onRenameActive={setTitle}
            />
          </div>
        )}

        <div
          className="wale-canvas relative flex-1 overflow-y-auto px-6 py-10"
          onClick={() => setActiveCommentId(null)}
        >
          <CommentInteractionProvider value={commentInteraction}>
            <div
              className={
                hasMarginRail
                  ? "mx-auto flex w-full max-w-[1020px] items-start justify-center gap-5"
                  : "mx-auto w-full max-w-[720px]"
              }
            >
              <div
                ref={paperRef}
                className="paper min-w-0 flex-1 max-w-[720px]"
              >
                <WaleEditor
                  editor={editor}
                  onChange={handleEditorChange}
                  onSelectionChange={handleSelectionChange}
                />
              </div>

              {hasMarginRail && (
                <CommentRail
                  paperRef={paperRef}
                  comments={anchoredComments}
                  draftQuotedText={draftComment?.quotedText ?? null}
                  activeCommentId={activeCommentId}
                  hoveredCommentId={hoveredCommentId}
                  askingCommentIds={askingCommentIds}
                  layoutVersion={layoutVersion}
                  onSelectComment={setActiveCommentId}
                  onHoverComment={setHoveredCommentId}
                  onSubmitDraft={submitDraftComment}
                  onCancelDraft={cancelDraftComment}
                  onReply={replyToComment}
                  onEditMessage={editCommentMessage}
                  onAskWale={askWaleInComment}
                  onResolve={resolveComment}
                  onDelete={deleteCommentThread}
                  onUndoEdit={handleUndoEdit}
                />
              )}
            </div>
          </CommentInteractionProvider>
        </div>

        <TokenUsage docId={docId} useTempStorage={useTempStorage} />

        {rightOpen && (
          <div className="w-[360px] shrink-0 border-l border-border">
            <Assistant
              editor={editor}
              docId={docId}
              useTempStorage={useTempStorage}
              selectionText={selectionText}
              onFlushDocument={save}
            />
          </div>
        )}
      </div>

      <UnsavedChangesDialog
        open={pendingNavigation !== null}
        onDiscard={handleDiscardAndNavigate}
        onCancel={handleCancelNavigation}
      />
    </div>
  );
}
