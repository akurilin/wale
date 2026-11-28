"use client";

import type { Editor } from "@tiptap/react";
import { useEffect, useRef } from "react";
import { getDocumentApiUrl, saveDocumentToApi } from "./api";
import { canonicalJsonString } from "./canonical-json";

const POLL_INTERVAL_MS = 1000;

/**
 * Keeps the browser editor synchronized with the stored document.
 * The hook is responsible for the initial load, manual save shortcuts, and a
 * lightweight polling loop so assistant edits and other external writes show up
 * without a page refresh.
 *
 * `lastContentRef` holds the last known server state in key-sorted form.
 * Postgres returns keys in its own order, so comparing raw response text would
 * treat every just-saved document as an external change and reload the editor,
 * wiping anything typed since the save.
 */
export function useDocumentSync(
  editor: Editor | null,
  filename: string,
  useTempStorage: boolean,
): void {
  const lastContentRef = useRef<string | null>(null);

  // Initial load
  useEffect(() => {
    if (!editor) return;

    let cancelled = false;
    lastContentRef.current = null;
    fetch(getDocumentApiUrl(filename, useTempStorage))
      .then((res) => {
        if (!res.ok) throw new Error(`GET failed: ${res.status}`);
        return res.text();
      })
      .then((raw) => {
        if (cancelled) return;
        if (lastContentRef.current !== null) return;
        const doc = JSON.parse(raw);
        lastContentRef.current = canonicalJsonString(doc);
        editor.commands.setContent(doc);
      })
      .catch((err) => console.error("Document load failed:", err));

    return () => {
      cancelled = true;
    };
  }, [editor, filename, useTempStorage]);

  // Cmd+S / Ctrl+S save
  useEffect(() => {
    if (!editor) return;

    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "s") {
        e.preventDefault();
        const content = editor.getJSON();
        lastContentRef.current = canonicalJsonString(content);
        saveDocumentToApi(filename, useTempStorage, content).catch((err) =>
          console.error("Document save failed:", err),
        );
      }
    };

    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [editor, filename, useTempStorage]);

  // Poll for external changes
  useEffect(() => {
    if (!editor) return;

    const interval = setInterval(async () => {
      try {
        const res = await fetch(getDocumentApiUrl(filename, useTempStorage));
        if (!res.ok) return;
        const doc = JSON.parse(await res.text());
        const canonical = canonicalJsonString(doc);
        if (canonical !== lastContentRef.current) {
          lastContentRef.current = canonical;
          editor.commands.setContent(doc);
        }
      } catch {
        // Silently skip failed polls
      }
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [editor, filename, useTempStorage]);
}
