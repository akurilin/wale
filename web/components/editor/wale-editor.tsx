"use client";

import {
  useCallback,
  useEffect,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import type { Value } from "platejs";
import {
  Plate,
  PlateContent,
  type PlateEditor,
  usePlateEditor,
} from "platejs/react";
import { cn } from "@/lib/utils";
import {
  BlurredSelectionOverlay,
  refreshBlurredSelection,
} from "./blurred-selection";
import {
  CommentInteractionProvider,
  type CommentInteractionContextValue,
} from "./comment-context";
import { FloatingToolbar } from "./floating-toolbar";
import { LinkPopoverProvider } from "./link-popover";
import { waleEditorPlugins } from "./plate-plugins";

declare global {
  interface Window {
    waleEditor?: PlateEditor;
  }
}

const EMPTY_COMMENT_IDS: ReadonlySet<string> = new Set();

/**
 * Default comment interaction context when inline comments are hidden:
 * preserves existing comment marks in the Plate document without rendering
 * highlights or exposing the Comment toolbar button.
 */
export const HIDDEN_COMMENTS_INTERACTION: CommentInteractionContextValue = {
  commentsInteractive: false,
  activeCommentId: null,
  hoveredCommentId: null,
  openCommentIds: EMPTY_COMMENT_IDS,
  aiCommentIds: EMPTY_COMMENT_IDS,
  selectComment: () => {},
  hoverComment: () => {},
  startDraftComment: undefined,
};

const INTERACTIVE_CANVAS_SELECTOR =
  '[data-testid="plate-editor"], [data-testid^="comment-bubble-"], [data-testid="draft-comment-bubble"], [data-testid="floating-toolbar"], [data-testid="link-popover"], [data-testid="link-preview-bar"], [data-testid="page-width-toggle"]';

/**
 * Clears an active non-collapsed selection when the user clicks the canvas
 * background outside the paper/editor controls.
 */
export function deselectEditorOnCanvasMouseDown(
  event: ReactMouseEvent<HTMLElement>,
  editor: PlateEditor,
  onDeselect?: () => void,
) {
  const target = event.target as HTMLElement | null;
  if (target?.closest(INTERACTIVE_CANVAS_SELECTOR)) {
    return;
  }
  if (editor.selection && !editor.api.isCollapsed()) {
    editor.tf.deselect();
    onDeselect?.();
    refreshBlurredSelection(editor);
  }
}

/**
 * Creates Wale's standard Plate editor instance, wires blurred-selection
 * tracking, and exposes `window.waleEditor` in non-production builds.
 */
export function useWaleEditor({
  initialValue,
  onSelectionTextChange,
}: {
  initialValue: Value;
  onSelectionTextChange?: (text: string | undefined) => void;
}) {
  const editor = usePlateEditor({
    plugins: waleEditorPlugins,
    value: initialValue,
    nodeId: {
      filterText: true,
    },
  });

  useEffect(() => {
    if (process.env.NODE_ENV !== "production") {
      window.waleEditor = editor;
    }
    return () => {
      if (window.waleEditor === editor) {
        delete window.waleEditor;
      }
    };
  }, [editor]);

  const handleSelectionChange = useCallback(() => {
    if (onSelectionTextChange) {
      if (!editor.selection || editor.api.isCollapsed()) {
        onSelectionTextChange(undefined);
      } else {
        const text = editor.api.string(editor.selection).trim();
        onSelectionTextChange(text.length > 0 ? text : undefined);
      }
    }
    refreshBlurredSelection(editor);
  }, [editor, onSelectionTextChange]);

  return { editor, handleSelectionChange };
}

export function WaleEditor({
  editor,
  readOnly,
  onChange,
  onSelectionChange,
}: {
  editor: PlateEditor;
  readOnly: boolean;
  onChange: (value: Value) => void;
  onSelectionChange?: () => void;
}) {
  return (
    <Plate
      editor={editor}
      readOnly={readOnly}
      onValueChange={({ value }) => onChange(value)}
      onSelectionChange={onSelectionChange}
    >
      <LinkPopoverProvider>
        {!readOnly && <FloatingToolbar />}
        <PlateContent
          data-testid="plate-editor"
          placeholder="Start writing..."
          autoCorrect="off"
          autoCapitalize="off"
          className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
        />
      </LinkPopoverProvider>
    </Plate>
  );
}

/**
 * Shared editable essay paper surface used by both the primary document editor
 * (`/d/[docId]`) and the feedback side-by-side workspace (`/d/[docId]/feedback`).
 *
 * Renders the paper sheet, `WaleEditor`, and `BlurredSelectionOverlay`. Set
 * `inheritCommentContext` when rendered inside a `CommentInteractionProvider`
 * (like the main editor with its margin comment rail); omit it to hide all
 * comment highlights and the Comment toolbar button while preserving marks.
 */
export function WaleDocumentPaper({
  editor,
  readOnly,
  onChange,
  onSelectionChange,
  inheritCommentContext = false,
  paperRef: externalPaperRef,
  layoutVersion = 0,
  paperClassName,
  testId = "editor-paper",
  topRightControl,
  contentOverride,
  overlay,
}: {
  editor: PlateEditor;
  readOnly: boolean;
  onChange: (value: Value) => void;
  onSelectionChange?: () => void;
  inheritCommentContext?: boolean;
  paperRef?: RefObject<HTMLDivElement | null>;
  layoutVersion?: number;
  paperClassName?: string;
  testId?: string;
  topRightControl?: ReactNode;
  contentOverride?: ReactNode;
  overlay?: ReactNode;
}) {
  const internalPaperRef = useRef<HTMLDivElement>(null);
  const paperRef = externalPaperRef ?? internalPaperRef;

  const paper = (
    <div
      ref={paperRef}
      data-testid={testId}
      className={cn("paper relative min-w-0 flex-1", paperClassName)}
    >
      {topRightControl}
      {contentOverride ?? (
        <>
          <WaleEditor
            editor={editor}
            readOnly={readOnly}
            onChange={onChange}
            onSelectionChange={onSelectionChange}
          />
          <BlurredSelectionOverlay
            editor={editor}
            paperRef={paperRef}
            layoutVersion={layoutVersion}
          />
          {overlay}
        </>
      )}
    </div>
  );

  if (inheritCommentContext) {
    return paper;
  }

  return (
    <CommentInteractionProvider value={HIDDEN_COMMENTS_INTERACTION}>
      {paper}
    </CommentInteractionProvider>
  );
}
