import sharp from "sharp";
import { createImageAsset } from "../lib/assets/storage";
import { createComment, listComments } from "../lib/document/comments";
import {
  getNodeText,
  readStoredDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";
import { expect, test } from "./helpers/test";

async function makeTestPng(): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 40,
      channels: 4,
      background: { r: 30, g: 130, b: 190, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

test.describe("Assistant Multi-Article Tools", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("splits an article with an embedded image, edits/renames/deletes across articles, and inspects deleted articles on opt-in", async ({
    page,
  }) => {
    const asset = await createImageAsset({
      rawBytes: new Uint8Array(await makeTestPng()),
      originalFilename: "harbor.png",
    });

    const migratedCommentId = "c_split_note1";
    const original = await seedDocument(
      [
        {
          id: "intro-1",
          type: "p",
          children: [{ text: "Opening thesis that stays in the first article." }],
        },
        {
          id: "img-1",
          type: "img",
          assetId: asset.id,
          alt: "Harbor lighthouse",
          caption: "Figure 1: Fog rolling in",
          width: asset.width,
          height: asset.height,
          children: [{ text: "" }],
        },
        {
          id: "tail-1",
          type: "p",
          children: [
            { text: "Deep dive paragraph with " },
            {
              text: "important emphasis",
              bold: true,
              comment: true,
              [`comment_${migratedCommentId}`]: true,
            },
            { text: " that moves to part two." },
          ],
        },
      ],
      "Original Essay",
    );

    await createComment({
      id: migratedCommentId,
      docId: original.id,
      quotedText: "important emphasis",
      initialMessage: "Keep this phrasing punchy.",
      role: "user",
    });

    await test.step("Split the trailing section, image, and inline comment into a new article", async () => {
      await page.goto(`/d/${original.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      await expect(page.getByTestId("plate-editor")).toContainText(
        "Opening thesis that stays in the first article.",
      );
      await expect(
        page.locator(`[data-testid="image-block"][data-asset-id="${asset.id}"]`),
      ).toBeVisible();
      await expect(page.getByText("Keep this phrasing punchy.")).toBeVisible();

      await page.getByLabel("Message input").fill('split into "Part Two"');
      await page.getByLabel("Send message").click();

      const partTwoLink = page
        .getByTestId("assistant-panel")
        .getByRole("link", { name: "Part Two" });
      await expect(partTwoLink).toBeVisible();

      // Sidebar refreshes live with the newly created article.
      await expect(
        page.getByRole("button", { name: "Part Two", exact: true }),
      ).toBeVisible();

      // Open editor reflects the atomic move out of the source article (including comment).
      await expect(page.getByTestId("plate-editor")).toContainText(
        "Opening thesis that stays in the first article.",
      );
      await expect(page.getByTestId("plate-editor")).not.toContainText(
        "Deep dive paragraph",
      );
      await expect(
        page.locator(`[data-testid="image-block"][data-asset-id="${asset.id}"]`),
      ).toHaveCount(0);
      await expect(page.getByText("Keep this phrasing punchy.")).toHaveCount(0);

      // Click the in-chat article link to open the newly created article.
      await partTwoLink.click();
      await expect(page).not.toHaveURL(`/d/${original.id}`);
      await expect(page.getByTestId("plate-editor")).toContainText(
        "Deep dive paragraph with important emphasis that moves to part two.",
      );
      await expect(
        page.locator(`[data-testid="image-block"][data-asset-id="${asset.id}"]`),
      ).toBeVisible();
      // Migrated open comment thread appears anchored in the new article's margin rail.
      await expect(page.getByText("Keep this phrasing punchy.")).toBeVisible();

      // Original source comment row remains intact for source Version History safety,
      // while the target received its own distinct cloned comment ID.
      const partTwoId = page.url().split("/d/")[1];
      const [sourceComments, targetComments] = await Promise.all([
        listComments(original.id),
        listComments(partTwoId),
      ]);
      expect(sourceComments.map((c) => c.id)).toContain(migratedCommentId);
      expect(targetComments).toHaveLength(1);
      expect(targetComments[0].id).not.toBe(migratedCommentId);
      expect(targetComments[0].quotedText).toBe("important emphasis");
      expect(targetComments[0].messages[0]?.content).toBe(
        "Keep this phrasing punchy.",
      );
    });

    await test.step("Edit another article with insert_markdown, rename active article, and enforce delete guardrails", async () => {
      await page
        .getByLabel("Message input")
        .fill('append markdown to "Original Essay": ## Follow-up\n\nAdded **bold** note.');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Appended markdown to/i),
      ).toBeVisible();

      // Persisted background article received the markdown blocks.
      const updatedOriginal = await readStoredDocument(original.id);
      expect(getNodeText(updatedOriginal)).toContain("Follow-up");
      expect(getNodeText(updatedOriginal)).toContain("Added bold note.");

      // Active editor stays untouched.
      await expect(page.getByTestId("plate-editor")).not.toContainText("Follow-up");

      // Rename the currently open article and verify top bar + sidebar update live.
      await page
        .getByLabel("Message input")
        .fill('rename this article to "Part Two Revised"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText('Renamed this article to "Part Two Revised".'),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Part Two Revised", exact: true }),
      ).toBeVisible();

      // Deleting the currently open article is refused.
      await page.getByLabel("Message input").fill("delete this article");
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Cannot delete the currently open article/i),
      ).toBeVisible();

      // Deleting another article removes it from the sidebar live, yet remains
      // inspectable when explicitly requested with includeDeleted: true.
      await page
        .getByLabel("Message input")
        .fill('delete article "Original Essay"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText('Deleted "Original Essay".'),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Original Essay", exact: true }),
      ).toHaveCount(0);

      await page
        .getByLabel("Message input")
        .fill('inspect deleted article "Original Essay"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Deleted article "Original Essay" contains:.*Opening thesis/i),
      ).toBeVisible();
    });

    await test.step("Full-text search across all articles and within a selected subset", async () => {
      await seedDocument(
        [
          {
            id: "notes-1",
            type: "p",
            children: [
              { text: "A separate field log about " },
              { text: "important emphasis", italic: true },
              { text: " and coastal weather." },
            ],
          },
        ],
        "Field Log",
      );

      // Workspace-wide search matches across bold/italic inline leaf boundaries in both articles.
      await page
        .getByLabel("Message input")
        .fill('search articles for "with important emphasis"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Found 1 matching article\(s\): Part Two Revised/i),
      ).toBeVisible();
      await expect(
        page.getByTestId("tool-status-search_articles").last(),
      ).toContainText('Searched articles for “with important emphasis”');

      // Multi-article search matches both active articles (and excludes the deleted one).
      await page
        .getByLabel("Message input")
        .fill('search articles for "important emphasis"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Found 2 matching article\(s\):.*Part Two Revised.*Field Log|Found 2 matching article\(s\):.*Field Log.*Part Two Revised/i),
      ).toBeVisible();

      // Scoped search restricted to a caller-selected subset of documents.
      await page
        .getByLabel("Message input")
        .fill('search in "Field Log" for "important emphasis"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Scoped search \(1 searched\): Field Log/i),
      ).toBeVisible();
      await expect(
        page.getByTestId("tool-status-search_articles").last(),
      ).toContainText('Searched 1 article for “important emphasis”');

      // Image caption search matches the moved image block in Part Two Revised.
      await page
        .getByLabel("Message input")
        .fill('search articles for "Fog rolling in"');
      await page.getByLabel("Send message").click();
      await expect(
        page.getByText(/Found 1 matching article\(s\): Part Two Revised \(Harbor lighthouse — Figure 1: Fog rolling in\)/i),
      ).toBeVisible();
    });
  });
});
