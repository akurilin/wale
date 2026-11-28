import { test, expect, type Page } from "@playwright/test";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createParagraphDocument,
  getNodeText,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Assistant Document Tools", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("reads and performs a semantic block edit through backend tools", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Original paragraph written by the user."),
      "Essay Draft",
    );

    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("plate-editor")).toContainText(
      "Original paragraph written by the user.",
    );

    await page
      .getByLabel("Message input")
      .fill("Turn the first paragraph into a level 2 heading.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Updated the document using the available tools."),
    ).toBeVisible();

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(value[0]).toMatchObject({ type: "h2" });
      expect(getNodeText(value)).toContain(
        "Original paragraph written by the user.",
      );
    }).toPass({ timeout: 10_000 });
  });
});
