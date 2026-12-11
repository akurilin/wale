import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { once } from "node:events";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { constants as http } from "node:http2";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import type { APIRequestContext } from "@playwright/test";
import { test, expect, type Page } from "./helpers/test";
import { E2E_APP_URL, E2E_AUTH_SECRET } from "./global-setup";
import { waitForUiSettled } from "./helpers/ui";
import { resetTestDatabase } from "./helpers/storage";
import { getSql } from "../lib/db/client";

const endpoint = E2E_APP_URL + "/api/mcp";
const metadata = E2E_APP_URL + "/.well-known/oauth-protected-resource";
let callbackServer: Server;
let callback: string;
const name = "Wale desktop client";
const bearer = (access: string) => ({ Authorization: "Bearer " + access });
const tokenPath = "/api/oauth/token";
const cursorCallback = "cursor://anysphere.cursor-mcp/oauth/callback";
const reverseDnsCallback = "com.example.editor:/oauth/callback";

async function authorize(page: Page, request: APIRequestContext) {
  const registration = await request.post("/api/oauth/register", {
    data: { client_name: name, redirect_uris: [callback, cursorCallback, reverseDnsCallback] },
  });
  expect(registration.status()).toBe(http.HTTP_STATUS_CREATED);
  const { client_id } = await registration.json();
  const verifier = randomBytes(32).toString("base64url");
  const params = new URLSearchParams({
    client_id,
    redirect_uri: callback,
    state: "return-state",
    resource: endpoint + "/",
    scope: "mcp:tools offline_access",
    response_type: "code",
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });
  const consent = "/oauth/authorize?" + params;
  await page.goto(consent);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Approve" }).click();
  await page.waitForURL(callback + "?**");
  const returned = new URL(page.url()).searchParams;
  expect(returned.get("state")).toBe("return-state");
  const code = returned.get("code")!;
  expect(code).toMatch(/^wale_mcp_code_/);
  const exchange = {
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: callback,
    client_id,
    resource: endpoint,
  };
  const wrongKey = await request.post(tokenPath, {
    form: { ...exchange, code_verifier: randomBytes(32).toString("base64url") },
  });
  expect(await wrongKey.json()).toMatchObject({ error: "invalid_grant" });
  const wrongResource = await request.post(tokenPath, {
    form: { ...exchange, resource: E2E_APP_URL + "/" },
  });
  expect(await wrongResource.json()).toMatchObject({ error: "invalid_target" });
  const res = await request.post(tokenPath, { form: exchange });
  expect(await res.json()).toMatchObject({
    access_token: expect.stringMatching(/^wale_mcp_at_/),
    refresh_token: expect.stringMatching(/^wale_mcp_rt_/),
    scope: "mcp:tools",
  });
  expect(res.headers()).toMatchObject({ "cache-control": "no-store", pragma: "no-cache" });
  return {
    ...((await res.json()) as { access_token: string; refresh_token: string }),
    client_id,
    exchange,
    consent,
  };
}

test.beforeEach(async () => {
  // A real loopback listener receives the browser redirect just like a desktop OAuth client.
  callbackServer = createServer((_req, res) => res.end("Return to the client."));
  callbackServer.listen(0, "127.0.0.1");
  await once(callbackServer, "listening");
  callback = `http://127.0.0.1:${(callbackServer.address() as AddressInfo).port}/callback`;
});
test.afterEach(async () => {
  await new Promise<void>((resolve) => callbackServer.close(() => resolve()));
  await resetTestDatabase();
});

