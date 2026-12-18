import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { decodePng, imageStats } from './png';

const lobby = {
  id: 'demo-lobby',
  name: '演示前厅',
  description: '',
  owner: { kind: 'person', id: 'web-owner' },
  visibility: 'unlisted',
  access: 'manage',
  updatedAt: '2026-11-11T00:00:00Z',
};
const catalog = {
  items: [
    lobby,
    { ...lobby, id: 'team', name: '组织展厅', owner: { kind: 'org', id: 'org-1' }, access: 'read' },
  ],
  organizations: [{ id: 'org-1', name: '空间团队', role: 'viewer' }],
  next: null,
};

async function signedIn(page: Page) {
  await page.route('**/api/auth/nyxid/session', (route) =>
    route.fulfill({
      json: { enabled: true, connected: true, subject: 'web-owner', csrfToken: 'private-csrf' },
    }),
  );
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/public/{chunks,assets}/**', async (route) => {
    await route.continue({
      headers: {
        ...route.request().headers(),
        Authorization: 'Share fixture-share-token-0123456789abcdef',
      },
    });
  });
});

// 等夹具回调结束后再关闭页面，保留真实的路由错误。
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: 'wait' });
});

for (const [device, viewport] of [
  ['desktop', { width: 1440, height: 900 }],
  ['mobile', { width: 375, height: 720 }],
] as const) {
  test.describe(device, () => {
    test.use({ viewport, isMobile: device === 'mobile', hasTouch: device === 'mobile' });
    const shot = (page: Page, state: string) =>
      page.screenshot({
        path: join(import.meta.dirname, 'screenshots', `workspace-${device}-${state}.png`),
      });

    test('工作台：加载失败原页重试，区分断网、空列表和恢复成功', async ({ page }) => {
      await signedIn(page);
      let calls = 0;
      await page.route('**/api/auth/nyxid/spaces', (route) => {
        expect(route.request().method()).toBe('POST');
        expect(route.request().headers()['x-csrf-token']).toBe('private-csrf');
        switch (++calls) {
          case 1:
            return route.fulfill({ status: 503, json: { code: 'nyxid_oauth_unavailable' } });
          case 2:
            return route.fulfill({ contentType: 'text/html', body: '<html>invalid</html>' });
          case 3:
            return route.abort('internetdisconnected');
          case 4:
            return route.fulfill({ json: { ...catalog, items: [] } });
          default:
            return route.fulfill({ json: catalog });
        }
      });
      await page.goto('/workspace');
      const retry = page.getByRole('button', { name: '重试加载空间' });
      await expect(retry).toBeInViewport();
      await shot(page, 'error');
      for (let i = 0; i < 3; i++) {
        await expect(page.getByRole('alert')).toContainText('稍后重试');
        const finished =
          i === 1
            ? page.waitForEvent('requestfailed', (request) => request.url().endsWith('/spaces'))
            : page.waitForEvent('requestfinished', (request) => request.url().endsWith('/spaces'));
        await retry.click();
        await finished;
      }
      await expect(page.getByRole('heading', { name: '还没有可访问的空间' })).toBeVisible();
      await shot(page, 'empty');
      await page.getByRole('button', { name: '刷新空间' }).click();
      await page.getByRole('button', { name: '选择已有空间' }).click();
      await expect(page.getByRole('button', { name: /组织展厅/ })).toBeInViewport();
      expect(calls).toBe(5);
      await expect(page).toHaveURL(/\/workspace$/);
    });

    test('工作台：选择个人和组织空间，刷新失败及重连时保留查看器', async ({ page }) => {
      await signedIn(page);
      let calls = 0;
      await page.route('**/api/auth/nyxid/spaces', (route) => {
        switch (++calls) {
          case 2:
            return route.fulfill({ status: 503, json: { code: 'nyxid_oauth_unavailable' } });
          case 4:
            return route.fulfill({ status: 401, json: { code: 'nyxid_reconnect_required' } });
          default:
            return route.fulfill({ json: catalog });
        }
      });
      await page.route('**/api/auth/nyxid/view/**', async (route) => {
        const response = await route.fetch({
          url: route.request().url().replace('/api/auth/nyxid/view/', '/api/public/'),
          method: 'GET',
          headers: { Authorization: 'Share fixture-share-token-0123456789abcdef' },
        });
        await route.fulfill({ response });
      });
      await page.goto('/workspace');
      await page.getByRole('button', { name: '选择已有空间' }).click();
      const trigger = page.getByRole('button', { name: '选择空间' });
      const menu = page.getByRole('region', { name: '空间菜单' });
      const owner = menu.getByLabel('空间归属');
      await owner.selectOption('org-1');
      await expect(menu.getByRole('button', { name: /组织展厅/ })).toBeVisible();
      await owner.selectOption('person');
      await menu.getByRole('button', { name: /演示前厅/ }).click();
      const canvas = page.locator('.viewer[data-ready="true"] .viewer__canvas');
      await expect(canvas).toBeVisible();
      const original = await canvas.elementHandle();
      const stats = imageStats(decodePng(await canvas.screenshot()));
      expect(stats.brightRatio).toBeGreaterThan(0.15);
      expect(stats.colors).toBeGreaterThan(20);
      await shot(page, 'viewer');
      await trigger.click();
      const refresh = menu.getByRole('button', { name: '刷新空间' });
      await refresh.click();
      await expect(menu.getByRole('alert')).toContainText('暂时无法加载空间列表');
      await expect(menu.getByRole('button', { name: /演示前厅/ })).toHaveCount(0);
      await shot(page, 'retry');
      await menu.getByRole('button', { name: '重试加载空间' }).press('Enter');
      await expect(refresh).toBeFocused();
      await expect(menu.getByRole('button', { name: /演示前厅/ })).toBeVisible();
      await refresh.click();
      const reconnect = menu.getByRole('link', { name: '重新连接 NyxID' });
      await expect(reconnect).toHaveAttribute('href', '/api/auth/nyxid/login?workspace=1');
      await expect(reconnect).toBeInViewport();
      await expect(menu.getByRole('searchbox')).toHaveCount(0);
      await shot(page, 'reconnect');
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await expect(trigger).toHaveAccessibleDescription('需要重新连接 NyxID');
      expect(await canvas.evaluate((node, first) => node === first, original)).toBe(true);
      const before = await canvas.screenshot();
      const perspective = page.getByRole('button', { name: '第一视角', exact: true });
      await perspective.click();
      await expect(perspective).toHaveAttribute('aria-pressed', 'true');
      await page.getByRole('button', { name: '向左转' }).click();
      expect((await canvas.screenshot()).equals(before)).toBe(false);
      expect(calls).toBe(4);
    });
  });
}

