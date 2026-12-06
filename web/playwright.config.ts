import { execSync } from "child_process";
import os from "os";
import path from "path";
import { loadEnvConfig } from "@next/env";
import { defineConfig, devices } from "@playwright/test";
import {
  E2E_ALLOWED_EMAIL,
  E2E_APP_URL,
  E2E_AUTH_SECRET,
  E2E_STORAGE_STATE_PATH,
} from "./e2e/global-setup";

import { TEST_DATABASE } from "./e2e/helpers/database";

// Use the same isolated database for migrations, fixtures and the web server.
// Never fall back to a remote workspace when local credentials are missing.
loadEnvConfig(__dirname);
const database = new URL(process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "");
if (!["127.0.0.1", "localhost", "[::1]"].includes(database.hostname) ||
    (process.env.TEST_DATABASE_URL && database.pathname !== `/${TEST_DATABASE}`)) {
  throw new Error("Playwright requires a local wale_test database.");
}
database.pathname = `/${TEST_DATABASE}`;
process.env.DATABASE_URL = database.href;

const workspaceRoot = path.resolve(__dirname, "..");

function getGitBranchName(cwd: string) {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();

    if (!branch || branch === "HEAD") {
      return undefined;
    }

    return branch;
  } catch {
    return undefined;
  }
}

function getSanitizedBranchName() {
  const branch =
    getGitBranchName(workspaceRoot) ??
    getGitBranchName(__dirname) ??
    "detached-head";

  return branch.replace(/[^A-Za-z0-9._-]+/g, "-");
}

const branchOutputRoot = path.join(
  os.tmpdir(),
  "wale",
  getSanitizedBranchName(),
);
const ciOutputRoot = __dirname;
const outputRoot = process.env.CI ? ciOutputRoot : branchOutputRoot;

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  outputDir: path.join(outputRoot, "test-results"),
  reporter: [
    [
      "html",
      {
        outputFolder: path.join(outputRoot, "playwright-report"),
        open: "never",
      },
    ],
  ],
  use: {
    baseURL: E2E_APP_URL,
    storageState: E2E_STORAGE_STATE_PATH,
    trace: "on-first-retry",
  },
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  webServer: {
    command:
      "npm run db:migrate && NEXT_DIST_DIR=.next-playwright PORT=3100 WALE_ASSISTANT_MODEL=mock-document-edit npm run dev",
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
