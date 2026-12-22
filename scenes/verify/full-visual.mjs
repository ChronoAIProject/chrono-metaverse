import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { root, audit, sha, json, assetsOf, externalCache } from './full-visual-sources.mjs';

const { values } = parseArgs({
  options: {
    'self-test': { type: 'boolean' },
    record: { type: 'boolean' },
    distant: { type: 'boolean' },
  },
});
const selfTest = values['self-test'];
assert(!values.record || selfTest, '只有基线自测可以读取公开源');
const distant = values.distant;
const out = join(
  audit,
  (distant ? 'full-visual-distant' : 'full-visual') + (selfTest ? '-self-test' : ''),
);
const shots = distant
  ? ['southern-container-terminals', 'eastern-anchorage']
  : ['room', 'drag', 'walk', 'walkEnd', 'water', 'waves', 'city', 'ground'];
await mkdir(out, { recursive: true });
const web = join(root, 'web');
const requireWeb = createRequire(join(web, 'package.json'));
const { chromium } = requireWeb('playwright');
const { build } = requireWeb('vite');
const manifestBytes = await readFile(join(audit, 'manifest.json'));
const manifest = JSON.parse(manifestBytes);
const assets = await assetsOf(manifest);
const report = {
  passed: false,
  manifestSha256: sha(manifestBytes),
  verified: assets.size,
  inputs: {},
  runs: [],
};
async function input(name) {
  const buffer = await readFile(join(audit, name + '.json'));
  const data = JSON.parse(buffer);
  report.inputs[name] = sha(buffer);
  if (name === 'base')
    assert.equal(sha(buffer), '93cc9e8e9074b8a8f21da508030c63faf972d0b4d885b176c902fb62ce299caf');
  assert.equal(data.seq, 349);
  assert.equal(data.spaceId, 'chronoai-lobby');
  assert.equal(data.entities.length, 765);
  return data;
}

const base = await input('base');
const candidate = selfTest ? base : await input('full-candidate');
const cache = await externalCache(values.record, distant);
const start = performance.now();
const { output } = await build({
  root: web,
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  resolve: { dedupe: ['three'] },
  build: {
    write: false,
    rollupOptions: { input: join(import.meta.dirname, 'full-visual-browser.mjs') },
  },
});
report.bundleMs = performance.now() - start;
const entry = output.find((a) => a.isEntry);
report.entryHash = sha(entry.code);
const html =
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><style>main,canvas{position:fixed;inset:0;overflow:hidden}canvas{z-index:10;touch-action:none}</style><main></main><script type="module" src="/' +
  entry.fileName +
  '"></script>';
let used, failHash;
const server = createServer((req, res) => {
  const path = req.url;
  const asset = /^\/asset\/([a-f0-9]{64})$/.exec(path)?.[1];
  if (asset && asset === failHash) {
    res.writeHead(503).end();
    return;
  }
  const file = output.find((a) => '/' + a.fileName === path);
  const body = asset ? assets.get(asset) : path === '/' ? html : (file?.code ?? file?.source);
  if (body === undefined) {
    res.writeHead(404).end();
    return;
  }
  if (asset) used.add(asset);
  const type =
    path === '/'
      ? 'text/html'
      : path.endsWith('.js')
        ? 'text/javascript'
        : 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' }).end(body);
});

async function drag(page, mobile) {
  const { width, height } = page.viewportSize();
  const x = Math.floor(width / 2),
    y = Math.floor(height / 2);
  if (!mobile) {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 36, y + 4, { steps: 4 });
    await page.mouse.up();
  } else {
    const session = await page.context().newCDPSession(page);
    for (const i of [0, 1, 2, 3, 4, 5])
      await session.send('Input.dispatchTouchEvent', {
        type: i === 0 ? 'touchStart' : i === 5 ? 'touchEnd' : 'touchMove',
        touchPoints: i === 5 ? [] : [{ x: x + i * 9, y: y + i, id: 1 }],
      });
    await session.detach();
  }
}

