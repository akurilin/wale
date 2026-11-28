import { getSql } from "@/lib/db/client";
import { NextResponse } from "next/server";

/** HTTP 503 Service Unavailable, returned when the database can't be reached. */
const SERVICE_UNAVAILABLE = 503;

/**
 * Health check for Render (`healthCheckPath` in render.yaml). It pings
 * Postgres so a deploy whose database is unreachable fails its health check
 * instead of serving 500s on every document request.
 */
export async function GET() {
  try {
    await getSql()`select 1`;
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { ok: false, error: "Database unreachable." },
      { status: SERVICE_UNAVAILABLE },
    );
  }
}
