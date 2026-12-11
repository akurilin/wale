import { expect, test } from "@playwright/test";
import sharp from "sharp";
import { E2E_APP_URL } from "../e2e/helpers/env";
import { createParagraphDocument, resetTestDatabase, seedDocument } from "../e2e/helpers/storage";
import { json } from "./http";

test.beforeEach(resetTestDatabase);
test.afterAll(resetTestDatabase);

test("share an illustrated draft, collect feedback and close the review", async ({ request, playwright }) => {
  const quote = "Review this figure";
  const { link, docId, assetId, image } = await test.step("Upload a figure and share the draft", async () => {
    const buffer = await sharp({ create: { width: 1, height: 1, channels: 3, background: "white" } }).png().toBuffer();
    const { asset } = await json(request.post("/api/assets", {
      multipart: { file: { name: "figure.png", mimeType: "image/png", buffer } },
    }));
    const image = await request.get("/api/assets/" + asset.id);
    await expect(image).toBeOK();
    expect(image.headers()["content-type"]).toBe("image/png");
    const { id: docId } = await seedDocument([
      ...createParagraphDocument(quote, "intro"),
      {
        id: "figure", type: "img", assetId: asset.id, alt: "Figure", caption: "",
        width: asset.width, height: asset.height, children: [{ text: "" }],
      },
    ]);
    const { link } = await json(request.post("/api/share-links", { data: { docId } }));
    expect((await json(request.get("/api/share-links", { params: { docId } }))).activeLink.id).toBe(link.id);
    return { link, docId, assetId: asset.id, image: await image.body() };
  });

  // Start with an empty cookie jar so the share URL and reviewer identity grant access.
  const reviewer = await playwright.request.newContext({
    baseURL: E2E_APP_URL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { origin: E2E_APP_URL },
  });
  const share = "/api/share/" + new URL(link.shareUrl).pathname.split("/").pop();
  try {
    const commentId = await test.step("Review the figure and leave a comment", async () => {
      const identity = await json(reviewer.post(share + "/identity", { data: { name: "Sam" } }));
      expect(identity.reviewer.name).toBe("Sam");
      const figure = await reviewer.get(share + "/assets/" + assetId);
      await expect(figure).toBeOK();
      expect(await figure.body()).toEqual(image);

      const comments = share + "/comments";
      const { revision } = await json(reviewer.get(comments));
      const postComment = (message: string) => json(reviewer.post(comments, {
        data: { message, expectedRevision: revision, segments: [{ blockId: "intro", start: 0, end: quote.length }] },
      }));
      const { comment: withdrawn } = await postComment("Too small?");
      expect(await json(reviewer.delete(comments + "/" + withdrawn.id))).toEqual({ ok: true });

      const { comment } = await postComment("Nice figure.");
      const reply = await json(reviewer.patch(comments + "/" + comment.id, { data: { message: "Keep it." } }));
      expect(reply.comment.messages.at(-1).content).toBe("Keep it.");
      return comment.id;
    });

    await test.step("Resolve the feedback and retire the link", async () => {
      const feedback = await json(request.get("/api/feedback", { params: { docId } }));
      expect(feedback.comments).toMatchObject([{ id: commentId, quotedText: quote }]);
      const thread = "/api/feedback/" + commentId;
      expect((await json(request.patch(thread, { data: { status: "resolved" } }))).comment.status).toBe("resolved");
      expect(await json(request.delete(thread))).toEqual({ ok: true });
      await json(request.delete("/api/reviewer-copies/" + feedback.reviewers[0].id));
      const url = "/api/share-links/" + link.id;
      expect((await json(request.patch(url, { data: { revoke: true } }))).link.revokedAt).toBeTruthy();
      expect(await json(request.delete(url))).toEqual({ ok: true });
    });
  } finally {
    await reviewer.dispose();
  }
});
