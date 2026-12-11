"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, KeyRound, RefreshCw } from "lucide-react";
import type { ApiTokenInfo } from "@/lib/auth/api-token";
import { cn } from "@/lib/utils";

const API_TOKEN_ENDPOINT = "/api/settings/api-token";
/** How long the "Copied" confirmation stays on the copy button. */
const COPIED_FEEDBACK_MS = 1500;
/** Trailing token characters left visible so you can tell tokens apart. */
const VISIBLE_TOKEN_SUFFIX = 4;

type RequestState = "idle" | "working" | "error";
type CopyTarget = "token" | "instructions";

const noopSubscribe = () => () => {};

/** Where the Hugo repo keeps the token: a variable in its gitignored `.env`. */
const TOKEN_ENV_VAR = "WALE_API_TOKEN";

/**
 * The note an agent in another repo needs: where Wale is, how to auth, and
 * that the OpenAPI spec describes everything else. Shells don't read `.env`
 * on their own, and agents often run each command in a fresh shell, so the
 * example loads it in the same command as the `curl`.
 */
function buildAgentInstructions(appUrl: string): string {
  return `## Wale (where articles are written)

Articles are drafted in Wale. To download, import, or delete an article, use its
article API with \`Authorization: Bearer $${TOKEN_ENV_VAR}\`. The token is
in this repo's \`.env\`, which shells don't load on their own, so load it in
the same command. The OpenAPI spec lists every call and how to unpack the
result:

\`\`\`sh
set -a; . ./.env; set +a; curl -fsS -H "Authorization: Bearer $${TOKEN_ENV_VAR}" ${appUrl}/api/openapi.json
\`\`\``;
}

function CopyIcon({ copied }: { copied: boolean }) {
  return copied ? (
    <Check className="size-3.5 text-[#129472]" aria-hidden="true" />
  ) : (
    <Copy className="size-3.5" aria-hidden="true" />
  );
}

function maskToken(token: string): string {
  return `wale_pat_••••••••${token.slice(-VISIBLE_TOKEN_SUFFIX)}`;
}

function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/**
 * Settings card for the personal API token an agent uses to list articles and
 * delete articles or transfer Hugo bundles. Generate, copy, rotate. Rotating asks once more
 * because it locks out whatever agent holds the current token.
 */
