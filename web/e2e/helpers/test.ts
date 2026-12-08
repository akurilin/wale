import { test as base, expect, type BrowserContext } from "@playwright/test";

export { expect, type Page } from "@playwright/test";

// Listen before Playwright creates the first context so secondary tabs and
// anonymous reviewers get the same crash checks as the primary editor.
export const test = base.extend<{ browserErrors: void }>({
  browserErrors: [async ({ browser }, use) => {
    const errors: string[] = [];
    const watch = (context: BrowserContext) => {
      context.on("weberror", (event) => {
        const error = event.error();
        errors.push(`${event.page()?.url()}\n${error.stack ?? error.message}`);
      });
    };
    browser.on("context", watch);
    await use();
    browser.off("context", watch);
    expect(errors, "Uncaught browser exceptions").toEqual([]);
  }, { auto: true }],
});
