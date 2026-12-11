import { expect, test } from "./helpers/test";
import { E2E_APP_URL } from "./global-setup";
import { waitForUiSettled } from "./helpers/ui";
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

  test("edits, persists, undoes, enforces UTF-8 byte limit, and clears Assistant Memory", async ({
    page,
    request,
  }) => {
    const firstMemory = "- Use British spelling\n- Keep paragraphs punchy";
    const secondMemory = "- Prefer Oxford commas\n- Avoid em-dashes";
    const firstBytes = Buffer.byteLength(firstMemory, "utf8");

    const textarea = page.getByTestId("memory-textarea");
    const byteCount = page.getByTestId("memory-byte-count");
    const saveBtn = page.getByTestId("memory-save");
    const undoBtn = page.getByTestId("memory-undo");
    const clearBtn = page.getByTestId("memory-clear");
    const status = page.getByTestId("memory-status");

    await test.step("starts empty and saves first revision", async () => {
      await page.goto("/settings");
      await expect(textarea).toHaveValue("");
      await expect(byteCount).toHaveText("0 / 4,096 bytes");
      await expect(saveBtn).toBeDisabled();
      await expect(undoBtn).toBeDisabled();
      await expect(clearBtn).toBeDisabled();

      await textarea.fill(firstMemory);
      await expect(byteCount).toHaveText(`${firstBytes} / 4,096 bytes`);
      await expect(saveBtn).toBeEnabled();

      await saveBtn.click();
      await expect(status).toHaveText("Saved");
      await expect(saveBtn).toBeDisabled();
      await expect(undoBtn).toBeEnabled();
      await expect(clearBtn).toBeEnabled();
    });

    await test.step("persists across reload and enforces the 4,096 UTF-8 byte limit", async () => {
      await page.reload();
      await expect(textarea).toHaveValue(firstMemory);
      await expect(undoBtn).toBeEnabled();

      // 2,049 2-byte UTF-8 characters = 4,098 bytes (> 4,096 byte cap).
      const overLimit = "é".repeat(2049);
      await textarea.fill(overLimit);
      await expect(byteCount).toContainText("4,098 / 4,096 bytes");
      await expect(byteCount).toContainText("over limit");
      await expect(textarea).toHaveAttribute("aria-invalid", "true");
      await expect(saveBtn).toBeDisabled();

      const overLimitRes = await request.put("/api/memory", {
        headers: { origin: E2E_APP_URL },
        data: { action: "replace", content: overLimit },
      });
      expect(overLimitRes.status()).toBe(400);
      const overLimitBody = await overLimitRes.json();
      expect(overLimitBody.ok).toBe(false);
      expect(overLimitBody.memory.content).toBe(firstMemory);
    });

    await test.step("saves a second revision and undoes back to the first", async () => {
      await textarea.fill(secondMemory);
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await expect(status).toHaveText("Saved");

      await undoBtn.click();
      await expect(textarea).toHaveValue(firstMemory);
      await expect(status).toContainText("Restored");

      await page.reload();
      await expect(textarea).toHaveValue(firstMemory);
      await expect(undoBtn).toBeEnabled();
    });

    await test.step("permanently clears memory and history after inline confirmation", async () => {
      await clearBtn.click();
      const banner = page.getByTestId("memory-clear-confirm-banner");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("undo history");

      await page.getByTestId("memory-clear-cancel").click();
      await expect(banner).toBeHidden();
      await expect(textarea).toHaveValue(firstMemory);

      await clearBtn.click();
      await page.getByTestId("memory-clear-confirm").click();
      await expect(banner).toBeHidden();
      await expect(textarea).toHaveValue("");
      await expect(byteCount).toHaveText("0 / 4,096 bytes");
      await expect(undoBtn).toBeDisabled();
      await expect(clearBtn).toBeDisabled();

      await page.reload();
      await expect(textarea).toHaveValue("");
      await expect(undoBtn).toBeDisabled();

      const getRes = await request.get("/api/memory");
      expect(getRes.status()).toBe(200);
      expect(getRes.headers()["cache-control"]).toContain("no-store");
      expect(await getRes.json()).toEqual({
        content: "",
        canUndo: false,
        maxBytes: 4096,
      });
    });
  });

  test("Escape on Settings returns to the previous screen without preempting pickers, confirmations, or focused inputs", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Draft content for Escape back navigation."),
      "Escape Back Draft",
    );

    await test.step("Escape immediately returns to the originating document", async () => {
      await page.goto(`/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);

      await page.getByTestId("assistant-model-settings-button").click();
      await page.waitForURL(new RegExp(`/settings\\?from=${doc.id}`));
      await expect(page.getByTestId("deep-model-picker")).toBeVisible();

      await page.keyboard.press("Escape");
      await page.waitForURL(`**/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
    });

    await test.step("Escape closes an open model picker first, then returns on the second press", async () => {
      await page.getByTestId("assistant-model-settings-button").click();
      await page.waitForURL(new RegExp(`/settings\\?from=${doc.id}`));

      const deepPicker = page.getByTestId("deep-model-picker");
      await deepPicker.click();
      const deepSearch = page.getByTestId("deep-model-picker-search");
      await expect(deepSearch).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(deepSearch).toBeHidden();
      await waitForUiSettled(page);
      expect(page.url()).toContain(`/settings?from=${doc.id}`);

      await page.keyboard.press("Escape");
      await page.waitForURL(`**/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
    });

    await test.step("Escape blurs a focused input first, then returns on the second press", async () => {
      await page.getByTestId("assistant-model-settings-button").click();
      await page.waitForURL(new RegExp(`/settings\\?from=${doc.id}`));

      const textarea = page.getByTestId("memory-textarea");
      await textarea.click();
      await textarea.fill("Unsaved preference");
      await expect(textarea).toBeFocused();

      await page.keyboard.press("Escape");
      await expect(textarea).not.toBeFocused();
      await expect(textarea).toHaveValue("Unsaved preference");
      await waitForUiSettled(page);
      expect(page.url()).toContain(`/settings?from=${doc.id}`);

      await page.keyboard.press("Escape");
      await page.waitForURL(`**/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
    });

    await test.step("Escape dismisses an inline confirmation banner before returning via fallback home route", async () => {
      await page.goto("/settings");
      const textarea = page.getByTestId("memory-textarea");
      await textarea.fill("Keep concise");
      await page.getByTestId("memory-save").click();
      await expect(page.getByTestId("memory-status")).toHaveText("Saved");

      await page.getByTestId("memory-clear").click();
      const banner = page.getByTestId("memory-clear-confirm-banner");
      await expect(banner).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(banner).toBeHidden();
      await waitForUiSettled(page);
      expect(new URL(page.url()).pathname).toBe("/settings");

      await page.keyboard.press("Escape");
      await page.waitForURL(`**/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
    });
  });
});
