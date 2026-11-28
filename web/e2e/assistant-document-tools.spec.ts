import { test, expect, type Page } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import { resetTemporaryDocuments, seedDocument } from "./helpers/storage";

async function getEditorJSON(page: Page): Promise<JSONContent | null> {
  return page.evaluate(() => window.tiptapEditor?.getJSON() ?? null);
}

function extractText(node: JSONContent | null): string {
  if (!node) return "";

  let text = node.text ?? "";
  for (const child of node.content ?? []) {
    text += extractText(child);
  }

  return text;
}

test.describe("Assistant Document Tools", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("reads and performs a semantic block edit through backend tools", async ({
    page,
  }) => {
    const filename = `assistant-tools-${Date.now()}.json`;

    const docWithParagraph = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Original paragraph written by the user.",
            },
          ],
        },
      ],
    };
    await seedDocument(filename, docWithParagraph);

    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);
    await expect(page.locator(".tiptap")).toContainText(
      "Original paragraph written by the user.",
    );

    await page
      .getByLabel("Message input")
      .fill("Turn the first paragraph into a level 2 heading.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Updated the document using the available tools."),
    ).toBeVisible();

    await expect(async () => {
      const json = await getEditorJSON(page);
      expect(json?.content?.[0]).toMatchObject({
        type: "heading",
        attrs: { level: 2 },
      });
      expect(extractText(json)).toContain(
        "Original paragraph written by the user.",
      );
    }).toPass({ timeout: 10_000 });
  });
});
