"use client";

import { useEffect, useState } from "react";
import { Copy } from "lucide-react";

const GRANTS_ENDPOINT = "/api/settings/mcp-grants";
type Grant = { id: string; clientName: string; connectedAt: string; lastUsedAt: string | null };

export function McpConnectionsSection({ url }: { url: string }) {
  const [grants, setGrants] = useState<Grant[]>();
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [revoking, setRevoking] = useState<string[]>([]);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const res = await fetch(GRANTS_ENDPOINT, { signal: controller.signal });
      if (!res.ok) throw new Error();
      setGrants((await res.json()).grants);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError("Couldn’t load connections.");
    });
    return () => controller.abort();
  }, []);

  async function revoke(id: string) {
    setRevoking((ids) => [...ids, id]);
    try {
      const res = await fetch(GRANTS_ENDPOINT, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id }),
      });
      if (!res.ok) throw new Error();
      setGrants((current) => current?.filter((grant) => grant.id !== id));
      setError("");
    } catch {
      setError("Couldn’t revoke this connection. Try again.");
    } finally {
      setRevoking((ids) => ids.filter((current) => current !== id));
    }
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setError("Select the server URL and copy it manually.");
    }
  }
  const button =
    "inline-flex items-center gap-1.5 rounded-md border bg-background px-2.5 py-1.5 text-xs font-medium hover:bg-secondary";
  return (
    <section className="mt-10" aria-labelledby="mcp-heading">
      <h2 id="mcp-heading" className="text-lg font-semibold tracking-tight">
        MCP Connections
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Paste this URL into Codex, Claude Code, Claude, Cursor, or Antigravity and sign in via browser.
        External edits while you’re typing trigger Wale’s normal conflict prompt.
      </p>
      <div className="mt-4 rounded-xl border border-border bg-card px-4">
        <div className="flex items-center justify-between gap-3 py-4">
          <code className="break-all text-sm">{url}</code>
          <button className={button} type="button" onClick={copy}>
            <Copy className="size-3.5" />
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
        {grants?.map((grant) => (
          <div key={grant.id} className="flex items-center justify-between gap-3 border-t py-3">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{grant.clientName}</p>
              <p className="text-xs text-muted-foreground">
                Connected {new Date(grant.connectedAt).toLocaleDateString()} ·{" "}
                {grant.lastUsedAt
                  ? "Last used " + new Date(grant.lastUsedAt).toLocaleString()
                  : "Never used"}
              </p>
            </div>
            <button
              type="button"
              className={button}
              aria-label={`Revoke ${grant.clientName}`}
              disabled={revoking.includes(grant.id)}
              onClick={() => revoke(grant.id)}
            >
              {revoking.includes(grant.id) ? "Revoking…" : "Revoke"}
            </button>
          </div>
        ))}
        {grants?.length === 0 && (
          <p className="border-t py-3 text-sm text-muted-foreground">No connected clients.</p>
        )}
      </div>
      {error && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
