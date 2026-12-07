"use client";

import { PathApi, type SlateEditor } from "platejs";
import {
  type AssetMetadata,
  MAX_IMAGE_UPLOAD_BYTES,
} from "./types";

const ALLOWED_IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i;

/**
 * Extracts image files from a browser `DataTransfer` (drag-and-drop or paste).
 * Checks both `items` and `files` cleanly without duplicating entries.
 */
export function extractImageFilesFromDataTransfer(
  data: DataTransfer | null | undefined,
): File[] {
  if (!data) return [];
  const files: File[] = [];

  if (data.files && data.files.length > 0) {
    for (let i = 0; i < data.files.length; i++) {
      const file = data.files[i];
      if (!file) continue;
      if (
        file.type.startsWith("image/") ||
        ALLOWED_IMAGE_EXT_RE.test(file.name)
      ) {
        files.push(file);
      }
    }
    return files;
  }

  if (data.items && data.items.length > 0) {
    for (let i = 0; i < data.items.length; i++) {
      const item = data.items[i];
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (!file) continue;
      if (
        file.type.startsWith("image/") ||
        ALLOWED_IMAGE_EXT_RE.test(file.name)
      ) {
        files.push(file);
      }
    }
  }

  return files;
}

/** Uploads a single image file to `POST /api/assets` and returns its immutable metadata. */
export async function uploadImageFile(
  file: File,
  signal?: AbortSignal,
): Promise<AssetMetadata> {
  if (file.size === 0) {
    throw new Error("Image file is empty.");
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    throw new Error(
      `Image exceeds the ${Math.floor(MAX_IMAGE_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.`,
    );
  }

  const formData = new FormData();
  formData.append("file", file, file.name || "image.png");

  const res = await fetch("/api/assets", {
    method: "POST",
    body: formData,
    signal,
  });

  const payload = (await res.json().catch(() => null)) as {
    asset?: AssetMetadata;
    error?: string;
  } | null;

  if (!res.ok || !payload?.asset) {
    throw new Error(payload?.error || "Failed to upload image.");
  }

  return payload.asset;
}

function createClientBlockId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().slice(0, 10);
  }
  return Math.random().toString(36).slice(2, 12);
}

/**
 * Returns the top-level block ID at the current editor selection, if any, so
 * an async upload can still insert directly after the intended block even if
 * the user keeps typing elsewhere while the upload completes.
 */
export function getActiveTopLevelBlockId(editor: SlateEditor): string | null {
  const index = editor.selection?.focus.path[0];
  if (typeof index !== "number") return null;
  const block = editor.children[index] as { id?: unknown } | undefined;
  return typeof block?.id === "string" && block.id.length > 0 ? block.id : null;
}

/**
 * Atomically inserts a completed `img` block into the Plate editor (1 undo step)
 * using only persisted server metadata—never `blob:` or `data:` URLs.
 */
export function insertUploadedImageBlock(
  editor: SlateEditor,
  asset: AssetMetadata,
  targetBlockId?: string | null,
): string {
  let insertIndex = editor.children.length;

  if (targetBlockId) {
    const foundIndex = editor.children.findIndex(
      (node) => (node as { id?: unknown }).id === targetBlockId,
    );
    if (foundIndex !== -1) {
      insertIndex = foundIndex + 1;
    }
  } else if (editor.selection) {
    insertIndex = editor.selection.focus.path[0] + 1;
  }

  insertIndex = Math.max(0, Math.min(insertIndex, editor.children.length));

  // If the target block is an empty paragraph and we're inserting right after it,
  // replace that empty paragraph instead of leaving an extra blank line above.
  let replaceEmptyAt: number | null = null;
  if (insertIndex > 0) {
    const prevBlock = editor.children[insertIndex - 1] as {
      type?: unknown;
      listStyleType?: unknown;
      children?: Array<{ text?: unknown }>;
    };
    if (
      prevBlock?.type === "p" &&
      !prevBlock.listStyleType &&
      Array.isArray(prevBlock.children) &&
      prevBlock.children.length === 1 &&
      prevBlock.children[0]?.text === ""
    ) {
      replaceEmptyAt = insertIndex - 1;
    }
  }

  const imageBlockId = createClientBlockId();
  const imageNode = {
    id: imageBlockId,
    type: "img",
    assetId: asset.id,
    alt: "",
    caption: "",
    width: asset.width,
    height: asset.height,
    children: [{ text: "" }],
  };

  editor.tf.withoutNormalizing(() => {
    const targetPath =
      replaceEmptyAt !== null ? [replaceEmptyAt] : [insertIndex];

    if (replaceEmptyAt !== null) {
      editor.tf.removeNodes({ at: [replaceEmptyAt] });
    }

    editor.tf.insertNodes(imageNode, { at: targetPath });

    // Ensure there is always a trailing paragraph after the image if inserted at the end.
    const nextPath = PathApi.next(targetPath);
    if (nextPath[0] >= editor.children.length) {
      editor.tf.insertNodes(
        {
          id: createClientBlockId(),
          type: "p",
          children: [{ text: "" }],
        },
        { at: nextPath },
      );
    }
  });

  return imageBlockId;
}