test('工作台：手机上复制空间链接，收件人在新会话中免登录查看', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  const token = 'fixture-share-token-0123456789abcdef';
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.setViewportSize({ width: 375, height: 720 });
  await signedIn(page);
  await page.route('**/api/auth/nyxid/spaces', (route) =>
    route.fulfill({ json: { items: [lobby], organizations: [], next: null } }),
  );
  await page.route('**/api/auth/nyxid/view/**', (route) => route.abort());
  await page.route('**/api/auth/nyxid/spaces/demo-lobby/share', (route) => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers()['x-csrf-token']).toBe('private-csrf');
    return route.fulfill({ json: { token } });
  });
  await page.goto('/workspace?space=demo-lobby');
  await page.getByRole('button', { name: '分享空间' }).click();
  const dialog = page.getByRole('dialog', { name: '分享空间' });
  const url = `${baseURL}/s/demo-lobby#share=${token}`;
  await expect(dialog.getByRole('textbox', { name: '分享链接' })).toHaveValue(url);
  await dialog.getByRole('button', { name: '复制链接' }).click();
  await expect(dialog.getByRole('status')).toHaveText('已复制链接');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(url);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('button', { name: '分享空间' })).toBeFocused();

  const recipient = await browser.newPage();
  try {
    const metadata = recipient.waitForRequest('**/api/public/spaces/demo-lobby');
    await recipient.goto(copied);
    const request = await metadata;
    expect(request.headers()['authorization']).toBe(`Share ${token}`);
    expect(await request.headerValue('cookie')).toBeNull();
    await expect(recipient.locator('.viewer[data-ready="true"]')).toBeVisible();
  } finally {
    await recipient.close();
  }
});