export function ApiTokenSection({
  initialApiToken,
  appUrl,
}: {
  initialApiToken: ApiTokenInfo | null;
  appUrl: string;
}) {
  const [apiToken, setApiToken] = useState(initialApiToken);
  const [state, setState] = useState<RequestState>("idle");
  const [confirmingRotate, setConfirmingRotate] = useState(false);
  // Which of the two copy buttons last copied, for its "Copied" feedback.
  const [copied, setCopied] = useState<CopyTarget | null>(null);
  // Clipboard refused (permission, insecure context): show the full token
  // so it can be selected by hand instead.
  const [revealed, setRevealed] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedTimer.current), []);

  useEffect(() => {
    if (!confirmingRotate) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.isComposing ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        e.shiftKey
      ) {
        return;
      }
      e.preventDefault();
      if (state !== "working") {
        setConfirmingRotate(false);
        setState("idle");
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [confirmingRotate, state]);

  // Timestamps render in the browser's locale and zone, which the server
  // can't know, so they wait for hydration instead of mismatching it.
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);

  // POST creates the first token (or returns the existing one); PUT rotates.
  const saveToken = async (method: "POST" | "PUT") => {
    setState("working");
    try {
      const res = await fetch(API_TOKEN_ENDPOINT, { method });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { apiToken: ApiTokenInfo };
      setApiToken(body.apiToken);
      setConfirmingRotate(false);
      setRevealed(false);
      setState("idle");
    } catch {
      setState("error");
    }
  };

  const copy = async (what: CopyTarget) => {
    const text =
      what === "token" ? apiToken?.token : buildAgentInstructions(appUrl);
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      if (what === "token") setRevealed(true);
      return;
    }
    clearTimeout(copiedTimer.current);
    setCopied(what);
    copiedTimer.current = setTimeout(() => setCopied(null), COPIED_FEEDBACK_MS);
  };

  const buttonClass =
    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-default disabled:opacity-60";

  return (
    <section aria-labelledby="api-token-heading" className="mt-10">
      <h2
        id="api-token-heading"
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        API Token
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        Agents can list, download, and delete articles. Wale keeps deleted
        articles in the database. Agents can also import new Hugo articles
        without overwriting existing ones. The first download pins the
        article’s Hugo slug and date.
      </p>

      <div
        data-testid="api-token-card"
        className="mt-5 rounded-xl border border-border bg-card p-5 shadow-[0_4px_20px_rgba(38,76,115,0.05)]"
      >
        {apiToken ? (
          <>
            <div className="flex items-center gap-2 max-sm:flex-col max-sm:items-stretch">
              <code
                data-testid="api-token-value"
                className={cn(
                  "min-w-0 flex-1 rounded-md bg-secondary/80 px-3 py-1.5 font-mono text-xs text-foreground",
                  revealed ? "break-all select-all" : "truncate",
                )}
              >
                {revealed ? apiToken.token : maskToken(apiToken.token)}
              </code>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="api-token-copy"
                  onClick={() => void copy("token")}
                  className={buttonClass}
                >
                  <CopyIcon copied={copied === "token"} />
                  {copied === "token" ? "Copied" : "Copy"}
                </button>
                {!confirmingRotate && (
                  <button
                    type="button"
                    data-testid="api-token-rotate"
                    onClick={() => setConfirmingRotate(true)}
                    className={buttonClass}
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    Rotate
                  </button>
                )}
              </div>
            </div>

            {confirmingRotate && (
              <div className="mt-3 flex items-center justify-between gap-3 rounded-md bg-secondary/60 px-3 py-2 text-xs text-foreground max-sm:flex-col max-sm:items-stretch">
                <span>
                  The current token stops working right away. Anything using
                  it needs the new one.
                </span>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingRotate(false);
                      setState("idle");
                    }}
                    className={buttonClass}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="api-token-rotate-confirm"
                    disabled={state === "working"}
                    onClick={() => void saveToken("PUT")}
                    className={cn(
                      buttonClass,
                      "border-[#D44466]/40 text-[#B8334F] hover:bg-[#D44466]/10",
                    )}
                  >
                    {state === "working" ? "Rotating…" : "Rotate token"}
                  </button>
                </div>
              </div>
            )}

            {revealed && (
              <p className="mt-2 text-[11px] text-muted-foreground">
                Couldn&apos;t reach the clipboard. Select the token above and
                copy it by hand.
              </p>
            )}

            {/* Empty line box before hydration keeps the card from jumping. */}
            <p className="mt-3 min-h-[1lh] text-[11px] text-muted-foreground">
              {hydrated && (
                <>
                  Created {formatWhen(apiToken.createdAt)} ·{" "}
                  <span data-testid="api-token-last-used">
                    {apiToken.lastUsedAt
                      ? `Last used ${formatWhen(apiToken.lastUsedAt)}`
                      : "Never used"}
                  </span>
                </>
              )}
            </p>
          </>
        ) : (
          <div className="flex items-center justify-between gap-4 max-sm:flex-col max-sm:items-stretch">
            <span className="text-sm text-muted-foreground">
              No token yet.
            </span>
            <button
              type="button"
              data-testid="api-token-generate"
              disabled={state === "working"}
              onClick={() => void saveToken("POST")}
              className={buttonClass}
            >
              <KeyRound className="size-3.5" aria-hidden="true" />
              {state === "working" ? "Generating…" : "Generate token"}
            </button>
          </div>
        )}

        {state === "error" && (
          <p className="mt-3 text-xs text-[#D44466]">
            Couldn&apos;t save the token. Try again.
          </p>
        )}
      </div>

      <div className="mt-3 px-1 text-xs leading-relaxed text-muted-foreground">
        <div className="flex items-end justify-between gap-3">
          <p>
            Paste this into your Hugo repo&apos;s <code>AGENTS.md</code> and
            put the token in its <code>.env</code> as{" "}
            <code>{TOKEN_ENV_VAR}</code>, so any coding agent working there
            knows where to look:
          </p>
          <button
            type="button"
            data-testid="api-token-copy-instructions"
            onClick={() => void copy("instructions")}
            className={buttonClass}
          >
            <CopyIcon copied={copied === "instructions"} />
            {copied === "instructions" ? "Copied" : "Copy"}
          </button>
        </div>
        <pre
          data-testid="api-token-agent-instructions"
          // Wrap rather than scroll so the long `curl … /api/openapi.json`
          // line stays readable; Copy still copies the unwrapped text.
          className="mt-1.5 whitespace-pre-wrap [overflow-wrap:anywhere] rounded-md bg-secondary/60 px-3 py-2 font-mono text-[11px] text-foreground"
        >
          {buildAgentInstructions(appUrl)}
        </pre>
      </div>
    </section>
  );
}
