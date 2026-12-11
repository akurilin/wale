import { expect, type APIResponse } from "@playwright/test";

// Show the failing HTTP response before trying to use a value from its JSON.
export async function json(response: Promise<APIResponse>) {
  const result = await response;
  await expect(result).toBeOK();
  return result.json();
}
