import { randomBytes } from 'node:crypto';
import tourFixture from './fixtures/observatory-tour.json' with { type: 'json' };
import { readBroadcastTour, type BroadcastTour, type Point } from '../src/core/broadcastTour';
import { expect, test, type Page } from '@playwright/test';
import { DRAFT_TEXTURE, MODELS } from '../src/fixtures/assets';
import { encodePng } from '../src/fixtures/png';
import { brightCoverage, decodePng } from './png';

const PREVIEW = '/preview#t=fixture-preview-token-aabbccddeeff00112233445566778899';
const pixels = new Uint8Array(64 * 64 * 3);
for (let i = 0; i < pixels.length; i += 3) {
  pixels[i] = 60;
  pixels[i + 1] = 140 + ((i / 3) % 64);
  pixels[i + 2] = 190;
}
const tile = Buffer.from(encodePng(64, 64, pixels));

async function prepare(
  page: Page,
  fallback = false,
  server = false,
  tour?: BroadcastTour,
  feed?: { id: string },
) {
  const sources = [
    {
      ...(server ? { delivery: 'server' } : {}),
      urlTemplate: 'https://tiles.example.org/{z}/{x}/{y}',
      attribution: '测试全球地图',
      page: 'https://tiles.example.org/',
      minZoom: 0,
      maxZoom: 16,
    },
  ];
  if (fallback)
    sources.unshift({ ...sources[0]!, urlTemplate: 'https://unavailable.example.org/{z}/{x}/{y}' });
  await page.route('https://tiles.example.org/**', (route) =>
    route.fulfill({
      body: tile,
      contentType: 'image/png',
      headers: {
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=3600',
        date: new Date().toUTCString(),
        'access-control-expose-headers': 'date, age',
      },
    }),
  );
  await page.route('https://unavailable.example.org/**', (route) =>
    route.fulfill({
      status: 503,
      body: '暂不可用',
      headers: {
        'access-control-allow-origin': '*',
        'cache-control': 'public, max-age=3600',
        date: new Date().toUTCString(),
        'access-control-expose-headers': 'date, age',
      },
    }),
  );
  await page.route('**/api/public/previews', async (route) => {
    const response = await route.fetch();
    const preview = await response.json();
    preview.entities.push({
      id: 'environment-test',
      hash: 'd'.repeat(64),
      body: {
        entityId: 'environment-test',
        kind: 'object',
        layer: 'ext',
        regionId: 'virtual',
        shape: { type: 'box', size: [0.1, 0.1, 0.1] },
        bounds: { min: [0, -10, 0], max: [0.1, -9.9, 0.1] },
        textures: [DRAFT_TEXTURE.hash],
        props: {
          background: true,
          environment: {
            version: 1,
            ...(tour && { cameraArea: { center: [0, 0], radius: 100, floor: -10, height: 80 } }),
            sky: { texture: DRAFT_TEXTURE.hash },
            map: { latitude: -33.8, longitude: 151.2, heading: 45, origin: [0, -10, 0], sources },
          },
        },
      },
    });
    if (tour && feed) {
      preview.spaceId = 'southern-observatory';
      preview.spaceName = '南天观测站';
      preview.entities.push({
        id: 'field-sensor',
        body: {
          entityId: 'field-sensor',
          kind: 'object',
          layer: 'ext',
          regionId: 'virtual',
          assetHash: MODELS.crate.hash,
          bounds: { min: [2, 0, 8], max: [3, 1, 9] },
        },
      });
      preview.entities.push({
        id: tour.mirror,
        hash: 'f'.repeat(64),
        body: {
          entityId: tour.mirror,
          kind: 'object',
          layer: 'ext',
          regionId: 'virtual',
          shape: {
            type: 'plate',
            points: [
              [-2, 3, 0],
              [2, 3, 0],
              [2, 5, 0],
              [-2, 5, 0],
            ],
            thickness: 0.02,
          },
          bounds: { min: [-2, 3, -0.02], max: [2, 5, 0] },
          props: {
            liveScreen: { kind: 'youtube', url: `https://youtu.be/${feed.id}`, plate: [] },
          },
        },
      });
      const mirror = preview.entities.at(-1);
      const program = structuredClone(mirror);
      program.id = program.body.entityId = tour.program;
      program.hash = 'e'.repeat(64);
      program.body.shape.points = program.body.shape.points.map(([x, y, z]: Point) => [
        x + 8,
        y,
        z,
      ]);
      program.body.bounds = { min: [6, 3, -0.02], max: [10, 5, 0] };
      mirror.body.props.liveScreen = { plate: [] };
      mirror.body.props.broadcastTour = tour;
      preview.entities.push(program);
    }
    await route.fulfill({ json: preview });
  });
}

