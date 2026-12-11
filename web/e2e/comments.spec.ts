import { getSql } from "../lib/db/client";
import { test, expect, type Page } from "./helpers/test";
import { listComments } from "../lib/document/comments";
import os from "os";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  getNodeText,
  readStoredChatSession,
  readStoredDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";
import { waitForUiSettled } from "./helpers/ui";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

async function selectSubstring(page: Page, target: string) {
  await page.evaluate((needle) => {
    const editor = window.waleEditor;
    if (!editor) throw new Error("Editor not mounted");
    for (let blockIdx = 0; blockIdx < editor.children.length; blockIdx++) {
      const block = editor.children[blockIdx] as {
        children?: Array<{ text?: string }>;
      };
      const leaves = block.children ?? [];
      for (let leafIdx = 0; leafIdx < leaves.length; leafIdx++) {
        const text = leaves[leafIdx]?.text ?? "";
        const start = text.indexOf(needle);
        if (start !== -1) {
          editor.tf.focus({
            at: {
              anchor: { path: [blockIdx, leafIdx], offset: start },
              focus: { path: [blockIdx, leafIdx], offset: start + needle.length },
            },
          });
          return;
        }
      }
    }
    throw new Error(`Substring not found: ${needle}`);
  }, target);
}

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Inline Comments", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("shares author memory across drafts and comments, undoes and clears it", async ({ page }) => {
    const sql = getSql();
    const first = await seedDocument();
    const preferences = "Short paragraphs\nBritish spelling";
    const second = await seedDocument([{ id: "b1", type: "p", children: [{ text: "New draft." }] }]);
    const send = async (message: string, reply: string) => {
      const composer = page.getByLabel("Message input");
      await composer.fill(message);
      await composer.press("Meta+Enter");
      await expect(page.getByText(reply, { exact: true })).toBeVisible();
    };

    await test.step("Save from the sidebar and bound revision history", async () => {
      await sql`insert into memory_revisions (content)
        select 'Preference ' || n from generate_series(1, 10) n`;
      await page.goto(`/d/${first.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      await send(`Remember my preference: ${preferences}`, "Updated memory.");
      await expect(page.getByTestId("tool-status-update_memory")).toContainText("Memory update");
      const rows = await sql`select content from memory_revisions order by id`;
      expect(rows).toHaveLength(10);
      expect(rows[0].content).toBe("Preference 2");
      expect(rows.at(-1)?.content).toBe(preferences);
      await expect.poll(async () => JSON.stringify(await readStoredChatSession(first.id)))
        .toContain("tool-update_memory");
      const saved = await readStoredChatSession(first.id);
      const replies = saved.messages.filter(({ message }) => message.role === "assistant");
      expect(JSON.stringify(replies)).not.toContain("Short paragraphs");
      const memoryPart = replies
        .flatMap(({ message }) => message.parts)
        .find((part) => part.type === "tool-update_memory") as
        | { input?: Record<string, unknown> }
        | undefined;
      expect(memoryPart?.input).toEqual({ action: "replace" });
    });

    await test.step("Inspect a topic and a missing topic without changing memory", async () => {
      const before = await sql`select id, content from memory_revisions order by id`;
      await send("Show saved preferences about spelling", "British spelling");
      await send("Show saved preferences about punctuation", "Nothing saved about punctuation.");
      expect(await sql`select id, content from memory_revisions order by id`).toEqual(before);
    });

    await test.step("Read all preferences from another draft's margin", async () => {
      await page.goto(`/d/${second.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      await selectSubstring(page, "New draft");
      await page.getByTestId("floating-toolbar").getByRole("button", { name: "Comment" }).click();
      const draft = page.getByTestId("draft-comment-bubble");
      await draft.getByLabel("New comment").fill("Show saved preferences");
      await draft.getByRole("button", { name: "Comment", exact: true }).click();
      await page.getByRole("button", { name: "Ask Wale" }).click();
      await expect(page.getByTestId("comment-rail")).toContainText(`Saved preferences: ${preferences}`);
    });

    await test.step("Undo across drafts and erase all revisions", async () => {
      await send("Undo memory", "Restored the previous memory.");
      await send("Show saved preferences", "Saved preferences: Preference 10");
      await send("Forget everything", "Cleared saved memory and its history.");
      expect(await sql`select id from memory_revisions`).toHaveLength(0);
      await send("Show saved preferences", "Saved preferences: empty");
    });
  });

  test("retries a failed resolve with its highlight and never shows a closed thread on undo", async ({ page }) => {
    const doc = await seedDocument([{ id: "b1", type: "p", children: [{ text: "Keep this phrase." }] }]);
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await selectSubstring(page, "this phrase");
    await page.getByTestId("floating-toolbar").getByRole("button", { name: "Comment" }).click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Check this");
    let offline = true;
    await page.route(`**/api/document?id=${doc.id}`, (route) =>
      offline && route.request().method() === "PUT" ? route.abort() : route.continue(),
    );
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByTestId("retry-save-button")).toBeVisible();
    await expect(page.getByText("Check this", { exact: true })).toBeVisible();
    expect(await listComments(doc.id)).toHaveLength(0);
    offline = false;
    await page.getByTestId("retry-save-button").click();
    await expect(page.getByTestId("save-status")).toHaveText("Saved");
    const resolve = page.getByRole("button", { name: "Resolve comment" });
    await expect(resolve).toBeVisible();
    const [thread] = await listComments(doc.id);
    const mark = `comment_${thread.id}`;

    // Matching document content alone cannot authorize a stale thread action.
    const CONFLICT = 409;
    const stale = await page.request.put(`/api/document?id=${doc.id}`, {
      headers: { origin: new URL(page.url()).origin, "If-Match": '"stale"' },
      data: {
        content: await readStoredDocument(doc.id),
        commentActions: [{ type: "delete", id: thread.id }],
      },
    });
    expect(stale.status()).toBe(CONFLICT);

    // Reject the write before it reaches Postgres. Neither half may disappear.
    offline = true;
    await resolve.click();
    await expect(page.getByTestId("retry-save-button")).toBeVisible();
    expect(JSON.stringify(await readStoredDocument(doc.id))).toContain(mark);
    expect(await listComments(doc.id)).toHaveLength(1);

    offline = false;
    await page.getByTestId("retry-save-button").click();
    await expect(page.getByTestId("save-status")).toHaveText("Saved");
    expect(JSON.stringify(await readStoredDocument(doc.id))).not.toContain(mark);
    expect(await listComments(doc.id)).toHaveLength(0);
    await page.getByTestId("plate-editor").click();
    await page.keyboard.press(`${mod}+z`);
    await expect(page.locator("[data-comment-id]")).toHaveCount(0);
  });

  test("creates a margin comment without auto-reply, tracks vertical position, and lets Wale edit + undo", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [{ text: "Opening paragraph for vertical spacing." }],
        },
        {
          id: "b2",
          type: "p",
          children: [
            { text: "This sentence has a very wordy phrase inside it." },
          ],
        },
      ],
      "Essay With Comments",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Select a phrase and click Comment from the floating toolbar
    await selectSubstring(page, "very wordy phrase");
    const toolbar = page.getByTestId("floating-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Comment" }).click();

    const draftBubble = page.getByTestId("draft-comment-bubble");
    await expect(draftBubble).toBeVisible();
    await expect(draftBubble.getByLabel("New comment")).toBeFocused();
    await page.keyboard.type("Replace this with crisp prose");
    await draftBubble
      .getByRole("button", { name: "Comment", exact: true })
      .click();

    // Margin bubble appears, does NOT auto-reply, and aligns near the anchor
    const rail = page.getByTestId("comment-rail");
    await expect(rail).toBeVisible();
    const bubble = rail.locator('[data-testid^="comment-bubble-"]').first();
    await expect(bubble).toBeVisible();
    await expect(bubble).toContainText("Replace this with crisp prose");
    await expect(bubble).not.toContainText("Edited highlighted text");
    await expect(bubble).not.toContainText("I updated");

    const anchorBox = await page
      .locator("[data-comment-id]")
      .first()
      .boundingBox();
    const bubbleBox = await bubble.boundingBox();
    expect(anchorBox).not.toBeNull();
    expect(bubbleBox).not.toBeNull();
    expect(Math.abs((bubbleBox?.y ?? 0) - (anchorBox?.y ?? 0))).toBeLessThan(
      32,
    );

    // Explicitly click "Ask Wale" -> applies replacement immediately and keeps user origin
    await bubble.getByRole("button", { name: "Ask Wale" }).click();
    await expect(bubble).toContainText("Edited highlighted text", {
      timeout: 10_000,
    });
    await expect(bubble).toHaveAttribute("data-comment-origin", "user");
    await expect(page.locator("[data-comment-id]").first()).toHaveAttribute(
      "data-comment-origin",
      "user",
    );

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a crisp prose inside it.",
      );
    }).toPass({ timeout: 5000 });

    // One-click Undo restores the previous text while keeping the comment intact
    await bubble.getByRole("button", { name: "Undo" }).click();
    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a very wordy phrase inside it.",
      );
    }).toPass({ timeout: 5000 });
    await expect(bubble).toBeVisible();

    // Once Wale has joined the thread, the separate "Ask Wale" button is gone
    // and pressing Enter in the reply input sends directly to Wale
    await expect(
      bubble.getByRole("button", { name: /Ask Wale/i }),
    ).toHaveCount(0);
    const replyInput = bubble.getByLabel("Reply to comment");
    await replyInput.fill("Replace this with clean phrasing");
    await replyInput.press("Enter");
    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a clean phrasing inside it.",
      );
    }).toPass({ timeout: 10_000 });
  });

  test("handles boundary typing, full deletion, and Cmd+Z comment recovery", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [{ text: "Alpha target omega." }],
        },
      ],
      "Corner Cases",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Comment on "target"
    await selectSubstring(page, "target");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Check this word");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const bubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"]')
      .first();
    await expect(bubble).toBeVisible();

    // 1. Typing strictly inside "target" expands the commented text
    await page.getByTestId("plate-editor").click();
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      const leafIndex = (
        editor.children[0] as { children: Array<{ text: string }> }
      ).children.findIndex((c) => c.text === "target");
      editor.tf.focus({
        at: {
          anchor: { path: [0, leafIndex], offset: 3 },
          focus: { path: [0, leafIndex], offset: 3 },
        },
      });
    });
    await page.keyboard.type("XX");
    await expect(page.locator("[data-comment-id]").first()).toContainText(
      "tarXXget",
    );

    // 2. Typing at the trailing outer edge does NOT bleed yellow highlight
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      const leafIndex = (
        editor.children[0] as { children: Array<{ text: string }> }
      ).children.findIndex((c) => c.text === "tarXXget");
      editor.tf.select({
        anchor: { path: [0, leafIndex], offset: "tarXXget".length },
        focus: { path: [0, leafIndex], offset: "tarXXget".length },
      });
    });
    await page.waitForFunction(
      () => window.getSelection()?.anchorOffset === "tarXXget".length,
    );
    await page.keyboard.type(" trailing");
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "tarXXget",
    );

    // 3. Deleting the entire commented text hides the bubble immediately
    await selectSubstring(page, "tarXXget");
    await page.keyboard.press("Backspace");
    await expect(bubble).not.toBeVisible();

    // 4. Cmd+Z restores both the text AND the yellow comment bubble
    await page.keyboard.press(`${mod}+z`);
    await expect(bubble).toBeVisible();
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "tarXXget",
    );
  });

  test("uses sidebar chat context and renders real clickable links when Ask Wale links a commented phrase", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [
            { text: "Want a 3D space sim built with modern tools?" },
          ],
        },
      ],
      "Comment Link Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // 1. Mention GitHub profile in the sidebar chat so it persists for this document
    const composer = page.getByLabel("Message input");
    await composer.fill(
      "Note that my GitHub profile is https://github.com/akurilin.",
    );
    await page.getByLabel("Send message").click();
    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // 2. Highlight "a 3D space sim" and ask Wale in a margin comment to link it
    await selectSubstring(page, "a 3D space sim");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft
      .getByLabel("New comment")
      .fill("Link this to my GitHub project DRIFT");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const bubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"]')
      .first();
    await expect(bubble).toBeVisible();

    await bubble.getByRole("button", { name: "Ask Wale" }).click();

    // 3. The commented phrase becomes a real clickable <a> link (not raw Markdown)
    const link = page
      .getByTestId("plate-editor")
      .locator('a[href="https://github.com/akurilin/drift"]');
    await expect(link).toHaveText("a 3D space sim", { timeout: 15_000 });
    await expect(page.getByTestId("plate-editor")).not.toContainText(
      "[a 3D space sim]",
    );
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "a 3D space sim",
    );

    // 4. One-click Undo removes the link and restores the original plain text
    await bubble.getByRole("button", { name: "Undo" }).click();
    await expect(
      page
        .getByTestId("plate-editor")
        .locator('a[href="https://github.com/akurilin/drift"]'),
    ).toHaveCount(0, { timeout: 5_000 });
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "a 3D space sim",
    );
  });

  test("toggles the desktop comment rail to reclaim paper width, persists across reloads, and reopens for new comments", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 900 });

    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [
            {
              text: "First paragraph with a commented phrase and another phrase.",
            },
          ],
        },
      ],
      "Toggle Rail Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Create a comment so the margin rail appears
    await selectSubstring(page, "commented phrase");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Trim this down");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const rail = page.getByTestId("comment-rail");
    const paper = page.getByTestId("editor-paper");
    const toggle = page.getByTestId("comments-toggle-button");

    await expect(rail).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(toggle).toHaveAttribute("aria-label", "Comments (1)");
    await expect(toggle).toContainText("1");

    const widthWithRail = (await paper.boundingBox())!.width;

    // Hide the comment rail -> rail disappears and the writing paper widens substantially
    await toggle.click();
    await expect(rail).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toContainText("1");

    const widthWithoutRail = (await paper.boundingBox())!.width;
    expect(widthWithoutRail).toBeGreaterThan(widthWithRail + 150);

    // Clicking a commented span while hidden keeps the rail hidden so editing stays calm
    await page.locator("[data-comment-id]").first().click();
    await expect(rail).toBeHidden();

    // Hidden state persists across reload
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(rail).toBeHidden();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toContainText("1");

    // Showing comments brings the rail back cleanly
    await toggle.click();
    await expect(rail).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(
      rail.locator('[data-testid^="comment-bubble-"]').first(),
    ).toContainText("Trim this down");

    // Hide again, then start a new draft comment -> automatically reopens the rail
    await toggle.click();
    await expect(rail).toBeHidden();

    await selectSubstring(page, "another phrase");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    await expect(page.getByTestId("draft-comment-bubble")).toBeVisible();
    await expect(rail).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  test("renders Markdown formatting (lists, bold, links, inline code) inside comment bubbles", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [{ text: "A paragraph with a buried hook worth sharpening." }],
        },
      ],
      "Markdown Comments",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await selectSubstring(page, "buried hook");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();

    const markdownComment = [
      "- **Lead with the concrete pain.** Start with the hook.",
      "- Use `short` sentences and see [style guide](https://example.com/style).",
    ].join("\n");

    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill(markdownComment);
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const bubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"]')
      .first();
    await expect(bubble).toBeVisible();
    await expect(bubble.locator("ul > li")).toHaveCount(2);
    await expect(bubble.locator("strong")).toHaveText("Lead with the concrete pain.");
    await expect(bubble.locator("code")).toHaveText("short");
    const link = bubble.locator("a");
    await expect(link).toHaveText("style guide");
    await expect(link).toHaveAttribute("href", "https://example.com/style");
    await expect(bubble).not.toContainText("**Lead");
  });

  test("preserves scroll position when creating comments in the middle of a long article", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 800 });

    const paragraphs: PlateValue = Array.from({ length: 45 }, (_, i) => ({
      id: `p-${i}`,
      type: "p",
      children: [
        {
          text:
            i === 20
              ? "Paragraph 20 has a first target passage right in the middle of a long essay so we can comment on it without losing our scroll position."
              : i === 24
                ? "Paragraph 24 has a second target passage further down the same long essay to confirm repeated drafts never jump back to the top."
                : `Paragraph ${i} fills vertical space in this long-form essay with realistic prose that pushes the middle sections well below the initial fold.`,
        },
      ],
    }));

    const doc = await seedDocument(paragraphs, "Long Essay Scroll Test");
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const canvas = page.getByTestId("editor-canvas");

    const getViewportTop = (blockId: string) =>
      page.evaluate((id) => {
        const el = document.querySelector('[data-testid="editor-canvas"]') as HTMLElement;
        const target = document.querySelector(`[data-block-id="${id}"]`) as HTMLElement | null;
        if (!target) return null;
        return Math.round(
          target.getBoundingClientRect().top - el.getBoundingClientRect().top,
        );
      }, blockId);

    // Scroll to the middle of the article around paragraph 20
    const scrollBeforeFirst = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="editor-canvas"]') as HTMLElement;
      const target = document.querySelector('[data-block-id="p-20"]') as HTMLElement;
      const elRect = el.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      el.scrollTop = Math.max(0, el.scrollTop + (targetRect.top - elRect.top) - 200);
      return Math.round(el.scrollTop);
    });
    expect(scrollBeforeFirst).toBeGreaterThan(600);
    const p20Before = await getViewportTop("p-20");
    expect(p20Before).not.toBeNull();

    // Select text in paragraph 20 and open the draft comment via FloatingToolbar
    await selectSubstring(page, "first target passage");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();

    const draft = page.getByTestId("draft-comment-bubble");
    await expect(draft).toBeVisible();
    await expect(draft.getByLabel("New comment")).toBeFocused();
    await waitForUiSettled(page);

    // The highlighted paragraph and draft bubble stay anchored right in view
    // (never jumping back to the top of the article when the rail opens)
    const p20WhileDrafting = await getViewportTop("p-20");
    expect(Math.abs((p20WhileDrafting ?? 0) - (p20Before ?? 0))).toBeLessThan(20);
    const scrollWhileDraftingFirst = await canvas.evaluate((el) =>
      Math.round(el.scrollTop),
    );
    expect(scrollWhileDraftingFirst).toBeGreaterThan(600);

    // Type and submit the first comment
    await page.keyboard.type("Tighten this section");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByText("Tighten this section", { exact: true })).toBeVisible();

    await waitForUiSettled(page);
    const p20AfterSubmit = await getViewportTop("p-20");
    expect(Math.abs((p20AfterSubmit ?? 0) - (p20Before ?? 0))).toBeLessThan(20);
    const scrollAfterSubmittingFirst = await canvas.evaluate((el) =>
      Math.round(el.scrollTop),
    );

    // Now create a SECOND comment further down (tests stale animatedIds / repeated draft focus)
    const p24Before = await getViewportTop("p-24");
    await selectSubstring(page, "second target passage");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();

    await expect(draft).toBeVisible();
    await expect(draft.getByLabel("New comment")).toBeFocused();

    await waitForUiSettled(page);
    const p24WhileDrafting = await getViewportTop("p-24");
    expect(Math.abs((p24WhileDrafting ?? 0) - (p24Before ?? 0))).toBeLessThan(20);
    const scrollWhileDraftingSecond = await canvas.evaluate((el) =>
      Math.round(el.scrollTop),
    );
    expect(Math.abs(scrollWhileDraftingSecond - scrollAfterSubmittingFirst)).toBeLessThan(20);
  });

  test("lets Ask Wale inside a margin comment edit outside the highlighted span and syncs to the editor", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p-above",
          type: "p",
          children: [
            {
              text: "Commercial software has a built-in incentive to keep adding complexity.",
            },
          ],
        },
        {
          id: "p-commented",
          type: "p",
          children: [
            {
              text: "Nobody gets hired for keeping things boring.",
            },
          ],
        },
        {
          id: "p-below",
          type: "p",
          children: [{ text: "More changes lead to a monstrosity product." }],
        },
      ],
      "Cross-Paragraph Comment Edit",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await selectSubstring(page, "Nobody gets hired for keeping things boring.");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();

    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Merge this into the paragraph above");
    await draft.getByRole("button", { name: /Ask Wale/i }).click();

    // The live editor pulls the server-side edit_document merge cleanly
    await expect.poll(async () => {
      const blocks = await getEditorValue(page);
      return blocks.map((b) => getNodeText(b));
    }).toEqual([
      "Commercial software has a built-in incentive to keep adding complexity. Nobody gets hired for keeping things boring.",
      "More changes lead to a monstrosity product.",
    ]);

    // And the persisted document in Postgres matches without being overwritten by a stale client save
    const stored = await readStoredDocument(doc.id);
    expect(stored.map((b) => getNodeText(b))).toEqual([
      "Commercial software has a built-in incentive to keep adding complexity. Nobody gets hired for keeping things boring.",
      "More changes lead to a monstrosity product.",
    ]);
  });

  test("allows drag-selecting commented text starting from the trailing edge of the highlight", async ({
    page,
  }) => {
    const ending = "Nobody gets hired for keeping things boring.";
    const paragraph = `Interviewers will even ask you outright about the most complex system you've ever built. ${ending}`;
    const doc = await seedDocument(
      [{ id: "p-1", type: "p", children: [{ text: paragraph }] }],
      "Comment Selection Drag Test",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await selectSubstring(page, paragraph);
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Test comment");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(page.getByText("Test comment", { exact: true })).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });

    // Measure the actual glyphs since the line breaks depend on the browser's font.
    const { end, start, nobody, things, boring } = await page.evaluate(() => {
      const span = document.querySelector("[data-comment-id]")!;
      const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT);
      const textNode = walker.nextNode() as Text;
      const text = textNode.data;
      const rangeOf = (index: number) => {
        const range = document.createRange();
        range.setStart(textNode, index);
        range.setEnd(textNode, index + 1);
        const rect = range.getBoundingClientRect();
        return { left: rect.left, right: rect.right, y: (rect.top + rect.bottom) / 2 };
      };
      return {
        end: rangeOf(text.length - 1),
        start: rangeOf(0),
        nobody: rangeOf(text.indexOf("Nobody")),
        things: rangeOf(text.indexOf("things")),
        boring: rangeOf(text.indexOf("boring")),
      };
    });

    const pastEnd = end.right + 10;
    const selection = () =>
      page.evaluate(() => {
        const editor = window.waleEditor!;
        return {
          browser: window.getSelection()?.toString(),
          editor: editor.selection && editor.api.string(editor.selection),
        };
      });

    async function dragBack(
      fromX: number,
      toX: number,
      toY: number,
      expected: string | RegExp,
    ) {
      await page.mouse.click(pastEnd, end.y);
      await expect.poll(selection).toEqual({ browser: "", editor: "" });
      await page.mouse.move(fromX, end.y);
      await page.mouse.down();

      // During a burst of moves Slate can restore the previous selection.
      // Establish a live drag on the last word before extending it to the target.
      await page.mouse.move(boring.left, boring.y);
      const lastWord = expect.stringMatching(/^boring\.?$/);
      await expect.poll(selection).toEqual({ browser: lastWord, editor: lastWord });
      await page.mouse.move(toX, toY);

      // The final pointer event can precede Slate's selection update. Verify
      // both endpoints of the gesture, including the result after release.
      const text = typeof expected === "string" ? expected : expect.stringMatching(expected);
      const target = { browser: text, editor: text };
      await expect.poll(selection).toEqual(target);
      await page.mouse.up();
      await expect.poll(selection).toEqual(target);
    }

    await test.step("Drag back to the start of the paragraph", () =>
      dragBack(end.right, start.left, start.y, paragraph),
    );
    await test.step("Drag up to the start of the last sentence", () =>
      dragBack(end.right, nobody.left, nobody.y, ending),
    );
    await test.step("Drag inside the highlight along the final line", () => {
      const inset = 2;
      return dragBack(end.right - inset, things.left - inset, things.y, /things boring/);
    });
  });
});

