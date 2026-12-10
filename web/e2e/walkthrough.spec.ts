import { waitForUiSettled } from "./helpers/ui";
import { test, expect } from "./helpers/test";
import { resetTestDatabase, seedDocument } from "./helpers/storage";

test.afterEach(async () => {
  await resetTestDatabase();
});

test("walk through a draft, ask about a step and replay after editing", async ({
  page,
}) => {
  const opening = "Can anyone learn to recognize good writing?";
  const ending = "Taste grows with every book you read.";
  const doc = await seedDocument(
    [
      opening,
      ...Array.from(
        { length: 32 },
        (_, i) =>
          `Example ${i} shows how a reader’s expectations shift across a paragraph.`,
      ),
      ending,
    ].map((text, i) => ({
      id: `paragraph${i}`,
      type: "p",
      children: [{ text }],
    })),
    "A question of taste",
  );
  const player = page.getByRole("complementary", { name: "Walkthrough" });
  const editor = page.getByTestId("plate-editor");
  const canvas = page.getByTestId("editor-canvas");
  const startingParagraph = editor.locator('[data-block-id="paragraph16"]');
  const paragraphOffset = () =>
    startingParagraph.evaluate((el) => {
      const canvas = el.closest('[data-testid="editor-canvas"]')!;
      return el.getBoundingClientRect().top - canvas.getBoundingClientRect().top;
    });
  let startOffset: number;
  const highlights = editor.locator("[data-walkthrough]");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });

  await test.step("Launch the saved card in manual mode", async () => {
    await page.goto(`/d/${doc.id}`);
    await page
      .getByLabel("Message input")
      .fill("Walk me through this argument");
    await page.getByLabel("Send message").click();
    await expect(button("Step by step")).toBeEnabled();
    await startingParagraph.evaluate((el) => el.scrollIntoView({ block: "start" }));
    // Start partway through a paragraph to catch a jump to its first line.
    await canvas.evaluate((el) => el.scrollBy(0, 12));
    startOffset = await paragraphOffset();
    expect(startOffset).toBeLessThan(0);
    await button("Step by step").click();
    await expect(player).toContainText("Step 1 of 3");
    await expect(editor).not.toHaveAttribute("contenteditable", "true");
    await expect(highlights).toHaveText(opening);
    await expect(highlights).toBeInViewport();
    await button("Next step").click();
    await expect(highlights).toHaveText([opening, ending]);
    await expect(highlights.last()).toBeInViewport();
    await player.getByText(opening, { exact: false }).click();
    await expect(highlights.first()).toBeInViewport();
  });

  await test.step("Interrupt playback on a phone and resume the same step", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(button("Play")).toBeInViewport();
    await expect(highlights.first()).toBeInViewport({ ratio: 1 });
    await button("Play").click();
    await button("Pause").click();
    await player.getByLabel("Ask about this step").fill("Why does this work?");
    await button("Send question").click();
    await expect(player).toContainText("We are discussing step 2 of 3");
    await button("Resume").click();
    await button("Pause").click();
    await button("Exit walkthrough").click();
    await waitForUiSettled(page);
    // The phone wraps lines differently. The paragraph should still be at the top.
    expect(Math.abs((await paragraphOffset()) - startOffset)).toBeLessThanOrEqual(1);
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(highlights).toHaveCount(0);
    await expect(editor).toHaveAttribute("contenteditable", "true");
  });

  await test.step("Disable both controls on unrelated edits and restore them on undo", async () => {
    await page.reload();
    await expect(button("Autoplay")).toBeEnabled();
    await editor.getByText(/^Example 0 /).click();
    await page.keyboard.insertText("Unexpected detour. ");
    await expect(button("Step by step")).toBeDisabled();
    await expect(button("Autoplay")).toBeDisabled();
    await expect(page.getByText(/The text has changed/)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(button("Step by step")).toBeEnabled();
    await expect(button("Autoplay")).toBeEnabled();
  });

  await test.step("Keep the card through a rewritten quote and replay after undo", async () => {
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      editor.tf.focus();
      editor.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: editor.api.end([0])!,
      });
    });
    await page.keyboard.press("ControlOrMeta+b");
    await expect(
      editor.locator("strong, b").filter({ hasText: opening }),
    ).toBeVisible();
    await expect(button("Autoplay")).toBeEnabled();
    await page.keyboard.insertText("A different question.");
    await expect(button("Autoplay")).toBeDisabled();
    await page.keyboard.press("ControlOrMeta+z");
    await expect(button("Autoplay")).toBeEnabled();
    const start = await canvas.evaluate(el => el.scrollTop);
    await button("Autoplay").click();
    await expect(highlights).toHaveText(opening);
    await page.getByLabel("Playback speed").selectOption("1.5");
    await expect(player).toContainText("Step 2 of 3");
    await expect(highlights).toHaveText([opening, ending]);
    await button("Next step").click();
    await expect(highlights).toHaveCount(0);
    await button("Finish walkthrough").click();
    await waitForUiSettled(page);
    expect(await canvas.evaluate(el => el.scrollTop)).toBe(start);
  });
});
