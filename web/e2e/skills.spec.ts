import { expect, test } from "./helpers/test";
import { E2E_APP_URL } from "./global-setup";
import {
  createParagraphDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("Assistant Skills & Slash Commands", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("manages Skills in Settings with validation, persistence, and removal", async ({
    page,
    request,
  }) => {
    const addBtn = page.getByTestId("skills-add-button");
    const saveBtn = page.getByTestId("skills-save-button");
    const status = page.getByTestId("skills-status");

    await test.step("starts empty and validates empty, invalid, and duplicate commands", async () => {
      await page.goto("/settings");
      await expect(page.getByTestId("skills-empty")).toBeVisible();
      await expect(saveBtn).toBeDisabled();

      // Add first skill; command input gets focus automatically.
      await addBtn.click();
      await expect(page.getByTestId("skill-row")).toHaveCount(1);
      const firstRow = page.getByTestId("skill-row").nth(0);
      await expect(firstRow.getByTestId("skill-command-input")).toBeFocused();
      await expect(saveBtn).toBeDisabled();

      // Typing invalid characters shows an immediate inline validation error.
      await firstRow.getByTestId("skill-command-input").fill("bad command!");
      await expect(firstRow.getByTestId("skill-command-error")).toBeVisible();
      await expect(saveBtn).toBeDisabled();

      // Clear command and type instructions -> shows required command error.
      await firstRow.getByTestId("skill-command-input").fill("");
      await firstRow
        .getByTestId("skill-prompt-input")
        .fill("Tighten prose and cut filler words without altering facts.");
      await expect(firstRow.getByTestId("skill-command-error")).toHaveText(
        "Command is required.",
      );
      await expect(saveBtn).toBeDisabled();

      // Fix first command (leading `/` is stripped cleanly).
      await firstRow.getByTestId("skill-command-input").fill("/copyedit");
      await expect(firstRow.getByTestId("skill-command-error")).toBeHidden();
      await expect(saveBtn).toBeEnabled();

      // Add second skill with a duplicate command -> duplicate error blocks save.
      await addBtn.click();
      await expect(page.getByTestId("skill-row")).toHaveCount(2);
      const secondRow = page.getByTestId("skill-row").nth(1);
      await secondRow.getByTestId("skill-command-input").fill("COPYEDIT");
      await secondRow
        .getByTestId("skill-prompt-input")
        .fill("Verify every claim and flag unsupported statistics.");
      await expect(secondRow.getByTestId("skill-command-error")).toContainText(
        "Duplicate command",
      );
      await expect(saveBtn).toBeDisabled();

      // API also rejects duplicates with a 400 error.
      const dupRes = await request.put("/api/settings", {
        headers: { origin: E2E_APP_URL },
        data: {
          skills: [
            { id: "s1", command: "copyedit", prompt: "First" },
            { id: "s2", command: "/COPYEDIT", prompt: "Second" },
          ],
        },
      });
      expect(dupRes.status()).toBe(400);
      const dupBody = (await dupRes.json()) as { error?: string };
      expect(dupBody.error).toContain("Duplicate");

      // Fix second command and save both skills.
      await secondRow.getByTestId("skill-command-input").fill("fact-check");
      await expect(secondRow.getByTestId("skill-command-error")).toBeHidden();
      await expect(saveBtn).toBeEnabled();

      await saveBtn.click();
      await expect(status).toHaveText("Saved");
      await expect(saveBtn).toBeDisabled();
    });

    await test.step("persists across reload and removes a skill cleanly", async () => {
      await page.reload();
      await expect(page.getByTestId("skill-row")).toHaveCount(2);
      await expect(
        page.getByTestId("skill-row").nth(0).getByTestId("skill-command-input"),
      ).toHaveValue("copyedit");
      await expect(
        page.getByTestId("skill-row").nth(1).getByTestId("skill-command-input"),
      ).toHaveValue("fact-check");

      // Remove the first skill and save.
      await page
        .getByTestId("skill-row")
        .nth(0)
        .getByLabel("Remove skill")
        .click();
      await expect(page.getByTestId("skill-row")).toHaveCount(1);
      await expect(saveBtn).toBeEnabled();

      await saveBtn.click();
      await expect(status).toHaveText("Saved");

      await page.reload();
      await expect(page.getByTestId("skill-row")).toHaveCount(1);
      await expect(
        page.getByTestId("skill-row").nth(0).getByTestId("skill-command-input"),
      ).toHaveValue("fact-check");
    });
  });

  test("invokes skills via autocomplete menu and direct slash command in the Assistant", async ({
    page,
    request,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument(
        "Ninety percent of drafts improve after a focused editorial pass.",
      ),
      "Skill Invocation Draft",
    );

    const seedRes = await request.put("/api/settings", {
      headers: { origin: E2E_APP_URL },
      data: {
        skills: [
          {
            id: "skill-copyedit",
            command: "copyedit",
            prompt: "Tighten prose and cut unnecessary adverbs.",
          },
          {
            id: "skill-fact-check",
            command: "fact-check",
            prompt: "Verify every numerical claim and cite uncertainties.",
          },
        ],
      },
    });
    expect(seedRes.status()).toBe(200);

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const input = page.getByLabel("Message input");
    const menu = page.getByTestId("skill-autocomplete-menu");
    const options = page.getByTestId("skill-autocomplete-option");

    await test.step("opens autocomplete on '/', supports Escape and keyboard navigation, and sends invoked skill context", async () => {
      await input.click();
      await input.fill("/");
      await expect(menu).toBeVisible();
      await expect(options).toHaveCount(2);
      await expect(options.nth(0)).toHaveAttribute(
        "data-skill-command",
        "copyedit",
      );
      await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
      await expect(options.nth(1)).toHaveAttribute(
        "data-skill-command",
        "fact-check",
      );

      // Escape dismisses the menu; editing the prefix re-opens it.
      await input.press("Escape");
      await expect(menu).toBeHidden();
      await input.pressSequentially("f");
      await expect(menu).toBeVisible();
      await expect(options).toHaveCount(1);
      await expect(options.nth(0)).toHaveAttribute(
        "data-skill-command",
        "fact-check",
      );

      // Backspace back to `/` shows both, then ArrowDown + Enter selects
      // `/fact-check ` WITHOUT submitting the form.
      await input.press("Backspace");
      await expect(options).toHaveCount(2);
      await input.press("ArrowDown");
      await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
      await input.press("Enter");

      await expect(menu).toBeHidden();
      await expect(input).toHaveValue("/fact-check ");
      await expect(input).toBeFocused();

      // Append extra direction and submit.
      await input.pressSequentially("focus on the opening claim");
      const chatRequestPromise = page.waitForRequest(
        (req) => req.url().includes("/api/chat") && req.method() === "POST",
      );
      await input.press("Enter");
      const chatRequest = await chatRequestPromise;
      const body = chatRequest.postDataJSON() as {
        requestContexts?: Record<string, string>;
      };
      const attachedContexts = Object.values(body.requestContexts ?? {});
      expect(
        attachedContexts.some(
          (ctx) =>
            ctx.includes("Invoked skill (/fact-check):") &&
            ctx.includes("Verify every numerical claim and cite uncertainties."),
        ),
      ).toBe(true);

      await expect(
        page.getByText(
          "Applied skill /fact-check (Verify every numerical claim and cite uncertainties.) to: /fact-check focus on the opening claim",
        ),
      ).toBeVisible();
    });

    await test.step("invokes a skill typed directly without using the menu", async () => {
      await expect(page.getByLabel("Send message")).toBeVisible();
      await input.fill("/copyedit tighten intro");
      await expect(menu).toBeHidden();
      await input.press("Enter");

      await expect(
        page.getByText(
          "Applied skill /copyedit (Tighten prose and cut unnecessary adverbs.) to: /copyedit tighten intro",
        ),
      ).toBeVisible();
    });

    await test.step("server-side fallback resolves slash commands when requestContexts is omitted", async () => {
      const apiRes = await request.post("/api/chat", {
        headers: { origin: E2E_APP_URL },
        data: {
          mode: "chat",
          document: { id: doc.id },
          messages: [
            {
              id: "direct-user-1",
              role: "user",
              parts: [{ type: "text", text: "/copyedit polish headline" }],
            },
          ],
        },
      });
      expect(apiRes.status()).toBe(200);
      const streamText = await apiRes.text();
      expect(streamText).toContain(
        "Applied skill /copyedit (Tighten prose and cut unnecessary adverbs.) to: /copyedit polish headline",
      );
    });
  });
});
