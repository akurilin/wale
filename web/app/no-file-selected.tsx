"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AppTopBar } from "@/components/app-top-bar";
import { AppUpdateBanner } from "@/components/app-update-banner";
import { FileExplorer } from "@/components/file-explorer";
import type { DocumentSummary } from "@/lib/document/storage";
import { useAppUpdate } from "@/lib/use-app-update";
import { cn } from "@/lib/utils";

const LAST_DOC_KEY = "wale:lastOpenedDocId";

/**
 * Shown when no valid document ID is active.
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
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const updateRequired = useAppUpdate();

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
    <div className="flex h-dvh flex-col">
      <AppTopBar
        leftOpen={leftOpen}
        rightOpen={rightOpen}
        onToggleLeft={() => setLeftOpen((v) => !v)}
        onToggleRight={() => setRightOpen((v) => !v)}
        editingLocked={updateRequired}
      />
      {updateRequired && <AppUpdateBanner />}
      <div className="flex min-h-0 flex-1">
        {leftOpen && (
          <div
            inert={updateRequired}
            className={cn(
              "w-[220px] max-lg:w-full shrink-0 border-r border-border bg-sidebar",
              updateRequired && "opacity-60",
            )}
          >
            <FileExplorer
              activeDocId={null}
              useTempStorage={useTempStorage}
              onSelectDoc={handleSelectDoc}
            />
          </div>
        )}
        <div className="wale-canvas flex-1" />
        {rightOpen && (
          <div className="max-lg:hidden w-[360px] shrink-0 border-l border-border bg-background" />
        )}
      </div>
    </div>
  );
}
