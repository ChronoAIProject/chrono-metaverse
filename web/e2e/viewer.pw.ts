import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import * as THREE from 'three';
import { MODELS } from '../src/fixtures/assets';
import { frameBox } from '../src/viewer/framing';
import { checkMobileLayout } from './mobileLayout';
import {
  brightCoverage,
  decodePng,
  imageStats,
  patchColor,
  patchLuma,
  type DecodedPng,
} from './png';

/*
 * 夹具模式的端到端测试：三种视图（含 ?view= 参数）、取景、灯光、锚点标签、形状 / 方块、剖切、
 * 时间轴、"现在"模式、组合页、预览页、错误页、移动端。
 * 截图写到 e2e/screenshots/（不进版本库），用来人工核对渲染（圆角和弧度、贴图、不是全黑）。
 */

const SHOTS = join(import.meta.dirname, 'screenshots');
const LINK = '/s/demo-lobby#share=fixture-share-token-0123456789abcdef';
const UNIVERSE = '/u/demo-street#share=fixture-universe-token-00112233445566778899';
const PREVIEW = '/preview#t=fixture-preview-token-aabbccddeeff00112233445566778899';
// 材质断言检查原始颜色和贴图，因此显式选择不覆盖材质的样式。
const FLORIST = '/s/demo-florist?look=arch-realistic#share=fixture-florist-token-fedcba9876543210';
const MATERIALS =
  '/s/demo-materials?look=arch-realistic#share=fixture-materials-token-13579bdf2468ace0';

function watchErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    // 夹具故意返回的 404（错误页测试）浏览器会记一条资源加载失败，不算页面错误。
    if (message.type() === 'error' && !message.text().includes('404')) errors.push(message.text());
  });
  return errors;
}

async function waitForScene(page: Page, mode: string) {
  const viewer = page.locator('.viewer');
  await expect(viewer).toHaveAttribute('data-mode', mode);
  await expect(viewer).toHaveAttribute('data-ready', 'true');
  await expect(page.locator('.page-loading')).toHaveCount(0);
  // 给渲染循环和贴图几帧时间。
  await page.waitForTimeout(900);
}

async function openDisplaySettings(page: Page) {
  const trigger = page.getByRole('button', { name: '显示设置', exact: true });
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
}

async function setEffects(page: Page, taa: boolean, ao: boolean) {
  await openDisplaySettings(page);
  await page.getByRole('checkbox', { name: '时间抗锯齿' }).setChecked(taa);
  await page.getByRole('checkbox', { name: '环境遮蔽' }).setChecked(ao);
  await page.keyboard.press('Escape');
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await expect(page.locator('.viewer-panel__status, .viewer-panel__fallback')).toHaveCount(0);
}

async function numberAttr(page: Page, name: string): Promise<number> {
  return Number(await page.locator('.viewer').getAttribute(name));
}

/** 画面不是全黑、也不是一片纯色：对画布截图，统计中央区域的亮度和颜色数。 */
async function expectRendered(page: Page) {
  const stats = imageStats(decodePng(await page.locator('.viewer__canvas').screenshot()));
  expect(stats.brightRatio).toBeGreaterThan(0.15);
  expect(stats.colors).toBeGreaterThan(20);
}

/** 房间（亮像素）占整个画布的比例。 */
async function roomCoverage(page: Page): Promise<number> {
  return brightCoverage(decodePng(await page.locator('.viewer__canvas').screenshot()));
}

/** 镜头取景的范围（data-frame）：[minX, minY, minZ, maxX, maxY, maxZ]。 */
async function frameRange(page: Page): Promise<number[]> {
  return (await page.locator('.viewer').getAttribute('data-frame'))!.split(',').map(Number);
}

/**
 * 按自动取景的结果（data-frame）还原镜头：和 SceneView 一样，竖直视场 50°、宽高比是画布的
 * 宽高比，用同一个 frameBox 算位置和观察点。`turned` 为 true 时绕观察点转半圈（拖动画布高度的
 * 一半就是转半圈，见 `turnAround`）。返回把世界坐标的点投影成画布像素位置的函数。
 */
async function projector(page: Page, turned = false) {
  const range = await frameRange(page);
  const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
  const aspect = canvas.width / canvas.height;
  const box = new THREE.Box3(
    new THREE.Vector3(range[0], range[1], range[2]),
    new THREE.Vector3(range[3], range[4], range[5]),
  );
  const frame = frameBox(box, { fov: 50, aspect })!;
  const camera = new THREE.PerspectiveCamera(50, aspect, 0.05, 500);
  camera.position.copy(frame.position);
  if (turned) {
    camera.position.x = 2 * frame.target.x - frame.position.x;
    camera.position.z = 2 * frame.target.z - frame.position.z;
  }
  camera.lookAt(frame.target);
  camera.updateMatrixWorld();
  return (point: readonly [number, number, number]) => {
    const v = new THREE.Vector3(...point).project(camera);
    return { x: ((v.x + 1) / 2) * canvas.width, y: ((1 - v.y) / 2) * canvas.height };
  };
}

/**
 * 水平拖动画布高度的一半：OrbitControls 按"拖过整个画布高度 = 转一圈"旋转，所以镜头绕观察点
 * 转半圈，到房间的另一侧。阻尼每帧放掉剩下的 8%，等 100 帧（剩下不到万分之三）再返回。
 */
