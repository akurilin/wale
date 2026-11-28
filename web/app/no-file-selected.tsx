"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { FileExplorer } from "@/components/file-explorer";
import type { DocumentSummary } from "@/lib/document/storage";

const LAST_DOC_KEY = "wale:lastOpenedDocId";

/**
 * Shown when no valid document ID is active.
 * - `autoResolve=true` (default): reopens the last opened document ID from
 *   localStorage, falls back to the first available document, or shows the
 *   empty state.
 * - `autoResolve=false`: skips auto-resolution (used for invalid/missing IDs).
 */
export function NoFileSelected({
  useTempStorage,
  autoResolve = true,
}: {
  useTempStorage: boolean;
  autoResolve?: boolean;
}) {
  const router = useRouter();
  const [resolved, setResolved] = useState(!autoResolve);

  const navigateToDoc = (targetId: string) => {
    const params = new URLSearchParams({ doc: targetId });
    if (useTempStorage) params.set("tmp", "true");
    router.replace(`/?${params.toString()}`);
  };

  useEffect(() => {
    if (!autoResolve) return;

    let cancelled = false;

    async function resolve() {
      const lastDocId = localStorage.getItem(LAST_DOC_KEY);

      const params = new URLSearchParams();
      if (useTempStorage) params.set("tmp", "true");

      try {
        const res = await fetch(`/api/files?${params.toString()}`);
        if (res.ok) {
          const { files } = (await res.json()) as { files: DocumentSummary[] };

          if (cancelled) return;

          if (lastDocId && files.some((f) => f.id === lastDocId)) {
            navigateToDoc(lastDocId);
            return;
          }

          if (files.length > 0) {
            navigateToDoc(files[0].id);
            return;
          }
        }
      } catch {
        // Fall through to empty state
      }

      if (!cancelled) setResolved(true);
    }

    resolve();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useTempStorage, autoResolve]);

  const handleSelectDoc = (targetId: string | null) => {
    if (targetId) navigateToDoc(targetId);
  };

  if (!resolved) return null;

  return (
    <div className="flex h-screen">
      <div className="w-[220px] border-r border-border">
        <FileExplorer
          activeDocId={null}
          useTempStorage={useTempStorage}
          onSelectDoc={handleSelectDoc}
        />
      </div>
      <div className="flex-1 bg-gray-50" />
      <div className="w-[400px] border-l border-border" />
    </div>
  );
}
