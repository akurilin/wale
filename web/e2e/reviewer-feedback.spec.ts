import type { Browser } from "@playwright/test";
import { leaveReviewerComment } from "./helpers/reviewer";
import {
  createParagraphDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";
import { expect, test, type Page } from "./helpers/test";

test.afterEach(async () => {
  await resetTestDatabase();
});

async function shareDraft(author: Page, browser: Browser) {
  const draft = await seedDocument(
    createParagraphDocument("The ferry leaves the harbor at sunrise."),
    "Ferry guide",
  );
  await author.goto(`/d/${draft.id}`);
  await author.waitForFunction(() => !!window.waleEditor);
  await author.getByTestId("share-button").click();
  await author.getByTestId("create-share-link-button").click();
  const url = await author.getByTestId("share-link-url").innerText();

  // Open the link without the author's session.
  const context = await browser.newContext({
    storageState: { cookies: [], origins: [] },
  });
  const reviewer = await context.newPage();
  await reviewer.goto(new URL(url).pathname);
  await reviewer.getByTestId("reviewer-name-input").fill("Sam");
  await reviewer.getByTestId("reviewer-identity-submit").click();
  await expect(reviewer.getByTestId("reviewer-identity-chip")).toContainText("Sam");
  return reviewer;
}

test("author answers and resolves a review with multiple comments", async ({
  page,
  browser,
}) => {
  const reviewer = await test.step("Share the draft with Sam", () =>
    shareDraft(page, browser),
  );
  await test.step("Leave two questions on the same draft", async () => {
    await leaveReviewerComment(reviewer, "harbor", "Which pier?");
    await leaveReviewerComment(reviewer, "sunrise", "What time exactly?");
  });

  await test.step("Answer the first question and close both threads", async () => {
    await page.reload();
    await expect(page.getByTestId("feedback-count-badge")).toHaveText("2");
    await page.getByTestId("feedback-button").click();
    const threads = page.getByTestId(/^feedback-bubble-/);
    const first = threads.filter({ hasText: "Which pier?" });
    await first.click();
    await first.getByRole("textbox").fill("Pier seven.");
    await first.getByLabel("Send reply").click();
    await expect(first).toContainText("Pier seven.");
    await first.getByLabel("Resolve comment").click();
    await expect(threads).toHaveCount(1);
    await expect(threads).toContainText("What time exactly?");
    await threads.getByLabel("Resolve comment").click();
    await expect(threads).toHaveCount(0);
  });

  await test.step("Read the answer in the resolved review", async () => {
    await reviewer.reload();
    const toggle = reviewer.getByTestId("resolved-feedback-toggle");
    await expect(toggle).toContainText("Resolved by author (2)");
    await toggle.click();
    const resolved = reviewer.getByTestId("resolved-feedback-section");
    const questions = resolved.getByTestId(/^feedback-bubble-/);
    await expect(questions.filter({ hasText: "Which pier?" })).toContainText("Pier seven.");
    await expect(resolved).toContainText("What time exactly?");
  });
  await reviewer.context().close();
});

test("reviewer corrects a comment and withdraws another before the author replies", async ({
  page,
  browser,
}) => {
  const reviewer = await test.step("Share the draft with Sam", () =>
    shareDraft(page, browser),
  );
  await test.step("Correct the first note and remove a duplicate", async () => {
    await leaveReviewerComment(reviewer, "ferry", "Add the route.");
    await leaveReviewerComment(reviewer, "harbor", "Where does it go?");
    const threads = reviewer.getByTestId(/^feedback-bubble-/);
    const note = threads.filter({ hasText: "Add the route." });
    await note.getByLabel("Edit message").click();
    await reviewer.getByRole("textbox", { name: "Edit message" }).fill("Name the destination.");
    await reviewer.getByRole("button", { name: "Save", exact: true }).click();
    await expect(threads.filter({ hasText: "Name the destination." })).toBeVisible();

    const duplicate = threads.filter({ hasText: "Where does it go?" });
    await duplicate.getByLabel("Delete comment").click();
    await duplicate.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(threads).toHaveCount(1);
  });
  await reviewer.context().close();

  await test.step("The author receives only the corrected note", async () => {
    await page.reload();
    await expect(page.getByTestId("feedback-count-badge")).toHaveText("1");
    await page.getByTestId("feedback-button").click();
    await expect(page.getByTestId(/^feedback-bubble-/)).toContainText("Name the destination.");
  });
});
