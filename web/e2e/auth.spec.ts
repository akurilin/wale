import { expect, test } from "./helpers/test";
import { E2E_APP_URL } from "./global-setup";
import {
  createEmptyDocument,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("Authentication Gate", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test.describe("Unauthenticated visitor", () => {
    test.use({ storageState: { cookies: [], origins: [] } });

    test("redirects pages to /login preserving ?next and blocks protected APIs with 401", async ({
      page,
      request,
    }) => {
      const doc = await seedDocument(createEmptyDocument(), "Private Draft");

      await page.goto(`/d/${doc.id}`);
      await expect(page).toHaveURL(
        new RegExp(`/login\\?next=${encodeURIComponent(`/d/${doc.id}`)}`),
      );
      await expect(page.getByTestId("google-signin-button")).toBeVisible();

      await page.goto(`/d/${doc.id}/feedback?link=all`);
      await expect(page).toHaveURL(
        new RegExp(
          `/login\\?next=${encodeURIComponent(`/d/${doc.id}/feedback?link=all`)}`,
        ),
      );

      const healthRes = await request.get("/api/health");
      expect(healthRes.status()).toBe(200);

      for (const path of [
        "/api/files",
        `/api/document?id=${doc.id}`,
        `/api/document/revisions?id=${doc.id}`,
        "/api/export",
        "/api/memory",
        "/api/models",
        "/api/settings",
      ]) {
        const res = await request.get(path);
        expect(res.status(), `GET ${path} should be 401`).toBe(401);
      }

      const chatRes = await request.post("/api/chat", {
        headers: { origin: E2E_APP_URL },
        data: {},
      });
      expect(chatRes.status()).toBe(401);
    });
  });

  test("rejects cross-origin mutations with 403 and signs out cleanly", async ({
    page,
    request,
  }) => {
    const doc = await seedDocument(createEmptyDocument(), "Session Test");

    // Cross-origin mutation must be rejected even with a valid session cookie
    const csrfRes = await request.post("/api/files", {
      headers: { origin: "https://evil.example" },
      data: { title: "Forged" },
    });
    expect(csrfRes.status()).toBe(403);

    // Authenticated editor loads and Sign Out clears the session cookie
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page.getByTestId("sign-out-button").click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByTestId("google-signin-button")).toBeVisible();

    // Navigating back to the editor now redirects to /login
    await page.goto(`/d/${doc.id}`);
    await expect(page).toHaveURL(/\/login\?next=/);
  });
});
