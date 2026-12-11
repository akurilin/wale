"use client";

import { useEffect } from "react";

// Reconcile external tool writes when the writer returns to this tab.
export function useRefreshOnFocus(refresh: () => Promise<void>) {
  useEffect(() => {
    const visible = () => {
      if (!document.hidden)
        void refresh().catch(() => {
          /* Retry on the next focus. */
        });
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
}
