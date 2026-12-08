import { test, expect } from "@playwright/test";
import type { PlateValue } from "../lib/document/plate-doc";
import { resetTestDatabase, seedDocument } from "./helpers/storage";

const REPEATED = "Nobody gets hired for keeping things boring";
const QUOTED = "the repo is turning into a recipe";
const FILLER_PARAGRAPHS = 24;

/**
 * Long doc where the cited phrase appears twice (early and late) so the
 * test can check the jump lands on the cited copy, not the first one.
 */
function buildDocument(): PlateValue {
  const filler = (prefix: string) =>
    Array.from({ length: FILLER_PARAGRAPHS }, (_, i) => ({
      id: `${prefix}${i}`,
      type: "p",
      children: [
        {
          text: `Filler paragraph ${prefix}${i} keeps the essay long enough to scroll through several screens of prose.`,
        },
      ],
    }));
  return [
    { id: "early", type: "p", children: [{ text: `${REPEATED}, said nobody.` }] },
    ...filler("a"),
    {
      id: "mid",
      type: "p",
      children: [{ text: `In a world of personal software, ${QUOTED}.` }],
    },
    ...filler("b"),
    { id: "late", type: "p", children: [{ text: `Remember: ${REPEATED}.` }] },
    ...filler("c"),
  ];
}

test.describe("Assistant passage links", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("jumps the editor to cited and quoted passages", async ({ page }) => {
    const doc = await seedDocument(buildDocument(), "Passage Links");
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page
      .getByLabel("Message input")
      .fill(`Cite "${REPEATED}" and quote "${QUOTED}"`);
    await page.getByLabel("Send message").click();

    const panel = page.getByTestId("assistant-panel");
    const links = panel.locator("[data-passage-link]");
    // Cited link + auto-detected quote; the quoted rewrite that isn't in the
    // document stays plain text.
    await expect(links).toHaveCount(2);
    await expect(panel.getByText(/A suggested rewrite/)).toBeVisible();
    await expect(
      panel.locator("[data-passage-link]", { hasText: "A suggested rewrite" }),
    ).toHaveCount(0);

    // Explicit citation → the second ("late") copy scrolls into view and pulses.
    await links.filter({ hasText: REPEATED }).click();
    const late = page.locator('[data-block-id="late"]');
    await expect(late).toBeInViewport();
    await expect(late.locator("[data-passage-pulse]")).toHaveText(REPEATED);
    await expect(
      page.locator('[data-block-id="early"] [data-passage-pulse]'),
    ).toHaveCount(0);

    // Auto-linked plain quote → its paragraph scrolls into view and pulses.
    await links.filter({ hasText: QUOTED }).click();
    const mid = page.locator('[data-block-id="mid"]');
    await expect(mid).toBeInViewport();
    await expect(mid.locator("[data-passage-pulse]")).toHaveText(QUOTED);

    // Editing the quoted text away turns its link back into plain text.
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      const index = editor.children.findIndex(
        (block) => (block as { id?: string }).id === "mid",
      );
      editor.tf.insertText("Rewritten paragraph.", {
        at: {
          anchor: { path: [index, 0], offset: 0 },
          focus: editor.api.end([index])!,
        },
      });
    });
    await expect(links).toHaveCount(1);
    await expect(panel.locator(".aui-md-p", { hasText: QUOTED })).toBeVisible();
  });
});
