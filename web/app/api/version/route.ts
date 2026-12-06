import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const SERVER_APP_VERSION =
  process.env.NEXT_PUBLIC_APP_VERSION?.trim() ||
  process.env.RENDER_GIT_COMMIT?.trim() ||
  new Date().toISOString();

/**
 * Lightweight build/deploy version endpoint polled by clients so open tabs
 * notice when a new release has been deployed and prompt the user to refresh.
 */
export function GET() {
  return NextResponse.json(
    { version: SERVER_APP_VERSION },
    { headers: { "cache-control": "no-store" } },
  );
}
