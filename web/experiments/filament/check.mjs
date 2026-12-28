import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import { strict as assert } from 'node:assert';
import process from 'node:process';
import console from 'node:console';
import { start } from './serve.mjs';

const out = 'test-results/filament';
const launch = () => chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
const server = await start(4328);
const url = server.resolvedUrls.local[0];
const round = (n) => Math.round(100 * n) / 100;
function percentile(data, p) {
  if (!data.length) return null;
  return round([...data].sort((a, b) => a - b)[Math.ceil(data.length * p) - 1]);
}

// Chrome ANGLE 进程分配量可包含驱动缓存。在新浏览器里减去空白页基线。
async function angleMemory(client) {
  let bytes = null;
  function collect({ value }) {
    for (const event of value) {
      const size = event.args?.dumps?.allocators?.['gpu/angle']?.attrs?.size;
      if (size?.units === 'bytes') bytes = parseInt(size.value, 16);
    }
  }
  client.on('Tracing.dataCollected', collect);
  await client.send('Tracing.start', {
    categories: 'disabled-by-default-memory-infra',
    transferMode: 'ReportEvents',
  });
  const { success } = await client.send('Tracing.requestMemoryDump', {
    levelOfDetail: 'detailed',
  });
  const done = new Promise((resolve) => client.once('Tracing.tracingComplete', resolve));
  await client.send('Tracing.end');
  await done;
  client.off('Tracing.dataCollected', collect);
  return success ? bytes : null;
}

async function benchmark(mode) {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const client = await browser.newBrowserCDPSession();
    // 等空白页完成合成，避开 Chrome 的 GPU 进程启动阶段。
    await page.screenshot();
    const baseline = await angleMemory(client);
    page.on('pageerror', console.error);
    await page.goto(url + '?test=' + mode);
    const data = await page.evaluate(async () => (await import('/main.ts')).ready);
    const used = await angleMemory(client);
    const summary = {
      mode,
      fps: round(data.fps),
      skipped: data.skipped,
      frameP95: percentile(data.intervals, 0.95),
      gpuP50: percentile(data.gpu, 0.5),
      gpuP95: percentile(data.gpu, 0.95),
      gpuSamples: data.gpu.length,
      initMs: round(data.firstFrameMs),
      loadMs: round(data.readyMs),
      angleMiB: used === null || baseline === null ? null : round((used - baseline) / 1048576),
    };
    await writeFile(
      out + '/' + mode + '.json',
      JSON.stringify({ browser: browser.version(), ...data, baseline, used, summary }, null, 2),
    );

    assert(data.fps > 0 && data.intervals.length + data.skipped === 180);
    return summary;
  } finally {
    await browser.close();
  }
}

async function inspect() {
  const browser = await launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(url);
    const ready = page.locator('figure[data-ready=true]');
    await ready.waitFor();
    const capture = (name) =>
      page.locator('figure').screenshot({
        path: out + '/' + name + '.png',
        style: '.tags {visibility:hidden}',
      });
    await page.screenshot({ path: out + '/compare.jpg', quality: 95 });
    for (const [i, name] of ['courtyard', 'cane', 'glass'].entries()) {
      await page.locator('[data-shot]').nth(i).click();
      await ready.waitFor();
      for (const [button, side] of [
        ['left', 'three'],
        ['right', 'filament'],
      ]) {
        await page.locator('#' + button).click();
        const image = await capture(name + '-' + side);
        assert(image.length > 100000, '画面缺少模型');
      }
    }
    await page.locator('[data-shot]').nth(1).click();
    await ready.waitFor();
    for (const id of ['ao', 'taa']) {
      await page.locator('#' + id).uncheck();
      await ready.waitFor();
      await capture('cane-without-' + id);
      await page.locator('#' + id).check();
      await ready.waitFor();
    }
    await page.locator('#split').press('ArrowRight');
    assert.equal(await page.locator('#split').inputValue(), '1');
    await page.locator('#reset').click();
    await page.locator('#play').click();
    await page.getByText('重新播放', { exact: true }).waitFor();
    await ready.waitFor();
    assert.equal(await page.locator('#split').inputValue(), '50');
    await page.setViewportSize({ width: 390, height: 844 });
    assert(
      await page.evaluate(() => globalThis.document.body.scrollWidth <= globalThis.innerWidth),
    );
    await page.screenshot({ path: out + '/mobile.jpg', quality: 90 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
}

try {
  await mkdir(out, { recursive: true });
  if (!process.argv.includes('--timing')) await inspect();
  if (!process.argv.includes('--visual')) {
    const results = [];
    const modes = ['three', 'off', 'ao', 'taa', 'both'];
    if (process.argv.includes('--reverse')) modes.reverse();
    for (const mode of modes) results.push(await benchmark(mode));
    console.table(results);
  }
} finally {
  await server.close();
}
