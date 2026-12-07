"use client";

import type { SlateEditor } from "platejs";

export type EditorImageFilesHandler = (files: File[]) => void;

const editorImageHandlers = new WeakMap<SlateEditor, EditorImageFilesHandler>();

/**
 * Registers the active image upload callback for a Plate editor instance so
 * clipboard paste inside `WalePastePlugin.insertData` funnels through the
 * exact same pending-upload pipeline as drag-and-drop.
 */
export function registerEditorImageHandler(
  editor: SlateEditor,
  handler: EditorImageFilesHandler,
): () => void {
  editorImageHandlers.set(editor, handler);
  return () => {
    if (editorImageHandlers.get(editor) === handler) {
      editorImageHandlers.delete(editor);
    }
  };
}

export function dispatchEditorImageFiles(
  editor: SlateEditor,
  files: File[],
): boolean {
  const handler = editorImageHandlers.get(editor);
  if (!handler || files.length === 0) return false;
  handler(files);
  return true;
}
