"use client";

import { useState } from "react";
import { Check, Copy, KeyRound, RefreshCw } from "lucide-react";
import type { ApiTokenInfo } from "@/lib/auth/api-token";
import { cn } from "@/lib/utils";

const API_TOKEN_ENDPOINT = "/api/settings/api-token";
/** How long the "Copied" confirmation stays on the copy button. */
const COPIED_FEEDBACK_MS = 1500;
/** Trailing token characters left visible so you can tell tokens apart. */
const VISIBLE_TOKEN_SUFFIX = 4;

type RequestState = "idle" | "working" | "error";

/**
 * The note an agent in another repo needs: where Wale is, how to auth, and
 * that the OpenAPI spec describes everything else.
 */
function buildAgentInstructions(appUrl: string): string {
  return `## Wale (where articles are written)

Articles are drafted in Wale. To pull the latest version of one, use its
read-only API with \`Authorization: Bearer $WALE_TOKEN\`. The OpenAPI spec
lists every call: ${appUrl}/api/openapi.json

curl -fsSH "Authorization: Bearer $WALE_TOKEN" ${appUrl}/api/openapi.json`;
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
 * download Hugo bundles. Generate, copy, rotate. Rotating asks once more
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
  const [copied, setCopied] = useState<"token" | "instructions" | null>(null);

  const rotate = async () => {
    setState("working");
    try {
      const res = await fetch(API_TOKEN_ENDPOINT, { method: "POST" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { apiToken: ApiTokenInfo };
      setApiToken(body.apiToken);
      setConfirmingRotate(false);
      setState("idle");
    } catch {
      setState("error");
    }
  };

  const copy = async (what: "token" | "instructions") => {
    const text =
      what === "token" ? apiToken?.token : buildAgentInstructions(appUrl);
    if (!text) return;
    await navigator.clipboard.writeText(text);
    setCopied(what);
    setTimeout(() => setCopied(null), COPIED_FEEDBACK_MS);
  };

  const buttonClass =
    "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-secondary disabled:cursor-default disabled:opacity-60";

  return (
    <section aria-labelledby="api-token-heading" className="mt-10">
      <h1
        id="api-token-heading"
        className="text-lg font-semibold tracking-tight text-foreground"
      >
        API Token
      </h1>
      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
        Lets an agent list your articles and download their Hugo bundles,
        e.g. from your Hugo site&apos;s repo. Read-only: it can&apos;t change
        anything in Wale.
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
                className="min-w-0 flex-1 truncate rounded-md bg-secondary/80 px-3 py-1.5 font-mono text-xs text-foreground"
              >
                {maskToken(apiToken.token)}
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
                    onClick={() => setConfirmingRotate(false)}
                    className={buttonClass}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    data-testid="api-token-rotate-confirm"
                    disabled={state === "working"}
                    onClick={() => void rotate()}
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

            <p className="mt-3 text-[11px] text-muted-foreground">
              Created {formatWhen(apiToken.createdAt)} ·{" "}
              <span data-testid="api-token-last-used">
                {apiToken.lastUsedAt
                  ? `Last used ${formatWhen(apiToken.lastUsedAt)}`
                  : "Never used"}
              </span>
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
              onClick={() => void rotate()}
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
            put the token in <code>WALE_TOKEN</code>, so any coding agent
            working there knows where to look:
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
          className="mt-1.5 overflow-x-auto rounded-md bg-secondary/60 px-3 py-2 font-mono text-[11px] text-foreground"
        >
          {buildAgentInstructions(appUrl)}
        </pre>
      </div>
    </section>
  );
}