test.describe("Portrait editor", () => {
  test.use({ viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true });

  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("keeps prose full width while switching panels and commenting by touch", async ({ page }) => {
    const doc = await seedDocument(
      [{ id: "intro", type: "p", children: [{ text: "A very wordy introduction." }] }],
      "A long document title that should leave room for the controls",
    );
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const files = page.getByTestId("file-explorer");
    const assistant = page.getByTestId("assistant-panel-header");
    const paper = page.getByTestId("editor-paper");
    await expect(files).toBeHidden();
    await expect(assistant).toBeHidden();
    await expect(paper).toHaveCSS("width", "440px");
    await page.getByLabel("Toggle documents panel").tap();
    await expect(files).toBeVisible();
    await page.getByLabel("Toggle assistant panel").tap();
    await expect(files).toBeHidden();
    await expect(assistant).toBeVisible();
    await page.getByLabel("Toggle assistant panel").tap();

    await selectSubstring(page, "very wordy");
    await expect(page.getByTestId("floating-toolbar")).toBeVisible();
    await page.getByTestId("floating-toolbar").getByLabel("Comment").tap();
    await page.getByLabel("New comment").fill("Can we shorten this?");
    await expect(page.getByTestId("floating-toolbar")).toBeHidden();
    await page.getByTestId("draft-comment-bubble")
      .getByRole("button", { name: "Comment", exact: true }).tap();
    const rail = page.getByTestId("comment-rail");
    const thread = rail.locator('[data-testid^="comment-bubble-"]').first();
    await expect(thread).toContainText("Can we shorten this?");
    await page.getByLabel("Close comments").tap();
    await expect(rail).toBeHidden();
    await expect(paper).toHaveCSS("width", "440px");
    await page.locator("[data-comment-id]").first().tap();
    await expect(rail).toContainText("very wordy");
    await page.getByLabel("Reply to comment").fill("Try a shorter opening.");
    await page.getByLabel("Send reply").tap();
    await expect(thread).toContainText("Try a shorter opening.");
    await expect(rail).toBeVisible();
    await page.getByLabel("Close comments").tap();
    await page.getByLabel("Comments (1)").tap();
    await expect(rail).toBeVisible();

    // Returning to laptop width restores the two independent sidebars.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(files).toBeVisible();
    await expect(assistant).toBeVisible();
    await expect(rail).toHaveCSS("width", "260px");
  });
});