async function turnAround(page: Page) {
  const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
  const y = canvas.y + canvas.height * 0.5;
  const x = canvas.x + canvas.width * 0.25;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + canvas.height / 2, y, { steps: 12 });
  await page.mouse.up();
  await page.mouse.move(canvas.x + 2, canvas.y + 2);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let frames = 0;
        const tick = () => {
          frames += 1;
          if (frames >= 100) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/** 一组世界坐标的点在画面上的平均亮度（每个点取 7 × 7 像素）；每个点都必须在画面里。 */
function meanLumaAt(
  png: DecodedPng,
  project: (point: readonly [number, number, number]) => { x: number; y: number },
  points: readonly (readonly [number, number, number])[],
): { mean: number; min: number } {
  const lumas = points.map((point) => {
    const { x, y } = project(point);
    expect(x, `${point.join(',')} 在画面里`).toBeGreaterThan(4);
    expect(x).toBeLessThan(png.width - 4);
    expect(y).toBeGreaterThan(4);
    expect(y).toBeLessThan(png.height - 4);
    return patchLuma(png, x, y, 3);
  });
  return {
    mean: lumas.reduce((sum, value) => sum + value, 0) / lumas.length,
    min: Math.min(...lumas),
  };
}

/** 画布截图，盖在上面的标签、状态栏、悬停提示和按钮先藏起来（只看三维场景本身的像素）。 */
async function sceneOnly(page: Page): Promise<DecodedPng> {
  const hide = await page.addStyleTag({
    content:
      '.viewer__labels, .viewer__hud, .viewer__bottom, .viewer__progress, .viewer__tooltip { visibility: hidden !important; }',
  });
  await page.waitForTimeout(150);
  const png = decodePng(await page.locator('.viewer__canvas').screenshot());
  await hide.evaluate((node) => (node as Element).remove());
  return png;
}

/** 当前看得见的锚点标签。 */
function visibleLabels(page: Page) {
  return page.locator('.viewer__anchor:visible');
}

/** 看得见的锚点标签两两不重叠（允许 1 像素误差）。 */
async function expectNoOverlap(page: Page) {
  const rects = await page.locator('.viewer__labels > :visible').evaluateAll((elements) =>
    elements.map((element) => {
      const r = element.getBoundingClientRect();
      return [r.left, r.top, r.right, r.bottom] as const;
    }),
  );
  for (let i = 0; i < rects.length; i += 1) {
    for (let j = i + 1; j < rects.length; j += 1) {
      const [a, b] = [rects[i]!, rects[j]!];
      const overlap = a[0] < b[2] - 1 && b[0] < a[2] - 1 && a[1] < b[3] - 1 && b[1] < a[3] - 1;
      expect(overlap, `标签 ${i} 和 ${j} 重叠`).toBe(false);
    }
  }
}

test.beforeAll(() => {
  mkdirSync(SHOTS, { recursive: true });
});

test.beforeEach(async ({ request }) => {
  // 重置是幂等操作。复用的本地连接被关闭时，允许重建一次连接。
  await request.post('/__fixtures/reset', { maxRetries: 1 });
});

test('三种视图：形状带圆角和贴图，同款物件共用几何体，网格在后台线程生成', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(LINK);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('演示前厅');
  await expect(page.locator('.space__version')).toContainText('版本 #4');

  await waitForScene(page, 'optimized');
  expect(await numberAttr(page, 'data-entities')).toBeGreaterThan(10);
  expect(await numberAttr(page, 'data-triangles')).toBeGreaterThan(1000);
  expect(await numberAttr(page, 'data-textured')).toBeGreaterThan(2);
  expect(await numberAttr(page, 'data-instanced')).toBeGreaterThanOrEqual(2);
  await expect(page.locator('.viewer')).toHaveAttribute('data-threaded', 'true');
  await expect(page.locator('.viewer__anchor', { hasText: '1 号桌' })).toHaveCount(1);
  await expect(page.locator('.viewer__anchor', { hasText: '内部摄像头' })).toHaveCount(0);
  await expectRendered(page);
  await page.screenshot({ path: join(SHOTS, 'optimized.png') });
  // 近看：圆角、弧形挤出、旋转体、扫掠椅腿、贴图。
  const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width * 0.5, canvas.y + canvas.height * 0.55);
  for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -240);
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(SHOTS, 'closeup.png') });
  await page.getByRole('button', { name: '回到全景' }).click();

  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  await page.getByRole('button', { name: '回到全景' }).click();
  await page.waitForTimeout(500);
  await expect(page.locator('.viewer__virtual-tag')).toContainText('虚拟');
  expect(await numberAttr(page, 'data-voxel-faces')).toBeGreaterThan(100);
  await expectRendered(page);
  await page.screenshot({ path: join(SHOTS, 'extended.png') });

  await page.getByRole('button', { name: '原始', exact: true }).click();
  await waitForScene(page, 'raw');
  await expect(page.locator('.viewer')).toHaveAttribute('data-scan', 'true');
  await expectRendered(page);
  await page.screenshot({ path: join(SHOTS, 'raw.png') });

  // 点选物件：信息面板按纯文本列出 props。
  await page.getByRole('button', { name: '优化', exact: true }).click();
  await waitForScene(page, 'optimized');
  const box = (await page.locator('.viewer__canvas').boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.62);
  const info = page.getByRole('complementary', { name: '物件信息' });
  await expect(info).toBeVisible();
  await expect(info.locator('dt').first()).toHaveText('编号');
  await page.screenshot({ path: join(SHOTS, 'select-entity.png') });
  await info.getByRole('button', { name: '关闭' }).click();
  await expect(info).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('取景：房间占画面的大部分，"回到全景"用同样的取景', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  // 取景范围是实体区里的内容（6 × 5 米的前厅），不是整个场景。
  const frame = (await page.locator('.viewer').getAttribute('data-frame'))!.split(',').map(Number);
  expect(frame[3]! - frame[0]!).toBeLessThan(6.5);
  expect(frame[5]! - frame[2]!).toBeLessThan(5.5);
  await page.screenshot({ path: join(SHOTS, 'framing.png') });
  const framed = await roomCoverage(page);
  expect(framed).toBeGreaterThan(0.3);

  // 拉远以后房间变小，"回到全景"恢复同样的取景。
  const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  for (let i = 0; i < 5; i += 1) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(900);
  expect(await roomCoverage(page)).toBeLessThan(framed * 0.6);
  await page.getByRole('button', { name: '回到全景' }).click();
  await expect.poll(() => roomCoverage(page)).toBeGreaterThan(0.3);

  // 扩展区显隐保留镜头，主动回到全景时才把虚拟区纳入取景。
  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  expect(await frameRange(page)).toEqual(frame);
  await page.getByRole('button', { name: '优化', exact: true }).click();
  await waitForScene(page, 'optimized');
  expect(await frameRange(page)).toEqual(frame);
  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  await page.getByRole('button', { name: '回到全景' }).click();
  await expect
    .poll(async () => {
      const box = (await page.locator('.viewer').getAttribute('data-frame'))!.split(',');
      return Number(box[3]);
    })
    .toBeGreaterThan(9.5);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(SHOTS, 'framing-extended.png') });
  expect(await roomCoverage(page)).toBeGreaterThan(0.3);
});

test('窗外背景：城市模型加载后、切换视图和回到全景都保持办公室取景', async ({ page }) => {
  const errors = watchErrors(page);
  await page.route('**/api/public/spaces/demo-lobby/snapshot?*', async (route) => {
    const response = await route.fetch();
    const snapshot = await response.json();
    snapshot.regions = snapshot.regions.filter((r: { kind: string }) => r.kind === 'physical');
    snapshot.entities = snapshot.entities.filter(
      (r: { body: { regionId?: string } }) => r.body.regionId !== 'virtual',
    );
    snapshot.chunks = snapshot.chunks.filter((c: { cx: number }) => c.cx < 4);
    snapshot.regions.push({
      id: 'bay',
      kind: 'virtual',
      boxes: [[-3000, -1200, -5000, 3000, 6000, -4000]],
    });
    snapshot.entities.push({
      id: 'bay',
      body: {
        entityId: 'bay',
        layer: 'ext',
        kind: 'structure',
        regionId: 'bay',
        assetHash: MODELS.crate.hash,
        bounds: { min: [-150, -60, -250], max: [150, 300, -200] },
        props: { background: true },
      },
    });
    await route.fulfill({ response, json: snapshot });
  });
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  const room = await frameRange(page);
  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  await expect(page.locator('.viewer')).toHaveAttribute('data-models-pending', '0');
  expect(await numberAttr(page, 'data-models-loaded')).toBeGreaterThan(0);
  expect(await numberAttr(page, 'data-models-failed')).toBe(0);
  expect(await frameRange(page)).toEqual(room);
  await expect(page.locator('.viewer__virtual-tag')).toHaveCount(0);
  await page.getByRole('button', { name: '回到全景' }).click();
  expect(await frameRange(page)).toEqual(room);
  await page.screenshot({ path: join(SHOTS, 'framing-background.png') });
  await page.getByRole('button', { name: '优化', exact: true }).click();
  await waitForScene(page, 'optimized');
  expect(await frameRange(page)).toEqual(room);
  expect(errors).toEqual([]);
});

