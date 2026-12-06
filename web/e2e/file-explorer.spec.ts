import { test, expect } from "@playwright/test";
import {
  createParagraphDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

test.describe("File Explorer", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("displays documents, switches between them, and creates new ones with random IDs", async ({
    page,
  }) => {
    const d1 = await seedDocument(createParagraphDocument("First"), "Morning Pages");
    const d2 = await seedDocument(createParagraphDocument("Second"), "Essay Outline");

    await page.goto(`/d/${d1.id}?tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    await expect(explorer.getByText("Morning Pages")).toBeVisible();
    await expect(explorer.getByText("Essay Outline")).toBeVisible();

    const activeItem = explorer.locator('[data-active="true"]');
    await expect(activeItem).toContainText("Morning Pages");

    // Switch to the second document
    await explorer.getByText("Essay Outline").click();
    await page.waitForURL(`**/d/${d2.id}?tmp=true`);

    // Create a brand new document — URL gets a random ID, never `.json`
    await explorer.getByRole("button", { name: /new/i }).click();
    await expect(async () => {
      expect(new URL(page.url()).pathname).toMatch(/^\/d\/[a-zA-Z0-9_-]{4,64}$/);
      expect(page.url()).not.toContain(d2.id);
      expect(page.url()).not.toContain(".json");
    }).toPass({ timeout: 5000 });
  });

  test("renames a document inline via the hover pencil button without changing its URL", async ({
    page,
  }) => {
    const doc = await seedDocument(createParagraphDocument("Draft body"), "Untitled");

    await page.goto(`/d/${doc.id}?tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    const row = explorer.locator(`[data-doc-id="${doc.id}"]`);
    await row.hover();
    await row.getByRole("button", { name: "Rename Untitled" }).click();

    const input = explorer.getByLabel("Rename document");
    await expect(input).toBeVisible();
    await input.fill("On Writing Well — Draft 2");
    await input.press("Enter");

    await expect(explorer.getByText("On Writing Well — Draft 2")).toBeVisible();
    // Stable random ID stays in the URL
    expect(page.url()).toContain(`/d/${doc.id}`);

    // Persists across reload
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(explorer.getByText("On Writing Well — Draft 2")).toBeVisible();
  });

  test("deletes a document cleanly", async ({ page }) => {
    const d1 = await seedDocument(createParagraphDocument("Keep"), "Keep Me");
    const d2 = await seedDocument(createParagraphDocument("Drop"), "Drop Me");

    await page.goto(`/d/${d1.id}?tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    const row = explorer.locator(`[data-doc-id="${d2.id}"]`);
    await row.hover();

    page.once("dialog", (dialog) => dialog.accept());
    await row.getByRole("button", { name: "Delete Drop Me" }).click();

    await expect(explorer.getByText("Drop Me")).not.toBeVisible();
  });
});
