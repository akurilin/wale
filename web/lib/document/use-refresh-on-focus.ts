"use client";

import { useEffect } from "react";

const FOCUS_SETTLE_MS = 250;

// Reconcile external tool writes when the writer returns to this tab.
export function useRefreshOnFocus(refresh: () => Promise<void>) {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const visible = () => {
      // A tab switch can emit both events. Read once after the last visible event.
      clearTimeout(timer);
      if (document.hidden) return;
      timer = setTimeout(() => {
        void refresh().catch(() => {
          /* Retry on the next focus. */
        });
      }, FOCUS_SETTLE_MS);
    };
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [refresh]);
}
