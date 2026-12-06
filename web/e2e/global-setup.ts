import { assertTestDatabase } from "./helpers/database";
import { closeSql } from "../lib/db/client";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createSessionToken,
  getSessionCookieName,
  SESSION_TTL_SECONDS,
} from "../lib/auth/session";

export const E2E_APP_URL = "http://localhost:3100";
export const E2E_ALLOWED_EMAIL = "e2e-owner@example.com";
export const E2E_AUTH_SECRET = "wale-playwright-test-secret-000000000000";

export const E2E_STORAGE_STATE_PATH = path.join(
  os.tmpdir(),
  "wale",
  "playwright-auth-state.json",
);

/**
 * Mints a real HMAC-signed session cookie for the Playwright test server and
 * writes a Playwright storageState file under `/tmp/wale/`.
 */
export default async function globalSetup() {
  try {
    await assertTestDatabase();
  } finally {
    await closeSql();
  }
  process.env.APP_URL = E2E_APP_URL;
  process.env.ALLOWED_EMAIL = E2E_ALLOWED_EMAIL;
  process.env.AUTH_SECRET = E2E_AUTH_SECRET;
  delete process.env.ALLOWED_GOOGLE_SUB;

  const token = createSessionToken({
    email: E2E_ALLOWED_EMAIL,
    sub: "playwright-e2e-sub",
  });
  const expires = Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS;

  const storageState = {
    cookies: [
      {
        name: getSessionCookieName(),
        value: token,
        domain: "localhost",
        path: "/",
        expires,
        httpOnly: true,
        secure: false,
        sameSite: "Lax" as const,
      },
    ],
    origins: [],
  };

  fs.mkdirSync(path.dirname(E2E_STORAGE_STATE_PATH), { recursive: true });
  fs.writeFileSync(
    E2E_STORAGE_STATE_PATH,
    JSON.stringify(storageState, null, 2),
  );
}
