import { test, expect } from "./helpers/test";
import {
  createParagraphDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("File Explorer", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("displays documents, switches between them, and creates new ones with random IDs", async ({
    page,
  }) => {
    const d1 = await seedDocument(createParagraphDocument("First"), "Morning Pages");
    const d2 = await seedDocument(createParagraphDocument("Second"), "Essay Outline");

    await page.goto(`/d/${d1.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    await expect(explorer.getByText("Morning Pages")).toBeVisible();
    await expect(explorer.getByText("Essay Outline")).toBeVisible();

    const activeItem = explorer.locator('[data-active="true"]');
    await expect(activeItem).toContainText("Morning Pages");

    // Switch to the second document
    await explorer.getByText("Essay Outline").click();
    await page.waitForURL(`**/d/${d2.id}`);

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

    await page.goto(`/d/${doc.id}`);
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

  test("orders by article edits and remembers the selected sort", async ({ page }) => {
    const older = await seedDocument(createParagraphDocument("Original"), "Alpha");
    await seedDocument(createParagraphDocument("Recent"), "Zulu");
    await page.goto(`/d/${older.id}`);
    const explorer = page.getByTestId("file-explorer");
    const order = explorer.getByLabel("Sort documents");
    const first = explorer.locator("[data-doc-id]").first();

    await test.step("sort by title and persist across reload", async () => {
      await expect(first).toContainText("Zulu");
      await order.selectOption({ label: "Title A–Z" });
      await expect(first).toContainText("Alpha");
      await page.reload();
      await expect(order).toHaveValue("title");
      await expect(first).toContainText("Alpha");
    });

    await test.step("move a saved edit to the top", async () => {
      await order.selectOption({ label: "Last modified" });
      await expect(first).toContainText("Zulu");
      await page.waitForFunction(() => !!window.waleEditor);
      await page.getByTestId("plate-editor").click();
      await page.keyboard.type("Updated");
      await expect(first).toContainText("Alpha");
    });
  });

  test("reports failed deletes and lets the user retry", async ({ page }) => {
    const d1 = await seedDocument(createParagraphDocument("Keep"), "Keep Me");
    const d2 = await seedDocument(createParagraphDocument("Drop"), "Drop Me");

    await page.goto(`/d/${d1.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    const row = explorer.locator(`[data-doc-id="${d2.id}"]`);
    const remove = async () => {
      await row.hover();
      page.once("dialog", (dialog) => dialog.accept());
      await row.getByRole("button", { name: "Delete Drop Me" }).click();
    };

    const endpoint = `**/api/files?id=${d2.id}`;
    await page.route(endpoint, (route) => route.abort(), { times: 1 });
    await remove();
    await expect(explorer.getByRole("alert")).toContainText("Couldn’t delete “Drop Me”");
    await expect(row).toBeVisible();

    await remove();
    await expect(row).toHaveCount(0);
    await expect(explorer.getByRole("alert")).toHaveCount(0);
  });

  test("uses full row width at rest and overlays actions with fade mask on hover, focus, and active rows", async ({
    page,
  }) => {
    const restingDoc = await seedDocument(
      createParagraphDocument("Body 1"),
      "A Comprehensive Field Guide to Distributed Systems Design",
    );
    const activeDoc = await seedDocument(
      createParagraphDocument("Body 2"),
      "How to Write Clear Essays Without Losing Your Own Voice",
    );

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`/d/${activeDoc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await page.mouse.move(600, 400);

    const explorer = page.getByTestId("file-explorer");
    const activeRow = explorer.locator(`[data-doc-id="${activeDoc.id}"]`);
    const restingRow = explorer.locator(`[data-doc-id="${restingDoc.id}"]`);

    const readRowState = (row: ReturnType<typeof explorer.locator>) =>
      row.evaluate((el) => {
        const title = el.querySelector(".wale-doc-row-title")!;
        const actions = el.querySelector("div")!;
        const titleRect = title.getBoundingClientRect();
        const rowRect = el.getBoundingClientRect();
        const titleStyle = getComputedStyle(title);
        const actionsStyle = getComputedStyle(actions);
        return {
          titleLeft: titleRect.left - rowRect.left,
          titleWidth: titleRect.width,
          textOverflow: titleStyle.textOverflow,
          maskImage: titleStyle.maskImage || titleStyle.webkitMaskImage,
          actionsOpacity: actionsStyle.opacity,
          actionsPosition: actionsStyle.position,
        };
      });

    const atRest = await readRowState(restingRow);
    expect(atRest.textOverflow).toBe("ellipsis");
    expect(atRest.maskImage).toBe("none");
    expect(atRest.actionsOpacity).toBe("0");
    expect(atRest.actionsPosition).toBe("absolute");

    // Active row shows overlay actions and fade mask without reflowing the title
    const active = await readRowState(activeRow);
    expect(active.titleLeft).toBe(atRest.titleLeft);
    expect(active.titleWidth).toBe(atRest.titleWidth);
    expect(active.textOverflow).toBe("clip");
    expect(active.maskImage).toContain("linear-gradient");
    expect(active.actionsOpacity).toBe("1");

    // Hovering a resting row overlays actions with zero horizontal text jump
    await restingRow.hover();
    const hovered = await readRowState(restingRow);
    expect(hovered.titleLeft).toBe(atRest.titleLeft);
    expect(hovered.titleWidth).toBe(atRest.titleWidth);
    expect(hovered.textOverflow).toBe("clip");
    expect(hovered.maskImage).toContain("linear-gradient");
    expect(hovered.actionsOpacity).toBe("1");

    // Keyboard focus inside the row also reveals actions and applies the fade mask
    await page.mouse.move(600, 400);
    await restingRow.locator("button").first().focus();
    const focused = await readRowState(restingRow);
    expect(focused.titleWidth).toBe(atRest.titleWidth);
    expect(focused.textOverflow).toBe("clip");
    expect(focused.maskImage).toContain("linear-gradient");
    expect(focused.actionsOpacity).toBe("1");
  });
});