for (const example of [
  { id: 'laboratory', label: '城市实验室 · 8层', minDistance: 30, position: [3, 1.4, 5.2] },
  { id: 'exhibition', label: '展馆入口', minDistance: 55, position: [4, 1, 5.1] },
]) {
  test(`通用背景标记：${example.label} 按场景距离显示并返回指定范围`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.route('**/api/public/spaces/demo-lobby/snapshot?*', async (route) => {
      const response = await route.fetch();
      const snapshot = await response.json();
      snapshot.regions = snapshot.regions.filter((r: { kind: string }) => r.kind === 'physical');
      snapshot.entities = snapshot.entities.filter(
        (r: { body: { regionId?: string } }) => r.body.regionId !== 'virtual',
      );
      snapshot.chunks = snapshot.chunks.filter((c: { cx: number }) => c.cx < 4);
      snapshot.regions.push({
        id: 'tower',
        kind: 'virtual',
        boxes: [[-20, 0, -300, 180, 2200, -100]],
      });
      snapshot.entities.push({
        id: 'tower',
        body: {
          entityId: 'tower',
          layer: 'ext',
          kind: 'object',
          regionId: 'tower',
          bounds: { min: [-1, 3, -14], max: [7, 103, -6] },
          shape: {
            type: 'box',
            size: [8, 100, 8],
            transform: { position: [3, 3, -10] },
            material: { color: [100, 135, 160] },
          },
          props: {
            background: true,
            backgroundView: { focus: [3, 1.4, 2.5], minDistance: example.minDistance },
            landmark: {
              label: example.label,
              position: example.position,
              minDistance: example.minDistance,
              focusBounds: { min: [0, 0, 0], max: [6, 2.75, 5] },
            },
          },
        },
      });
      await route.fulfill({ response, json: snapshot });
    });
    await page.goto(`${LINK.replace('#', '?view=extended#')}`);
    await waitForScene(page, 'extended');
    const viewer = page.locator('.viewer');
    const marker = page.getByRole('button', { name: example.label, exact: true });
    await expect(viewer).toHaveAttribute('data-overview-objects', '0');
    await expect(marker).toBeHidden();
    const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, 400);
      await page.waitForTimeout(100);
    }
    await expect(viewer).toHaveAttribute('data-overview-objects', '1');
    await expect(marker).toBeVisible();
    await page.screenshot({ path: join(SHOTS, `background-marker-${example.id}.png`) });
    await marker.click();
    await expect(viewer).toHaveAttribute('data-overview-objects', '0');
    await expect(marker).toBeHidden();
    const frame = await frameRange(page);
    expect(frame[3]! - frame[0]!).toBeLessThan(6.5);
    await expect.poll(() => roomCoverage(page)).toBeGreaterThan(0.3);
    expect(errors).toEqual([]);
  });
}

