import { expect, type Page } from '@playwright/test';

/** 根节点禁止滚动，单看 document.scrollWidth 会漏掉网格列溢出。 */
export async function checkMobileLayout(page: Page) {
  const viewport = page.viewportSize()!;
  for (const selector of [
    '.space__bar',
    '.viewer__canvas',
    '.camera-controls',
    '.viewer__bottom',
    '.timeline',
    '.timeline__track',
    '.timeline__time',
    '.timeline__now',
  ]) {
    const rect = (await page.locator(selector).boundingBox())!;
    expect(rect.width, selector).toBeGreaterThan(0);
    expect(rect.x, selector).toBeGreaterThanOrEqual(0);
    expect(rect.y, selector).toBeGreaterThanOrEqual(0);
    expect(rect.x + rect.width, selector).toBeLessThanOrEqual(viewport.width);
    expect(rect.y + rect.height, selector).toBeLessThanOrEqual(viewport.height);
  }
  const covered = await page
    .locator(
      '.space__bar button:visible, .space__workspace-link, .viewer__bottom button:visible, .timeline__now, .timeline__range, .timeline__play',
    )
    .evaluateAll((elements) =>
      elements
        .filter((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return !element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
        })
        .map((element) => element.getAttribute('aria-label') ?? element.className),
    );
  expect(covered).toEqual([]);

  const settings = page.getByRole('button', { name: '显示设置', exact: true });
  await settings.tap();
  const panel = page.locator('.space__bar .viewer-panel__body:visible');
  const bounds = (await panel.boundingBox())!;
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(
    (await page.locator('.timeline').boundingBox())!.y,
  );
  expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  await settings.tap();
}
