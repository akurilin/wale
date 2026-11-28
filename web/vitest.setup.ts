import { loadEnvConfig } from "@next/env";
import { afterAll } from "vitest";
import { closeSql } from "@/lib/db/client";

// Load web/.env the same way `next dev` does, so storage integration tests
// reach the same local Postgres as the app (DATABASE_URL).
loadEnvConfig(process.cwd());

// Close the shared pool so open connections don't keep the worker alive.
afterAll(async () => {
  await closeSql();
});