test('?view= 指定打开时的视图：原始视图的房间占画面大部分，切换视图时更新地址', async ({
  page,
}) => {
  const errors = watchErrors(page);
  await page.goto('/s/demo-lobby?view=raw#share=fixture-share-token-0123456789abcdef');
  await waitForScene(page, 'raw');
  await expect(page.getByRole('button', { name: '原始', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.viewer')).toHaveAttribute('data-scan', 'true');
  // 扫描带着门外、玻璃隔断外的零星碎片，取景仍然只看房间（6 × 5 米）。
  const frame = await frameRange(page);
  expect(frame[0]).toBeGreaterThan(-0.3);
  expect(frame[2]).toBeGreaterThan(-0.3);
  expect(frame[3]).toBeLessThan(6.3);
  expect(frame[5]).toBeLessThan(5.3);
  expect(await roomCoverage(page)).toBeGreaterThan(0.3);
  await page.screenshot({ path: join(SHOTS, 'view-param-raw.png') });

  // 切换视图：地址里的 view 跟着变，# 后面的令牌不变；刷新后还是这个视图。
  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  await expect(page).toHaveURL(
    /\/s\/demo-lobby\?view=extended#share=fixture-share-token-0123456789abcdef$/,
  );
  await page.reload();
  await waitForScene(page, 'extended');
  await expect(page.getByRole('button', { name: '优化 + 扩展' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // 切回默认的优化视图：地址里不写 view。
  await page.getByRole('button', { name: '优化', exact: true }).click();
  await waitForScene(page, 'optimized');
  await expect(page).toHaveURL(/\/s\/demo-lobby#share=fixture-share-token-0123456789abcdef$/);
  expect(errors).toEqual([]);
});

test('灯光：优化视图里白色的纯色部件是亮的，背光面也不发黑', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  // 墙都是纯色 (232, 228, 220)。迎光面：南墙门洞左边那一段朝外的一面（z = 5.1 米），正对镜头，
  // 现在约 199。
  const south: [number, number, number][] = [];
  for (const x of [0.4, 1.0, 1.6, 2.2, 2.8]) {
    for (const y of [0.5, 1.0, 1.5, 2.0]) south.push([x, y, 5.1]);
  }
  const lit = meanLumaAt(await sceneOnly(page), await projector(page), south);
  expect(lit.mean).toBeGreaterThan(175);
  expect(lit.min).toBeGreaterThan(160);
  await page.screenshot({ path: join(SHOTS, 'lighting-optimized.png') });

  // 背光面：镜头转到房间另一侧，看北墙朝外的一面（z = −0.1 米，背对主光）。
  // 灯光强度没按物理单位（没乘 π）时这一面只有 145 左右，现在约 194，接近迎光面。
  await turnAround(page);
  const north: [number, number, number][] = [];
  for (const x of [1.5, 2.3, 3.1, 3.9, 4.7]) {
    for (const y of [1.3, 1.65, 2.0]) north.push([x, y, -0.1]);
  }
  const back = meanLumaAt(await sceneOnly(page), await projector(page, true), north);
  expect(back.mean).toBeGreaterThan(175);
  expect(back.min).toBeGreaterThan(160);
  await page.screenshot({ path: join(SHOTS, 'lighting-backlit.png') });
});

test('锚点标签：默认只显示有意义的，避让、有上限，悬停时显示，可显示更多', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  const anchors = page.locator('.viewer__anchor');
  const total = await numberAttr(page, 'data-anchors');
  expect(total).toBeGreaterThanOrEqual(20);
  await expect.poll(() => numberAttr(page, 'data-labels')).toBeGreaterThan(3);
  const shown = await visibleLabels(page).count();
  // 宽屏的精简模式最多显示 5 个。
  expect(shown).toBeLessThanOrEqual(5);
  expect(shown).toBeLessThan(total);
  expect(await numberAttr(page, 'data-labels')).toBe(shown);
  await expectNoOverlap(page);
  // 桌子、前台、门默认显示；座位默认不显示，有事件状态（有人）的座位显示。
  await expect(anchors.filter({ hasText: '1 号桌' })).toBeVisible();
  await expect(anchors.filter({ hasText: /^前台/ })).toBeVisible();
  await expect(anchors.filter({ hasText: '入口' })).toBeVisible();
  await expect(anchors.filter({ hasText: '座位 1' })).toBeHidden();
  await expect(anchors.filter({ hasText: '座位 2 · 有人 1 位' })).toBeVisible();
  // 桌上的小杂物在屏幕上太小，默认不放标签。
  await expect(anchors.filter({ hasText: '杂物' }).first()).toBeAttached();
  expect(await visibleLabels(page).filter({ hasText: '杂物' }).count()).toBeLessThan(
    await anchors.filter({ hasText: '杂物' }).count(),
  );
  await page.screenshot({ path: join(SHOTS, 'labels-default.png') });

  // 更多标签。
  const all = page.getByRole('checkbox', { name: '更多标签' });
  await all.check();
  const seat = anchors.filter({ hasText: '座位 1' });
  await expect.poll(() => visibleLabels(page).count()).toBeGreaterThan(shown);
  await expectNoOverlap(page);
  await page.screenshot({ path: join(SHOTS, 'labels-all.png') });
  // 标签中心就是锚点在屏幕上的位置：记下来，关掉"显示全部"后把鼠标移过去。
  const seatBox = await seat.evaluate(
    (el) =>
      el.getBoundingClientRect().toJSON() as {
        x: number;
        y: number;
        width: number;
        height: number;
      },
  );
  await all.uncheck();
  await expect(seat).toBeHidden();
  await expect.poll(() => visibleLabels(page).count()).toBe(shown);

  // 悬停在锚点上时显示，移开后隐藏。
  await page.mouse.move(seatBox.x + seatBox.width / 2, seatBox.y + seatBox.height / 2, {
    steps: 4,
  });
  await expect(seat).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'labels-hover.png') });
  const canvas = (await page.locator('.viewer__canvas').boundingBox())!;
  await page.mouse.move(canvas.x + 20, canvas.y + 20, { steps: 4 });
  await expect(seat).toBeHidden();

  // 拉远：屏幕上变小的锚点不放标签，标签变少；有事件的锚点优先，仍然有标签。
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await expect(async () => {
    await page.mouse.wheel(0, 400);
    expect(await numberAttr(page, 'data-labels')).toBeLessThan(shown);
  }).toPass({ intervals: [120], timeout: 10_000 });
  const withEvents = /1 号桌|座位 2|前台|入口|休息区/;
  expect(await visibleLabels(page).filter({ hasText: withEvents }).count()).toBeGreaterThan(0);
  await expectNoOverlap(page);
  await page.screenshot({ path: join(SHOTS, 'labels-far.png') });
});

test('形状 / 方块：重建层两种内容都有时可以切换，地址里记住选择', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  await openDisplaySettings(page);
  const styles = page.getByRole('group', { name: '重建层画法' });
  const shapes = styles.getByRole('button', { name: '形状' });
  const blocks = styles.getByRole('button', { name: '方块' });
  await expect(shapes).toHaveAttribute('aria-pressed', 'true');
  // 形状画法：重建层物件都画，方块只有扩展层的地毯。
  const shapeEntities = await numberAttr(page, 'data-entities');
  const shapeFaces = await numberAttr(page, 'data-voxel-faces');
  expect(shapeEntities).toBeGreaterThan(20);

  await blocks.click();
  await expect(blocks).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/\?style=blocks#share=fixture-share-token-0123456789abcdef$/);
  await expect.poll(() => numberAttr(page, 'data-voxel-faces')).toBeGreaterThan(shapeFaces * 5);
  await waitForScene(page, 'optimized');
  // 方块画法：重建层物件不画（优化视图里扩展层没有物件）。
  expect(await numberAttr(page, 'data-entities')).toBe(0);
  await expectRendered(page);
  await page.screenshot({ path: join(SHOTS, 'style-blocks.png') });

  // 刷新：仍然是方块，# 后面的分享令牌照样有效。
  await page.reload();
  await waitForScene(page, 'optimized');
  await openDisplaySettings(page);
  await expect(blocks).toHaveAttribute('aria-pressed', 'true');
  expect(await numberAttr(page, 'data-voxel-faces')).toBeGreaterThan(shapeFaces * 5);

  // 优化 + 扩展：扩展层的物件（展台）照画。
  await page.getByRole('button', { name: '优化 + 扩展' }).click();
  await waitForScene(page, 'extended');
  expect(await numberAttr(page, 'data-entities')).toBeGreaterThan(0);
  expect(await numberAttr(page, 'data-entities')).toBeLessThan(shapeEntities);

  // 原始视图只画扫描，切换禁用。
  await page.getByRole('button', { name: '原始', exact: true }).click();
  await waitForScene(page, 'raw');
  await openDisplaySettings(page);
  await expect(blocks).toBeDisabled();

  // 换回形状：地址里去掉 style，物件回来、重建层区块不画。
  await page.getByRole('button', { name: '优化', exact: true }).click();
  await openDisplaySettings(page);
  await shapes.click();
  await expect(page).toHaveURL(/\/s\/demo-lobby#share=/);
  await expect.poll(() => numberAttr(page, 'data-entities')).toBe(shapeEntities);
  await waitForScene(page, 'optimized');
  expect(await numberAttr(page, 'data-voxel-faces')).toBe(shapeFaces);

  // 重建之前（版本 #1）重建层什么都没有，不显示切换。
  await page.getByRole('slider', { name: '时间' }).focus();
  await page.keyboard.press('Home');
  await page.getByRole('button', { name: '下一个提交' }).click();
  await expect(page.locator('.space__version')).toContainText('版本 #1');
  await expect(styles).toHaveCount(0);
});

test('剖切：所有视图都能切掉某个高度以上的内容（含扫描模型）', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  await openDisplaySettings(page);
  const cut = page.getByRole('checkbox', { name: '剖切' });
  await cut.uncheck();
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, 'cutaway-off.png') });
  const ceiling = await page.locator('.viewer__canvas').screenshot();

  await cut.check();
  await page.getByRole('slider', { name: '剖切高度' }).fill('1');
  await expect(page.locator('.cutaway__value')).toHaveText('1.00 米');
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, 'cutaway-1m.png') });
  const low = await page.locator('.viewer__canvas').screenshot();
  expect(Buffer.compare(ceiling, low)).not.toBe(0);
  // 剖切高度以上的锚点标签隐藏（前台标签在 1.05 米高）。
  await page.getByRole('slider', { name: '剖切高度' }).fill('0.6');
  await expect(page.locator('.viewer__anchor', { hasText: '前台' })).toBeHidden();
  await page.getByRole('slider', { name: '剖切高度' }).fill('1');

  // 原始视图（扫描模型）同样被切。
  await page.getByRole('button', { name: '原始', exact: true }).click();
  await waitForScene(page, 'raw');
  await page.screenshot({ path: join(SHOTS, 'cutaway-raw-1m.png') });
  await expectRendered(page);
});

