"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import type { DocumentSummary } from "@/lib/document/storage";

/**
 * Left-side document list. Each document is identified by a stable random ID
 * while its display title can be renamed freely inline — via either the hover
 * rename button or double-clicking the title — without changing the URL.
 */
export function FileExplorer({
  activeDocId,
  useTempStorage,
  onSelectDoc,
  onRenameActive,
  onBeforeDeleteActive,
  onDeletedActive,
}: {
  activeDocId: string | null;
  useTempStorage: boolean;
  onSelectDoc: (docId: string | null) => void;
  onRenameActive?: (newTitle: string) => void;
  onBeforeDeleteActive?: () => Promise<void>;
  onDeletedActive?: (nextDocId: string | null) => void;
}) {
  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const fetchDocs = useCallback(async () => {
    const params = new URLSearchParams();
    if (useTempStorage) params.set("tmp", "true");
    try {
      const res = await fetch(`/api/files?${params.toString()}`);
      if (res.ok) {
        const body = (await res.json()) as { files: DocumentSummary[] };
        setDocs(body.files);
      }
    } catch {
      // Silently skip failed fetches
    }
  }, [useTempStorage]);

  useEffect(() => {
    let cancelled = false;
    const params = new URLSearchParams();
    if (useTempStorage) params.set("tmp", "true");
    fetch(`/api/files?${params.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { files: DocumentSummary[] } | null) => {
        if (!cancelled && body?.files) setDocs(body.files);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [useTempStorage]);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  const handleCreate = async () => {
    const params = new URLSearchParams();
    if (useTempStorage) params.set("tmp", "true");
    try {
      const res = await fetch(`/api/files?${params.toString()}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const body = (await res.json()) as { file: DocumentSummary };
        await fetchDocs();
        onSelectDoc(body.file.id);
      }
    } catch {
      // Silently skip failed creates
    }
  };

  const handleDelete = async (doc: DocumentSummary) => {
    if (!window.confirm(`Delete "${doc.title}"?`)) return;

    const isDeletingActive = doc.id === activeDocId;
    if (isDeletingActive && onBeforeDeleteActive) {
      // Best-effort flush before soft-deleting so the latest prose is preserved.
      await onBeforeDeleteActive().catch(() => {});
    }

    const params = new URLSearchParams({ id: doc.id });
    if (useTempStorage) params.set("tmp", "true");
    try {
      const res = await fetch(`/api/files?${params.toString()}`, {
        method: "DELETE",
      });
      if (res.ok) {
        const remaining = docs.filter((d) => d.id !== doc.id);
        setDocs(remaining);
        if (isDeletingActive) {
          const nextId = remaining.length > 0 ? remaining[0].id : null;
          if (onDeletedActive) {
            onDeletedActive(nextId);
          } else {
            onSelectDoc(nextId);
          }
        }
      }
    } catch {
      // Silently skip failed deletes
    }
  };

  const startRename = (doc: DocumentSummary) => {
    setRenamingId(doc.id);
    setRenameValue(doc.title);
  };

  const cancelRename = () => {
    setRenamingId(null);
    setRenameValue("");
  };

  const commitRename = async () => {
    if (!renamingId) return;

    const current = docs.find((d) => d.id === renamingId);
    const trimmed = renameValue.trim();

    if (!trimmed || (current && trimmed === current.title)) {
      cancelRename();
      return;
    }

    const targetId = renamingId;
    // Optimistically update the title right away; URL and editor stay untouched.
    setDocs((prev) =>
      prev.map((d) => (d.id === targetId ? { ...d, title: trimmed } : d)),
    );
    if (targetId === activeDocId) {
      onRenameActive?.(trimmed);
    }
    cancelRename();

    const params = new URLSearchParams();
    if (useTempStorage) params.set("tmp", "true");

    try {
      const res = await fetch(`/api/files?${params.toString()}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: targetId, title: trimmed }),
      });
      if (!res.ok) {
        await fetchDocs();
      }
    } catch {
      await fetchDocs();
    }
  };

  const handleRenameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelRename();
    } else if (e.key === "Enter") {
      e.preventDefault();
      commitRename();
    }
  };

  return (
    <div className="flex h-full flex-col" data-testid="file-explorer">
      <div className="flex items-center justify-between border-b border-border px-3 py-2">
        <span className="text-sm font-medium text-foreground">Documents</span>
        <button
          onClick={handleCreate}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          title="New document"
        >
          <Plus className="size-3.5" />
          New
        </button>
      </div>
      <div className="flex-1 overflow-y-auto py-1">
        {docs.map((doc) => {
          const isActive = doc.id === activeDocId;
          const isRenaming = renamingId === doc.id;

          return (
            <div
              key={doc.id}
              data-doc-id={doc.id}
              data-active={isActive}
              className={`group flex items-center gap-1 px-3 py-1.5 text-sm ${
                isActive
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
            >
              {isRenaming ? (
                <input
                  ref={renameInputRef}
                  type="text"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={handleRenameKeyDown}
                  className="min-w-0 flex-1 rounded border border-ring bg-background px-1.5 py-0.5 text-sm max-lg:text-base text-foreground outline-none"
                  aria-label="Rename document"
                />
              ) : (
                <>
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer truncate text-left max-lg:py-2"
                    onClick={() => onSelectDoc(doc.id)}
                    onDoubleClick={(e) => {
                      e.preventDefault();
                      startRename(doc);
                    }}
                    title={doc.title}
                  >
                    {doc.title}
                  </button>
                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 max-lg:opacity-100 max-lg:[&_button]:size-9 max-lg:[&_button]:grid max-lg:[&_button]:place-items-center transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        startRename(doc);
                      }}
                      className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-background/80 hover:text-foreground"
                      title={`Rename ${doc.title}`}
                      aria-label={`Rename ${doc.title}`}
                    >
                      <Pencil className="size-3" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDelete(doc);
                      }}
                      className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-background/80 hover:text-destructive"
                      title={`Delete ${doc.title}`}
                      aria-label={`Delete ${doc.title}`}
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <div className="border-t border-border px-3 py-2">
        <a
          href={useTempStorage ? "/api/export?tmp=true" : "/api/export"}
          download
          data-testid="export-all-button"
          className="inline-flex w-full cursor-pointer items-center justify-center gap-1.5 rounded px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          title="Download all documents as Markdown + JSON (.zip)"
        >
          <Download className="size-3.5" aria-hidden="true" />
          Export backup (.zip)
        </a>
      </div>
    </div>
  );
}
