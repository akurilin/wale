import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/server";
import { sanitizeNextPath } from "@/lib/auth/session";

type LoginSearchParams = Promise<Record<string, string | string[] | undefined>>;

function getSingleParam(
  value: string | string[] | undefined,
): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized:
    "That Google account is not authorized to access this workspace.",
  cancelled: "Sign-in was cancelled. Try again when you're ready.",
  invalid_state: "Your sign-in session expired. Please try again.",
  oauth_failed: "Google sign-in could not be completed. Please try again.",
  misconfigured:
    "Authentication is not configured on this server yet. Check your environment variables.",
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-[18px]" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.49 12.27c0-.79-.07-1.55-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.45 1.15-4.06 1.15-3.12 0-5.77-2.11-6.72-4.94H1.29v3.1A12 12 0 0 0 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.3A7.2 7.2 0 0 1 4.9 12c0-.8.14-1.57.38-2.3V6.6H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.4l3.99-3.1Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.6l3.99 3.1c.95-2.83 3.6-4.94 6.72-4.94Z"
      />
    </svg>
  );
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: LoginSearchParams;
}) {
  const params = await searchParams;
  const nextPath = sanitizeNextPath(getSingleParam(params.next));
  const errorCode = getSingleParam(params.error);

  const session = await getSession();
  if (session) {
    redirect(nextPath);
  }

  const signInHref =
    nextPath !== "/"
      ? `/api/auth/google?next=${encodeURIComponent(nextPath)}`
      : "/api/auth/google";
  const errorMessage = errorCode ? ERROR_MESSAGES[errorCode] : undefined;

  return (
    <main className="wale-canvas flex min-h-screen items-center justify-center px-4 py-12">
      <div className="w-full max-w-[380px] rounded-xl border border-border bg-card p-8 shadow-[0_8px_30px_rgba(38,76,115,0.08)]">
        <div className="flex flex-col items-center text-center">
          <div className="inline-flex size-10 items-center justify-center rounded-lg bg-[#129472] text-lg font-bold text-white shadow-xs">
            W
          </div>
          <h1 className="mt-4 text-xl font-semibold tracking-tight text-foreground">
            Sign in to Wale
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            This workspace is private. Sign in with your authorized Google
            account to continue.
          </p>
        </div>

        {errorMessage && (
          <div
            role="alert"
            data-testid="login-error"
            className="mt-5 rounded-lg border border-destructive/25 bg-accent px-3.5 py-2.5 text-sm text-accent-foreground"
          >
            {errorMessage}
          </div>
        )}

        <a
          href={signInHref}
          data-testid="google-signin-button"
          className="mt-6 flex w-full items-center justify-center gap-2.5 rounded-lg border border-border bg-background px-4 py-2.5 text-sm font-medium text-foreground shadow-2xs transition-colors hover:bg-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <GoogleMark />
          Continue with Google
        </a>
      </div>
    </main>
  );
}
