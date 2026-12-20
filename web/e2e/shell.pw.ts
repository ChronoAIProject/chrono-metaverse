import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { decodePng, imageStats } from './png';

const shots = join(import.meta.dirname, 'screenshots');
const config = {
  name: '街区空间库',
  permissionNamespace: 'metaverse',
  theme: 'light',
  layout: 'gallery',
  assistant: false,
};
const token = 'fixture-share-token-0123456789abcdef';

test('首页按配置显示样片，未进入空间前不加载三维、工作台或助手', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', (request) => requests.push(request.url()));
  await page.route('**/api/app', (route) => route.fulfill({ json: config }));
  await page.goto('/');
  await page.getByRole('heading', { name: config.name }).waitFor();
  expect(await page.title()).toBe(config.name);
  expect(await page.getByText(/Nyx 助手/).count()).toBe(0);
  expect(await page.locator('body').getAttribute('data-ds-dark-theme')).toBeNull();
  const thumbnails = page.locator('.home__style-card img');
  expect(await thumbnails.count()).toBe(7);
  await thumbnails.evaluateAll((images) =>
    Promise.all(images.map((img) => (img as HTMLImageElement).decode())),
  );
  expect(
    await page
      .locator('.home__style-grid')
      .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
  ).toBe(4);
  expect(
    requests.filter((url) =>
      /three\.js|\/viewer\/|SceneRoute|WorkspacePage|nyx-assistant|NyxAgentPanel|\.glb|\.wasm/i.test(
        url,
      ),
    ),
  ).toEqual([]);
  await page.screenshot({ path: join(shots, 'shell-gallery.png') });
  await page.getByRole('link', { name: '工程蓝图' }).click();
  await page.locator('.viewer[data-ready=true]').waitFor();
  expect(page.url()).toContain(`/s/demo-lobby?look=blueprint#share=${token}`);
  const stats = imageStats(decodePng(await page.locator('.viewer__canvas').screenshot()));
  expect(stats.colors).toBeGreaterThan(20);
  await page.screenshot({ path: join(shots, 'shell-blueprint.png') });
  await page.getByRole('button', { name: '显示设置' }).click();
  await page.locator('.theme-toggle').click();
  expect(await page.locator('body').getAttribute('data-ds-dark-theme')).toBe('');
  expect(await page.evaluate(() => localStorage.getItem('metaverse:appearance'))).toBe('dark');
});

test.describe('手机首页', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test('校验本站链接，配置失败时仍以分享令牌打开指定视图', async ({ page }) => {
    await page.route('**/api/app', (route) => route.fulfill({ status: 503 }));
    await page.goto('/');
    const input = page.getByLabel('分享或预览链接');
    await input.waitFor();
    expect(await page.locator('.home').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await page.getByText(/Nyx 助手/).count()).toBe(0);
    await page.screenshot({ path: join(shots, 'shell-mobile.png') });
    await input.fill('https://example.com/s/demo-lobby');
    const open = page.getByRole('button', { name: '打开', exact: true });
    await open.tap();
    await page.getByRole('alert').waitFor();
    await input.fill(`/s/demo-lobby?view=extended#share=${token}`);
    const metadata = page.waitForRequest('**/api/public/spaces/demo-lobby');
    await open.tap();
    expect((await metadata).headers().authorization).toBe('Share ' + token);
    await page.locator('.viewer[data-ready=true][data-mode=extended]').waitFor();
    await page.screenshot({ path: join(shots, 'shell-extended.png') });
    const canvas = page.locator('.viewer__canvas');
    const snapshot = await canvas.screenshot();
    expect(imageStats(decodePng(snapshot)).colors).toBeGreaterThan(20);
    await page.getByRole('button', { name: '优化', exact: true }).tap();
    await page.locator('.viewer[data-ready=true][data-mode=optimized]').waitFor();
    expect(page.url()).toContain('/s/demo-lobby#share=' + token);
    expect((await canvas.screenshot()).equals(snapshot)).toBe(false);
  });
});
