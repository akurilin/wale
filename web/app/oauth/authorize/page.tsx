import { Cable } from "lucide-react";
import { redirect } from "next/navigation";
import { requirePageAuth } from "@/lib/auth/server";
import { validateConsent, validState, verifyConsentClient } from "@/lib/mcp/oauth";
import { OAuthError } from "@/lib/mcp/oauth-http";
import { AUTHORIZE_PATH } from "@/lib/mcp/protocol";

type Params = Record<string, string | string[] | undefined>;
// Leave room for the PKCE verifier, nonce, signature and base64 encoding in the 4 KiB login cookie.
const MAX_LOGIN_RETURN_LENGTH = 2600;

export default async function ConsentPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const fields = Object.entries(params).filter(
    (pair): pair is [string, string] => typeof pair[1] === "string",
  );
  const returnPath = AUTHORIZE_PATH + "?" + new URLSearchParams(fields);
  let client;
  try {
    client = await verifyConsentClient(params);
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err;
    return (
      <main className="mx-auto mt-20 max-w-md px-6">
        <h1 className="text-xl font-semibold">Connection unavailable</h1>
        <p className="mt-3 text-muted-foreground">{err.message}</p>
      </main>
    );
  }
  let consent;
  try {
    consent = validateConsent(params, client);
    if (returnPath.length > MAX_LOGIN_RETURN_LENGTH)
      throw new OAuthError("invalid_request", "The authorization request is too long.");
  } catch (err) {
    if (!(err instanceof OAuthError)) throw err;
    const callback = new URL(client.redirectUri);
    callback.searchParams.set("error", err.code);
    if (validState(params.state)) callback.searchParams.set("state", params.state);
    redirect(callback.href);
  }
  await requirePageAuth(returnPath);
  const callback = new URL(consent.redirectUri);
  const destination = callback.host ? `${callback.protocol}//${callback.host}` : callback.protocol + callback.pathname;
  return (
    <main className="mx-auto flex min-h-svh max-w-lg flex-col justify-center px-5 py-12">
      <div className="rounded-xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <Cable className="mb-5 size-6 text-muted-foreground" aria-hidden="true" />
        <h1 className="text-2xl font-semibold tracking-tight">Connect to Wale</h1>
        <p className="mt-3 break-words text-sm">
          <strong>{consent.clientName}</strong> is asking for access to your workspace.
        </p>
        <div className="mt-4 rounded-md border border-border bg-secondary/50 px-3 py-2">
          <p className="text-xs text-muted-foreground">Return address</p>
          <p className="break-all font-mono text-sm font-semibold">{destination}</p>
        </div>
        <ul className="my-6 list-disc space-y-2 border-y border-border py-5 pl-5 text-sm">
          <li>Read, create, edit, rename, delete, and restore articles.</li>
          <li>Manage comments, checklists, and Hugo front matter. Read reviewer feedback.</li>
          <li>
            Read workspace memory. Memory edits and Settings are outside this connection’s permissions.
          </li>
        </ul>
        <p className="mb-5 text-xs text-muted-foreground">You can revoke access in Settings at any time.</p>
        <form action="/api/oauth/authorize" method="post" className="flex justify-end gap-2">
          {fields
            .filter(([key]) => key !== "decision")
            .map(([key, value]) => (
              <input key={key} type="hidden" name={key} value={value} />
            ))}
          <button
            name="decision"
            value="deny"
            className="rounded-md border px-4 py-2 text-sm hover:bg-secondary"
          >
            Deny
          </button>
          <button
            name="decision"
            value="approve"
            className="rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90"
          >
            Approve
          </button>
        </form>
      </div>
    </main>
  );
}
