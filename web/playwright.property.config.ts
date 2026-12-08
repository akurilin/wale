import path from "node:path";
import { defineConfig } from "@playwright/test";
import { E2E_OUTPUT_ROOT } from "./e2e/helpers/env";

// Property-based tests (experiment): pure-logic checks driven by fast-check.
// They need no browser, server, or database, so they get their own config and
// run in seconds. Playwright is reused as the runner only to avoid adding a
// second test framework.
export default defineConfig({
  testDir: "property",
  fullyParallel: true,
  retries: 0,
  outputDir: path.join(E2E_OUTPUT_ROOT, "property-results"),
  reporter: [["list"]],
});
