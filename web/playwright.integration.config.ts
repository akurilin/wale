import path from "node:path";
import { defineConfig } from "@playwright/test";
import { E2E_APP_URL, E2E_OUTPUT_ROOT } from "./e2e/helpers/env";
import { serverConfig } from "./playwright.shared";

export default defineConfig(serverConfig, {
  testDir: "integration",
  reporter: [["list"]],
  outputDir: path.join(E2E_OUTPUT_ROOT, "integration-results"),
  use: { extraHTTPHeaders: { origin: E2E_APP_URL } },
});
