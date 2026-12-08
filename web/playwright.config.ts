import path from "node:path";
import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ALLOWED_EMAIL,
  E2E_APP_URL,
  E2E_AUTH_SECRET,
  E2E_PORT,
  E2E_STORAGE_STATE_PATH,
} from "./e2e/global-setup";
import { TEST_DATABASE } from "./e2e/helpers/database";
import {
  E2E_OUTPUT_ROOT,
  E2E_WORKSPACE,
  extractSearchPathSchema,
  IS_CI,
  isTruthyEnv,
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

const CAPTURE_SCREENSHOTS = isTruthyEnv(process.env.WALE_SCREENSHOTS);

export default defineConfig({
  testDir: "e2e",
  ...(CAPTURE_SCREENSHOTS
    ? { testMatch: ["**/demo-screenshots.spec.ts"] }
    : { testIgnore: ["**/demo-screenshots.spec.ts"] }),
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: IS_CI,
  // No retries: a test that only passes on a second try is flaky and must be
  // fixed (or deleted with a written reason), not silently re-run to green.
  retries: 0,
  workers: 1,
  outputDir: path.join(E2E_OUTPUT_ROOT, "test-results"),
  // `list` gives agents readable step-by-step output in the terminal; the HTML
  // report (never auto-opened) holds traces and screenshots for failures.
  reporter: [
    ["list"],
    [
      "html",
      {
        outputFolder: path.join(E2E_OUTPUT_ROOT, "playwright-report"),
        open: "never",
      },
    ],
  ],
  use: {
    baseURL: E2E_APP_URL,
    storageState: E2E_STORAGE_STATE_PATH,
    // Keep a full trace and a screenshot of the failing state for every
    // failure so the cause is visible without re-running the test.
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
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
    },
  },
});