async function ready(page: Page) {
  const viewer = page.locator('.viewer');
  await expect(viewer).toHaveAttribute('data-ready', 'true');
  await expect(viewer).toHaveAttribute('data-sky', 'ready');
  await expect(viewer).toHaveAttribute('data-map-ready', 'true');
  await expect(viewer).toHaveAttribute('data-map-pending', '0');
  return viewer;
}

test('拉远越过旧天空球半径仍有连续地图和天空，刷新复用地图缓存', async ({ page }) => {
  test.setTimeout(180000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await prepare(page);
  let requests = 0;
  page.on('request', (request) => {
    if (request.url().startsWith('https://tiles.example.org/')) requests++;
  });
  await page.goto(PREVIEW);
  const viewer = await ready(page);
  const toggle = page.getByRole('button', { name: '引用版权' });
  await expect(page.getByRole('link', { name: '测试全球地图' })).toHaveCount(0);
  await toggle.click();
  const panel = page.getByRole('region', { name: '引用版权' });
  await expect(panel.getByRole('link', { name: '测试全球地图' })).toHaveAttribute(
    'href',
    'https://tiles.example.org/',
  );
  await panel.getByRole('button', { name: '关闭' }).click();
  const nearFrame = await viewer.getAttribute('data-frame');
  const initialRequests = requests;
  expect(initialRequests).toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(
        async () =>
          (await (await caches.open('chrono-metaverse-external-resources-v1')).keys()).length,
      ),
    )
    .toBe(initialRequests);
  await page.reload();
  await ready(page);
  expect(requests).toBe(initialRequests);
  const rect = (await page.locator('.viewer__canvas').boundingBox())!;
  await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  for (let i = 0; i < 70; i++) {
    if (Number(await viewer.getAttribute('data-map-distance')) > 20000) break;
    await page.mouse.wheel(0, 900);
    await page.waitForTimeout(100);
  }
  await ready(page);
  expect(Number(await viewer.getAttribute('data-map-distance'))).toBeGreaterThan(20000);
  expect(
    brightCoverage(decodePng(await page.locator('.viewer__canvas').screenshot())),
  ).toBeGreaterThan(0.95);
  await page.getByRole('button', { name: '回到全景', exact: true }).click();
  await expect(viewer).toHaveAttribute('data-frame', nearFrame!);
  await page.locator('button[data-mode="optimized"]').click();
  await expect(viewer).not.toHaveAttribute('data-environment');
  await expect(page.getByLabel('地图来源')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('地图源失败和浏览器存储不可用时使用配置的全球影像回退', async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(window, 'caches', {
      value: { open: () => Promise.reject(new Error('storage disabled')) },
    }),
  );
  await prepare(page, true);
  await page.goto(PREVIEW);
  const viewer = await ready(page);
  await expect(viewer).toHaveAttribute('data-map-failed', '0');
  await expect(page.getByLabel('地图来源')).toContainText('测试全球地图');
  expect(Number(await viewer.getAttribute('data-map-zoom'))).toBeGreaterThanOrEqual(15);
});

test('清晰瓦片恢复后移除当前视野的低清回退提示', async ({ page }) => {
  await prepare(page);
  await page.clock.install();
  let restored = false;
  await page.route('https://tiles.example.org/16/**', (route) =>
    restored ? route.fallback() : route.abort('failed'),
  );
  await page.goto(PREVIEW);
  const viewer = await ready(page);
  await expect(viewer).toHaveAttribute('data-map-failed', /^[1-9]\d*$/);
  restored = true;
  await page.clock.fastForward(31_000);
  await expect(viewer).toHaveAttribute('data-map-failed', '0');
  await expect(viewer).toHaveAttribute('data-map-pending', '0');
});

test('地图服务端来源携带预览权限并避免浏览器直连瓦片', async ({ page }) => {
  await prepare(page, false, true);
  const requests: string[] = [];
  let direct = 0;
  page.on('request', (request) => {
    if (request.url().startsWith('https://tiles.example.org/')) direct++;
  });
  await page.route('**/api/public/previews/external?**', async (route) => {
    const request = route.request();
    requests.push(request.url());
    expect((await request.allHeaders()).authorization).toMatch(/^Preview /);
    await route.fulfill({
      body: tile,
      contentType: 'image/png',
      headers: { 'cache-control': 'no-store' },
    });
  });
  await page.goto(PREVIEW);
  await ready(page);
  expect(requests.length).toBeGreaterThan(0);
  expect(
    requests.every((value) => {
      const query = new URL(value).searchParams;
      return query.get('kind') === 'map' && query.get('entity') === 'environment-test';
    }),
  ).toBe(true);
  expect(direct).toBe(0);
});

/** 在浏览器内记录每次切换和当帧的显示状态，覆盖短暂停留的机位。 */
async function verifyPlayback(page: Page, order: string[]) {
  const viewer = page.locator('.viewer');
  const samples = await viewer.evaluateHandle((root) => {
    const seen: { id: string | null; screen: string; canvas: string }[] = [];
    const observer = new MutationObserver(() => {
      seen.push({
        id: root.getAttribute('data-broadcast-shot'),
        screen: getComputedStyle(root.querySelector('iframe')!).filter,
        canvas: getComputedStyle(root.querySelector('.viewer__canvas')!).filter,
      });
    });
    observer.observe(root, { attributes: true, attributeFilter: ['data-broadcast-shot'] });
    return { seen, observer };
  });
  try {
    const play = viewer.getByRole('button', { name: '播放拉远' });
    await play.click();
    await expect.poll(() => samples.evaluate((log) => log.seen.map((s) => s.id))).toEqual(order);
    await expect(play).toBeVisible();
    expect(await samples.evaluate((log) => log.seen)).toEqual(
      order.map((id) => ({ id, screen: 'none', canvas: 'none' })),
    );
  } finally {
    await samples.evaluate((log) => log.observer.disconnect());
    await samples.dispose();
  }
}

test('同一播放器随发布会拉远，轨道返回和切换视图恢复地面场景', async ({ page }) => {
  const tour = readBroadcastTour(structuredClone(tourFixture))!;
  const newId = () => randomBytes(8).toString('base64url');
  const feed = { id: newId() };
  const modelErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.text().includes('巡演设备加载失败')) modelErrors.push(msg.text());
  });
  await page.route(`**/api/public/previews/assets/${MODELS.crate.hash}*`, (route) =>
    route.fulfill({ body: Buffer.from(MODELS.crate.bytes), contentType: 'model/gltf-binary' }),
  );
  await prepare(page, false, false, tour, feed);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let requests = 0;
  await page.route('https://www.youtube-nocookie.com/embed/**', (route) => {
    expect(new URL(route.request().url()).pathname).toBe(`/embed/${feed.id}`);
    requests++;
    return route.fulfill({ contentType: 'text/html', body: '<body style="background:magenta">' });
  });
  await page.goto(PREVIEW);
  const viewer = await ready(page);
  const nav = viewer.getByRole('navigation', { name: '发布会机位' });
  await expect(nav.getByRole('button', { name: '观测码头' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await verifyPlayback(page, tour.order);
  const frame = viewer.locator('iframe').first();
  await expect(viewer).toHaveAttribute('data-broadcast-shot', 'pier');
  await nav.getByRole('button', { name: '演播室' }).click();
  await expect(viewer).toHaveAttribute('data-broadcast-shot', 'studio');
  await expect(frame).toHaveCSS('filter', 'none');
  expect(requests).toBe(2);
  expect(
    await viewer
      .locator('iframe')
      .evaluateAll(
        (es) => new Set(es.map((e) => new URL((e as HTMLIFrameElement).src).pathname)).size,
      ),
  ).toBe(1);
  tour.order = ['pier', 'studio', 'zenith'];
  tour.initial = 'studio';
  feed.id = newId();
  tour.stops[1]!.label = '东侧码头';
  tour.stops[1]!.screen!.position = [33, 21, -16];
  tour.stops[1]!.equipment![0]!.motion!.radius = [18, 5, 40];
  await page.reload();
  await expect(nav.getByRole('button', { name: '演播室' })).toHaveAttribute('aria-pressed', 'true');
  await expect(nav.getByRole('button', { name: '东侧码头' })).toBeVisible();
  await expect(nav.getByRole('button', { name: '观测码头' })).toHaveCount(0);
  await expect(viewer.locator(`iframe[src*="/embed/${feed.id}?"]`)).toHaveCount(2);
  await expect.poll(() => requests).toBe(4);
  await verifyPlayback(page, tour.order);
  const mapDistance = async () => Number(await viewer.getAttribute('data-map-distance'));
  await expect.poll(mapDistance).toBeGreaterThan(1e7);
  const beforeZoom = await mapDistance();
  const canvas = viewer.locator('canvas').first();
  await canvas.hover({ position: { x: 80, y: 80 } });
  await page.mouse.wheel(0, -100);
  await expect.poll(mapDistance).toBeLessThan(beforeZoom);
  await expect.poll(mapDistance).toBeGreaterThan(1e7);
  await expect(viewer).toHaveAttribute('data-broadcast-shot', 'zenith');
  await nav.getByRole('button', { name: '东侧码头' }).click();
  await expect.poll(mapDistance).toBeLessThan(1000);
  await nav.getByRole('button', { name: '南天中继' }).click();
  await page.locator('button[data-mode="optimized"]').click();
  await expect(nav).toHaveCount(0);
  await expect(viewer).not.toHaveAttribute('data-environment');
  await expect(viewer.locator('iframe')).toHaveCount(0);
  await page.locator('button[data-mode="extended"]').click();
  await expect(viewer).toHaveAttribute('data-broadcast-shot', 'zenith');
  await expect
    .poll(async () => Number(await viewer.getAttribute('data-map-distance')))
    .toBeGreaterThan(1e7);
  expect(modelErrors).toEqual([]);
});
