"use client";

import { RefreshCw } from "lucide-react";

/**
 * Shown when the running server has a newer build than this open browser tab.
 * Editing is locked underneath until the user reloads into the new version.
 */
export function AppUpdateBanner() {
  return (
    <div
      role="alert"
      data-testid="app-update-banner"
      className="flex shrink-0 flex-wrap items-center justify-center gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-2 text-sm text-foreground"
    >
      <span>
        A new version of Wale is available. Refresh to continue editing.
      </span>
      <button
        type="button"
        data-testid="app-update-refresh"
        onClick={() => window.location.reload()}
        className="inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-foreground px-2.5 py-1 text-xs font-medium text-background transition-opacity hover:opacity-90"
      >
        <RefreshCw className="size-3.5" aria-hidden="true" />
        Refresh
      </button>
    </div>
  );
}
