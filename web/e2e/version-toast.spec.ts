import { expect, test } from "@playwright/test";
import {
  createParagraphDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

test.describe("New Version Update Toast", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("shows a non-dismissible refresh toast when a newer version is detected and clears after reload", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Version toast smoke test"),
      "Version Check",
    );

    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    // No toast when server version matches the loaded client
    await expect(page.getByTestId("version-update-toast")).toHaveCount(0);

    // Simulate a new deployment returning a different version timestamp
    await page.route("**/api/version", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ version: "2099-01-01T00:00:00.000Z" }),
      });
    });

    // Trigger focus check so the toast appears immediately without waiting 60s
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    const toast = page.getByTestId("version-update-toast");
    await expect(toast).toBeVisible();
    await expect(toast).toContainText("New version available");
    // Must not have a dismiss button — only the Refresh button
    await expect(toast.locator("button")).toHaveCount(1);

    // Remove the route override before reloading so the fresh reload matches server version
    await page.unroute("**/api/version");
    await page.getByTestId("version-update-refresh").click();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("version-update-toast")).toHaveCount(0);
  });
});
