import { test, expect } from "@playwright/test";
import {
  createParagraphDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

test.describe("Chat History", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("two different documents maintain independent chat histories", async ({
    page,
  }) => {
    const d1 = await seedDocument(createParagraphDocument("Essay one"), "Essay One");
    const d2 = await seedDocument(createParagraphDocument("Essay two"), "Essay Two");

    await page.goto(`/?doc=${d1.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const composer = page.locator(".aui-composer-input");
    await composer.first().fill("Message for essay one");
    await composer.first().press("Enter");

    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15000,
    });

    await page.getByTestId("file-explorer").getByText("Essay Two").click();
    await page.waitForURL(`**/?doc=${d2.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(async () => {
      const count = await page.locator('[data-role="user"]').count();
      expect(count).toBe(0);
    }).toPass({ timeout: 5000 });
  });
});
