import { expect, test } from "./helpers/test";
import {
  readStoredDocumentMeta,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.afterEach(async () => {
  await resetTestDatabase();
});

test("keeps the checklist with its article across navigation and phone reloads", async ({ page }) => {
  const essay = await seedDocument(undefined, "A working title");
  await seedDocument(undefined, "Second essay");
  await page.goto(`/d/${essay.id}`);
  await page.waitForFunction(() => !!window.waleEditor);

  const trigger = page.getByRole("button", { name: /^Checklist \(/ });
  const panel = page.getByRole("dialog", { name: "Checklist" });
  const input = panel.getByLabel("New task");
  const files = page.getByTestId("file-explorer");
  await trigger.click();
  await input.fill("Rethink the title");
  await input.press("Enter");
  await input.fill("Find a cover image");
  await input.press("Enter");
  await expect(trigger).toHaveText("2");
  await panel.getByLabel("Find a cover image", { exact: true }).check();
  await expect(trigger).toHaveText("1");
  await files.getByText("Second essay").click();
  await expect(page).not.toHaveURL(new RegExp(essay.id));
  await trigger.click();
  await expect(trigger).toHaveText("");
  await expect(panel.getByText("Rethink the title")).toHaveCount(0);

  await files.getByText("A working title").click();
  await page.waitForURL(`**/d/${essay.id}`);
  await page.setViewportSize({ width: 440, height: 956 });
  await page.reload();
  await page.waitForFunction(() => !!window.waleEditor);
  await expect(trigger).toHaveText("1");
  await trigger.click();
  await expect(panel).toHaveCSS("width", "440px");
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

test("hands a task to the assistant, which manages the checklist with tools", async ({ page }) => {
  const essay = await seedDocument(undefined, "Assistant checklist");
  await page.goto(`/d/${essay.id}`);
  await page.waitForFunction(() => !!window.waleEditor);

  const trigger = page.getByRole("button", { name: /^Checklist \(/ });
  const panel = page.getByRole("dialog", { name: "Checklist" });
  const input = panel.getByLabel("New task");
  const chat = page.getByTestId("assistant-panel");

  await test.step("send a task to the assistant from the checklist", async () => {
    let releaseFirstReply: (() => void) | undefined;
    await page.route(
      "**/api/chat",
      async (route) => {
        await new Promise<void>((resolve) => {
          releaseFirstReply = resolve;
        });
        await route.continue();
      },
      { times: 1 },
    );

    await trigger.click();
    for (const task of ["Tighten the intro", "Find a cover image"]) {
      await input.fill(task);
      await input.press("Enter");
    }
    await expect(trigger).toHaveText("2");
    await panel.getByLabel("Send Tighten the intro to assistant").click();
    await expect(panel).toBeHidden();
    await expect(chat.locator('[data-role="user"]')).toHaveText("Tighten the intro");
    await expect(page.getByRole("button", { name: "Stop generating" })).toBeVisible();

    await trigger.click();
    await expect(
      panel.getByLabel("Send Find a cover image to assistant"),
    ).toBeDisabled();
    releaseFirstReply?.();

    await expect(chat.getByText("Done — I ticked that task off your checklist.")).toBeVisible();
    await expect(trigger).toHaveText("1");
    await expect(
      panel.getByLabel("Send Find a cover image to assistant"),
    ).toBeEnabled();
    await panel.getByLabel("Close checklist").click();
  });

  await test.step("the assistant adds and removes tasks", async () => {
    await page.getByLabel("Message input").fill("add checklist tasks: Check quotes; Write a summary");
    await page.getByLabel("Send message").click();
    await expect(chat.getByText("Added them to your checklist.")).toBeVisible();
    await expect(trigger).toHaveText("3");

    await page.getByLabel("Message input").fill('remove the checklist task "Find a cover image"');
    await page.getByLabel("Send message").click();
    await expect(chat.getByText("Removed it from your checklist.")).toBeVisible();
    await expect(trigger).toHaveText("2");
  });

  await test.step("the checklist shows and stores the assistant's changes", async () => {
    await trigger.click();
    await expect(panel.getByText("Check quotes")).toBeVisible();
    await expect(panel.getByText("Find a cover image")).toHaveCount(0);
    await expect(panel.getByText("Completed (1)")).toBeVisible();
    const meta = await readStoredDocumentMeta(essay.id);
    expect(meta.checklist?.tasks.map(({ text, done }) => [text, done])).toEqual([
      ["Tighten the intro", true],
      ["Check quotes", false],
      ["Write a summary", false],
    ]);
  });
});
