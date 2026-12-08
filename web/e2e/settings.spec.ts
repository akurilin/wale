import { expect, test } from "@playwright/test";
import {
  DEFAULT_DEEP_MODEL_ID,
  DEFAULT_FAST_MODEL_ID,
} from "../lib/assistant/model-ids";
import {
  createParagraphDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("Assistant Model Tiers & Settings", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("switches between Fast and Deep tiers and customizes both models in Settings", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("A draft paragraph ready for editing."),
      "Tiered Model Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const fastBtn = page.getByTestId("model-tier-fast");
    const deepBtn = page.getByTestId("model-tier-deep");

    // Defaults to Fast with sane built-in models
    await expect(fastBtn).toHaveAttribute("aria-checked", "true");
    await expect(fastBtn).toHaveAttribute("data-model-id", DEFAULT_FAST_MODEL_ID);
    await expect(deepBtn).toHaveAttribute("aria-checked", "false");
    await expect(deepBtn).toHaveAttribute("data-model-id", DEFAULT_DEEP_MODEL_ID);

    // Switching to Deep persists across reloads once PUT /api/document/usage lands
    const tierSaved = page.waitForResponse(
      (res) =>
        res.url().includes("/api/document/usage") &&
        res.request().method() === "PUT",
    );
    await deepBtn.click();
    await expect(deepBtn).toHaveAttribute("aria-checked", "true");
    await expect(fastBtn).toHaveAttribute("aria-checked", "false");
    await tierSaved;
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("model-tier-deep")).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // Open Settings directly from the assistant footer button
    await page.getByTestId("assistant-model-settings-button").click();
    await page.waitForURL(new RegExp(`/settings\\?from=${doc.id}`));

    const deepPicker = page.getByTestId("deep-model-picker");
    const fastPicker = page.getByTestId("fast-model-picker");
    await expect(deepPicker).toBeVisible();
    await expect(fastPicker).toBeVisible();

    // Customize Deep Model via search
    await deepPicker.click();
    const deepSearch = page.getByTestId("deep-model-picker-search");
    await deepSearch.fill("sonnet 5.5");
    const deepOption = page.locator(
      '[role="option"][data-model-id="anthropic/claude-sonnet-5.5"]',
    );
    await expect(deepOption).toBeVisible();
    await deepOption.click();
    await expect(page.getByTestId("settings-save-status")).toHaveText("Saved");

    // Customize Fast Model via search
    await fastPicker.click();
    const fastSearch = page.getByTestId("fast-model-picker-search");
    await fastSearch.fill("deepseek v4.1 flash");
    const fastOption = page.locator(
      '[role="option"][data-model-id="deepseek/deepseek-v4.1-flash"]',
    );
    await expect(fastOption).toBeVisible();
    await fastOption.click();
    await expect(page.getByTestId("settings-save-status")).toHaveText("Saved");

    // Reload /settings to verify Postgres persistence
    await page.reload();
    await expect(page.getByTestId("deep-model-picker")).toContainText(
      "Claude Sonnet 5.5",
    );
    await expect(page.getByTestId("fast-model-picker")).toContainText(
      "DeepSeek V4.1 Flash",
    );

    // Return to the exact document and confirm the toggle reflects both updated models
    await page.getByTestId("settings-back-link").click();
    await page.waitForURL(`**/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.getByTestId("model-tier-deep")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await expect(page.getByTestId("model-tier-deep")).toHaveAttribute(
      "data-model-id",
      "anthropic/claude-sonnet-5.5",
    );
    await expect(page.getByTestId("model-tier-fast")).toHaveAttribute(
      "data-model-id",
      "deepseek/deepseek-v4.1-flash",
    );

    // Verify outgoing /api/chat payload uses the active tier's model ID and
    // tier (which maps to reasoning effort) and updates immediately on toggle
    const sentRequests: Array<{ model?: string; modelTier?: string }> = [];
    page.on("request", (req) => {
      if (req.url().includes("/api/chat") && req.method() === "POST") {
        try {
          const payload = req.postDataJSON() as {
            model?: string;
            modelTier?: string;
          };
          if (payload?.model) sentRequests.push(payload);
        } catch {}
      }
    });

    const input = page.getByLabel("Message input");
    await input.fill("Give me a quick strategic check.");
    await input.press("Enter");
    await expect.poll(() => sentRequests.length).toBe(1);
    expect(sentRequests[0]?.model).toBe("anthropic/claude-sonnet-5.5");
    expect(sentRequests[0]?.modelTier).toBe("deep");

    // Wait for first response to settle, then toggle to Fast and send again
    await expect(page.getByLabel("Send message")).toBeVisible();
    await page.getByTestId("model-tier-fast").click();
    await input.fill("Fix grammar.");
    await input.press("Enter");
    await expect.poll(() => sentRequests.length).toBe(2);
    expect(sentRequests[1]?.model).toBe("deepseek/deepseek-v4.1-flash");
    expect(sentRequests[1]?.modelTier).toBe("fast");
  });
});
