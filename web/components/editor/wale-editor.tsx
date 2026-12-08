"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactNode,
  type RefObject,
} from "react";
import { ImagePlus, Loader2, X } from "lucide-react";
import type { Value } from "platejs";
import {
  Plate,
  PlateContent,
  type PlateEditor,
  usePlateEditor,
} from "platejs/react";
import {
  extractImageFilesFromDataTransfer,
  getActiveTopLevelBlockId,
  insertUploadedImageBlock,
  uploadImageFile,
} from "@/lib/assets/client";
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
import { FootnotePopoverProvider } from "./footnote-popover";
import { registerEditorImageHandler } from "./image-upload-context";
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
  '[data-testid="plate-editor"], [data-testid^="comment-bubble-"], [data-testid="draft-comment-bubble"], [data-testid="floating-toolbar"], [data-testid="link-popover"], [data-testid="link-preview-bar"], [data-testid="footnote-popover"], [data-testid="page-width-toggle"], [data-testid="image-upload-status"]';

type PendingImageUpload = {
  id: string;
  filename: string;
  previewUrl: string;
  status: "uploading" | "error";
  error?: string;
};

function hasFileDragPayload(e: ReactDragEvent): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  for (let i = 0; i < types.length; i++) {
    if (types[i] === "Files") return true;
  }
  return false;
}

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
        <FootnotePopoverProvider readOnly={readOnly}>
          {!readOnly && <FloatingToolbar />}
          <PlateContent
            data-testid="plate-editor"
            placeholder="Start writing..."
            autoCorrect="off"
            autoCapitalize="off"
            className="wale-editor min-h-[calc(100vh-12rem)] outline-none"
          />
        </FootnotePopoverProvider>
      </LinkPopoverProvider>
    </Plate>
  );
}

