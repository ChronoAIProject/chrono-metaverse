// 需要先开启本机只读静态站。通过真实键鼠、触摸和页面加载检查入口。
import { chromium } from '../../../web/node_modules/playwright/index.mjs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { audit, sha } from '../../../scenes/verify/full-visual-sources.mjs';
const dir = join(audit, 'street');
const load = async (file) => JSON.parse(await readFile(join(dir, file)));
const base = process.argv[2] ?? 'http://127.0.0.1:8765/street/';
const labels = JSON.parse(await readFile(join(import.meta.dirname, 'labels.json')));
const summary = await load('summary.json');
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 390]) {
    const mobile = width === 390;
    const page = await browser.newPage({
      viewport: { width, height: mobile ? 844 : 950 },
      isMobile: mobile,
      hasTouch: mobile,
      deviceScaleFactor: 1,
    });
    const errors = [],
      requests = new Set();
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.protocol.startsWith('http') && u.origin !== new URL(base).origin) errors.push(u.origin);
    });
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.url());
      else requests.add(r.url());
    });
    const layout = async () =>
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const image = async (name) =>
      page.screenshot({
        path: join(dir, name + '-' + width + '.jpg'),
        fullPage: true,
        quality: 93,
      });
    const loaded = () => page.locator('#loading').waitFor({ state: 'hidden' });
    await page.goto(base + '#quay');
    await loaded();
    assert.equal(await page.locator('#walk').getAttribute('href'), 'walk/#quay');
    await page.goto(base + '?fallback=1#unknown');
    await loaded();
    assert.equal(await page.locator('#walk').getAttribute('href'), 'walk/#shop');
    await layout();
    await image('gallery');
    const slider = page.locator('#slider');
    const { x, y, width: w, height: h } = await slider.boundingBox();
    if (mobile) await page.touchscreen.tap(x + 0.68 * w, y + 0.5 * h);
    else {
      await page.mouse.move(x + 0.39 * w, y + 0.5 * h);
      await page.mouse.down();
      await page.mouse.move(x + 0.68 * w, y + 0.5 * h, { steps: 8 });
      await page.mouse.up();
    }
    assert(Math.abs(Number(await slider.inputValue()) - 68) <= 2, '分隔线');
    for (const [key, label] of Object.entries(labels)) {
      await page.locator('[data-shot="' + key + '"]').click();
      await loaded();
      assert.equal(await page.locator('#title').textContent(), label);
      assert.equal(await page.locator('#after').getAttribute('src'), 'upgraded-' + key + '.png');
      assert.equal(await page.locator('#before').getAttribute('src'), 'base-' + key + '.png');
      for (const n of [100, 0, 39]) {
        await page.locator('[data-split="' + n + '"]').click();
        assert.equal(await slider.inputValue(), String(n));
      }
    }
    for (const resource of [
      'Street.blend',
      'Materials.blend',
      'Fullerton.zip',
      'base.mp4',
      'upgraded.mp4',
    ]) {
      const file = await page.request.head(base + resource);
      assert(file.ok(), resource);
      assert.equal(
        Number(file.headers()['content-length']),
        (await readFile(join(dir, resource))).length,
      );
    }
    for (const video of ['base', 'upgraded']) {
      const seconds = await page.evaluate(
        (name) =>
          new Promise((resolve, reject) => {
            const v = document.createElement('video');
            v.muted = true;
            v.playsInline = true;
            v.onloadeddata = () => resolve(v.duration);
            v.onerror = () => reject(Error('录像不可读'));
            v.src = name + '.mp4';
          }),
        video,
      );
      assert.equal(seconds, 12);
    }
    await page.locator('[data-shot=shop]').click();
    await loaded();
    await page.locator('#walk').click();
    await page.locator('output').waitFor({ state: 'hidden', timeout: 100000 });
    const canvas = page.locator('main canvas.viewer__canvas');
    await canvas.waitFor();
    await page
      .locator(
        'main[data-map-ready=true][data-models-loaded="507"][data-models-failed="0"][data-textures-pending="0"]',
      )
      .waitFor({ timeout: 100000 });
    const inputs = await load('walk/inputs.json');
    assert.equal(inputs.source, summary.candidate);
    for (const result of Object.values(summary.results)) {
      const url = new URL(inputs.files[result.hash], page.url());
      assert(requests.has(url.href), url.href);
      assert.equal(sha(await (await page.request.get(url.href)).body()), result.hash);
    }
    await layout();
    await image('walk');
    const frame = async () => sha(await page.screenshot());
    const before = await frame();
    if (mobile) {
      await page.locator('[data-step="forward"]').tap();
      const cdp = await page.context().newCDPSession(page);
      for (const [type, x] of [
        ['touchStart', 200],
        ['touchMove', 170],
        ['touchEnd', null],
      ]) {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: x ? [{ x, y: 335 }] : [] });
      }
    } else {
      await canvas.focus();
      await page.keyboard.down('w');
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      await page.keyboard.up('w');
      await page.mouse.move(850, 445);
      await page.mouse.down();
      await page.mouse.move(770, 440, { steps: 6 });
      await page.mouse.up();
    }
    assert.notEqual(await frame(), before);
    await page.locator('#reset').click();
    for (const key of ['arcade', 'reverse', 'neighbours', 'shop']) {
      await page.selectOption('select', key);
      assert.equal(new URL(page.url()).hash, '#' + key);
    }
    assert.deepEqual(errors, []);
    console.log(width, '画面与滑动、录像、工程下载、四份 GLB 和漫游通过', requests.size);
    await page.close();
  }
} finally {
  await browser.close();
}
