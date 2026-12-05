"use client";

import { useEffect, useState } from "react";
import { APP_VERSION } from "./app-version";

const VERSION_CHECK_INTERVAL_MS = 30_000;

/**
 * Checks `/api/health` on mount, tab focus/visibility return, and a quiet
 * interval. Once the server reports a different build version, latches `true`
 * so the open tab locks editing until the user refreshes.
 */
export function useAppUpdate(): boolean {
  const [updateRequired, setUpdateRequired] = useState(false);

  useEffect(() => {
    if (!APP_VERSION || updateRequired) return;

    let cancelled = false;
    let inFlight = false;

    const check = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok) return;
        const body = (await res.json()) as { version?: unknown };
        if (
          !cancelled &&
          typeof body.version === "string" &&
          body.version.length > 0 &&
          body.version !== APP_VERSION
        ) {
          setUpdateRequired(true);
        }
      } catch {
        // Ignore transient offline or deploy-restart failures.
      } finally {
        inFlight = false;
      }
    };

    void check();

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void check();
      }
    };

    const interval = setInterval(() => {
      if (document.visibilityState === "visible") {
        void check();
      }
    }, VERSION_CHECK_INTERVAL_MS);

    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onReturn);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onReturn);
    };
  }, [updateRequired]);

  return updateRequired;
}
