import { expect, test } from "@playwright/test";
import { resetTemporaryDocuments, seedDocument } from "./helpers/storage";

test.afterEach(async () => {
  await resetTemporaryDocuments();
});

test("keeps the checklist with its article across navigation and phone reloads", async ({ page }) => {
  const essay = await seedDocument(undefined, "A working title");
  await seedDocument(undefined, "Second essay");
  await page.goto(`/?doc=${essay.id}&tmp=true`);
  await page.waitForFunction(() => !!window.waleEditor);

  const trigger = page.getByRole("button", { name: /^Checklist \(/ });
  const panel = page.getByRole("dialog", { name: "Checklist" });
  const input = panel.getByLabel("New task");
  const notes = panel.getByLabel("Notes");
  const files = page.getByTestId("file-explorer");
  await trigger.click();
  await input.fill("Rethink the title");
  await input.press("Enter");
  await input.fill("Find a cover image");
  await input.press("Enter");
  await expect(trigger).toHaveText("2");
  await panel.getByLabel("Find a cover image", { exact: true }).check();
  await expect(trigger).toHaveText("1");
  await notes.fill("Try opening with a question.");
  await files.getByText("Second essay").click();
  await expect(page).not.toHaveURL(new RegExp(essay.id));
  await trigger.click();
  await expect(trigger).toHaveText("");
  await expect(notes).toHaveValue("");
  await expect(panel.getByText("Rethink the title")).toHaveCount(0);

  await files.getByText("A working title").click();
  await page.waitForURL(`**/?doc=${essay.id}&tmp=true`);
  await page.setViewportSize({ width: 440, height: 956 });
  await page.reload();
  await page.waitForFunction(() => !!window.waleEditor);
  await expect(trigger).toHaveText("1");
  await trigger.click();
  await expect(panel).toHaveCSS("width", "440px");
  await expect(notes).toHaveValue("Try opening with a question.");
  await panel.getByText("Completed (1)").click();
  await panel.getByLabel("Find a cover image", { exact: true }).uncheck();
  await expect(trigger).toHaveText("2");
  await panel.getByLabel("Remove Find a cover image").click();
  await panel.getByLabel("Rethink the title", { exact: true }).check();
  await expect(trigger).toHaveText("");
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page.reload();
  await trigger.click();
  await expect(panel.getByText("Completed (1)")).toBeVisible();
  await expect(trigger).toHaveText("");
});