for (const background of [false, true]) {
  test(
    background ? '背景屏幕直播沿用面板的显示规则' : '室内屏幕直播随面板剖切',
    async ({ page }) => {
      const videoId = 'test_screen';
      await page.route(`https://www.youtube-nocookie.com/embed/${videoId}?*`, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<body style="background: rgb(255, 0, 255)">',
        }),
      );
      await page.route('**/api/public/spaces/demo-lobby/snapshot?*', async (route) => {
        const response = await route.fetch();
        const snapshot = await response.json();
        await route.fulfill({
          response,
          json: {
            ...snapshot,
            anchors: [],
            chunks: [],
            regions: [],
            entities: [
              {
                id: 'floor',
                body: {
                  entityId: 'floor',
                  layer: 'rebuilt',
                  kind: 'structure',
                  shape: { type: 'box', size: [4, 0.05, 1] },
                },
              },
              {
                id: 'screen',
                body: {
                  entityId: 'screen',
                  layer: 'rebuilt',
                  kind: 'object',
                  shape: {
                    type: 'plate',
                    points: [
                      [-2, 0.8, 0],
                      [2, 0.8, 0],
                      [2, 3, 0],
                      [-2, 3, 0],
                    ],
                    thickness: 0.02,
                    material: { color: [0, 0, 255], unlit: true },
                  },
                  props: {
                    ...(background
                      ? { background: true, backgroundView: { focus: [0, 0, 0], maxDistance: 25 } }
                      : {}),
                    liveScreen: { kind: 'youtube', url: `https://youtu.be/${videoId}`, plate: [] },
                  },
                  bounds: { min: [-2, 0.8, -0.02], max: [2, 3, 0] },
                },
              },
            ],
          },
        });
      });
      const purplePixels = async () => {
        const { channels, pixels } = decodePng(await page.locator('.viewer__canvas').screenshot());
        let count = 0;
        for (let i = 0; i < pixels.length; i += channels) {
          if (pixels[i]! > 240 && pixels[i + 1]! < 15 && pixels[i + 2]! > 240) count += 1;
        }
        return count;
      };

      const mode = background ? 'extended' : 'optimized';
      await page.goto(LINK.replace('#', `?view=${mode}#`));
      await waitForScene(page, mode);
      await openDisplaySettings(page);
      const cut = page.getByRole('checkbox', { name: '剖切' });
      await expect(cut).toBeChecked();
      if (!background) {
        await cut.uncheck();
        await expect.poll(purplePixels).toBeGreaterThan(5000);
        await setEffects(page, false, false);
        expect(await purplePixels()).toBeGreaterThan(5000);
        await setEffects(page, true, true);
        expect(await purplePixels()).toBeGreaterThan(5000);
        await openDisplaySettings(page);
        await cut.check();
      }
      await page.getByRole('slider', { name: '剖切高度' }).fill('0.6');
      if (background) {
        await expect.poll(purplePixels).toBeGreaterThan(5000);
      } else {
        await expect.poll(purplePixels).toBe(0);
      }

      await page.getByRole('button', { name: '原始', exact: true }).click();
      await expect(page.locator('.viewer iframe')).toHaveCount(0);
    },
  );
}

test('时间轴：拖到最早、按提交前后跳、回到现在', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  const now = page.getByRole('button', { name: '现在' });
  await expect(now).toHaveAttribute('aria-pressed', 'true');

  // 拖到时间轴最左端：第一次提交之前，什么都没有。
  const slider = page.getByRole('slider', { name: '时间' });
  await slider.focus();
  await page.keyboard.press('Home');
  await expect(now).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.space__version')).toContainText('还没有任何提交');
  await expect(page.getByText('这个时刻还没有任何提交。')).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'timeline-earliest.png') });

  // 下一个提交：导入扫描（还没有优化模型），原始视图有扫描。
  await page.getByRole('button', { name: '下一个提交' }).click();
  await expect(page.locator('.space__version')).toContainText('版本 #1');
  await expect(page.getByText('这个时刻还没有优化模型')).toBeVisible();
  await page.getByRole('button', { name: '原始', exact: true }).click();
  await waitForScene(page, 'raw');
  await page.screenshot({ path: join(SHOTS, 'before-rebuild-raw.png') });
  await page.getByRole('button', { name: '优化', exact: true }).click();

  await page.getByRole('button', { name: '下一个提交' }).click();
  await expect(page.locator('.space__version')).toContainText('版本 #2');
  await page.getByRole('button', { name: /跳到提交 #3/ }).click();
  await expect(page.locator('.space__version')).toContainText('版本 #3');

  // 回放：送花那天 10:30 之后，前台摆着花束（spawnEntity），时间窗里有客流热力。
  await slider.fill(String(Date.parse('2026-10-27T10:40:00Z')));
  await waitForScene(page, 'optimized');
  await expect(page.locator('.viewer')).toHaveAttribute('data-visuals', /[1-9]/);
  await page.screenshot({ path: join(SHOTS, 'replay-delivery-day.png') });

  await now.click();
  await expect(now).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.space__version')).toContainText('版本 #4');
});

test('现在模式：带 ETag 轮询 /head，增量拉到新事件，seq 变了换新快照', async ({
  page,
  request,
}) => {
  const heads: { status: number; ifNoneMatch?: string }[] = [];
  const sinceQueries: string[] = [];
  const snapshotQueries: string[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.endsWith('/head')) {
      heads.push({
        status: response.status(),
        ifNoneMatch: response.request().headers()['if-none-match'],
      });
    }
    if (url.pathname.endsWith('/events') && url.searchParams.has('since')) {
      sinceQueries.push(url.searchParams.get('since')!);
    }
    if (url.pathname.endsWith('/snapshot')) snapshotQueries.push(url.search);
  });

  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  await expect(page.locator('.viewer__hud')).toContainText('营业中');
  // 没有变化时 304。
  await expect
    .poll(() => heads.filter((h) => h.status === 304).length, { timeout: 15_000 })
    .toBeGreaterThan(0);
  expect(heads.some((h) => h.ifNoneMatch !== undefined)).toBe(true);

  // 现实中发生了点什么：出了一份餐，营业状态改了。
  await request.post('/__fixtures/emit?kind=event');
  await expect(page.locator('.viewer__event[data-type="order.served"]')).toBeVisible({
    timeout: 9000,
  });
  await expect(page.locator('.viewer__hud')).toContainText('暂停营业');
  expect(sinceQueries.length).toBeGreaterThan(0);
  await page.screenshot({ path: join(SHOTS, 'live-new-event.png') });

  // 新的提交：seq 5。
  await request.post('/__fixtures/emit?kind=commit');
  await expect(page.locator('.space__version')).toContainText('版本 #5', { timeout: 12_000 });
  await waitForScene(page, 'optimized');
  // 一律按 seq 取快照，不走 ?at= 跳转。
  expect(snapshotQueries.every((q) => q.includes('seq='))).toBe(true);
  await page.screenshot({ path: join(SHOTS, 'live-new-commit.png') });
});

