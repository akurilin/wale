import { createHash, randomBytes } from "node:crypto";
import { constants as http } from "node:http2";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { expect, test } from "@playwright/test";
import { E2E_APP_URL } from "../e2e/helpers/env";
import { resetTestDatabase } from "../e2e/helpers/storage";
import { json } from "./http";

const endpoint = E2E_APP_URL + "/api/mcp";
const tokenUrl = "/api/oauth/token";
test.beforeEach(resetTestDatabase);
test.afterAll(resetTestDatabase);

test("discover the MCP resource and OAuth server", async ({ playwright }) => {
  const metadata = "/.well-known/oauth-protected-resource";
  const visitor = await playwright.request.newContext({
    baseURL: E2E_APP_URL,
    storageState: { cookies: [], origins: [] },
  });
  try {
    for (const url of [metadata, metadata + "/api/mcp"]) {
      expect(await json(visitor.get(url))).toMatchObject({
        resource: endpoint, authorization_servers: [E2E_APP_URL],
      });
    }
    expect(await json(visitor.get("/.well-known/oauth-authorization-server"))).toMatchObject({
      issuer: E2E_APP_URL, token_endpoint: E2E_APP_URL + tokenUrl,
    });
  } finally {
    await visitor.dispose();
  }
});

test("authorize an MCP client, work on one article and revoke access", async ({ request }) => {
  const grant = await test.step("Register the client and exchange its PKCE code", async () => {
    const clientName = "Integration editor";
    // Read the redirect in the response, so the client needs no callback listener.
    const redirect_uri = "http://127.0.0.1/callback";
    const { client_id } = await json(request.post("/api/oauth/register", {
      data: { client_name: clientName, redirect_uris: [redirect_uri] },
    }));
    const verifier = randomBytes(32).toString("base64url");
    const consent = await request.post("/api/oauth/authorize", {
      form: {
        client_id, redirect_uri, resource: endpoint, response_type: "code", decision: "approve",
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      },
      maxRedirects: 0,
    });
    expect(consent.status()).toBe(http.HTTP_STATUS_SEE_OTHER);
    const code = new URL(consent.headers().location).searchParams.get("code");
    expect(code).toBeTruthy();
    const initial = await json(request.post(tokenUrl, { form: {
      client_id, redirect_uri, code: code!, code_verifier: verifier, grant_type: "authorization_code",
    } }));
    const refreshed = await json(request.post(tokenUrl, { form: {
      client_id, grant_type: "refresh_token", refresh_token: initial.refresh_token,
    } }));
    const { grants } = await json(request.get("/api/settings/mcp-grants"));
    expect(grants).toMatchObject([{ clientName }]);
    return { client_id, id: grants[0].id, ...refreshed };
  });

  const client = new Client({ name: "integration-editor", version: "1.0.0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), {
    requestInit: { headers: { authorization: "Bearer " + grant.access_token } },
  }));
  try {
    const { tools } = await client.listTools();
    const called = new Set<string>();
    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError, name + ": " + JSON.stringify(result.content)).toBeFalsy();
      expect(result.structuredContent, name).toMatchObject({ ok: true });
      called.add(name);
      return result.structuredContent as Record<string, unknown>;
    }

    const { documentId, blockId } = await test.step("Find, read and edit an article", async () => {
      const { documentId } = await call("create_article", { title: "Garden notes", markdown: "Plant lavender." });
      expect((await call("list_articles")).articles).toContainEqual(expect.objectContaining({ documentId }));
      expect((await call("search_articles", { query: "lavender" })).results)
        .toContainEqual(expect.objectContaining({ documentId }));
      const { blocks, revision } = await call("read_document", { documentId });
      const [paragraph] = blocks as { id: string }[];
      await call("edit_document", {
        documentId, baseRevision: revision,
        operations: [{ type: "insert_block", index: 1, blockType: "p", text: "Water weekly." }],
      });
      await call("rename_article", { documentId, title: "Planting guide" });
      return { documentId, blockId: paragraph.id };
    });

    await test.step("Discuss a passage and check reviewer feedback", async () => {
      const { comment } = await call("add_comment", {
        documentId, blockId, quotedText: "lavender", comment: "Which variety?",
      });
      const thread = { documentId, commentId: (comment as { id: string }).id };
      expect((await call("read_comments", { documentId })).comments)
        .toContainEqual(expect.objectContaining({ id: thread.commentId }));
      await call("reply_to_comment", { ...thread, message: "English lavender." });
      await call("resolve_comment", thread);
      await call("delete_comment", thread);
      await call("read_feedback", { documentId });
    });

    await test.step("Finish a checklist task and update publishing details", async () => {
      await call("add_checklist_tasks", { documentId, tasks: ["Proofread"] });
      const { tasks } = await call("read_checklist", { documentId });
      const [task] = tasks as { id: string }[];
      await call("update_checklist_task", { documentId, taskId: task.id, done: true });
      await call("delete_checklist_task", { documentId, taskId: task.id });
      await call("update_hugo_metadata", { documentId, slug: "planting-guide" });
      expect((await call("read_hugo_metadata", { documentId })).slug).toBe("planting-guide");
      await call("read_memory");
      await call("delete_article", { documentId });
      await call("restore_article", { documentId });
    });

    // New tools in discovery should get a working example alongside their peers.
    expect([...called].sort()).toEqual(tools.map(tool => tool.name).sort());
  } finally {
    await client.close();
  }

  await expect(await request.post("/api/oauth/revoke", {
    form: { client_id: grant.client_id, token: grant.refresh_token },
  })).toBeOK();
  expect((await json(request.get("/api/settings/mcp-grants"))).grants)
    .not.toContainEqual(expect.objectContaining({ id: grant.id }));
});
