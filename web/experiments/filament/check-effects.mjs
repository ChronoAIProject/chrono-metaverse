import { strict as assert } from 'node:assert';
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { mkdir, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { chromium } from 'playwright';
import { start } from './serve.mjs';

const out = 'test-results/filament/effects';
const modes = ['native', 'taa', 'ao', 'both'];
const percentile = (values, p) => {
  if (!values.length) return null;
  return Number([...values].sort((a, b) => a - b)[Math.ceil(values.length * p) - 1].toFixed(3));
};
const save = (name, url) => writeFile(out + '/' + name, Buffer.from(url.split(',')[1], 'base64'));

async function run(browser, url) {
  const snapshots = {};
  const resources = {};
  const rmse = {};
  const samples = {};
  const rows = [];
  const errors = [];
  const order = process.argv.includes('--reverse') ? modes.toReversed() : modes;
  for (const mode of order) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    await page.goto(url);
    const { images, calls, memory, released, disposed, timings, phases } = await page.evaluate(
      async (setting) => (await import('/effects.ts')).benchmark(setting),
      mode,
    );
    await page.close();
    assert.deepEqual(errors, []);
    for (const [name, data] of Object.entries(images)) await save(mode + '-' + name + '.png', data);
    snapshots[mode] = images;
    const { fps, gpu, intervals } = timings;
    const summary = {
      mode,
      fps: Number(fps.toFixed(2)),
      frameP95: percentile(intervals, 0.95),
      gpuP50: percentile(gpu, 0.5),
      gpuP95: percentile(gpu, 0.95),
      samples: gpu.length,
      calls,
      textures: memory.textures,
      geometries: memory.geometries,
    };
    rows.push(summary);
    await writeFile(
      out + '/' + mode + '.json',
      JSON.stringify(
        { browser: browser.version(), summary, released, disposed, timings, phases },
        null,
        2,
      ),
    );
    resources[mode] = { memory, released, disposed };
    samples[mode] = {
      device: timings.device,
      skipped: timings.skipped,
      intervalsMs: intervals.map((v) => Number(v.toFixed(3))),
      gpuMs: gpu,
      released,
      disposed,
      phases,
    };
    if (mode === 'native' || mode === 'taa') {
      assert.equal(phases.length, 8);
      const rms = (region) =>
        Math.sqrt(phases.reduce((sum, frame) => sum + frame[region] ** 2, 0) / phases.length);
      rmse[mode] = { full: rms('full'), cane: rms('cane'), skyline: rms('skyline') };
    }
  }
  console.table(rows);
  const page = await browser.newPage();
  await page.goto(url);
  const inputs = {};
  for (const mode of modes) {
    inputs[mode] = snapshots[mode].cane;
  }
  const { sheet, ...metrics } = await page.evaluate(
    async (images) => (await import('/effects.ts')).compare(images),
    inputs,
  );
  await save('effects.jpg', sheet);
  metrics.rmse = rmse;
  console.log(metrics);
  await writeFile(
    out + '/summary.json',
    JSON.stringify({ browser: browser.version(), rows, metrics, samples }, null, 2) + '\n',
  );
  for (const row of rows) {
    const { mode } = row;
    const images = snapshots[mode];
    assert(images.cut === images.fresh, mode + ' 切镜后的首帧与新启动不一致');
    assert(images.background === snapshots.native.background, mode + ' 背景色变化');
    assert(images.restored === snapshots.native.direct, mode + ' 关闭后与原画面有差异');
    assert.deepEqual(resources[mode].released, resources.native.memory, mode + ' 关闭后有资源残留');
    assert.deepEqual(resources[mode].disposed, resources.native.memory, mode + ' 销毁后有资源残留');
    assert(row.samples >= 170 && row.gpuP95 < 8 && row.fps >= 50, row.mode + ' 未达到本机验收门槛');
  }
  assert(snapshots.native.cane === snapshots.native.direct, '默认关闭效果时改变了直接渲染的画面');
  assert(snapshots.native.reference === snapshots.taa.reference, '两档超采参考画面不一致');
  assert(rmse.taa.cane < rmse.native.cane, '藤椅边缘与超采参考的误差未下降');
  assert(rmse.taa.full < rmse.native.full, '全幅与超采参考的误差未下降');
  assert(rmse.taa.skyline < rmse.native.skyline, '亮背景轮廓与超采参考的误差未下降');
  assert(
    metrics.contactDarkening > 1 && Math.abs(metrics.pavingDarkening) < 0.5,
    '花槽与开阔铺装的接触阴影区分不足',
  );
  assert(metrics.darkPercent > 0 && metrics.averageDarkening > 0, '环境遮蔽未产生可测的局部阴影');
}
await mkdir(out, { recursive: true });
const server = await start(4331, { withFilament: false });
try {
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' });
  try {
    await run(browser, server.resolvedUrls.local[0] + 'effects.html');
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