test('画质默认双开，四档保持灯箱原色、画布和取景，改尺寸后能关闭复原', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(FLORIST);
  await waitForScene(page, 'optimized');
  const url = page.url();
  const canvas = await page.locator('.viewer__canvas').elementHandle();
  const range = await frameRange(page);
  const sign = (await projector(page))([2, 1.97, 0.04]);
  await openDisplaySettings(page);
  await expect(page.getByRole('checkbox', { name: '时间抗锯齿' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '环境遮蔽' })).toBeChecked();
  await expect(page.locator('.viewer-panel__fallback')).toHaveCount(0);
  await setEffects(page, false, false);
  const original = patchColor(await sceneOnly(page), sign.x, sign.y, 2);
  for (const [taa, ao] of [
    [true, false],
    [true, true],
    [false, true],
    [false, false],
  ] as const) {
    await setEffects(page, taa, ao);
    expect(await canvas!.evaluate((node) => node.isConnected)).toBe(true);
    expect(await frameRange(page)).toEqual(range);
    expect(page.url()).toBe(url);
    const color = patchColor(await sceneOnly(page), sign.x, sign.y, 2);
    for (const [index, component] of color.entries())
      expect(Math.abs(component - original[index]!)).toBeLessThan(4);
    if (taa && ao) {
      await page.screenshot({ path: join(SHOTS, 'effects-florist.png') });
      await page.setViewportSize({ width: 850, height: 640 });
      await expectRendered(page);
      await page.setViewportSize({ width: 1440, height: 900 });
    }
  }
  expect(errors).toEqual([]);
});

test('画质开启后锚点不漂移，拾取、缩放和 WebGL 上下文恢复仍可用', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  await setEffects(page, false, false);
  const label = visibleLabels(page).filter({ hasText: '1 号桌' });
  const anchor = await label.boundingBox();
  expect(anchor).not.toBeNull();
  await setEffects(page, true, true);
  expect(await label.boundingBox()).toEqual(anchor);
  const canvas = page.locator('.viewer__canvas');
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width * 0.45;
  const y = box.y + box.height * 0.62;
  await page.mouse.click(x, y);
  const info = page.getByRole('complementary', { name: '物件信息' });
  await expect(info.locator('dt').first()).toHaveText('编号');
  await info.getByRole('button', { name: '关闭' }).click();
  const initial = await roomCoverage(page);
  await page.mouse.move(x, y);
  await page.mouse.wheel(0, 1200);
  await page.waitForTimeout(600);
  expect(await roomCoverage(page)).toBeLessThan(initial * 0.85);
  const loss = await canvas.evaluateHandle((element: HTMLCanvasElement) => {
    const extension = element.getContext('webgl2')!.getExtension('WEBGL_lose_context')!;
    extension.loseContext();
    return extension;
  });
  await expect(page.locator('.viewer-panel__status')).toContainText('上下文已丢失');
  await loss.evaluate((extension) => extension.restoreContext());
  await expect(page.locator('.viewer-panel__status')).toHaveCount(0);
  await page.getByRole('button', { name: '回到全景' }).click();
  await expectRendered(page);
  await openDisplaySettings(page);
  await expect(page.getByRole('checkbox', { name: '时间抗锯齿' })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: '环境遮蔽' })).toBeChecked();
  await expect(page.locator('.viewer-panel__fallback')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('画质缓冲区不可用时显示原画面，恢复能力后可手动重试', async ({ page }) => {
  const errors = watchErrors(page);
  // 首次打开时即启用两项，因此要在创建 WebGL 上下文前模拟扩展缺失。
  await page.addInitScript(() => {
    const proto = WebGL2RenderingContext.prototype;
    const get = proto.getExtension as (this: WebGL2RenderingContext, name: string) => unknown;
    Object.defineProperty(proto, 'getExtension', {
      configurable: true,
      value(this: WebGL2RenderingContext, name: string) {
        return /^EXT_color_buffer_(half_)?float$/.test(name) ? null : get.call(this, name);
      },
    });
    window.addEventListener(
      'restore-extensions',
      () => {
        Object.defineProperty(proto, 'getExtension', { value: get, writable: true });
      },
      { once: true },
    );
  });
  await page.goto(FLORIST);
  await waitForScene(page, 'optimized');
  await expect(page.locator('.viewer-panel__status')).toContainText('已恢复原画面');
  await openDisplaySettings(page);
  await expect(page.locator('.viewer-panel__fallback')).toContainText('已恢复原画面');
  await page.keyboard.press('Escape');
  await expect(page.locator('.viewer-panel__status')).toBeVisible();
  await expectRendered(page);
  await page.evaluate(() => window.dispatchEvent(new Event('restore-extensions')));
  await setEffects(page, false, false);
  await setEffects(page, true, true);
  await expectRendered(page);
  expect(errors).toEqual([]);
});

test('板、凸包、玻璃、灯箱和外部模型可绘制，引用版权入口可查看完整署名', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto(FLORIST);
  await waitForScene(page, 'optimized');
  await expect(page.locator('.viewer')).toHaveAttribute('data-sources', '2');
  await expectRendered(page);
  const png = await sceneOnly(page);
  const project = await projector(page);
  // 灯箱不受光照：按材质颜色 (255, 128, 84) 原样显示（不做色调映射）。
  const sign = project([2, 1.97, 0.04]);
  const [r, g, b] = patchColor(png, sign.x, sign.y, 2);
  expect(r).toBeGreaterThan(235);
  expect(g).toBeGreaterThan(105);
  expect(g).toBeLessThan(150);
  expect(b).toBeLessThan(110);
  // 楔形底座（hull）朝南的三角面：深棕色，和浅色地砖明显不同。
  const wedge = project([3.75, 0.2, 0.8]);
  const wedgeColor = patchColor(png, wedge.x, wedge.y, 2);
  const floor = project([3.0, 0, 2.0]);
  const floorColor = patchColor(png, floor.x, floor.y, 2);
  const luma = ([cr, cg, cb]: number[]) => 0.2126 * cr! + 0.7152 * cg! + 0.0722 * cb!;
  expect(luma(floorColor) - luma(wedgeColor)).toBeGreaterThan(40);
  expect(wedgeColor[0] - wedgeColor[2]).toBeGreaterThan(8);
  await page.screenshot({ path: join(SHOTS, 'florist-solids.png') });

  const toggle = page.getByRole('button', { name: '引用版权' });
  const panel = page.getByRole('region', { name: '引用版权' });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('link', { name: '玻璃瓶花束（示例）' })).toHaveCount(0);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(panel).toBeVisible();
  const cc = panel.getByRole('link', { name: '玻璃瓶花束（示例）' });
  await expect(cc).toHaveAttribute('href', 'https://example.com/models/bouquet');
  await expect(cc).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(panel.getByRole('link', { name: 'CC BY 4.0（须署名）' })).toHaveAttribute(
    'href',
    'https://creativecommons.org/licenses/by/4.0/',
  );
  await expect(panel.getByText('作者 夹具作者乙')).toBeVisible();
  await expect(panel.getByRole('link', { name: '木质花架（示例）' })).toBeVisible();
  await expect(panel.getByText(/经过调整.*与原文件不同/)).toBeVisible();
  await page.screenshot({ path: join(SHOTS, 'florist-sources.png') });
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(toggle).toBeFocused();

  await page.setViewportSize({ width: 320, height: 780 });
  await toggle.click();
  await expect(panel).toBeVisible();
  const buttonBox = (await toggle.boundingBox())!;
  const panelBox = (await panel.boundingBox())!;
  expect(panelBox.y + panelBox.height).toBeLessThan(buttonBox.y);
  expect(panelBox.x).toBeGreaterThanOrEqual(0);
  expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(320);
  await page.screenshot({ path: join(SHOTS, 'florist-sources-narrow.png') });
  await panel.getByRole('button', { name: '关闭' }).click();
  await expect(panel).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('材质样板：按米平铺的地砖不拉伸，法线、粗糙度贴图和两种着色方式画得出来，过大的模型兜进记录', async ({
  page,
}) => {
  const errors = watchErrors(page);
  const warnings: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text());
  });
  await page.goto(MATERIALS);
  await waitForScene(page, 'optimized');
  // 地面、两段砖墙、拉毛墙（颜色 + 法线）、砖柱、金属台面是形状；三个木箱是物件模型
  await expect(page.locator('.viewer')).toHaveAttribute('data-entities', '9');
  await expectRendered(page);
  const png = await sceneOnly(page);
  const project = await projector(page);
  // 地砖按米平铺（tile [1, 1]，一张图 4 × 4 块）：沿 x 每 25 厘米深浅交替。
  // 不平铺时这张图铺满整个 6 米的地面，每块砖 1.5 米，这 2 米里最多变一次。
  // 贴图的 v 向上：z = 1.125 米是图里从下往上第一行，x = 0.375 米那块是浅色。
  const lumas = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => {
    const point = project([0.375 + 0.25 * k, 0, 1.125]);
    return patchLuma(png, point.x, point.y, 2);
  });
  for (let k = 0; k + 1 < lumas.length; k += 1) {
    const step = lumas[k]! - lumas[k + 1]!;
    expect(Math.abs(step), `第 ${k} 块和第 ${k + 1} 块`).toBeGreaterThan(12);
    expect(Math.sign(step), `第 ${k} 块和第 ${k + 1} 块`).toBe(k % 2 === 0 ? 1 : -1);
  }
  // 记录比模型小一半的木箱：等比缩进记录的范围，控制台有警告
  expect(warnings.some((w) => w.includes('crate-oversized') && w.includes('50.0%'))).toBe(true);
  expect(warnings.filter((w) => w.includes('已等比缩小'))).toHaveLength(1);
  await page.screenshot({ path: join(SHOTS, 'materials.png') });
  // 近看：地砖的砖缝（法线贴图）和木箱的两种看法
  await page.locator('.viewer__canvas').hover();
  for (let i = 0; i < 4; i += 1) await page.mouse.wheel(0, -400);
  await page.waitForTimeout(800);
  await page.screenshot({ path: join(SHOTS, 'materials-close.png') });
  expect(errors).toEqual([]);
});

