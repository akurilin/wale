"use client";

import { draftText } from "@/lib/assistant/walkthrough";
import { WalkthroughContext, type Presentation } from "@/components/assistant-ui/walkthrough";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useRouter } from "next/navigation";
import { RangeApi, type TRange, type Value } from "platejs";
import { ArticleChecklist } from "@/components/article-checklist";
import type { ArticleTask, Checklist, DocumentMeta } from "@/lib/document/envelope";
import { useChecklist } from "@/lib/document/use-checklist";
import { WORKSPACE_MUTATING_TOOLS } from "@/lib/assistant/article-tool-names";
import { CHECKLIST_MUTATING_TOOLS } from "@/lib/assistant/checklist-tool-names";
import { HUGO_MUTATING_TOOLS } from "@/lib/assistant/hugo-tool-names";
import type { DocumentToolCompletion } from "@/lib/assistant/use-chat-persistence";
import { HugoPanel } from "@/components/hugo-panel";
import type { HugoMeta } from "@/lib/document/hugo-meta-schema";
import { useHugoMeta } from "@/lib/document/use-hugo-meta";
import { AppTopBar } from "@/components/app-top-bar";
import { DocumentHistoryModal } from "@/components/document-history-modal";
import { ShareLinksModal } from "@/components/share-links-modal";
import {
  AgentEditOverlay,
  captureCommentReplacementGhosts,
  captureRemovedGhosts,
  clearAgentEditFlashIfDocChanged,
  triggerAgentEditFlash,
  type RemovedGhost,
} from "@/components/editor/agent-edit-flash";
import { setBlurredSelectionSuppressed } from "@/components/editor/blurred-selection";
import {
  navigateToPassage,
  type PassageNavigation,
  PassageNavigationProvider,
} from "@/components/editor/passage-navigation";
import { resolvePassage } from "@/lib/document/passage-match";
import {
  CommentInteractionProvider,
  getCommentOrigin,
} from "@/components/editor/comment-context";
import { CommentRail } from "@/components/editor/comment-rail";
import {
  getNextPageWidth,
  isPageWidthMode,
  PAGE_WIDTH_CONFIG,
  PageWidthToggle,
  type PageWidthMode,
} from "@/components/editor/page-width";
import {
  ProposalReviewBar,
  ProposalReviewPaper,
  ProposalReviewRail,
  useProposalReviewState,
} from "@/components/editor/proposal-review";
import {
  deselectEditorOnCanvasMouseDown,
  useWaleEditor,
  HIDDEN_COMMENTS_INTERACTION,
  WaleDocumentPaper,
} from "@/components/editor/wale-editor";
import { useDocumentList } from "@/components/document-list";
import { FileExplorer } from "@/components/file-explorer";
import { TokenUsage } from "@/components/token-usage";
import type { PersistedChatSessions } from "@/lib/assistant/chat-session";
import type { AssistantModelTier } from "@/lib/assistant/model-ids";
import {
  docPath,
  feedbackPath,
  homePath,
  settingsPath,
} from "@/lib/routes";
import type { AppSettings } from "@/lib/settings/types";
import { canonicalJsonString } from "@/lib/document/canonical-json";
import {
  computeDocumentEditDiff,
  type TextRangeHighlight,
} from "@/lib/document/agent-edit-diff";
import {
  buildReviewSession,
  type ReviewSession,
} from "@/lib/document/review-hunks";
import {
  commitCommentMark,
  getActiveCommentIds,
  getCommentText,
  getDraftCommentRange,
  hasDraftCommentRangeRef,
  removeCommentMark,
  replaceCommentedRange,
  setDraftCommentRangeRef,
} from "@/lib/document/comment-editor-ops";
import type { CommentAction, CommentEdit, DocumentComment } from "@/lib/document/comments";
import {
  type ExternalSyncSource,
  useDocumentSync,
} from "@/lib/document/use-document-sync";
import {
  readSavedScrollPosition,
  useScrollMemory,
} from "@/lib/document/use-scroll-memory";
import {
  type DocumentWordStats,
  getDocumentWordStats,
  getTextWordStats,
} from "@/lib/document/word-count";
import { cn } from "@/lib/utils";
import { Assistant, type AssistantPrompt } from "./assistant";

const LAST_DOC_KEY = "wale:lastOpenedDocId";
const LAYOUT_STORAGE_KEY = "wale:layout";
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

// Match Tailwind's max-lg breakpoint without persisting phone choices.
const COMPACT_QUERY = "(width < 64rem)";
// How long edits must settle before assistant passage links re-check that
// their quoted text is still in the document.
const PASSAGE_LINK_RECHECK_MS = 400;
type MobilePanel = "documents" | "assistant" | "comments";

function subscribeToWidth(update: () => void) {
  const media = window.matchMedia(COMPACT_QUERY);
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}

type DraftCommentState = {
  id: number;
  initialRange: TRange;
  quotedText: string;
};

type EditorPageClientProps = {
  docId: string;
  initialTitle: string;
  initialValue: Value;
  initialRevision: string;
  initialComments: DocumentComment[];
  initialFeedbackCount?: number;
  initialChecklist?: Checklist;
  initialHugo?: HugoMeta;
  initialUsage: DocumentMeta["usage"];
  initialLastReplyUsage?: DocumentMeta["lastReplyUsage"];
  initialChatSessions: PersistedChatSessions;
  initialSettings: AppSettings;
  initialModelTier: AssistantModelTier;
};

/**
 * Client-side shell for Wale's essay writing experience:
 * Top layout bar | Documents sidebar | Essay paper + Margin comments | Assistant chat.
 */
