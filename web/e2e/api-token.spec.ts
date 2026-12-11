import { expect, test } from "./helpers/test";
import { getSql } from "../lib/db/client";
import { E2E_APP_URL } from "./global-setup";
import {
  createParagraphDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

const OK = 200;
const NO_CONTENT = 204;
const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;

test.describe("Personal API token", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("allows article downloads and soft deletion only with the current token", async ({
    page,
    context,
    playwright,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Ready to publish."),
      "Agent Pull Post",
    );
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);

    // A cookieless client, like an agent's curl, so only the bearer counts.
    const agent = await playwright.request.newContext({
      baseURL: E2E_APP_URL,
      storageState: { cookies: [], origins: [] },
    });
    const asAgent = (token: string, path: string) =>
      agent.get(path, { headers: { authorization: `Bearer ${token}` } });
    try {
      const copyToken = async () => {
        await page.getByTestId("api-token-copy").click();
        await expect(page.getByTestId("api-token-copy")).toHaveText("Copied");
        return page.evaluate(() => navigator.clipboard.readText());
      };

      const firstToken =
        await test.step("generate and copy in Settings", async () => {
          await page.goto("/settings");
          await page.getByTestId("api-token-generate").click();
          await expect(page.getByTestId("api-token-last-used")).toHaveText(
            "Never used",
          );
          await expect(
            page.getByTestId("api-token-agent-instructions"),
          ).toContainText(`${E2E_APP_URL}/api/openapi.json`);
          const token = await copyToken();
          expect(token).toMatch(/^wale_pat_/);
          await expect(page.getByTestId("api-token-value")).toHaveText(
            new RegExp(`${token.slice(-4)}$`),
          );
          return token;
        });

      await test.step("agent reads the spec, lists articles, downloads a bundle", async () => {
        const spec = await asAgent(firstToken, "/api/openapi.json");
        expect(spec.status()).toBe(OK);
        const { paths } = await spec.json();
        expect(paths["/api/export/hugo/{id}"].get).toBeDefined();
        expect(paths["/api/articles/{id}"].delete.operationId).toBe("deleteArticle");

        const list = await asAgent(firstToken, "/api/articles");
        expect(list.status()).toBe(OK);
        expect((await list.json()).articles).toContainEqual(
          expect.objectContaining({ id: doc.id, title: "Agent Pull Post" }),
        );

        const bundle = await asAgent(firstToken, `/api/export/hugo/${doc.id}`);
        expect(bundle.status()).toBe(OK);
        expect(bundle.headers()["content-type"]).toContain("application/zip");

        // The token cannot access the editor or settings APIs.
        expect((await asAgent(firstToken, "/api/files")).status()).toBe(
          UNAUTHORIZED,
        );
        expect((await asAgent(firstToken, "/api/settings")).status()).toBe(
          UNAUTHORIZED,
        );
        expect((await asAgent(firstToken, "/api/memory")).status()).toBe(
          UNAUTHORIZED,
        );

        await page.reload();
        await expect(page.getByTestId("api-token-last-used")).toContainText(
          "Last used",
        );
      });

      const currentToken = await test.step("rotating locks out the old token", async () => {
        await page.getByTestId("api-token-rotate").click();
        await page.getByTestId("api-token-rotate-confirm").click();
        await expect(page.getByTestId("api-token-last-used")).toHaveText(
          "Never used",
        );
        const secondToken = await copyToken();
        expect(secondToken).not.toBe(firstToken);

        expect((await asAgent(firstToken, "/api/articles")).status()).toBe(
          UNAUTHORIZED,
        );
        expect((await asAgent(secondToken, "/api/articles")).status()).toBe(OK);

        // Re-copying after a reload yields the same token, not a new one.
        await page.reload();
        expect(await copyToken()).toBe(secondToken);
        return secondToken;
      });

      await test.step("only the current bearer can soft-delete an article", async () => {
        const remove = (token: string, id = doc.id) =>
          agent.delete(`/api/articles/${id}`, {
            headers: { authorization: `Bearer ${token}` },
          });
        expect((await remove(firstToken)).status()).toBe(UNAUTHORIZED);
        expect((await remove(currentToken, "bad.id")).status()).toBe(BAD_REQUEST);
        expect((await remove(currentToken)).status()).toBe(NO_CONTENT);
        expect((await remove(currentToken)).status()).toBe(NOT_FOUND);

        const list = await asAgent(currentToken, "/api/articles");
        expect((await list.json()).articles).not.toContainEqual(
          expect.objectContaining({ id: doc.id }),
        );
        const download = await asAgent(currentToken, `/api/export/hugo/${doc.id}`);
        expect(download.status()).toBe(NOT_FOUND);

        // A missing row would also return 404. Verify the original survives.
        const sql = getSql();
        const rows = await sql`
          select title from documents where id = ${doc.id} and deleted_at is not null
        `;
        expect(rows[0]?.title).toBe("Agent Pull Post");
      });
    } finally {
      await agent.dispose();
    }
  });
});