test('组合页：两个空间按摆放拼在一起，连接可飞过去，送花路线', async ({ page, request }) => {
  const errors = watchErrors(page);
  await page.goto(UNIVERSE);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('街角');
  await expect(page.locator('.viewer')).toHaveAttribute('data-members', '2');
  await waitForScene(page, 'optimized');
  await expect(page.locator('.viewer__member-tag', { hasText: '街角花店' })).toHaveCount(1);
  // 正在路上的一单：只有起点，在花店收银台显示图标。
  await expect(
    page.locator('.viewer__event[data-visual="path"][data-pending="origin"]'),
  ).toHaveCount(1);
  await page.getByRole('button', { name: '回到全景' }).click();
  await page.waitForTimeout(500);
  await expectRendered(page);
  await expectNoOverlap(page);
  await page.screenshot({ path: join(SHOTS, 'universe.png') });

  // 花刚送到：完整路线（沿街道连接）。
  await request.post('/__fixtures/emit?kind=delivery');
  await expect(page.locator('.viewer__event[data-visual="path"]:not([data-pending])')).toHaveCount(
    1,
    {
      timeout: 12_000,
    },
  );
  await page.screenshot({ path: join(SHOTS, 'universe-delivery-arrived.png') });

  // 回放到送花途中：路线按两事件的时间差推进。
  await page.getByRole('slider', { name: '时间' }).fill(String(Date.parse('2026-10-27T10:12:00Z')));
  await expect(page.locator('.viewer__event[data-visual="path"]:not([data-pending])')).toHaveCount(
    1,
    {
      timeout: 12_000,
    },
  );
  await page.waitForTimeout(600);
  await page.screenshot({ path: join(SHOTS, 'universe-delivery-in-transit.png') });

  // 点连接标识：镜头飞到另一端。
  await page.locator('.viewer__link').first().click();
  await expect(page.locator('.viewer')).toHaveAttribute('data-fly-target', /,/);
  await page.waitForTimeout(900);
  await page.screenshot({ path: join(SHOTS, 'universe-fly.png') });
  expect(errors).toEqual([]);
});

test('预览页：标明草稿预览，草稿区块和新贴图经预览接口读取，不缓存', async ({ page }) => {
  const previewRequests: { url: string; auth?: string; cache?: string }[] = [];
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (url.pathname.startsWith('/api/public/')) {
      previewRequests.push({
        url: url.pathname,
        auth: response.request().headers().authorization,
        cache: response.headers()['cache-control'],
      });
    }
  });
  await page.goto(PREVIEW);
  await expect(page.locator('.space__badge')).toHaveText('草稿预览');
  await waitForScene(page, 'extended');
  await page.getByRole('button', { name: '回到全景' }).click();
  await page.waitForTimeout(800);
  expect(await numberAttr(page, 'data-textured')).toBeGreaterThan(0);
  await expectRendered(page);
  await page.screenshot({ path: join(SHOTS, 'preview.png') });
  await page.setViewportSize({ width: 360, height: 780 });
  await expect(page.locator('.viewer__canvas')).toHaveCSS('width', '360px');
  await expect(page.getByRole('button', { name: '显示设置' })).toBeInViewport({ ratio: 1 });
  expect(previewRequests.length).toBeGreaterThan(2);
  for (const request of previewRequests) {
    expect(request.url.startsWith('/api/public/previews')).toBe(true);
    expect(request.auth).toMatch(/^Preview /);
    expect(request.cache).toBe('no-store');
  }
});

test('错误页：链接无效和空间不存在给出同样的提示', async ({ page }) => {
  await page.goto('/s/demo-lobby#share=wrong');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('打不开这个空间');
  const wrongToken = await alert.textContent();
  await page.screenshot({ path: join(SHOTS, 'error.png') });
  await page.goto('/s/no-such-space#share=fixture-share-token-0123456789abcdef');
  await expect(page.getByRole('alert')).toContainText('打不开这个空间');
  expect(await page.getByRole('alert').textContent()).toBe(wrongToken);
  await page.goto('/s/demo-lobby');
  await expect(page.getByRole('alert')).toContainText('分享令牌');
  await page.goto('/u/demo-street#share=wrong');
  await expect(page.getByRole('alert')).toContainText('链接无效，或者空间不存在');
  await page.goto('/preview#t=wrong');
  await expect(page.getByRole('alert')).toContainText('预览链接无效或已过期');
});

