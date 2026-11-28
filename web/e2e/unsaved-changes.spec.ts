import { test, expect } from "@playwright/test";
import os from "os";
import {
  createParagraphDocument,
  readStoredDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

test.describe("Unsaved Changes", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("warns before discarding unsaved edits and allows saving to switch cleanly", async ({
    page,
  }) => {
    const d1 = await seedDocument(createParagraphDocument("Doc A"), "Essay A");
    const d2 = await seedDocument(createParagraphDocument("Doc B"), "Essay B");

    await page.goto(`/?doc=${d1.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type(" Unsaved edits");

    const explorer = page.getByTestId("file-explorer");
    await explorer.getByText("Essay B").click();

    await expect(
      page.getByRole("heading", { name: "Unsaved changes" }),
    ).toBeVisible();
    await page.getByRole("button", { name: /cancel/i }).click();
    expect(page.url()).toContain(`doc=${d1.id}`);

    // Save with Cmd+S, then switch without warning
    await page.keyboard.press(`${mod}+s`);
    await expect(async () => {
      const raw = JSON.stringify(await readStoredDocument(d1.id));
      expect(raw).toContain("Unsaved edits");
    }).toPass({ timeout: 5000 });

    await explorer.getByText("Essay B").click();
    await page.waitForURL(`**/?doc=${d2.id}&tmp=true`);
    expect(page.url()).toContain(`doc=${d2.id}`);
  });
});
