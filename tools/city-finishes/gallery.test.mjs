import { chromium } from '../../web/node_modules/playwright/index.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
const dir = join(import.meta.dirname, '../../.scene-audit/upgrade');
const base = process.argv[2] ?? 'http://127.0.0.1:8765/upgrade/';
const shots = JSON.parse(await readFile(join(import.meta.dirname, 'views.json')));
const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 844 : 950 },
      hasTouch: width === 390,
      isMobile: width === 390,
    });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('response', (r) => {
      if (r.status() >= 400) errors.push(r.url());
    });
    const done = () => page.locator('#message').waitFor({ state: 'hidden' });
    await page.goto(base + '?shot=quay&mode=base');
    await done();
    assert.equal(await page.locator('#before').getAttribute('href'), 'base-quay.png');
    await page.goto(base + '?shot=unknown&mode=unknown');
    await done();
    assert.equal(await page.locator('#before').getAttribute('href'), 'base-avenue.png');
    assert.equal(await page.locator('#after').getAttribute('href'), 'upgraded-avenue.png');
    await page.screenshot({ path: join(dir, 'preview-' + width + '.png'), fullPage: true });
    const seen = new Set();
    for (const tab of await page.locator('#tabs button').all()) {
      await tab.click();
      await done();
      for (const shot of await page.locator('[data-shot]').all()) {
        await shot.click();
        const key = await shot.getAttribute('data-shot');
        await page.locator('#trial[src="upgraded-' + key + '.png"]').waitFor();
        seen.add(key);
        for (const toggle of await page
          .locator('[data-mode]:visible:not([data-mode="movie"])')
          .all()) {
          await toggle.click();
          await done();
          const mode = await toggle.getAttribute('data-mode');
          assert.equal(
            await page.locator('#original').getAttribute('src'),
            mode + '-' + key + '.png',
          );
          await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
        }
      }
    }
    assert.deepEqual(seen, new Set(Object.keys(shots)));
    const split = page.locator('#split');
    await split.focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await split.inputValue(), '45');
    const x = await split.boundingBox();
    if (width === 390) await page.touchscreen.tap(x.x + 0.75 * x.width, x.y + 0.5 * x.height);
    else {
      await page.mouse.move(x.x + 0.45 * x.width, x.y + 0.5 * x.height);
      await page.mouse.down();
      await page.mouse.move(x.x + 0.75 * x.width, x.y + 0.5 * x.height);
      await page.mouse.up();
    }
    const actual = +(await split.inputValue());
    assert.ok(actual >= 72 && actual < 79);
    assert.ok(await page.evaluate(() => document.body.scrollWidth <= innerWidth));
    for (const [key, name] of [
      ['[data-mode=movie]', 'upgraded'],
      ['#old', 'base'],
      ['#new', 'upgraded'],
    ]) {
      await page.locator(key).click();
      await page.locator('#film').evaluate(async (video) => {
        if (video.readyState < 2)
          await new Promise((resolve, reject) => {
            video.onloadeddata = resolve;
            video.onerror = reject;
          });
      });
      const meta = await page
        .locator('#film')
        .evaluate((v) => [v.src.split('/').pop(), v.duration, v.videoWidth, v.videoHeight]);
      assert.deepEqual(meta, [name + '.mp4', 12, 1280, 720]);
    }
    await page.locator('[data-mode=base]').click();
    await done();
    assert(await page.locator('#film').evaluate((v) => v.paused));
    for (const link of await page.locator('a[download]').all()) {
      const response = await page.request.head(new URL(await link.getAttribute('href'), base).href);
      assert(response.ok());
      assert(+response.headers()['content-length'] > 0);
    }
    assert.deepEqual(errors, []);
    console.log('通过', width, seen.size, '机位，分界线', actual);
    await page.close();
  }
} finally {
  await browser.close();
}