export function EditorPageClient({
  docId,
  initialTitle,
  initialValue,
  initialRevision,
  initialComments,
  initialFeedbackCount = 0,
  initialChecklist,
  initialHugo,
  initialUsage,
  initialLastReplyUsage,
  initialChatSessions,
  initialSettings,
  initialModelTier,
}: EditorPageClientProps) {
  const router = useRouter();
  const { docs: listedDocs, fetchDocs } = useDocumentList();
  const canvasRef = useRef<HTMLDivElement>(null);
  const paperRef = useRef<HTMLDivElement>(null);
  const [title, setTitle] = useState(initialTitle);
  const listedTitle = listedDocs?.find((doc) => doc.id === docId)?.title;
  const activeTitle = listedTitle ?? title;
  useEffect(() => {
    if (listedTitle) setTitle(listedTitle);
  }, [listedTitle]);
  const [selectionText, setSelectionText] = useState<string | undefined>();
  const [wordStats, setWordStats] = useState<DocumentWordStats>(() =>
    getDocumentWordStats(initialValue),
  );
  const compact = useSyncExternalStore(
    subscribeToWidth,
    () => window.matchMedia(COMPACT_QUERY).matches,
    () => false,
  );
  const [presentation, setPresentation] = useState<Presentation | null>(null);
  const [panel, setPanel] = useState<MobilePanel | null>(null);
  const togglePanel = useCallback((name: MobilePanel) => {
    setPanel((current) => (current === name ? null : name));
  }, []);

  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [commentsOpen, setCommentsOpen] = useState(true);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [feedbackCount, setFeedbackCount] = useState(initialFeedbackCount);
  const [pageWidth, setPageWidth] = useState<PageWidthMode>("narrow");
  const [reviewSession, setReviewSession] = useState<ReviewSession | null>(null);
  const reviewSnapshotRef = useRef<Value | null>(null);
  const reviewRequestedRef = useRef(false);
  const activeDocEditedRef = useRef(false);
  const hasReviewEditsRef = useRef(false);
  const [layoutHydrated, setLayoutHydrated] = useState(false);
  const didPersist = useRef(false);

  const persistLayout = useCallback(
    (next: {
      leftOpen: boolean;
      rightOpen: boolean;
      commentsOpen: boolean;
      pageWidth: PageWidthMode;
    }) => {
      try {
        localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(next));
      } catch {}
    },
    [],
  );

  // Restore saved panel layout pre-paint after mount (avoids SSR hydration mismatch)
  useIsomorphicLayoutEffect(() => {
    try {
      const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as {
          leftOpen?: boolean;
          rightOpen?: boolean;
          commentsOpen?: boolean;
          pageWidth?: unknown;
        };
        if (typeof parsed.leftOpen === "boolean") setLeftOpen(parsed.leftOpen);
        if (typeof parsed.rightOpen === "boolean") setRightOpen(parsed.rightOpen);
        if (typeof parsed.commentsOpen === "boolean") {
          setCommentsOpen(parsed.commentsOpen);
        }
        if (isPageWidthMode(parsed.pageWidth)) setPageWidth(parsed.pageWidth);
      }
    } catch {
      // Ignore malformed stored layout
    }
    setLayoutHydrated(true);
  }, []);

  const {
    clearScrollMemory,
    flushScrollMemory,
    suspendScrollMemory,
    resumeScrollMemory,
  } = useScrollMemory({
    containerRef: canvasRef,
    docId,
    layoutHydrated,
  });

  const toggleLeft = useCallback(() => {
    if (compact) return togglePanel("documents");
    setLeftOpen((prev) => {
      const next = !prev;
      persistLayout({ leftOpen: next, rightOpen, commentsOpen, pageWidth });
      return next;
    });
  }, [commentsOpen, compact, pageWidth, persistLayout, rightOpen, togglePanel]);

  const toggleRight = useCallback(() => {
    if (compact) return togglePanel("assistant");
    setRightOpen((prev) => {
      const next = !prev;
      persistLayout({ leftOpen, rightOpen: next, commentsOpen, pageWidth });
      return next;
    });
  }, [commentsOpen, compact, leftOpen, pageWidth, persistLayout, togglePanel]);

  const openAssistant = useCallback(() => {
    if (compact) return setPanel("assistant");
    if (rightOpen) return;
    setRightOpen(true);
    persistLayout({ leftOpen, rightOpen: true, commentsOpen, pageWidth });
  }, [commentsOpen, compact, leftOpen, pageWidth, persistLayout, rightOpen]);

  // "Send to assistant" on a checklist task: show the chat and send the task.
  // Cleared once the assistant has sent (or discarded) it.
  const [assistantPrompt, setAssistantPrompt] = useState<AssistantPrompt | null>(null);
  const handleAssistantPromptSent = useCallback((promptId: string) => {
    setAssistantPrompt((current) => (current?.id === promptId ? null : current));
  }, []);
  const sendTaskToAssistant = useCallback(
    (task: ArticleTask) => {
      openAssistant();
      setAssistantPrompt({
        id: crypto.randomUUID(),
        text: task.text,
        checklistTaskId: task.id,
      });
    },
    [openAssistant],
  );

  const cyclePageWidth = useCallback(() => {
    setPageWidth((prev) => {
      const next = getNextPageWidth(prev);
      persistLayout({ leftOpen, rightOpen, commentsOpen, pageWidth: next });
      return next;
    });
    setLayoutVersion((v) => v + 1);
  }, [commentsOpen, leftOpen, persistLayout, rightOpen]);

  // Inline comments state
  const [comments, setComments] = useState<DocumentComment[]>(initialComments);
  // Keep unsaved notes visible through outages and background thread refreshes.
  const [pendingNotes, setPendingNotes] = useState<DocumentComment[]>([]);
  const onCommentsSaved = useCallback((actions: CommentAction[], created: DocumentComment[]) => {
    const ids = new Set(actions.map((action) => action.id));
    setPendingNotes((prev) => prev.filter((note) => !ids.has(note.id)));
    setComments((prev) => [...prev.filter((c) => !ids.has(c.id)), ...created]);
  }, []);
  const [activeAnchorIds, setActiveAnchorIds] = useState<Set<string>>(() =>
    getActiveCommentIds(initialValue),
  );
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);
  const [hoveredCommentId, setHoveredCommentId] = useState<string | null>(null);
  const draftIdRef = useRef(0);
  const [draftComment, setDraftComment] = useState<DraftCommentState | null>(
    null,
  );
  const [askingCommentIds, setAskingCommentIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [layoutVersion, setLayoutVersion] = useState(0);

  const { editor, handleSelectionChange } = useWaleEditor({
    initialValue,
    onSelectionTextChange: setSelectionText,
  });

  useIsomorphicLayoutEffect(() => {
    setBlurredSelectionSuppressed(editor, draftComment !== null);
    if (!draftComment) {
      setDraftCommentRangeRef(editor, null);
      return;
    }
    const rangeRef = editor.api.rangeRef(draftComment.initialRange, {
      affinity: "inward",
    });
    setDraftCommentRangeRef(editor, rangeRef);
    setLayoutVersion((v) => v + 1);
    return () => {
      rangeRef.unref();
      setDraftCommentRangeRef(editor, null);
    };
  }, [draftComment, editor]);

  const refreshComments = useCallback(async () => {
    const params = new URLSearchParams({ docId });
    try {
      const res = await fetch(`/api/comments?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as { comments?: DocumentComment[] };
      if (Array.isArray(body.comments)) {
        setComments(body.comments);
        setActiveAnchorIds(getActiveCommentIds(editor.children));
        setLayoutVersion((v) => v + 1);
      }
    } catch {
      // Silently skip transient comment refresh failures
    }
  }, [docId, editor]);

  const [initialCanonical] = useState(() => canonicalJsonString(initialValue));
  const lastEditorDocRef = useRef(initialCanonical);
  const isAssistantRunningRef = useRef(false);
  const pendingAgentFlashRef = useRef<{
    addedRanges: TextRangeHighlight[];
    removedGhosts: RemovedGhost[];
  } | null>(null);

  // While a review run is streaming, keep the agent's edits out of the live
  // editor: they land at run end, straight into the diff view, instead of
  // appearing as applied text first. `isAssistantRunningRef` lifts the hold
  // if a chat tab closes mid-run and never reports run end.
  const isReviewRunInFlight = useCallback(
    () => reviewRequestedRef.current && isAssistantRunningRef.current,
    [],
  );

  const handleBeforeExternalDocumentSync = useCallback(
    (prevDoc: Value, nextDoc: Value, { source }: { source: ExternalSyncSource }) => {
      // Review runs show their changes in the diff view, not as a flash on
      // text the user hasn't accepted yet. Only attribute sync polls as agent
      // edits when this page actually received an active-article edit receipt.
      const shouldAnimate =
        !reviewRequestedRef.current &&
        (source === "agent" ||
          (source === "sync" && activeDocEditedRef.current));
      if (!shouldAnimate) {
        pendingAgentFlashRef.current = null;
        return;
      }

      const diff = computeDocumentEditDiff(prevDoc, nextDoc);
      if (diff.addedRanges.length === 0 && diff.removedSpans.length === 0) {
        pendingAgentFlashRef.current = null;
        return;
      }

      const removedGhosts = captureRemovedGhosts(
        editor,
        paperRef.current,
        diff.removedSpans,
      );
      pendingAgentFlashRef.current = {
        addedRanges: diff.addedRanges,
        removedGhosts,
      };
    },
    [editor],
  );

  // Debounced document version for passage links in the assistant sidebar
  // (see `passageNavigation`): re-checks links after edits settle instead of
  // re-rendering chat history on every keystroke.
  const [passageDocVersion, setPassageDocVersion] = useState(0);
  const passageDocTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  useEffect(
    () => () => {
      if (passageDocTimerRef.current) clearTimeout(passageDocTimerRef.current);
    },
    [],
  );
  // Called from every path that changes the document: local edits, and
  // external replacements (agent edits, history restore, cross-tab sync,
  // finished diff review) that bypass `handleEditorChange`'s change check.
  const schedulePassageRecheck = useCallback(() => {
    if (passageDocTimerRef.current) clearTimeout(passageDocTimerRef.current);
    passageDocTimerRef.current = setTimeout(
      () => setPassageDocVersion((v) => v + 1),
      PASSAGE_LINK_RECHECK_MS,
    );
  }, []);

  const handleExternalDocumentSync = useCallback(
    (doc: Value) => {
      const canonical = canonicalJsonString(editor.children);
      lastEditorDocRef.current = canonical;
      setWordStats(getDocumentWordStats(doc));
      setActiveAnchorIds(getActiveCommentIds(doc));
      // Draft comment ranges are Slate paths into the previous document tree;
      // drop any uncommitted draft comment when an external update lands.
      setDraftComment(null);
      setPendingNotes([]);
      setLayoutVersion((v) => v + 1);
      schedulePassageRecheck();

      const pendingFlash = pendingAgentFlashRef.current;
      pendingAgentFlashRef.current = null;
      if (pendingFlash) {
        triggerAgentEditFlash(editor, {
          addedRanges: pendingFlash.addedRanges,
          removedGhosts: pendingFlash.removedGhosts,
          docCanonical: canonical,
        });
      }

      void refreshComments();
    },
    [editor, refreshComments, schedulePassageRecheck],
  );

  const refreshFeedbackCount = useCallback(async () => {
    const params = new URLSearchParams({ docId, countOnly: "true" });
    try {
      const res = await fetch(`/api/feedback?${params.toString()}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const body = (await res.json()) as { openCount?: number };
      if (typeof body.openCount === "number") {
        setFeedbackCount(body.openCount);
      }
    } catch {
      // Silently skip transient count refresh failures
    }
  }, [docId]);

  // Refresh comment threads when returning to this tab so replies added in
  // another tab appear even when the document body itself didn't change.
  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void refreshComments();
        void refreshFeedbackCount();
      }
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [refreshComments, refreshFeedbackCount]);

  const {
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
  } = useDocumentSync({
    editor,
    initialCanonical,
    onCommentsSaved,
    initialRevision,
    docId,
    pauseExternalSync: reviewSession !== null,
    isExternalSyncDeferred: isReviewRunInFlight,
    onBeforeExternalSync: handleBeforeExternalDocumentSync,
    onExternalSync: handleExternalDocumentSync,
  });

  // Refresh the sidebar ordering whenever a save settles (after mount).
  const prevSaveStatusRef = useRef(saveStatus);
  useEffect(() => {
    const prev = prevSaveStatusRef.current;
    prevSaveStatusRef.current = saveStatus;
    if (prev !== "saved" && saveStatus === "saved") {
      void fetchDocs();
    }
  }, [fetchDocs, saveStatus]);

  useEffect(() => {
    if (deleted) {
      void fetchDocs();
    }
  }, [deleted, fetchDocs]);

  const checklist = useChecklist(docId, initialChecklist);
  const saveChecklist = checklist.save;
  const refreshChecklist = checklist.refresh;
  const hugo = useHugoMeta(docId, initialHugo);
  const saveHugo = hugo.save;
  const refreshHugo = hugo.refresh;
  const checklistFailed = checklist.status === "error" || checklist.status === "expired";
  const articleStatus =
    saveStatus === "conflict"
      ? "conflict"
      : checklistFailed || saveStatus === "saved"
        ? checklist.status
        : saveStatus;
  const saveArticle = useCallback(async () => {
    await Promise.all([save(), saveChecklist()]);
  }, [save, saveChecklist]);
  // Before each assistant run, also flush the checklist and Hugo fields so a
  // task or tagline the writer just typed is what the assistant reads. Their
  // save errors show in their own panels and shouldn't block the chat.
  const flushBeforeAssistantRun = useCallback(async () => {
    await Promise.all([
      save(),
      saveChecklist().catch(() => {}),
      saveHugo().catch(() => {}),
    ]);
  }, [save, saveChecklist, saveHugo]);

  const clearPendingReview = useCallback(() => {
    reviewSnapshotRef.current = null;
    reviewRequestedRef.current = false;
    activeDocEditedRef.current = false;
  }, []);

  const handleBeforeAssistantRun = useCallback(
    (review: boolean) => {
      if (review) {
        reviewRequestedRef.current = true;
      }
      if (reviewSnapshotRef.current === null) {
        reviewSnapshotRef.current = structuredClone(editor.children);
      }
    },
    [editor],
  );

  // The ref serves synchronous checks in callbacks; the state re-renders UI
  // that depends on it (the checklist's send buttons).
  const [assistantRunning, setAssistantRunning] = useState(false);
  const handleAssistantRunningChange = useCallback((running: boolean) => {
    isAssistantRunningRef.current = running;
    setAssistantRunning(running);
  }, []);

  const handleAssistantDocumentToolComplete = useCallback(
    (completion: DocumentToolCompletion) => {
      const affectsActive =
        completion.documentId === docId ||
        (completion.affectedDocumentIds?.includes(docId) ?? false);

      if (
        WORKSPACE_MUTATING_TOOLS.has(completion.toolName) ||
        completion.toolName === "edit_document" ||
        HUGO_MUTATING_TOOLS.has(completion.toolName)
      ) {
        void fetchDocs();
      }

      if (completion.toolName === "edit_document") {
        if (!affectsActive) return;
        activeDocEditedRef.current = true;
        if (completion.review) {
          reviewRequestedRef.current = true;
        }
        void syncFromServer({ source: "agent" });
      } else if (CHECKLIST_MUTATING_TOOLS.has(completion.toolName)) {
        if (affectsActive) void refreshChecklist();
      } else if (HUGO_MUTATING_TOOLS.has(completion.toolName)) {
        if (affectsActive) void refreshHugo();
      } else if (!WORKSPACE_MUTATING_TOOLS.has(completion.toolName)) {
        if (affectsActive) {
          void syncFromServer().then(() => refreshComments());
        }
      }
    },
    [docId, fetchDocs, refreshChecklist, refreshComments, refreshHugo, syncFromServer],
  );

  const [usageVersion, setUsageVersion] = useState(0);


  const handleEditorChange = useCallback(
    (value: Value) => {
      // Share one snapshot between autosave and the editor decorations.
      const canonical = canonicalJsonString(value);
      handleChange(canonical);
      if (canonical === lastEditorDocRef.current) return;
      lastEditorDocRef.current = canonical;
      clearAgentEditFlashIfDocChanged(editor, canonical);
      setWordStats(getDocumentWordStats(value));
      schedulePassageRecheck();

      const nextAnchorIds = getActiveCommentIds(value);
      setActiveAnchorIds((prev) => {
        if (
          prev.size === nextAnchorIds.size &&
          [...nextAnchorIds].every((id) => prev.has(id))
        ) {
          return prev;
        }
        return nextAnchorIds;
      });
      if (hasDraftCommentRangeRef(editor)) {
        const liveRange = getDraftCommentRange(editor);
        if (!liveRange || !editor.api.string(liveRange).trim()) {
          setDraftComment(null);
        }
      }
      setLayoutVersion((v) => v + 1);
    },
    [editor, handleChange, schedulePassageRecheck],
  );

  const anchoredComments = useMemo(
    () =>
      [...comments, ...pendingNotes.filter((note) => !comments.some((c) => c.id === note.id))]
        .filter((c) => c.status === "open" && activeAnchorIds.has(c.id)),
    [comments, pendingNotes, activeAnchorIds],
  );

  const pendingScrollAnchorRef = useRef<{
    blockId: string;
    viewportOffset: number;
  } | null>(null);

  const captureScrollAnchor = useCallback((preferredBlockId?: string) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const canvasTop = canvas.getBoundingClientRect().top;
    let targetEl: HTMLElement | null = null;

    if (preferredBlockId) {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(preferredBlockId)
          : preferredBlockId.replace(/"/g, '\\"');
      targetEl = canvas.querySelector<HTMLElement>(
        `[data-block-id="${escaped}"]`,
      );
    }

    if (!targetEl) {
      const blocks = canvas.querySelectorAll<HTMLElement>("[data-block-id]");
      for (const el of blocks) {
        const rect = el.getBoundingClientRect();
        if (rect.height === 0 && rect.width === 0) continue;
        if (rect.bottom > canvasTop) {
          targetEl = el;
          break;
        }
      }
    }

    const blockId = targetEl?.getAttribute("data-block-id");
    if (!targetEl || !blockId) return;

    pendingScrollAnchorRef.current = {
      blockId,
      viewportOffset: targetEl.getBoundingClientRect().top - canvasTop,
    };
  }, []);

  const handleAssistantRunEnd = useCallback(() => {
    setUsageVersion((v) => v + 1);
    const editedActive = activeDocEditedRef.current;
    const syncPromise = editedActive
      ? syncFromServer({ source: "agent", ignoreDeferral: true })
      : Promise.resolve();
    void syncPromise.then(() => {
      if (editedActive) void refreshComments();
      // Wait for all concurrent chat tabs to settle before opening review.
      if (isAssistantRunningRef.current) return;
      const baseDoc = reviewSnapshotRef.current;
      const shouldReview = reviewRequestedRef.current && activeDocEditedRef.current;
      clearPendingReview();
      if (!shouldReview || !baseDoc || hasLocalEdits()) return;

      const nextSession = buildReviewSession(baseDoc, editor.children);
      if (nextSession.hunks.length > 0) {
        captureScrollAnchor();
        setDraftComment(null);
        setActiveCommentId(null);
        setPanel(null);
        setReviewSession(nextSession);
      }
    });
  }, [
    captureScrollAnchor,
    clearPendingReview,
    editor,
    hasLocalEdits,
    refreshComments,
    syncFromServer,
  ]);

  const applyReviewedDocument = useCallback(
    (finalDoc: Value): boolean => {
      const prevCanonical = lastEditorDocRef.current;
      editor.tf.setValue(finalDoc);
      editor.tf.normalize({ force: true });
      const nextCanonical = canonicalJsonString(editor.children);
      if (nextCanonical !== prevCanonical) {
        lastEditorDocRef.current = nextCanonical;
        handleChange(nextCanonical);
        setWordStats(getDocumentWordStats(editor.children));
        setActiveAnchorIds(getActiveCommentIds(editor.children));
        setLayoutVersion((v) => v + 1);
        schedulePassageRecheck();
        return true;
      }
      return false;
    },
    [editor, handleChange, schedulePassageRecheck],
  );

  const handleFinishReview = useCallback(
    (finalDoc: Value) => {
      if (!reviewSession) return;
      captureScrollAnchor();
      hasReviewEditsRef.current = false;
      setReviewSession(null);

      if (applyReviewedDocument(finalDoc)) {
        void save().catch(() => {});
      }
    },
    [applyReviewedDocument, captureScrollAnchor, reviewSession, save],
  );

  const reviewState = useProposalReviewState({
    session: reviewSession,
    onFinish: handleFinishReview,
  });

  // Warn before closing the tab if the user made manual edits during review.
  useEffect(() => {
    if (!reviewSession) {
      hasReviewEditsRef.current = false;
      return;
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (hasReviewEditsRef.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [reviewSession]);

  const startDraftComment = useCallback(() => {
    if (reviewSession) return;
    if (!editor.selection || editor.api.isCollapsed()) return;
    const quotedText = editor.api.string(editor.selection).trim();
    if (!quotedText) return;

    const [start, end] = RangeApi.edges(editor.selection);
    const initialRange: TRange = {
      anchor: { ...start },
      focus: { ...end },
    };

    const anchorBlock = editor.children[initialRange.anchor.path[0]] as
      | { id?: string }
      | undefined;
    captureScrollAnchor(
      typeof anchorBlock?.id === "string" ? anchorBlock.id : undefined,
    );

    setDraftComment({
      id: ++draftIdRef.current,
      initialRange,
      quotedText,
    });
    if (compact) {
      setPanel("comments");
    } else if (!commentsOpen) {
      setCommentsOpen(true);
      persistLayout({ leftOpen, rightOpen, commentsOpen: true, pageWidth });
    }
    setActiveCommentId(null);
    setLayoutVersion((v) => v + 1);
  }, [
    captureScrollAnchor,
    commentsOpen,
    compact,
    editor,
    leftOpen,
    pageWidth,
    persistLayout,
    reviewSession,
    rightOpen,
  ]);

  const toggleComments = useCallback(() => {
    if (reviewSession) return;
    if (compact) return togglePanel("comments");
    captureScrollAnchor();
    const next = !commentsOpen;
    setCommentsOpen(next);
    persistLayout({ leftOpen, rightOpen, commentsOpen: next, pageWidth });
    if (!next) {
      if (draftComment) {
        setDraftComment(null);
      }
      setActiveCommentId(null);
      setHoveredCommentId(null);
    }
    setLayoutVersion((v) => v + 1);
  }, [
    captureScrollAnchor,
    commentsOpen,
    compact,
    draftComment,
    leftOpen,
    pageWidth,
    persistLayout,
    reviewSession,
    rightOpen,
    togglePanel,
  ]);

  const cancelDraftComment = useCallback(() => {
    captureScrollAnchor();
    setPanel(null);
    setDraftComment(null);
    setLayoutVersion((v) => v + 1);
  }, [captureScrollAnchor]);

  const askWaleInComment = useCallback(
    async (commentId: string, pendingText?: string) => {
      setAskingCommentIds((prev) => new Set(prev).add(commentId));
      try {
        if (pendingText && pendingText.trim()) {
          const replyRes = await fetch(
            `/api/comments/${commentId}`,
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

        try {
          await save();
        } catch {
          return;
        }
        const highlightedText = getCommentText(editor, commentId);

        const chatRes = await fetch(
          `/api/comments/${commentId}/chat`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ highlightedText }),
          },
        );

        if (chatRes.ok) {
          setUsageVersion((v) => v + 1);
          const { comment, appliedEdit, documentEdited } =
            (await chatRes.json()) as {
              comment: DocumentComment;
              appliedEdit: CommentEdit | null;
              documentEdited?: boolean;
            };

          setComments((prev) =>
            prev.map((c) => (c.id === comment.id ? comment : c)),
          );

          if (documentEdited) {
            await syncFromServer({ source: "agent" });
          } else if (appliedEdit && typeof appliedEdit.newText === "string") {
            const currentText = getCommentText(editor, commentId);
            const expectedText = appliedEdit.previousText;
            // Only replace the live span if the user didn't edit it while the
            // model was responding; otherwise preserve the user's newer prose.
            const textUnchanged =
              typeof expectedText !== "string" || currentText === expectedText;
            if (textUnchanged) {
              const prevDoc = structuredClone(editor.children);
              const removedGhosts = captureCommentReplacementGhosts(
                editor,
                paperRef.current,
                commentId,
                appliedEdit.newText,
              );
              const replaced = replaceCommentedRange(
                editor,
                commentId,
                appliedEdit.newText,
              );
              if (replaced) {
                const diff = computeDocumentEditDiff(prevDoc, editor.children);
                triggerAgentEditFlash(editor, {
                  addedRanges: diff.addedRanges,
                  removedGhosts,
                  docCanonical: canonicalJsonString(editor.children),
                });
                setActiveAnchorIds(getActiveCommentIds(editor.children));
                setLayoutVersion((v) => v + 1);
                await save().catch(() => {});
              }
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
    [editor, save, syncFromServer],
  );

  const submitDraftComment = useCallback(
    async (message: string, askWale: boolean) => {
      if (!draftComment) return;
      const liveRange = getDraftCommentRange(editor);
      const quotedText = liveRange ? editor.api.string(liveRange).trim() : "";
      if (!liveRange || !quotedText) {
        setDraftComment(null);
        return;
      }

      const id = `c_${crypto.randomUUID()}`;
      commitCommentMark(editor, liveRange, id);
      setActiveAnchorIds(getActiveCommentIds(editor.children));
      const now = new Date().toISOString();
      setPendingNotes((prev) => [...prev, {
        id,
        documentId: docId,
        status: "open",
        quotedText,
        messages: [{ id, role: "user", content: message, createdAt: now }],
        createdAt: now,
        updatedAt: now,
      }]);
      setDraftComment(null);
      setActiveCommentId(id);

      try {
        await save({
          comment: {
            type: "create",
            id,
            quotedText,
            initialMessage: message,
          },
        });
      } catch {
        // The save banner offers Retry or conflict resolution for both writes.
        return;
      }

      if (askWale) await askWaleInComment(id);
    },
    [draftComment, docId, editor, save, askWaleInComment],
  );

  const replyToComment = useCallback(
    async (commentId: string, text: string) => {
      const res = await fetch(`/api/comments/${commentId}`, {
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
    [],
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

      const res = await fetch(`/api/comments/${commentId}`, {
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
    [],
  );

  const closeComment = useCallback(
    async (id: string, type: "resolve" | "delete") => {
      captureScrollAnchor();
      removeCommentMark(editor, id);
      setActiveCommentId((active) => active === id ? null : active);
      await save({ comment: { id, type } }).catch(() => {
        // The save queue retains the action for Retry.
      });
    },
    [captureScrollAnchor, editor, save],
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
      if (presentation) return;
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
  }, [startDraftComment, toggleLeft, toggleRight, presentation]);

  useEffect(() => {
    if (!didPersist.current) {
      localStorage.setItem(LAST_DOC_KEY, docId);
      didPersist.current = true;
    }
  }, [docId]);

  // Auto-focus the editor only when starting at the top of an article;
  // focusing moves the caret to block 0 and scrolls a restored view back up.
  useEffect(() => {
    if (editor.selection || readSavedScrollPosition(docId)) return;
    try {
      editor.tf.focus();
    } catch {
      // Ignore if the editable DOM is not mounted yet
    }
  }, [docId, editor]);

  const navigateToDoc = useCallback(
    (targetId: string) => {
      if (targetId === docId) return;

      localStorage.setItem(LAST_DOC_KEY, targetId);
      router.push(docPath(targetId));
    },
    [docId, router],
  );

  const navigateHome = useCallback(() => {
    localStorage.removeItem(LAST_DOC_KEY);
    router.push(homePath());
  }, [router]);

  // Keep decisions and undo history available until navigation can safely proceed.
  const saveBeforeLeaving = useCallback(async () => {
    if (deleted) {
      flushScrollMemory();
      return true;
    }
    if (reviewState) {
      applyReviewedDocument(reviewState.getFinalDoc("accepted"));
    }
    try {
      await saveArticle();
    } catch {
      return false;
    }
    hasReviewEditsRef.current = false;
    setReviewSession(null);
    clearPendingReview();
    flushScrollMemory();
    return true;
  }, [applyReviewedDocument, clearPendingReview, deleted, flushScrollMemory, reviewState, saveArticle]);

  const handleSelectDoc = useCallback(
    async (targetId: string | null) => {
      setPanel(null);
      if (targetId === docId || !(await saveBeforeLeaving())) return;
      if (targetId === null) navigateHome();
      else navigateToDoc(targetId);
    },
    [docId, navigateHome, navigateToDoc, saveBeforeLeaving],
  );

  const handleDeletedActiveDoc = useCallback(
    (nextDocId: string | null) => {
      clearScrollMemory();
      if (nextDocId === null) {
        navigateHome();
        return;
      }
      navigateToDoc(nextDocId);
    },
    [clearScrollMemory, navigateHome, navigateToDoc],
  );

  const handleOpenHistory = useCallback(() => {
    void save().catch(() => {});
    setHistoryOpen(true);
  }, [save]);

  const handleOpenShare = useCallback(() => {
    setPanel(null);
    setShareOpen(true);
  }, []);

  const waitForUploadsRef = useRef<(() => Promise<void>) | null>(null);

  const handleBeforeCreateShareLink = useCallback(async () => {
    await waitForUploadsRef.current?.();
    await save();
    return getRevision();
  }, [getRevision, save]);

  const [exportError, setExportError] = useState<string | null>(null);
  const handleExportHugo = useCallback(async () => {
    setExportError(null);
    // The export reads persisted data and pins the slug and date on first use.
    try {
      await waitForUploadsRef.current?.();
      await Promise.all([save(), saveHugo()]);
    } catch {
      setExportError("Couldn’t save your changes. Try exporting again after saving.");
      return;
    }

    try {
      const params = new URLSearchParams({
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      const response = await fetch(
        `/api/export/hugo/${encodeURIComponent(docId)}?${params}`,
        { cache: "no-store" },
      );
      if (!response.ok) throw new Error(response.statusText);
      const filename =
        response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/)?.[1] ??
        "hugo.zip";
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      setExportError("Couldn’t download the Hugo bundle. Try again.");
      return;
    }
    // The ZIP is already downloaded. A failed refresh can wait for the next focus.
    void refreshHugo().catch(() => {});
  }, [docId, refreshHugo, save, saveHugo]);

  const handleOpenFeedback = useCallback(async () => {
    // Never discard in-progress AI proposal review rejections.
    if (reviewSession !== null) return;
    setPanel(null);
    try {
      await saveArticle();
    } catch {
      return;
    }
    flushScrollMemory();
    router.push(feedbackPath(docId));
  }, [docId, flushScrollMemory, reviewSession, router, saveArticle]);

  const handleOpenSettings = useCallback(async () => {
    setPanel(null);
    if (await saveBeforeLeaving()) router.push(settingsPath({ from: docId }));
  }, [docId, router, saveBeforeLeaving]);

  const handleRetrySave = useCallback(() => {
    void saveArticle().catch(() => {});
  }, [saveArticle]);

  const handleRestoredRevision = useCallback(
    (doc: Value, revision: string) => {
      setReviewSession(null);
      clearPendingReview();
      applyServerDoc(doc, revision, { broadcast: true, source: "restore" });
    },
    [applyServerDoc, clearPendingReview],
  );

  const openCommentIds = useMemo(
    () => new Set(anchoredComments.map((c) => c.id)),
    [anchoredComments],
  );
  const aiCommentIds = useMemo(() => {
    const ids = new Set<string>();
    for (const comment of comments) {
      if (getCommentOrigin(comment) === "assistant") {
        ids.add(comment.id);
      }
    }
    return ids;
  }, [comments]);

  const commentInteraction = useMemo(
    () => ({
      commentsInteractive: compact || commentsOpen,
      activeCommentId,
      hoveredCommentId,
      aiCommentIds,
      openCommentIds,
      selectComment: (id: string | null) => {
        if (compact) {
          setActiveCommentId(id);
          if (id) setPanel("comments");
          return;
        }
        if (!commentsOpen) return;
        setActiveCommentId(id);
      },
      hoverComment: (id: string | null) => {
        if (!compact && !commentsOpen) return;
        setHoveredCommentId(id);
      },
      startDraftComment,
    }),
    [
      activeCommentId,
      aiCommentIds,
      openCommentIds,
      commentsOpen,
      compact,
      hoveredCommentId,
      startDraftComment,
    ],
  );

  const selectionWordStats = useMemo(
    () => getTextWordStats(selectionText),
    [selectionText],
  );

  const isReviewing = reviewSession !== null && reviewState !== null;
  const hasComments = anchoredComments.length > 0 || draftComment !== null;
  // Only flatten the live editor when a walkthrough needs it. Slate replaces
  // the children array on edits, including undo and cross-tab sync.
  const blocks = editor.children;
  const currentText = useMemo(() => {
    let cached: string | undefined;
    return () => (cached ??= draftText(blocks));
  }, [blocks]);
  const presenting =
    !!presentation && !isReviewing && presentation.sourceText === currentText();
  useEffect(() => {
    if (!presenting && presentation) setPresentation(null);
  }, [presenting, presentation]);
  const showDocuments = !presenting && (compact ? panel === "documents" : leftOpen);
  const showAssistant = compact ? panel === "assistant" : rightOpen;
  const showCommentsSheet = !isReviewing && compact && panel === "comments";
  const showMarginRail = !presenting && !isReviewing && !compact && commentsOpen && hasComments;
  const showReviewRail = isReviewing && !compact;
  const showRightRail = showMarginRail || showReviewRail;
  const showCommentsToggle = compact ? showCommentsSheet : commentsOpen;
  const widthConfig = PAGE_WIDTH_CONFIG[pageWidth];

  // Lets passage links in assistant replies jump the editor to the quoted
  // text. Disabled during diff review, where a separate review editor owns
  // the canvas and cited blocks may not be on screen. On compact layouts the
  // assistant covers the editor, so close it first and resolve + jump on the
  // next frame once the canvas is visible again.
  const passageNavigation = useMemo<PassageNavigation>(
    () => ({
      docVersion: passageDocVersion,
      resolve: (quote, options) =>
        isReviewing ? null : resolvePassage(editor.children, quote, options),
      navigate: (quote, options) => {
        const canvas = canvasRef.current;
        if (isReviewing || !canvas) return false;
        const jump = () => {
          const target = resolvePassage(editor.children, quote, options);
          return target ? navigateToPassage(editor, canvas, target) : false;
        };
        if (!compact) return jump();
        if (!resolvePassage(editor.children, quote, options)) return false;
        setPanel(null);
        requestAnimationFrame(jump);
        return true;
      },
      navigateToDoc: (targetId) => {
        void handleSelectDoc(targetId);
      },
    }),
    [compact, editor, handleSelectDoc, isReviewing, passageDocVersion],
  );

  // Keep the highlighted/visible paragraph pinned at the exact same viewport
  // position when opening or closing the margin rail narrows or widens the page.
  useLayoutEffect(() => {
    const anchor = pendingScrollAnchorRef.current;
    if (!anchor) return;
    pendingScrollAnchorRef.current = null;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(anchor.blockId)
        : anchor.blockId.replace(/"/g, '\\"');
    const blockEl = canvas.querySelector<HTMLElement>(
      `[data-block-id="${escaped}"]`,
    );
    if (!blockEl) return;

    const canvasTop = canvas.getBoundingClientRect().top;
    const currentOffset = blockEl.getBoundingClientRect().top - canvasTop;
    const delta = currentOffset - anchor.viewportOffset;
    if (Math.abs(delta) > 0.5) {
      canvas.scrollTop = Math.max(0, canvas.scrollTop + delta);
    }
  }, [showRightRail, isReviewing]);

  // Restore after the normal panels are back, before the reader sees reflow.
  useLayoutEffect(() => {
    if (presenting) return;
    return resumeScrollMemory();
  }, [presenting, resumeScrollMemory]);

  return (
    <div className="flex h-dvh flex-col">
      {!presenting && <AppTopBar
        title={activeTitle}
        taskCount={checklist.value.tasks.filter((task) => !task.done).length}
        saveStatus={articleStatus}
        wordStats={wordStats}
        selectionWordStats={selectionWordStats}
        leftOpen={showDocuments}
        rightOpen={showAssistant}
        commentCount={anchoredComments.length}
        commentsOpen={showCommentsToggle}
        commentsDisabled={isReviewing}
        onToggleComments={toggleComments}
        feedbackCount={feedbackCount}
        feedbackDisabled={isReviewing}
        onOpenShare={handleOpenShare}
        onOpenFeedback={() => void handleOpenFeedback()}
        onToggleLeft={toggleLeft}
        onToggleRight={toggleRight}
        onRetrySave={handleRetrySave}
        onConflictLoadLatest={() => void loadLatestFromConflict()}
        onConflictKeepMine={() => void keepLocalDraft()}
        onOpenHistory={handleOpenHistory}
        showHugo
      />}

      {deleted && (
        <div
          role="alert"
          data-testid="article-deleted-banner"
          className="flex items-center justify-center gap-3 border-b border-destructive/30 bg-destructive/10 px-4 py-2 text-sm text-destructive"
        >
          <span>
            This article was deleted. Your text is still visible below if you want to copy it.
          </span>
          <button type="button" onClick={() => window.location.reload()} className="underline underline-offset-2 hover:opacity-80">Reload</button>
          <button
            type="button"
            onClick={() => void handleSelectDoc(null)}
            className="underline underline-offset-2 hover:opacity-80"
          >
            Go home
          </button>
        </div>
      )}
      {conflictError && (
        <p role="alert" className="text-center text-sm text-destructive">
          Couldn’t load the latest version. Your draft is still here. Try again.
        </p>
      )}
      {!presenting && <>
      <HugoPanel
        compact={compact}
        docId={docId}
        title={activeTitle}
        value={hugo.value}
        error={hugo.error ?? exportError}
        onUpdate={hugo.update}
        onOpen={() => {
          setPanel(null);
          setExportError(null);
        }}
        onExport={() => void handleExportHugo()}
      />
      <ArticleChecklist
        compact={compact}
        value={checklist.value}
        onChange={checklist.update}
        onClose={checklist.autosave}
        onOpen={() => setPanel(null)}
        onSendToAssistant={sendTaskToAssistant}
        assistantBusy={assistantRunning || assistantPrompt !== null}
      />

      </>}
      <div className={cn("relative flex min-h-0 flex-1", presenting && "max-lg:flex-col")}>
        {showDocuments && (
          <div
            className={cn(
              "w-[220px] shrink-0 border-r border-border bg-sidebar",
              compact ? "absolute inset-0 z-30 w-full" : "max-lg:hidden",
            )}
          >
            {/* Wait for saved layout preferences and active controls on initial load. */}
            {layoutHydrated && (
              <FileExplorer
                activeDocId={docId}
                publicationDate={hugo.value.date ?? undefined}
                onSelectDoc={handleSelectDoc}
                onRenameActive={setTitle}
                onBeforeDeleteActive={saveArticle}
                onDeletedActive={handleDeletedActiveDoc}
              />
            )}
          </div>
        )}

        <div
          className={cn(
            "relative flex min-h-0 min-w-0 grow shrink basis-0 flex-col",
            showRightRail
              ? widthConfig.canvasWithRailBasisClass
              : widthConfig.canvasBasisClass,
          )}
          inert={!presenting && compact && (showDocuments || showAssistant)}
        >
          <div
            ref={canvasRef}
            data-testid="editor-canvas"
            tabIndex={-1}
            className={cn(
              "wale-canvas relative flex-1 overflow-y-auto px-6 py-10 outline-none max-lg:p-0",
              isReviewing && "pb-24 max-lg:pb-24",
            )}
            onMouseDown={(e) => {
              if (isReviewing || presenting) return;
              deselectEditorOnCanvasMouseDown(e, editor, () =>
                setSelectionText(undefined),
              );
            }}
            onClick={() => {
              const domSelection = window.getSelection();
              if (domSelection && !domSelection.isCollapsed) return;
              setActiveCommentId(null);
            }}
          >
            <CommentInteractionProvider value={presenting ? HIDDEN_COMMENTS_INTERACTION : commentInteraction}>
              <div
                className={cn(
                  "mx-auto w-full",
                  showRightRail
                    ? cn(
                        "flex items-start justify-center gap-5",
                        widthConfig.containerWithRailMaxClass,
                      )
                    : widthConfig.containerMaxClass,
                )}
              >
                <WaleDocumentPaper
                  editor={editor}
                  readOnly={presenting || !!conflict || deleted}
                  onChange={handleEditorChange}
                  onSelectionChange={handleSelectionChange}
                  inheritCommentContext
                  paperRef={paperRef}
                  layoutVersion={layoutVersion}
                  paperClassName={widthConfig.paperMaxClass}
                  uploadSessionKey={docId}
                  waitForUploadsRef={waitForUploadsRef}
                  topRightControl={!presenting && (
                    <PageWidthToggle
                      mode={pageWidth}
                      onCycle={cyclePageWidth}
                    />
                  )}
                  contentOverride={
                    isReviewing ? (
                      <ProposalReviewPaper
                        session={reviewSession}
                        review={reviewState}
                        hideInlinePopover={showReviewRail}
                        onUserEdit={() => {
                          hasReviewEditsRef.current = true;
                        }}
                      />
                    ) : undefined
                  }
                  overlay={<AgentEditOverlay editor={editor} />}
                />

                {showReviewRail && (
                  <ProposalReviewRail
                    paperRef={paperRef}
                    session={reviewSession}
                    review={reviewState}
                  />
                )}

                {!showReviewRail && (showMarginRail || showCommentsSheet) && (
                  <CommentRail
                    compact={compact}
                    open={showCommentsSheet}
                    onClose={() => setPanel(null)}
                    paperRef={paperRef}
                    comments={anchoredComments}
                    pendingNotes={pendingNotes}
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
                    onResolve={(id) => closeComment(id, "resolve")}
                    onDelete={(id) => closeComment(id, "delete")}
                    onUndoEdit={handleUndoEdit}
                  />
                )}
              </div>
            </CommentInteractionProvider>
          </div>
          {isReviewing && (
            <ProposalReviewBar
              session={reviewSession}
              review={reviewState}
            />
          )}
        </div>

        <div
          data-testid="assistant-panel"
          className={cn(
            "border-l border-border",
            presenting ? "min-h-0 w-[clamp(360px,32vw,520px)] shrink-0 border-t max-lg:h-[46dvh] max-lg:w-full max-lg:border-l-0" : compact
              ? "absolute inset-0 z-30 w-full bg-background"
              : "max-lg:hidden lg:min-w-[360px] lg:max-w-[640px] lg:basis-[360px] lg:grow-[6] lg:shrink-0",
            !presenting && !showAssistant && "hidden",
          )}
        >
          <WalkthroughContext.Provider value={{
            docId,
            active: presenting ? presentation : null,
            disabled: isReviewing || assistantRunning,
            canvas: canvasRef,
            version: passageDocVersion,
            currentText,
            start: async next => {
              await waitForUploadsRef.current?.();
              if (next.sourceText === draftText(editor.children)) {
                suspendScrollMemory();
                setPresentation(next);
              }
            },
            exit: () => setPresentation(null),
          }}>
          <PassageNavigationProvider value={passageNavigation}>
            <Assistant
              editor={editor}
              docId={docId}
              initialChatSessions={initialChatSessions}
              initialSettings={initialSettings}
              initialModelTier={initialModelTier}
              selectionText={selectionText}
              isReviewing={isReviewing}
              onFlushDocument={flushBeforeAssistantRun}
              onBeforeAssistantRun={handleBeforeAssistantRun}
              onAssistantRunEnd={handleAssistantRunEnd}
              onAssistantRunningChange={handleAssistantRunningChange}
              onAbandonReview={clearPendingReview}
              onDocumentToolComplete={handleAssistantDocumentToolComplete}
              prompt={assistantPrompt}
              onPromptSent={handleAssistantPromptSent}
              onOpenSettings={() => void handleOpenSettings()}
              usageIndicator={
                <TokenUsage
                  docId={docId}
                  initialUsage={initialUsage}
                  initialLastReplyUsage={initialLastReplyUsage}
                  usageVersion={usageVersion}
                />
              }
            />
          </PassageNavigationProvider>
          </WalkthroughContext.Provider>
        </div>
      </div>

      {historyOpen && (
        <DocumentHistoryModal
          docId={docId}
          docTitle={activeTitle}
          onClose={() => setHistoryOpen(false)}
          onBeforeRestore={preserveDraft}
          onRestored={handleRestoredRevision}
        />
      )}

      {shareOpen && (
        <ShareLinksModal
          docId={docId}
          docTitle={activeTitle}
          disabledReason={
            deleted
              ? "This article was deleted."
              : conflict
                ? "Resolve the save conflict before creating a review link."
                : isReviewing
                  ? "Finish reviewing AI edits before creating a review link."
                  : null
          }
          onBeforeCreate={handleBeforeCreateShareLink}
          onOpenFeedbackPage={
            isReviewing ? undefined : () => void handleOpenFeedback()
          }
          onClose={() => {
            setShareOpen(false);
            void refreshFeedbackCount();
          }}
        />
      )}
    </div>
  );
}
