import { randomUUID } from "node:crypto";
import { constants as http } from "node:http2";
import { expect, test } from "@playwright/test";
import type { UIMessage } from "ai";
import { unzipSync } from "fflate";
import { E2E_APP_URL } from "../e2e/helpers/env";
import { createParagraphDocument, resetTestDatabase, seedDocument } from "../e2e/helpers/storage";
import { createEmptyChatSessions } from "../lib/assistant/chat-session";
import { getSessionCookieName } from "../lib/auth/session";
import { json } from "./http";

test.beforeEach(resetTestDatabase);
test.afterAll(resetTestDatabase);

test("server metadata, Google sign-in redirect and logout", async ({ request }) => {
  expect(await json(request.get("/api/health"))).toEqual({ ok: true });
  expect((await json(request.get("/api/version"))).version).toBeTruthy();
  expect((await json(request.get("/api/openapi.json"))).paths).toHaveProperty("/api/articles");
  expect((await json(request.get("/api/models"))).models).toContainEqual(
    expect.objectContaining({ id: expect.any(String), displayName: expect.any(String) }),
  );

  // Inspect both redirects locally. Logout clears only this test's cookie jar.
  const login = await request.get("/api/auth/google", { maxRedirects: 0 });
  expect(login.status()).toBe(http.HTTP_STATUS_TEMPORARY_REDIRECT);
  expect(new URL(login.headers().location).origin).toBe("https://accounts.google.com");
  const logout = await request.post("/api/auth/logout", { maxRedirects: 0 });
  expect(logout.status()).toBe(http.HTTP_STATUS_SEE_OTHER);
  expect(logout.headers().location).toBe(E2E_APP_URL + "/login");
  expect(logout.headers()["set-cookie"]).toContain(getSessionCookieName() + "=;");
  expect(logout.headers()["set-cookie"]).toContain("Max-Age=0");
});

test("create, save, archive a revision and delete a file", async ({ request }) => {
  const { file } = await json(request.post("/api/files", { data: { title: "Field notes" } }));
  const { id } = file;
  await json(request.patch("/api/files", { data: { id, title: "Edited notes" } }));
  expect((await json(request.get("/api/files"))).files).toContainEqual(
    expect.objectContaining({ id, title: "Edited notes" }),
  );

  const url = "/api/document?id=" + id;
  const original = await request.get(url);
  await expect(original).toBeOK();
  const content = createParagraphDocument("First draft.");
  await json(request.put(url, {
    headers: { "If-Match": original.headers().etag },
    data: { content },
  }));
  expect(await json(request.get(url))).toEqual(content);

  const history = "/api/document/revisions?id=" + id;
  await json(request.post(history, { data: { draft: content } }));
  expect((await json(request.get(history))).revisions).toMatchObject([{ reason: "conflict" }]);
  expect(await json(request.delete("/api/files?id=" + id))).toEqual({ ok: true });
});

test("save an article's checklist, Hugo metadata and model selection", async ({ request }) => {
  const { id } = await seedDocument();
  const checklist = "/api/document/checklist?id=" + id;
  const task = { id: randomUUID(), text: "Proofread", done: false };
  await json(request.patch(checklist, { data: { tasks: [task], removed: [] } }));
  expect((await json(request.get(checklist))).checklist.tasks).toEqual([task]);

  const hugo = "/api/document/hugo?id=" + id;
  await json(request.patch(hugo, { data: { slug: "field-notes" } }));
  expect((await json(request.get(hugo))).hugo.slug).toBe("field-notes");

  const usage = "/api/document/usage?id=" + id;
  await json(request.put(usage, { data: { selectedModelTier: "deep" } }));
  expect((await json(request.get(usage))).selectedModelTier).toBe("deep");
});

test("stream an assistant reply, title it and save the chat", async ({ request }) => {
  const { id } = await seedDocument();
  const prompt = "Show saved preferences";
  const message: UIMessage = { id: "question", role: "user", parts: [{ type: "text", text: prompt }] };
  const reply = await request.post("/api/chat", {
    headers: { accept: "text/event-stream" },
    data: { document: { id }, messages: [message] },
  });
  await expect(reply).toBeOK();
  expect(await reply.text()).toContain("Saved preferences:");
  expect((await json(request.post("/api/chat/title", { data: { userText: prompt } }))).title).toBeTruthy();

  const url = "/api/files/messages?id=" + id;
  const chats = createEmptyChatSessions();
  const session = { headId: message.id, messages: [{ parentId: null, message }] };
  chats.sessions[0].session = session;
  await json(request.put(url, { data: { sessions: chats } }));
  const { sessions } = await json(request.get(url));
  expect(sessions.sessions[0].session).toEqual(session);
  expect(await json(request.delete(url))).toEqual({ ok: true });
});

test("discuss an inline comment with the assistant", async ({ request }) => {
  const quote = "First draft";
  const { id: docId } = await seedDocument(createParagraphDocument(quote));
  const { comment } = await json(request.post("/api/comments", {
    data: { docId, quotedText: quote, initialMessage: "What do you think?" },
  }));
  const url = "/api/comments/" + comment.id;
  expect((await json(request.get("/api/comments", { params: { docId } }))).comments)
    .toContainEqual(expect.objectContaining({ id: comment.id }));
  const { comment: reply } = await json(request.post(url + "/chat"));
  expect(reply.messages.at(-1).role).toBe("assistant");
  expect((await json(request.patch(url, { data: { status: "resolved" } }))).comment.status)
    .toBe("resolved");
  expect(await json(request.delete(url))).toEqual({ ok: true });
});

test("save workspace settings and writing preferences", async ({ request }) => {
  const skill = { command: "trim", prompt: "Keep the intro short." };
  await json(request.put("/api/settings", { data: { skills: [skill] } }));
  expect((await json(request.get("/api/settings"))).settings.skills).toMatchObject([skill]);
  const content = "Use sentence case.";
  await json(request.put("/api/memory", { data: { action: "replace", content } }));
  expect((await json(request.get("/api/memory"))).content).toBe(content);
});

test("import, download and delete an article with a personal API token", async ({ request, playwright }) => {
  const tokenUrl = "/api/settings/api-token";
  const created = await json(request.post(tokenUrl));
  const { apiToken } = await json(request.put(tokenUrl));
  expect(apiToken.token).not.toBe(created.apiToken.token);
  const agent = await playwright.request.newContext({
    baseURL: E2E_APP_URL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { authorization: "Bearer " + apiToken.token },
  });
  try {
    const source = `---
title: "Field notes"
date: 2026-01-01
draft: true
---

First draft.
`;
    const { documentId, status } = await json(agent.post("/api/import/hugo", { multipart: {
      sourcePath: "content/blog/field-notes.md",
      file: { name: "field-notes.md", mimeType: "text/markdown", buffer: Buffer.from(source) },
    } }));
    expect(status).toBe("created");
    expect((await json(agent.get("/api/articles"))).articles).toContainEqual(
      expect.objectContaining({ id: documentId, title: "Field notes" }),
    );
    const download = await agent.get("/api/export/hugo/" + documentId, { params: { format: "markdown" } });
    await expect(download).toBeOK();
    expect(await download.text()).toBe(source);

    const backup = await request.get("/api/export");
    await expect(backup).toBeOK();
    expect(Object.keys(unzipSync(await backup.body()))).toContain("manifest.json");
    expect((await agent.delete("/api/articles/" + documentId)).status()).toBe(http.HTTP_STATUS_NO_CONTENT);
  } finally {
    await agent.dispose();
  }
});