/**
 * Shared editable essay paper surface used by both the primary document editor
 * (`/d/[docId]`) and the feedback side-by-side workspace (`/d/[docId]/feedback`).
 *
 * Renders the paper sheet, `WaleEditor`, `BlurredSelectionOverlay`, and
 * drag-and-drop / clipboard image uploads (kept in client UI state until the
 * server returns a persisted `assetId` so 600ms autosave never writes `blob:`
 * URLs or broken placeholders).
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
  uploadSessionKey,
  waitForUploadsRef,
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
  /** Changing this key (e.g. switching documents) aborts pending uploads. */
  uploadSessionKey?: string;
  /** Optional ref populated with a function that awaits all in-flight uploads. */
  waitForUploadsRef?: MutableRefObject<(() => Promise<void>) | null>;
}) {
  const internalPaperRef = useRef<HTMLDivElement>(null);
  const paperRef = externalPaperRef ?? internalPaperRef;

  const [isDragOver, setIsDragOver] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingImageUpload[]>(
    [],
  );

  const dragDepthRef = useRef(0);
  const readOnlyRef = useRef(readOnly);
  const sessionKeyRef = useRef(uploadSessionKey);
  const activePromisesRef = useRef<Set<Promise<void>>>(new Set());
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const previewUrlsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);

  // Abort in-flight uploads and clean up preview URLs on document switch or unmount.
  useEffect(() => {
    sessionKeyRef.current = uploadSessionKey;
    const controllers = abortControllersRef.current;
    const previews = previewUrlsRef.current;

    return () => {
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      for (const url of previews.values()) {
        URL.revokeObjectURL(url);
      }
      previews.clear();
      setPendingUploads([]);
    };
  }, [uploadSessionKey]);

  const dismissUpload = useCallback((uploadId: string) => {
    const controller = abortControllersRef.current.get(uploadId);
    if (controller) {
      controller.abort();
      abortControllersRef.current.delete(uploadId);
    }
    const url = previewUrlsRef.current.get(uploadId);
    if (url) {
      URL.revokeObjectURL(url);
      previewUrlsRef.current.delete(uploadId);
    }
    setPendingUploads((prev) => prev.filter((item) => item.id !== uploadId));
  }, []);

  const enqueueImageFiles = useCallback(
    (files: File[]) => {
      if (readOnlyRef.current || files.length === 0) return;

      const capturedSession = sessionKeyRef.current;
      let targetBlockId = getActiveTopLevelBlockId(editor);

      const batchPromise = (async () => {
        for (const file of files) {
          if (sessionKeyRef.current !== capturedSession || readOnlyRef.current) {
            break;
          }

          const uploadId =
            typeof crypto !== "undefined" &&
            typeof crypto.randomUUID === "function"
              ? crypto.randomUUID()
              : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
          const previewUrl = URL.createObjectURL(file);
          const controller = new AbortController();

          abortControllersRef.current.set(uploadId, controller);
          previewUrlsRef.current.set(uploadId, previewUrl);

          setPendingUploads((prev) => [
            ...prev,
            {
              id: uploadId,
              filename: file.name || "image",
              previewUrl,
              status: "uploading",
            },
          ]);

          try {
            const asset = await uploadImageFile(file, controller.signal);
            if (
              controller.signal.aborted ||
              sessionKeyRef.current !== capturedSession ||
              readOnlyRef.current
            ) {
              continue;
            }

            const insertedBlockId = insertUploadedImageBlock(
              editor,
              asset,
              targetBlockId,
            );
            targetBlockId = insertedBlockId;

            abortControllersRef.current.delete(uploadId);
            const url = previewUrlsRef.current.get(uploadId);
            if (url) {
              URL.revokeObjectURL(url);
              previewUrlsRef.current.delete(uploadId);
            }
            setPendingUploads((prev) =>
              prev.filter((item) => item.id !== uploadId),
            );
          } catch (err) {
            abortControllersRef.current.delete(uploadId);
            if (controller.signal.aborted) {
              continue;
            }
            const message =
              err instanceof Error ? err.message : "Failed to upload image.";
            setPendingUploads((prev) =>
              prev.map((item) =>
                item.id === uploadId
                  ? { ...item, status: "error", error: message }
                  : item,
              ),
            );
          }
        }
      })();

      activePromisesRef.current.add(batchPromise);
      void batchPromise.finally(() => {
        activePromisesRef.current.delete(batchPromise);
      });
    },
    [editor],
  );

  // Register clipboard paste handoff so `WalePastePlugin.insertData` uses this exact pipeline.
  useEffect(() => {
    if (readOnly || contentOverride) return;
    return registerEditorImageHandler(editor, enqueueImageFiles);
  }, [contentOverride, editor, enqueueImageFiles, readOnly]);

  // Expose an awaiter so Share / Export can finish any in-flight upload first.
  useEffect(() => {
    if (!waitForUploadsRef) return;
    waitForUploadsRef.current = async () => {
      while (activePromisesRef.current.size > 0) {
        await Promise.allSettled(Array.from(activePromisesRef.current));
      }
    };
    return () => {
      waitForUploadsRef.current = null;
    };
  }, [waitForUploadsRef]);

  const handleDragEnter = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (readOnly || contentOverride || !hasFileDragPayload(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDragOver(true);
    },
    [contentOverride, readOnly],
  );

  const handleDragOver = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (readOnly || contentOverride || !hasFileDragPayload(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    },
    [contentOverride, readOnly],
  );

  const handleDragLeave = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      if (readOnly || contentOverride || !hasFileDragPayload(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragOver(false);
      }
    },
    [contentOverride, readOnly],
  );

  const handleDrop = useCallback(
    (e: ReactDragEvent<HTMLDivElement>) => {
      dragDepthRef.current = 0;
      setIsDragOver(false);
      if (readOnly || contentOverride) return;

      const imageFiles = extractImageFilesFromDataTransfer(e.dataTransfer);
      if (imageFiles.length === 0) return;

      e.preventDefault();
      e.stopPropagation();
      enqueueImageFiles(imageFiles);
    },
    [contentOverride, enqueueImageFiles, readOnly],
  );

  const paper = (
    <div
      ref={paperRef}
      data-testid={testId}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={cn(
        "paper relative min-w-0 flex-1 transition-shadow",
        isDragOver && "ring-2 ring-[#129472]/50 ring-dashed",
        paperClassName,
      )}
    >
      {topRightControl}
      {isDragOver && !readOnly && !contentOverride && (
        <div
          data-testid="image-drop-overlay"
          className="pointer-events-none absolute inset-3 z-30 flex items-center justify-center rounded-xl border-2 border-dashed border-[#129472]/60 bg-[#F2FBF8]/80 backdrop-blur-[1px]"
        >
          <div className="flex items-center gap-2 rounded-lg border border-[#129472]/30 bg-background/95 px-4 py-2 text-sm font-medium text-[#0E7A5E] shadow-sm">
            <ImagePlus className="size-4" aria-hidden="true" />
            <span>Drop image to insert</span>
          </div>
        </div>
      )}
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
      {pendingUploads.length > 0 && (
        <div
          data-testid="image-upload-status"
          className="sticky bottom-4 z-30 mt-4 flex flex-col gap-2"
        >
          {pendingUploads.map((item) => (
            <div
              key={item.id}
              data-testid={
                item.status === "error"
                  ? "image-upload-error"
                  : "image-upload-pending"
              }
              className={cn(
                "flex items-center gap-3 rounded-lg border px-3 py-2 text-xs shadow-md backdrop-blur",
                item.status === "error"
                  ? "border-destructive/40 bg-destructive/5 text-destructive"
                  : "border-border bg-background/95 text-foreground",
              )}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.previewUrl}
                alt=""
                className="size-9 shrink-0 rounded object-cover"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{item.filename}</p>
                {item.status === "uploading" ? (
                  <p className="flex items-center gap-1.5 text-muted-foreground">
                    <Loader2
                      className="size-3 animate-spin"
                      aria-hidden="true"
                    />
                    <span>Uploading image…</span>
                  </p>
                ) : (
                  <p className="text-destructive">{item.error}</p>
                )}
              </div>
              <button
                type="button"
                onClick={() => dismissUpload(item.id)}
                aria-label={
                  item.status === "uploading"
                    ? "Cancel image upload"
                    : "Dismiss upload error"
                }
                className="flex size-6 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-accent"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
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
