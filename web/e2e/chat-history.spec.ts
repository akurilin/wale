import { test, expect } from "./helpers/test";
import {
  createParagraphDocument,
  readStoredChatSession,
  readStoredChatSessions,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("Chat Sessions", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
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

    await page.goto(`/d/${d1.id}`);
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
    await page.waitForURL(`**/d/${d2.id}`);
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
    await page.waitForURL(`**/d/${d1.id}`);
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

    await page.goto(`/d/${doc.id}`);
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

  test("supports multiple concurrent chat session tabs that persist across reloads until cleared or closed", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Long essay draft for multi-session work."),
      "Multi-Session Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const tabs = page.getByTestId("chat-session-tab");
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toContainText("New chat");

    // 1. Send a message in Tab 1 -> the title model names the tab once the
    // reply settles (the mock keeps the prompt's first three words)
    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("Note that tab one is for polish");
    await composer.press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(tabs.first()).toHaveText("Note that tab");

    // Queue a draft in Tab 1 before opening Tab 2
    await composer.fill("Queued tab one follow-up");

    // 2. Add Tab 2 via the "+" button
    await page.getByTestId("add-session-tab").click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.locator(".aui-composer-input").first()).toHaveValue("");

    // Send a separate conversation in Tab 2
    await page
      .locator(".aui-composer-input")
      .first()
      .fill("Note that tab two is for strategy");
    await page.locator(".aui-composer-input").first().press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });

    // Double-click Tab 2 to give it a custom name
    await tabs.nth(1).dblclick();
    const renameInput = page.getByTestId("rename-session-input");
    await expect(renameInput).toBeVisible();
    await renameInput.fill("Strategy");
    await renameInput.press("Enter");
    await expect(tabs.nth(1)).toContainText("Strategy");

    // Confirm both tabs persisted in Postgres
    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(2);
      expect(stored.sessions[0].session.messages.length).toBeGreaterThanOrEqual(2);
      expect(stored.sessions[1].session.messages.length).toBeGreaterThanOrEqual(2);
      expect(stored.sessions[0]).toMatchObject({
        title: "Note that tab",
        generatedTitle: true,
      });
      expect(stored.sessions[1].title).toBe("Strategy");
    }).toPass({ timeout: 5_000 });

    // Switching back to Tab 1 restores both its history and queued composer draft
    await tabs.first().click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);
    await expect(page.locator(".aui-composer-input").first()).toHaveValue(
      "Queued tab one follow-up",
    );

    // Switch back to Tab 2 ("Strategy") and reload the browser completely
    await tabs.nth(1).click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab two is for strategy",
    ]);

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    // Both tabs, custom name, active tab selection, and both histories survive reload
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(tabs.nth(1)).toContainText("Strategy");
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab two is for strategy",
    ]);

    // Clearing Tab 2 wipes ONLY Tab 2 while keeping Tab 1 intact
    await page.getByTestId("reset-session-button").click();
    await page.getByTestId("confirm-reset-session").click();
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);

    await tabs.first().click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);

    // Closing Tab 2 removes it permanently and survives reload
    await tabs.nth(1).hover();
    await tabs.nth(1).getByTestId("close-session-tab").click();
    await expect(tabs).toHaveCount(1);

    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(1);
    }).toPass({ timeout: 5_000 });

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText("Note that tab");
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);

    // Closing the last remaining tab starts a brand-new empty session
    const lastTabId = await tabs.first().getAttribute("data-session-id");
    await tabs.first().getByTestId("close-session-tab").click();
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).not.toHaveAttribute(
      "data-session-id",
      lastTabId ?? "",
    );
    await expect(tabs.first()).toContainText("New chat");
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);

    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(1);
      expect(stored.sessions[0].session.messages).toHaveLength(0);
    }).toPass({ timeout: 5_000 });
  });
});
