import postgres from "postgres";

type Sql = ReturnType<typeof postgres>;

/**
 * Caches the pool on `globalThis` so Next.js dev-mode hot reloads reuse one
 * pool instead of opening new connections on every module re-evaluation.
 */
const globalForDb = globalThis as unknown as { waleSql?: Sql };

/**
 * Returns the shared Postgres pool, creating it on first use.
 * It is created lazily so `next build` and tests that never touch storage do
 * not need DATABASE_URL. Locally DATABASE_URL points at docker-compose
 * Postgres; on Render the blueprint wires in the database's internal URL.
 */
export function getSql(): Sql {
  if (!globalForDb.waleSql) {
    const databaseUrl = process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error(
        "DATABASE_URL is not set. Start Postgres with `docker compose up -d` and add DATABASE_URL to web/.env.",
      );
    }
    globalForDb.waleSql = postgres(databaseUrl, { onnotice: () => {} });
  }
  return globalForDb.waleSql;
}

/**
 * Closes the shared pool. Test runners call this so open connections do not
 * keep the process alive after the suite finishes.
 */
export async function closeSql(): Promise<void> {
  await globalForDb.waleSql?.end();
  globalForDb.waleSql = undefined;
}