test("browser consent, discovery, legacy handshake and replay revocation", async ({ page, request }) => {
  await test.step("Require an MCP access token and advertise discovery", async () => {
    const unauthorized = await fetch(endpoint);
    expect(unauthorized.status).toBe(http.HTTP_STATUS_UNAUTHORIZED);
    expect(unauthorized.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${metadata}"`);
    expect((await request.get(endpoint)).status()).toBe(http.HTTP_STATUS_UNAUTHORIZED);
    const pat = await request.post("/api/settings/api-token", { headers: { origin: E2E_APP_URL } });
    expect(
      (await request.get(endpoint, { headers: bearer((await pat.json()).apiToken.token) })).status(),
    ).toBe(http.HTTP_STATUS_UNAUTHORIZED);
    expect(
      (await request.post(endpoint, { headers: { Origin: "https://other.example.org" } })).status(),
    ).toBe(http.HTTP_STATUS_FORBIDDEN);
    for (const path of [metadata, metadata + "/api/mcp"]) {
      const res = await fetch(path);
      expect(await res.json()).toMatchObject({
        resource: endpoint,
        authorization_servers: [E2E_APP_URL],
        scopes_supported: ["mcp:tools"],
      });
    }
    for (const redirect_uri of [
      "https://127.0.0.1/cb",
      "https://private.local/cb",
      callback + "#fragment",
      "javascript:/callback",
      "data://editor/callback",
      "file:///callback",
      "blob:/callback",
      "cursor://editor/call back",
      cursorCallback + "#fragment",
    ]) {
      const rejected = await request.post("/api/oauth/register", {
        data: { redirect_uris: [redirect_uri] },
      });
      expect(await rejected.json()).toMatchObject({ error: "invalid_redirect_uri" });
    }
    const discovery = await fetch(E2E_APP_URL + "/.well-known/oauth-authorization-server");
    expect(await discovery.json()).toMatchObject({
      issuer: E2E_APP_URL,
      code_challenge_methods_supported: ["S256"],
      registration_endpoint: E2E_APP_URL + "/api/oauth/register",
    });
  });
  const grant = await test.step("Approve a registered client and exchange its one-use code", () =>
    authorize(page, request));
  await test.step("Preserve login return, validate the callback again and honor denial", async () => {
    const login = await fetch(E2E_APP_URL + grant.consent, { redirect: "manual" });
    expect(new URL(login.headers.get("location")!, E2E_APP_URL).searchParams.get("next")).toBe(
      grant.consent,
    );
    const invalid = new URL(grant.consent, E2E_APP_URL);
    invalid.searchParams.set("redirect_uri", "https://other.example.org/callback");
    await page.goto(invalid.href);
    await expect(page.getByRole("heading", { name: "Connection unavailable" })).toBeVisible();
    invalid.searchParams.set("client_id", "unregistered");
    invalid.searchParams.set("redirect_uri", callback);
    await page.goto(invalid.href);
    await expect(page.getByRole("heading", { name: "Connection unavailable" })).toBeVisible();
    await page.goto(grant.consent);
    await page.getByRole("button", { name: "Deny" }).click();
    await page.waitForURL(callback + "?**");
    expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
    const reused = await request.post(tokenPath, { form: grant.exchange });
    expect(await reused.json()).toMatchObject({ error: "invalid_grant" });
  });
  await test.step("Return validation errors only to the registered callback", async () => {
    for (const [key, value, error] of [
      ["code_challenge_method", "plain", "invalid_request"],
      ["response_type", "token", "unsupported_response_type"],
      ["scope", "admin", "invalid_scope"],
      ["resource", E2E_APP_URL, "invalid_target"],
      ["state", "x".repeat(1025), "invalid_request"],
    ]) {
      const url = new URL(grant.consent, E2E_APP_URL);
      url.searchParams.set(key, value);
      await page.goto(url.href);
      const target = new URL(callback);
      target.searchParams.set("error", error);
      if (key !== "state") target.searchParams.set("state", "return-state");
      await expect(page).toHaveURL(target.href);
    }
    for (const uri of [cursorCallback, reverseDnsCallback]) {
      const url = new URL(grant.consent, E2E_APP_URL);
      url.searchParams.set("redirect_uri", uri);
      url.searchParams.set("scope", "  ");
      await page.goto(url.href);
      await expect(page.getByText(uri === cursorCallback ? "cursor://anysphere.cursor-mcp" : uri)).toBeVisible();
      // Inspect the Location header without launching an OS protocol handler.
      const res = await request.post("/api/oauth/authorize", {
        headers: { origin: E2E_APP_URL },
        form: { ...Object.fromEntries(url.searchParams), decision: "approve" },
        maxRedirects: 0,
      });
      expect(res.status()).toBe(http.HTTP_STATUS_SEE_OTHER);
      const returned = new URL(res.headers().location);
      expect(returned.href.split("?")[0]).toBe(uri);
      expect(returned.searchParams.get("code")).toMatch(/^wale_mcp_code_/);
    }
  });
  await test.step("Serve legacy initialize and acknowledge initialized", async () => {
    const headers = { ...bearer(grant.access_token), Accept: "application/json, text/event-stream" };
    const hello = await request.post(endpoint, {
      headers,
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "legacy", version: "1" },
        },
      },
    });
    expect(hello.status()).toBe(http.HTTP_STATUS_OK);
    expect(await hello.text()).toContain("2025-11-25");
    const initialized = await request.post(endpoint, {
      headers,
      data: { jsonrpc: "2.0", method: "notifications/initialized" },
    });
    expect(initialized.status()).toBe(http.HTTP_STATUS_ACCEPTED);
  });
  await test.step("Allow concurrent rotation and revoke both sessions after the grace period", async () => {
    const form = {
      grant_type: "refresh_token",
      refresh_token: grant.refresh_token,
      client_id: grant.client_id,
      scope: "  ",
    };
    const rotate = async (refresh_token: string) => {
      const res = await request.post(tokenPath, { form: { ...form, refresh_token } });
      expect(res.status()).toBe(http.HTTP_STATUS_OK);
      const pair = await res.json();
      expect(pair.refresh_token).toMatch(/^wale_mcp_rt_/);
      expect(pair.refresh_token).not.toBe(refresh_token);
      return pair;
    };
    const siblings = await Promise.all([rotate(grant.refresh_token), rotate(grant.refresh_token)]);
    const descendants = await Promise.all(siblings.map(pair => rotate(pair.refresh_token)));
    // Move only the shared parent past grace. Its HMAC also checks the persisted digest format.
    const hash = createHmac("sha256", E2E_AUTH_SECRET).update(grant.refresh_token).digest("hex");
    await getSql()`update mcp_oauth_tokens set used_at = now() - interval '61 seconds' where token_hash = ${hash}`;
    const replay = await request.post(tokenPath, { form });
    expect(replay.status()).toBe(http.HTTP_STATUS_BAD_REQUEST);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    for (const access of [grant.access_token, ...siblings.concat(descendants).map(pair => pair.access_token)]) {
      expect((await request.get(endpoint, { headers: bearer(access) })).status()).toBe(
        http.HTTP_STATUS_UNAUTHORIZED,
      );
    }
  });
  await test.step("Revoke an active grant through the public revocation endpoint", async () => {
    const second = await authorize(page, request);
    const form = { token: second.refresh_token, client_id: second.client_id };
    expect((await request.post("/api/oauth/revoke", { form })).status()).toBe(http.HTTP_STATUS_OK);
    expect((await request.get(endpoint, { headers: bearer(second.access_token) })).status()).toBe(http.HTTP_STATUS_UNAUTHORIZED);
    expect((await request.post("/api/oauth/revoke", { form: { token: "unknown" } })).status()).toBe(http.HTTP_STATUS_OK);
  });
});

