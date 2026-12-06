"use client";

import { useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";

const POLL_INTERVAL_MS = 60_000;
const CLIENT_APP_VERSION = process.env.NEXT_PUBLIC_APP_VERSION?.trim() || null;

/**
 * Polls `/api/version` while the tab is visible and displays a persistent,
 * non-dismissible toast whenever the running server reports a newer build
 * version than the one this tab loaded with. Only clears when the user reloads.
 */
export function VersionUpdateToast() {
  const [updateAvailable, setUpdateAvailable] = useState(false);
  const initialVersionRef = useRef<string | null>(CLIENT_APP_VERSION);

  useEffect(() => {
    if (updateAvailable) return;

    let cancelled = false;
    let inFlight = false;

    const checkVersion = async () => {
      if (cancelled || inFlight || document.visibilityState !== "visible") {
        return;
      }
      inFlight = true;
      try {
        const res = await fetch("/api/version", { cache: "no-store" });
        if (!res.ok || cancelled) return;
        const body = (await res.json()) as { version?: unknown };
        const serverVersion =
          typeof body.version === "string" && body.version.trim().length > 0
            ? body.version.trim()
            : null;
        if (!serverVersion) return;

        if (!initialVersionRef.current) {
          initialVersionRef.current = serverVersion;
          return;
        }

        if (serverVersion !== initialVersionRef.current) {
          setUpdateAvailable(true);
        }
      } catch {
        // Ignore transient offline/deploy blip errors
      } finally {
        inFlight = false;
      }
    };

    void checkVersion();

    const interval = setInterval(() => {
      void checkVersion();
    }, POLL_INTERVAL_MS);

    const onReturn = () => {
      if (document.visibilityState === "visible") {
        void checkVersion();
      }
    };

    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [updateAvailable]);

  if (!updateAvailable) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="version-update-toast"
      className="fixed right-4 bottom-4 z-[60] flex max-w-sm items-center gap-3 rounded-xl border border-[#129472]/35 bg-white/98 px-4 py-3 text-sm shadow-lg ring-1 ring-[#129472]/15 backdrop-blur max-sm:inset-x-3 max-sm:right-3 max-sm:bottom-3 max-sm:max-w-none"
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#E3F7F0] text-[#0E7A5E]">
        <RefreshCw className="size-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-[#14202E]">
          New version available
        </p>
        <p className="mt-0.5 text-[11px] leading-snug text-[#54687B]">
          Refresh to load the latest version of Wale.
        </p>
      </div>
      <button
        type="button"
        data-testid="version-update-refresh"
        onClick={() => window.location.reload()}
        className="shrink-0 cursor-pointer rounded-md bg-[#129472] px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-[#0E7A5E]"
      >
        Refresh
      </button>
    </div>
  );
}
