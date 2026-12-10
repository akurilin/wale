"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { ArrowDownWideNarrow, Download, Pencil, Plus, Trash2 } from "lucide-react";
import type { DocumentSummary, ListedDocument } from "@/lib/document/storage";

const SORT_KEY = "wale:documentSort";
const sortLabels = {
  modified: "Last modified",
  published: "Publication date",
  created: "Date created",
  title: "Title A–Z",
  reverse: "Title Z–A",
};
type SortOrder = keyof typeof sortLabels;

function sortDocuments(docs: ListedDocument[], order: SortOrder) {
  const byTitle = (a: ListedDocument, b: ListedDocument) =>
    a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
  const timestamp = (doc: ListedDocument) => {
    if (order === "created") return Date.parse(doc.createdAt);
    if (order === "published") {
      return doc.publicationDate ? Date.parse(doc.publicationDate) : -Infinity;
    }
    return Date.parse(doc.modifiedAt);
  };
  return [...docs].sort((a, b) => {
    if (order === "title") return byTitle(a, b);
    if (order === "reverse") return byTitle(b, a);
    return timestamp(b) - timestamp(a) || byTitle(a, b);
  });
}

/**
 * Left-side document list. Each document is identified by a stable random ID
 * while its display title can be renamed freely inline — via either the hover
 * rename button or double-clicking the title — without changing the URL.
 */
export function FileExplorer({
  activeDocId,
  saved = true,
  publicationDate,
  onSelectDoc,
  onRenameActive,
  onBeforeDeleteActive,
  onDeletedActive,
}: {
  activeDocId: string | null;
  saved?: boolean;
  publicationDate?: string;
  onSelectDoc: (docId: string | null) => void;
  onRenameActive?: (newTitle: string) => void;
  onBeforeDeleteActive?: () => Promise<void>;
  onDeletedActive?: (nextDocId: string | null) => void;
}) {
  const [docs, setDocs] = useState<ListedDocument[]>([]);
  const [order, setOrder] = useState<SortOrder>("modified");
  const sortedDocs = sortDocuments(
    docs.map(doc => doc.id === activeDocId ? { ...doc, publicationDate: publicationDate ?? null } : doc),
    order,
  );

  useEffect(() => {
    const stored = localStorage.getItem(SORT_KEY);
    if (stored && Object.hasOwn(sortLabels, stored)) setOrder(stored as SortOrder);
  }, []);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);

  const fetchDocs = useCallback(async () => {
    try {
      const res = await fetch("/api/files");
      if (res.ok) {
        const body = (await res.json()) as { files: ListedDocument[] };
        setDocs(body.files);
      }
    } catch {
      // Silently skip failed fetches
    }
  }, []);

  // Refresh after a save and when returning from an external import.
  useEffect(() => {
    if (saved) void fetchDocs();
    window.addEventListener("focus", fetchDocs);
    return () => window.removeEventListener("focus", fetchDocs);
  }, [activeDocId, saved, fetchDocs]);

  useEffect(() => {
    if (renamingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingId]);

  const handleCreate = async () => {
    try {
      const res = await fetch("/api/files", {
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
    setDeleteError(null);
    try {
      const res = await fetch(`/api/files?${params}`, { method: "DELETE" });
      if (!res.ok) throw new Error(res.statusText);
    } catch {
      setDeleteError(`Couldn’t delete “${doc.title}”. Try again.`);
      return;
    }

    const remaining = sortedDocs.filter((d) => d.id !== doc.id);
    setDocs(remaining);
    if (isDeletingActive) {
      const selectNext = onDeletedActive ?? onSelectDoc;
      selectNext(remaining[0]?.id ?? null);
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

    try {
      await fetch("/api/files", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: targetId, title: trimmed }),
      });
    } catch {
      // Fetch the stored title below to roll back a failed rename.
    }
    await fetchDocs();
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
        <label
          className="relative ml-auto mr-1 rounded p-1 text-muted-foreground hover:bg-accent focus-within:ring-2 focus-within:ring-ring"
          title={`Sort by ${sortLabels[order]}`}
        >
          <ArrowDownWideNarrow className="size-3.5" aria-hidden="true" />
          <select
            aria-label="Sort documents"
            className="absolute inset-0 w-full cursor-pointer opacity-0"
            value={order}
            onChange={(event) => {
              const next = event.target.value as SortOrder;
              setOrder(next);
              localStorage.setItem(SORT_KEY, next);
            }}
          >
            {Object.entries(sortLabels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </label>
        <button
          onClick={handleCreate}
          className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-accent-foreground"
          title="New document"
        >
          <Plus className="size-3.5" />
          New
        </button>
      </div>
      {deleteError && (
        <p role="alert" className="px-3 py-2 text-sm break-words text-destructive">
          {deleteError}
        </p>
      )}
      <div className="flex-1 overflow-y-auto py-1">
        {sortedDocs.map((doc) => {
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
          href="/api/export"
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