test("SDK tools share article state, preserve browser drafts and restore reviewer access", async ({
  page,
  request,
}) => {
  const grant = await authorize(page, request);
  const client = new Client({ name: "wale-smoke", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(endpoint), {
      requestInit: { headers: bearer(grant.access_token) },
    }),
  );
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const success = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(result.content).toEqual([{ type: "text", text: JSON.stringify(result.structuredContent) }]);
    return result.structuredContent as Record<string, unknown>;
  };
  try {
    await test.step("Inspect the complete catalog and optional defaults", async () => {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name).sort()).toEqual([
        "add_checklist_tasks",
        "add_comment",
        "create_article",
        "delete_article",
        "delete_checklist_task",
        "delete_comment",
        "edit_document",
        "list_articles",
        "read_checklist",
        "read_comments",
        "read_document",
        "read_feedback",
        "read_hugo_metadata",
        "read_memory",
        "rename_article",
        "reply_to_comment",
        "resolve_comment",
        "restore_article",
        "search_articles",
        "update_checklist_task",
        "update_hugo_metadata",
      ]);
      function checkSchema(value: unknown) {
        if (!value || typeof value !== "object") return;
        if ("required" in value && Array.isArray(value.required)) {
          for (const key of ["includeDeleted", "includeResolved", "exactPhrase", "occurrence"])
            expect(value.required).not.toContain(key);
        }
        Object.values(value).forEach(checkSchema);
      }
      for (const t of tools) {
        checkSchema(t.inputSchema);
        expect(t.annotations?.openWorldHint).toBe(false);
        expect(JSON.stringify(t)).not.toMatch(
          /\[Request context\]|Active article documentId|isCurrent|Cannot delete the currently open/,
        );
      }
      await success("read_memory", {});
      expect(tools.find((t) => t.name === "delete_article")?.annotations?.destructiveHint).toBe(true);
    });
    const article = await success("create_article", {
      title: "External draft",
      markdown: "Original prose.",
    });
    const documentId = String(article.documentId);
    const edit = {
      documentId,
      baseRevision: article.revision,
      operations: [{ type: "insert_block", index: 1, blockType: "p", text: "External paragraph." }],
    };
    await test.step("Reject sidebar-only edits and incompatible read bounds", async () => {
      expect((await call("edit_document", { ...edit, review: true })).isError).toBe(true);
      expect((await success("read_document", { documentId })).revision).toBe(article.revision);
      expect(
        (await call("read_document", { documentId, blockIds: ["example"], startIndex: 0 })).isError,
      ).toBe(true);
    });
    await page.goto("/d/" + documentId);
    const editor = page.getByTestId("plate-editor");
    await expect(editor).toContainText("Original prose.");
    await test.step("Protect checklist drafts on failed saves and refresh external tasks on focus", async () => {
      const url = "**/api/document/checklist?id=" + documentId;
      const panel = page.getByRole("dialog", { name: "Checklist" });
      await page.getByRole("button", { name: /^Checklist \(/ }).click();
      await page.route(url, (route) =>
        route.request().method() === "PATCH"
          ? route.fulfill({ status: http.HTTP_STATUS_SERVICE_UNAVAILABLE })
          : route.continue(),
      );
      const failedSave = () =>
        page.waitForResponse((res) => res.status() === http.HTTP_STATUS_SERVICE_UNAVAILABLE);
      let failure = failedSave();
      await panel.getByLabel("New task").fill("Local task");
      await panel.getByLabel("New task").press("Enter");
      await failure;
      failure = failedSave();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await failure;
      await waitForUiSettled(page);
      await expect(panel.getByLabel("Local task", { exact: true })).toBeVisible();
      await page.unroute(url);
      await success("add_checklist_tasks", { documentId, tasks: ["External task"] });
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(panel.getByLabel("External task", { exact: true })).toBeVisible();
      await expect(panel.getByLabel("Local task", { exact: true })).toBeVisible();
      await panel.getByLabel("Close checklist").click();
    });
    await test.step("Keep a Hugo field saved while an older refresh was in flight", async () => {
      const url = "**/api/document/hugo?id=" + documentId;
      const panel = page.getByRole("dialog", { name: "Hugo" });
      const description = panel.locator('[name="description"]');
      await page.getByRole("button", { name: "Hugo settings and export" }).click();
      await page.route(url, (route) =>
        route.request().method() === "PATCH" && "subtitle" in route.request().postDataJSON()
          ? route.fulfill({ status: http.HTTP_STATUS_BAD_REQUEST, json: { error: "Subtitle rejected." } })
          : route.continue(),
      );
      const subtitle = panel.locator('[name="subtitle"]');
      await subtitle.fill("Rejected field");
      await subtitle.press("Enter");
      await expect(panel.getByRole("alert")).toHaveText("Subtitle rejected.");
      await success("update_hugo_metadata", { documentId, description: "External description" });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(description).toHaveValue("External description");
      await expect(subtitle).toHaveValue("");
      await page.unroute(url);
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let captured!: () => void;
      const snapshot = new Promise<void>((resolve) => {
        captured = resolve;
      });
      await page.route(url, async (route) => {
        if (route.request().method() !== "GET") return route.continue();
        const response = await route.fetch();
        captured();
        await gate;
        await route.fulfill({ response });
      });
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await snapshot;
      const saved = page.waitForResponse(
        (res) => res.url().includes("/api/document/hugo?") && res.request().method() === "PATCH",
      );
      await description.fill("Local description");
      await description.press("Enter");
      await saved;
      const refreshed = page.waitForResponse(
        (res) => res.url().includes("/api/document/hugo?") && res.request().method() === "GET",
      );
      release();
      await refreshed;
      await waitForUiSettled(page);
      await expect(description).toHaveValue("Local description");
      await page.unroute(url);
      await page.getByRole("button", { name: "Close Hugo settings" }).click();
    });
    const edited = await test.step("Apply an external edit and inspect its history snapshot", async () => {
      const changed = await success("edit_document", edit);
      await expect(editor).toContainText("External paragraph.");
      await page.getByTestId("history-button").click();
      await expect(page.getByTestId("history-modal")).toContainText("Before external edit");
      await page.getByRole("button", { name: "Close version history" }).click();
      return changed;
    });
    await test.step("Keep a dirty draft when an MCP writer saves first", async () => {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const path = "**/api/document?id=" + documentId;
      await page.route(path, async (route) => {
        if (route.request().method() === "PUT") await gate;
        await route.continue();
      });
      const saving = page.waitForRequest(
        (req) => req.method() === "PUT" && req.url().includes("/api/document?"),
      );
      await editor.click();
      await page.keyboard.insertText("Local unsaved words.");
      await saving;
      try {
        await success("edit_document", {
          ...edit,
          baseRevision: edited.revision,
          operations: [{ ...edit.operations[0], text: "Second external change." }],
        });
      } finally {
        release();
      }
      await expect(page.getByTestId("conflict-load-latest")).toBeVisible();
      await expect(editor).toContainText("Local unsaved words.");
      await page.getByTestId("conflict-load-latest").click();
      await expect(editor).toContainText("Second external change.");
      await page.unroute(path);
    });
    await test.step("Restore safely after a Hugo path collision and reopen the article", async () => {
      const sql = getSql();
      const source = "content/external.md";
      await sql`update documents set source_path = ${source} where id = ${documentId}`;
      const share = await request.post("/api/share-links", {
        headers: { origin: E2E_APP_URL },
        data: { docId: documentId },
      });
      expect(share.ok()).toBeTruthy();
      const reviewToken = new URL((await share.json()).link.shareUrl).pathname.split("/").pop();
      const feedback = E2E_APP_URL + "/api/share/" + reviewToken + "/comments";
      expect(await success("delete_article", { documentId })).toMatchObject({ disabledShareLinkCount: 1 });
      await expect(page.getByTestId("article-deleted-banner")).toBeVisible();
      expect((await fetch(feedback)).status).toBe(http.HTTP_STATUS_NOT_FOUND);
      // More than a full page of active rows must not hide the deleted article.
      await sql`insert into documents (id, title, doc)
        select 'mcptest' || n, 'Active article ' || n, '[]'::jsonb from generate_series(1, 101) n`;
      const listed = await success("list_articles", { deletedOnly: true });
      expect(listed.articles).toEqual([expect.objectContaining({ documentId, deleted: true })]);
      const imported = await success("create_article", { title: "Reimported draft" });
      await sql`update documents set source_path = ${source} where id = ${String(imported.documentId)}`;
      expect(await call("restore_article", { documentId })).toMatchObject({
        isError: true,
        structuredContent: { ok: false, conflict: expect.any(String) },
      });
      await success("delete_article", { documentId: imported.documentId });
      expect(await success("restore_article", { documentId })).toMatchObject({
        reactivatedShareLinkCount: 1,
      });
      expect(await success("restore_article", { documentId })).toMatchObject({
        reactivatedShareLinkCount: 0,
        alreadyActive: true,
      });
      expect((await fetch(feedback)).status).toBe(http.HTTP_STATUS_OK);
      await page.getByRole("button", { name: "Reload", exact: true }).click();
      await expect(editor).toBeEditable();
      await expect(editor).toContainText("Second external change.");
    });
    await test.step("Revoke the SDK client in Settings", async () => {
      await page.goto("/settings");
      const card = page.getByRole("region", { name: "MCP Connections" });
      await expect(card).toContainText(name);
      await card.getByRole("button", { name: `Revoke ${name}`, exact: true }).click();
      await expect(card).toContainText("No connected clients.");
      expect((await request.get(endpoint, { headers: bearer(grant.access_token) })).status()).toBe(
        http.HTTP_STATUS_UNAUTHORIZED,
      );
      const revoked = await request.post("/api/oauth/revoke", {
        form: { token: grant.refresh_token, client_id: grant.client_id },
      });
      expect(revoked.status()).toBe(http.HTTP_STATUS_OK);
    });
  } finally {
    await client.close();
  }
});
