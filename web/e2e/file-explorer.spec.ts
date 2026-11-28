import { test, expect } from "@playwright/test";
import { resetTemporaryDocuments, seedDocument } from "./helpers/storage";

test.describe("File Explorer", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  async function createDocument(filename: string) {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `Content of ${filename}` }],
        },
      ],
    };
    await seedDocument(filename, doc);
  }

  test("displays existing documents", async ({ page }) => {
    const f1 = `test-list-a-${Date.now()}.json`;
    const f2 = `test-list-b-${Date.now()}.json`;
    await createDocument(f1);
    await createDocument(f2);

    await page.goto(`/?file=${f1}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const explorer = page.locator('[data-testid="file-explorer"]');
    await expect(explorer.getByText(f1.replace(".json", ""))).toBeVisible();
    await expect(explorer.getByText(f2.replace(".json", ""))).toBeVisible();
  });

  test("highlights the currently active file", async ({ page }) => {
    const filename = `test-active-${Date.now()}.json`;
    await createDocument(filename);

    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const activeItem = page.locator(
      '[data-testid="file-explorer"] [data-active="true"]',
    );
    await expect(activeItem).toContainText(filename.replace(".json", ""));
  });

  test("clicking a file navigates to it", async ({ page }) => {
    const f1 = `test-nav-a-${Date.now()}.json`;
    const f2 = `test-nav-b-${Date.now()}.json`;
    await createDocument(f1);
    await createDocument(f2);

    await page.goto(`/?file=${f1}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    // Click the second file
    await page
      .locator('[data-testid="file-explorer"]')
      .getByText(f2.replace(".json", ""))
      .click();

    await page.waitForURL(`**/?file=${f2}&tmp=true`);
    expect(page.url()).toContain(`file=${f2}`);
  });

  test("creating a new file adds it to the list and opens it", async ({
    page,
  }) => {
    const existing = `test-create-ctx-${Date.now()}.json`;
    await createDocument(existing);

    await page.goto(`/?file=${existing}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    await page
      .locator('[data-testid="file-explorer"]')
      .getByRole("button", { name: /new/i })
      .click();

    // Should navigate to the new untitled file
    await expect(async () => {
      expect(page.url()).toContain("file=untitled-");
    }).toPass({ timeout: 5000 });
  });

  test("deleting a file removes it from the list", async ({ page }) => {
    const f1 = `test-del-a-${Date.now()}.json`;
    const f2 = `test-del-b-${Date.now()}.json`;
    await createDocument(f1);
    await createDocument(f2);

    await page.goto(`/?file=${f1}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const explorer = page.locator('[data-testid="file-explorer"]');

    // Hover over f2 to reveal the delete button
    const f2Item = explorer.getByText(f2.replace(".json", "")).locator("..");
    await f2Item.hover();
    page.once("dialog", (dialog) => dialog.accept());
    await f2Item.getByTitle(`Delete ${f2}`).click();

    // f2 should disappear from the list
    await expect(explorer.getByText(f2.replace(".json", ""))).not.toBeVisible();
  });

  test("double-clicking a file enters rename mode and Enter confirms", async ({
    page,
  }) => {
    const original = `test-rename-${Date.now()}.json`;
    const renamed = `test-renamed-${Date.now()}.json`;
    await createDocument(original);

    await page.goto(`/?file=${original}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const explorer = page.locator('[data-testid="file-explorer"]');
    const fileButton = explorer.getByText(original.replace(".json", ""));

    // Double-click to enter rename mode
    await fileButton.dblclick();

    const input = explorer.getByLabel("Rename file");
    await expect(input).toBeVisible();

    // Clear and type the new name
    await input.fill(renamed.replace(".json", ""));
    await input.press("Enter");

    // The renamed file should appear and the old name should be gone
    await expect(
      explorer.getByText(renamed.replace(".json", "")),
    ).toBeVisible();
    await expect(
      explorer.getByText(original.replace(".json", "")),
    ).not.toBeVisible();

    // URL should update since we renamed the active file
    await expect(async () => {
      expect(page.url()).toContain(`file=${renamed}`);
    }).toPass({ timeout: 5000 });
  });

  test("Escape cancels rename without changing the file", async ({ page }) => {
    const filename = `test-esc-rename-${Date.now()}.json`;
    await createDocument(filename);

    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const explorer = page.locator('[data-testid="file-explorer"]');
    await explorer.getByText(filename.replace(".json", "")).dblclick();

    const input = explorer.getByLabel("Rename file");
    await input.fill("something-else");
    await input.press("Escape");

    // Input should be gone and original name should remain
    await expect(input).not.toBeVisible();
    await expect(
      explorer.getByText(filename.replace(".json", "")),
    ).toBeVisible();
  });

  test("rename shows error for duplicate name", async ({ page }) => {
    const f1 = `test-dup-a-${Date.now()}.json`;
    const f2 = `test-dup-b-${Date.now()}.json`;
    await createDocument(f1);
    await createDocument(f2);

    await page.goto(`/?file=${f1}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const explorer = page.locator('[data-testid="file-explorer"]');
    await explorer.getByText(f1.replace(".json", "")).dblclick();

    const input = explorer.getByLabel("Rename file");
    // Try to rename f1 to f2's name
    await input.fill(f2.replace(".json", ""));
    await input.press("Enter");

    // Should show error and stay in rename mode
    await expect(explorer.getByText("Name already taken")).toBeVisible();
  });
});