async function run(browser, device, name, snapshot, refs) {
  const mobile = device === 'mobile';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    deviceScaleFactor: 1,
    hasTouch: mobile,
    isMobile: mobile,
    serviceWorkers: 'block',
    timezoneId: 'Asia/Singapore',
  });
  const run = { device, name, errors: [], requests: {}, blocked: [], frames: [] };
  if (name !== 'fault') report.runs.push(run);
  const images = {};
  used = new Set();
  page.on('pageerror', (e) => run.errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource'))
      run.errors.push(m.text().slice(0, 500));
  });
  page.on('response', (r) => {
    if (r.url().startsWith('http://127.0.0.1:') && !r.ok()) run.errors.push(r.url());
  });
  await page.context().route(/^https?:\/\/(?!127\.0\.0\.1:)/, async (route) => {
    const url = route.request().url();
    const host = new URL(url).hostname;
    if (/(^|\.)(youtube(-nocookie)?\.com|ytimg\.com|t\.me|onemap\.gov\.sg)$/.test(host)) {
      run.blocked.push(host);
      return route.abort();
    }
    try {
      const { body, status, type, provider, hash } = await cache.load(url);
      run.requests[sha(url)] = { status, provider, hash };
      await route.fulfill({
        status,
        body,
        contentType: type || 'application/octet-stream',
        headers: { 'access-control-allow-origin': '*' },
      });
    } catch (e) {
      run.errors.push(e.message);
      await route.abort();
    }
  });
  try {
    await page.goto('http://127.0.0.1:' + server.address().port);
    run.scene = await page.evaluate((s) => window.audit.init(s), snapshot);
    console.log(device, name, run.scene.models, 'models', run.scene.readyMs, 'ms');
    for (const shot of shots) {
      if (shot === 'drag') await drag(page, mobile);
      const layers = await page.evaluate((n) => window.audit.stage(n), shot);
      const frame = await page.evaluate(
        ([n, ref]) => window.audit.capture(n, ref),
        [shot, refs?.[shot]],
      );
      images[shot] = frame.png;
      const buffer = Buffer.from(frame.png.split(',')[1], 'base64');
      delete frame.png;
      await writeFile(join(out, [device, name, shot].join('-') + '.png'), buffer);
      run.frames.push({ ...frame, layers, sha256: sha(buffer) });
      console.log(
        shot,
        'negative',
        frame.negative.changed,
        'restored',
        frame.restored.changed,
        'diff',
        frame.diff?.changed,
        'map',
        layers.map.mapTiles,
        layers.map.mapFailed,
      );
      if (shot === 'walk') run.motion = await page.evaluate(() => window.audit.motion());
    }
    run.resources = await page.evaluate(() => window.audit.finish());
    run.assets = [...used].sort();
    return images;
  } finally {
    await page.close();
    if (run.errors.length) console.error(run.errors.slice(0, 4));
  }
}

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ channel: process.env.VISUAL_CHANNEL || 'chrome' });
  report.chrome = browser.version();
  if (selfTest && !distant) {
    failHash = base.entities.find((e) => e.id === 'bay.fullerton-entrance-lamps').body.assetHash;
    await assert.rejects(run(browser, 'desktop', 'fault', base), /资源异常.*"modelsFailed":"1"/);
    report.fault = { hash: failHash, status: 503, rejected: true };
    failHash = undefined;
  }
  for (const device of ['desktop', 'mobile']) {
    const refs = await run(browser, device, 'base', base);
    await run(browser, device, selfTest ? 'repeat' : 'candidate', candidate, refs);
  }
  for (const run of report.runs) {
    assert.deepEqual(run.errors, []);
    assert.deepEqual(run.resources.errors, []);
    if (!distant) {
      assert(run.resources.pointerTypes.includes(run.device === 'mobile' ? 'touch' : 'mouse'));
      assert(run.frames[5].movingWater > 100);
      assert.notDeepEqual(run.frames[0].matrix, run.frames[1].matrix, '拖动没有生效');
      assert.notEqual(run.frames[2].sha256, run.frames[3].sha256, '步行没有生效');
      assert.deepEqual(run.frames[4].matrix, run.frames[5].matrix, '水面机位偏移');
      assert.notEqual(run.frames[4].sha256, run.frames[5].sha256, '水面时钟未推进');
    }
    const reference = report.runs.find((r) => r.device === run.device && r.name === 'base');
    assert.deepEqual(run.assets, reference.assets);
    assert.deepEqual(run.requests, reference.requests);
    if (!distant)
      assert.deepEqual(
        run.motion.samples.map((s) => [s.eye, s.time]),
        reference.motion.samples.map((s) => [s.eye, s.time]),
      );
    for (const [i, f] of run.frames.entries()) {
      const label = [run.device, run.name, f.name].join('/');
      if (distant) {
        const c = f.layers.credits.find((c) => c.entityId === 'bay.' + f.name);
        assert(c?.state === 'ready' && +c.loaded > 0 && +c.visibleTiles > 0, label);
        assert(f.removed === 1 && f.negative.strong > 100, label);
      }
      assert.equal(f.layers.map.mapReady, 'true', label);
      const vectors = f.layers.credits.filter((c) => c.format === 'mvt');
      assert.equal(vectors.length, 2);
      assert(
        vectors.every(
          (c) =>
            c.state === 'ready' &&
            (+c.loaded > 0 ||
              (distant && c.entityId === 'bay.distant-district-heights' && +c.visibleTiles > 0)),
        ),
        label,
      );
      assert.equal(f.time, reference.frames[i].time, label);
      assert.equal(f.calls, reference.frames[i].calls, label);
      assert.equal(f.triangles, reference.frames[i].triangles, label);
      assert.deepEqual(f.matrix, reference.frames[i].matrix, label);
      assert.deepEqual(f.projection, reference.frames[i].projection, label);
      assert(f.negative.changed > 100, label + ' 无目标');
      assert.equal(f.restored.changed, 0, label + ' 恢复漂移');
      if (f.diff) assert.equal(f.diff.changed, 0, label);
    }
  }
  report.passed = true;
} finally {
  await browser?.close();
  server.close();
  report.tilesSha256 = await cache.finish();
  await json(join(out, 'report.json'), report);
}
