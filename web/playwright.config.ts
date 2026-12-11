import path from "node:path";
import { defineConfig, devices } from "@playwright/test";
import { E2E_OUTPUT_ROOT, isTruthyEnv } from "./e2e/helpers/env";
import { serverConfig } from "./playwright.shared";

const CAPTURE_SCREENSHOTS = isTruthyEnv(process.env.WALE_SCREENSHOTS);

export default defineConfig(serverConfig, {
  testDir: "e2e",
  ...(CAPTURE_SCREENSHOTS
    ? { testMatch: ["**/demo-screenshots.spec.ts"] }
    : { testIgnore: ["**/demo-screenshots.spec.ts"] }),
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
});