test('浅色主题', async ({ page }) => {
  await page.goto(LINK);
  await waitForScene(page, 'optimized');
  // 跟随系统 → 浅色 → 深色：默认深色，点一次到"跟随系统"，再点到浅色。
  await openDisplaySettings(page);
  const toggle = page.locator('.theme-toggle');
  for (
    let i = 0;
    i < 3 && !(await page.evaluate(() => !document.body.hasAttribute('data-ds-dark-theme')));
    i += 1
  ) {
    await toggle.click();
  }
  await expect(page.locator('body')).not.toHaveAttribute('data-ds-dark-theme', '');
  await page.waitForTimeout(500);
  await page.screenshot({ path: join(SHOTS, 'light-theme.png') });
});

test('键盘移动相机，触控板缩放空间，页面和操作面板保持原比例', async ({ page }) => {
  await page.goto(UNIVERSE);
  await waitForScene(page, 'optimized');
  const canvas = page.locator('.viewer__canvas');
  const marker = page.locator('.viewer__member-tag', { hasText: '街角花店' });
  const x = () => marker.evaluate((element) => element.getBoundingClientRect().x);
  const start = await x();
  await canvas.click({ position: { x: 40, y: 160 } });
  await expect(canvas).toBeFocused();
  await page.keyboard.down('d');
  try {
    await expect.poll(x).toBeLessThan(start - 12);
  } finally {
    await page.keyboard.up('d');
  }
  await page.getByRole('button', { name: '回到全景' }).click();
  await expect.poll(x).toBeCloseTo(start, 1);

  // 带 Control 的滚轮是 Chromium 触控板捏合传给页面的事件。
  const pageSize = () => page.evaluate(() => [innerWidth, devicePixelRatio, visualViewport?.scale]);
  const size = await pageSize();
  const wheel = { deltaY: -20, ctrlKey: true, bubbles: true, cancelable: true };
  await canvas.dispatchEvent('wheel', wheel);
  await expect.poll(async () => Math.abs((await x()) - start)).toBeGreaterThan(2);
  expect(await pageSize()).toEqual(size);

  const panel = page.getByRole('button', { name: '回到全景' });
  const afterZoom = await x();
  const canceled = await panel.evaluate(
    (element, init) => [
      !element.dispatchEvent(new WheelEvent('wheel', init)),
      !element.dispatchEvent(new WheelEvent('wheel', { ...init, ctrlKey: false })),
      !element.dispatchEvent(new KeyboardEvent('keydown', { ...init, key: '+', metaKey: true })),
    ],
    wheel,
  );
  expect(canceled).toEqual([true, false, true]);
  await panel.press('ArrowLeft');
  expect(await x()).toBeCloseTo(afterZoom, 1);
});

test('可见的相机控制器可以点按移动并切换第一、第三视角', async ({ page }) => {
  await page.goto(UNIVERSE);
  await waitForScene(page, 'optimized');
  const pad = page.getByRole('group', { name: '相机控制器' });
  const button = (name: string) => pad.getByRole('button', { name, exact: true });
  const marker = page.locator('.viewer__member-tag', { hasText: '街角花店' });
  const x = () => marker.evaluate((node) => node.getBoundingClientRect().x);
  const start = await x();
  await button('向右平移').click();
  await expect.poll(x).toBeLessThan(start - 5);
  const moved = await x();
  await button('第一视角').click();
  await expect(button('第一视角')).toHaveAttribute('aria-pressed', 'true');
  await button('向左转').click();
  await button('前进').click();
  await button('拉近').click();
  expect(await page.evaluate(() => visualViewport?.scale)).toBe(1);
  await button('第三视角').click();
  await expect.poll(x).toBeCloseTo(moved, 1);
  await button('第一视角').click();
  await page.getByRole('button', { name: '回到全景' }).click();
  await expect(button('第三视角')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(x).toBeCloseTo(start, 1);
});

test.describe('移动端', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const [width, height] of [
    [390, 844],
    [320, 568],
  ] as const) {
    test(`长提交说明不挤出画布、相机和时间轴（${width}px）`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto(LINK);
      await page.locator('.viewer[data-ready=true]').waitFor();
      await page.locator('.space__version').evaluate((el) => {
        el.textContent = '版本 #2 · 前厅第 4 版：常见物件换成精致带贴图的现成模型'.repeat(3);
      });
      await checkMobileLayout(page);
    });
  }

  test('手机宽度下可用，画布交给触控手势', async ({ page }) => {
    await page.goto(LINK);
    await waitForScene(page, 'optimized');
    await expect(page.locator('.viewer__canvas')).toHaveCSS('touch-action', 'none');
    await expect(page.getByRole('slider', { name: '时间' })).toBeVisible();
    // 页面不出现横向滚动条。
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // 手机上标签更少（最多 2 个），房间同样占画面的大部分。
    await expect.poll(() => numberAttr(page, 'data-labels')).toBeGreaterThan(0);
    expect(await visibleLabels(page).count()).toBeLessThanOrEqual(2);
    await expectNoOverlap(page);
    expect(await roomCoverage(page)).toBeGreaterThan(0.3);
    await page.screenshot({ path: join(SHOTS, 'mobile.png') });

    // 单指拖动旋转、双指张开缩放：画面都会变。
    const canvas = page.locator('.viewer__canvas');
    const box = (await canvas.boundingBox())!;
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const session = await page.context().newCDPSession(page);
    const touch = async (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      points: { x: number; y: number }[],
    ) => {
      await session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map((p, id) => ({ ...p, id })),
      });
    };
    const pageScale = () => page.evaluate(() => window.visualViewport!.scale);
    const initialScale = await pageScale();
    const before = await canvas.screenshot();
    await touch('touchStart', [{ x: cx, y: cy }]);
    for (let i = 1; i <= 8; i += 1) await touch('touchMove', [{ x: cx + i * 12, y: cy }]);
    await touch('touchEnd', []);
    await page.waitForTimeout(600);
    const rotated = await canvas.screenshot();
    expect(Buffer.compare(before, rotated)).not.toBe(0);
    await touch('touchStart', [
      { x: cx - 20, y: cy },
      { x: cx + 20, y: cy },
    ]);
    for (let i = 1; i <= 8; i += 1) {
      await touch('touchMove', [
        { x: cx - 20 - i * 10, y: cy },
        { x: cx + 20 + i * 10, y: cy },
      ]);
    }
    await touch('touchEnd', []);
    await page.waitForTimeout(600);
    const zoomed = await canvas.screenshot();
    expect(Buffer.compare(rotated, zoomed)).not.toBe(0);
    expect(await pageScale()).toBe(initialScale);
    await page.screenshot({ path: join(SHOTS, 'mobile-touch.png') });
    const pad = page.getByRole('group', { name: '相机控制器' });
    await pad.getByRole('button', { name: '第一视角' }).tap();
    await pad.getByRole('button', { name: '前进' }).tap();
    await expect(pad.getByRole('button', { name: '第一视角' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await pad.getByRole('button', { name: '第三视角' }).tap();
  });
});
