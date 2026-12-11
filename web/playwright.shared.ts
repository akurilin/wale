import { loadEnvConfig } from "@next/env";
import { defineConfig } from "@playwright/test";
import {
  E2E_ALLOWED_EMAIL,
  E2E_APP_URL,
  E2E_AUTH_SECRET,
  E2E_PORT,
  E2E_STORAGE_STATE_PATH,
} from "./e2e/global-setup";
import { TEST_DATABASE } from "./e2e/helpers/database";
import {
  E2E_WORKSPACE,
  extractSearchPathSchema,
  IS_CI,
} from "./e2e/helpers/env";

// Use the same isolated database for migrations, fixtures and the web server.
// Never fall back to a remote workspace when local credentials are missing.
loadEnvConfig(__dirname);
const database = new URL(
  process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "",
);
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) ||
  (process.env.TEST_DATABASE_URL && database.pathname !== `/${TEST_DATABASE}`)
) {
  throw new Error("Playwright requires a local wale_test database.");
}
if (E2E_WORKSPACE.isLinkedWorktree && !IS_CI) {
  const schema = extractSearchPathSchema(database);
  if (schema !== E2E_WORKSPACE.worktreeSchema) {
    throw new Error(
      `Playwright in a linked git worktree requires this worktree's isolated Postgres schema "${E2E_WORKSPACE.worktreeSchema}" (got "${schema ?? "public"}"). Run \`make wt-init\` first.`,
    );
  }
}
database.pathname = `/${TEST_DATABASE}`;
process.env.DATABASE_URL = database.href;

// Both HTTP suites must migrate, seed and serve the same isolated database.
export const serverConfig = defineConfig({
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: IS_CI,
  retries: 0,
  workers: 1,
  use: {
    baseURL: E2E_APP_URL,
    storageState: E2E_STORAGE_STATE_PATH,
  },
  webServer: {
    command: `npm run db:migrate && NEXT_DIST_DIR=.next-playwright PORT=${E2E_PORT} WALE_ASSISTANT_MODEL=mock-document-edit npm run dev`,
    url: `${E2E_APP_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      DATABASE_URL: database.href,
      APP_URL: E2E_APP_URL,
      ALLOWED_EMAIL: E2E_ALLOWED_EMAIL,
      AUTH_SECRET: E2E_AUTH_SECRET,
      ALLOWED_GOOGLE_SUB: "",
      // The sign-in redirect only needs local placeholders to build its Google URL.
      GOOGLE_CLIENT_ID: "playwright-client",
      GOOGLE_CLIENT_SECRET: "playwright-secret",
    },
  },
});
