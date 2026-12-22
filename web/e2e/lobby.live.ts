import { expect, test } from '@playwright/test';
import { decodePng, imageStats } from './png';

for (const mobile of [false, true]) {
  test.describe(mobile ? '手机' : '桌面', () => {
    test.use({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
    });

    test('从本地首页打开已导入前厅，查看三种视图并回放', async ({ page }) => {
      const errors: string[] = [];
      const assets = new Set<string>();
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (response) => {
        const path = new URL(response.url()).pathname;
        if (response.status() >= 400) errors.push(`${response.status()} ${path}`);
        if (path.startsWith('/api/public/assets/')) assets.add(path);
      });
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      const version = page.locator('.space__version');
      async function rendered(mode: string) {
        await expect(page.locator('.viewer')).toHaveAttribute('data-mode', mode);
        await expect(page.locator('.viewer')).toHaveAttribute('data-ready', 'true');
        await expect(page.locator('.page-loading')).toHaveCount(0);
        const stats = imageStats(decodePng(await page.locator('.viewer__canvas').screenshot()));
        expect(stats.colors).toBeGreaterThan(20);
      }
      await page.goto('/');
      await page.getByRole('link', { name: '打开演示前厅', exact: true }).click();
      await expect(page).toHaveURL(/\/s\/chronoai-lobby$/);
      await rendered('optimized');
      await expect(version).toContainText('版本 #2');
      await expect(button('现在')).toBeInViewport({ ratio: 1 });
      await button('原始').click();
      await rendered('raw');
      await button('优化 + 扩展').click();
      await rendered('extended');
      await page.reload();
      await rendered('extended');
      await button('优化').click();
      await rendered('optimized');
      // 从“现在”先定位本次发布，再退到创建空间的提交。
      await button('上一个提交').click();
      await expect(button('现在')).toHaveAttribute('aria-pressed', 'false');
      await button('上一个提交').click();
      await expect(version).toContainText('版本 #1');
      await button('下一个提交').click();
      await expect(version).toContainText('版本 #2');
      await rendered('optimized');
      expect(assets.size).toBeGreaterThan(30);
      expect(errors).toEqual([]);
    });
  });
}
