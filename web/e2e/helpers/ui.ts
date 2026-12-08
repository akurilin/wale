import type { Page } from "@playwright/test";

/**
 * Waits until the page has visually settled: every finite CSS/Web Animation
 * (rail slide-ins, bubble fades, smooth scrolls) has finished and two more
 * frames have painted so layout effects that run after them have flushed.
 *
 * Use this instead of `waitForTimeout` when a test needs to assert that
 * something did NOT move (e.g. "the paragraph stays anchored after the
 * comment rail opens"). Infinite animations such as spinners are ignored.
 */
export async function waitForUiSettled(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const finite = document
      .getAnimations()
      .filter((a) => a.effect?.getComputedTiming().endTime !== Infinity);
    await Promise.all(finite.map((a) => a.finished.catch(() => {})));
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}
