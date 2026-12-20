// 从 web/ 运行 node --experimental-strip-types build/studioSmoke.ts。
// 仅替换原生调用，真实执行 Three.js、画幅、交互和文件加载。
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';

const model = await readFile('../desktop/assets/studio.glb');
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL,
  args: ['--enable-unsafe-swiftshader'],
});
const server = await createServer({
  mode: 'studio',
  server: { host: '127.0.0.1', port: 0, hmr: false },
});
try {
  await server.listen();
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(9000);
  await page.addInitScript((encoded) => {
    let installed = false;
    let first = true;
    const project = { name: '松影会客厅', id: 'demo', bytes: atob(encoded).length, outputs: [] };
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => 1,
        async invoke(command: string, args: { camera: { fov: number }; quality: string }) {
          switch (command) {
            case 'plugin:event|listen':
              return 1;
            case 'projects':
              return [project];
            case 'model':
              return Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)).buffer;
            case 'detect':
              return installed ? { version: '4.5.9' } : null;
            case 'install':
              if (first) {
                first = false;
                throw Error('网络中断');
              }
              installed = true;
              return { version: '4.5.9' };
            case 'import_model':
              return { ...project, id: 'local', name: '本地会客厅' };
            case 'render':
              if (args.camera.fov !== 34 || args.quality !== 'hd') throw Error('镜头或画质未传递');
              return { id: 'render-1', quality: 'hd', created: Date.now() };
            case 'image': {
              const shot = document.createElement('canvas');
              shot.width = 128;
              shot.height = 72;
              return Uint8Array.from(atob(shot.toDataURL().split(',')[1]!), (c) => c.charCodeAt(0))
                .buffer;
            }
            default:
              throw Error(command);
          }
        },
      },
    });
  }, model.toString('base64'));
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const click = async (name: string) => button(name).click();
  const canvas = page.locator('canvas');
  for (const [width, height] of [
    [1360, 860],
    [900, 600],
    [390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(server.resolvedUrls!.local[0] + 'studio.html');
    await page.getByText(/三角面/).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    const area = await canvas.boundingBox();
    assert.ok(area && Math.abs(area.width / area.height - 16 / 9) < 0.01);
    const before = await canvas.screenshot();
    const occupancy = await page.evaluate(async (png) => {
      const image = new Image();
      image.src = 'data:image/png;base64,' + png;
      await image.decode();
      const sample = document.createElement('canvas');
      sample.width = 160;
      sample.height = 90;
      const ctx = sample.getContext('2d')!;
      ctx.drawImage(image, 0, 0, 160, 90);
      const data = ctx.getImageData(0, 0, 160, 90).data;
      let warm = 0;
      let clipped = 0;
      for (let i = 0; i < data.length; i += 4) {
        // 房间以暖色家具为主，背景为中性灰。检查颜色和画幅边缘。
        if (data[i]! - data[i + 2]! < 28) continue;
        warm++;
        const x = (i / 4) % 160;
        const y = Math.floor(i / 640);
        if (x <= 1 || x >= 158 || y <= 1 || y >= 88) clipped++;
      }
      return { warm, clipped };
    }, before.toString('base64'));
    assert.ok(occupancy.warm > 3000 && occupancy.clipped === 0, '场景为空或超出画幅');
    await page.screenshot({ path: 'test-results/studio-' + width + '.png', fullPage: true });
    await page.mouse.move(area.x + area.width * 0.5, area.y + area.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(area.x + area.width * 0.56, area.y + area.height * 0.56, { steps: 5 });
    await page.mouse.up();
    assert.ok(!before.equals(await canvas.screenshot()), '镜头拖动后没有变化');
    await click('重置镜头');
    await click('安装 Blender');
    await click('确认下载');
    await page.getByText('网络中断').waitFor();
    await click('关闭错误');
    await click('安装 Blender');
    await click('确认下载');
    await click('高清');
    await page.getByRole('slider').press('ArrowRight');
    await click('渲染当前镜头');
    await page.getByAltText('渲染结果').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await click('返回三维视图');
    await click('导入 GLB');
    await page.getByTitle('本地会客厅').waitFor();
    await page.getByText(/三角面/).waitFor();
    await page.getByLabel('本地项目').selectOption('demo');
    await page.getByText(/三角面/).waitFor();
    assert.deepEqual(errors, []);
    console.log('通过窗口测试', width, height, '视口截图字节数', before.length);
  }
} finally {
  await browser.close();
  await server.close();
}
