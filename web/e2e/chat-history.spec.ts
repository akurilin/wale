import { test, expect } from "@playwright/test";
import {
  createParagraphDocument,
  readStoredChatSession,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

test.describe("Chat Sessions", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("persists per-file chat sessions in Postgres across reloads, follow-ups, and file switches", async ({
    page,
  }) => {
    const d1 = await seedDocument(
      createParagraphDocument("Essay one"),
      "Essay One",
    );
    const d2 = await seedDocument(
      createParagraphDocument("Essay two"),
      "Essay Two",
    );

    await page.goto(`/?doc=${d1.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const resetButton = page.getByTestId("reset-session-button");
    await expect(resetButton).toBeDisabled();

    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("Message for essay one");
    await composer.press("Enter");

    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(resetButton).toBeEnabled();

    await expect(async () => {
      const session = await readStoredChatSession(d1.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Full page reload restores the exact saved session from Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toContainText([
      "Message for essay one",
    ]);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1);

    // Follow-up message after reload continues the same session and persists
    await page.locator(".aui-composer-input").first().fill("Follow-up on essay one");
    await page.locator(".aui-composer-input").first().press("Enter");

    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(d1.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(4);
    }).toPass({ timeout: 5_000 });

    // Switching to another file starts its own independent session
    await page.getByTestId("file-explorer").getByText("Essay Two").click();
    await page.waitForURL(`**/?doc=${d2.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.getByTestId("reset-session-button")).toBeDisabled();

    await page.locator(".aui-composer-input").first().fill("Message for essay two");
    await page.locator(".aui-composer-input").first().press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(d2.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Switching back to Essay One restores its two-turn session intact
    await page.getByTestId("file-explorer").getByText("Essay One").click();
    await page.waitForURL(`**/?doc=${d1.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toContainText([
      "Message for essay one",
      "Follow-up on essay one",
    ]);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2);
  });

  test("resets a file's chat session in UI and Postgres via the New session button", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Draft paragraph"),
      "Resettable Essay",
    );

    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("First session question");
    await composer.press("Enter");

    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Cancelling the inline confirmation leaves the session untouched
    await page.getByTestId("reset-session-button").click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "First session question",
    ]);

    // Type a queued draft before resetting to confirm New session keeps it intact
    await composer.fill("Queued prompt for the fresh session");

    // Confirming clears the session in UI and Postgres without wiping the composer draft
    await page.getByTestId("reset-session-button").click();
    await page.getByTestId("confirm-reset-session").click();

    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(0);
    await expect(page.getByText("Hello there!")).toBeVisible();
    await expect(page.getByTestId("reset-session-button")).toBeDisabled();
    await expect(page.locator(".aui-composer-input").first()).toHaveValue(
      "Queued prompt for the fresh session",
    );

    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages).toHaveLength(0);
    }).toPass({ timeout: 5_000 });

    // Reloading confirms the reset persisted in Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.getByText("Hello there!")).toBeVisible();

    // Starting a brand-new session after reset saves cleanly
    await page.locator(".aui-composer-input").first().fill("Brand new session");
    await page.locator(".aui-composer-input").first().press("Enter");

    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Brand new session",
    ]);
    await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  });
});
