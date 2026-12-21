// From the repository root: npm ci --prefix web, then node scenes/verify/visual.mjs [--self-test]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

const root = resolve(import.meta.dirname, '../..');
const web = join(root, 'web');
const requireWeb = createRequire(join(web, 'package.json'));
const { chromium } = requireWeb('playwright');
const { build } = requireWeb('vite');
const selfTest = parseArgs({ options: { 'self-test': { type: 'boolean' } } }).values['self-test'];
const audit = join(root, '.scene-audit');
const out = join(audit, selfTest ? 'visual-self-test' : 'visual');
const sha = (data) => createHash('sha256').update(data).digest('hex');
const manifestBytes = await readFile(join(audit, 'manifest.json'));
const manifest = JSON.parse(manifestBytes);
const assets = new Map(manifest.assets.map((a) => [a.hash, a]));
const report = {
  mode: selfTest ? 'self-test' : 'compare',
  manifestSha256: sha(manifestBytes),
  inputs: {},
  runs: [],
  deltaMs: {},
  passed: false,
};

const quay = 'bay.fullerton-quay.';
const nearby = [
  'bay.environment',
  'bay.fullerton-dining-terraces',
  'bay.fullerton-middle-terraces',
  'bay.fullerton-courtyard-trees',
  'bay.fullerton-entrance-lamps',
  'bay.fullerton-planting',
  'bay.fullerton-seawall',
  'bay.fullerton-seawall-fittings',
  'bay.fullerton-woven-pendants',
  'basket-slot-mat',
  ...Array.from({ length: 18 }, (_, i) => 'basket-' + String(i + 1).padStart(2, '0') + '-mat'),
  'rb.floor',
  'rb.wall-x1.14-1',
  'rb.cabinet-02',
  'rb.table-01',
  'rb.counter-01',
  'rb.chair-04',
  'rb.chair-07',
  'frontdesk-board',
  'tide-arena.east',
  'tide-arena.north',
  'tide-arena.south',
  'tide-arena.west',
  'tide-arena.deck',
  'tide-arena.dome',
  'tide-arena.light-east',
];

async function input(name) {
  const bytes = await readFile(join(audit, name + '.json'));
  const snapshot = JSON.parse(bytes);
  assert.equal(snapshot.spaceId, 'chronoai-lobby');
  if (name === 'base') assert.equal(snapshot.seq, 349);
  const entities = snapshot.entities.filter((e) => e.id.startsWith(quay) || nearby.includes(e.id));
  const ids = entities.map((e) => e.id);
  assert.equal(ids.length, new Set(ids).size);
  for (const e of entities) assert.equal(e.id, e.body.entityId);
  for (const id of nearby) assert(ids.includes(id), '缺少 ' + id);
  if (name === 'base') assert.equal(ids.length, nearby.length + 203);
  report.inputs[name] = { sha256: sha(bytes), seq: snapshot.seq, at: snapshot.at, ids };
  // Keep the actual sky and local models. Streaming geographic tiles are outside this slice.
  delete entities.find((e) => e.id === 'bay.environment').body.props.environment.map;
  return { ...snapshot, entities, chunks: [], anchors: [], scan: null };
}

const base = await input('base');
const candidate = selfTest ? base : await input('candidate');
const negative = {
  ...base,
  entities: base.entities.filter(
    ({ id }) =>
      !id.startsWith(quay + 'rail.') && !/^basket-\d+-mat$/.test(id) && id !== 'tide-arena.east',
  ),
};
assert.equal(base.entities.length - negative.entities.length, 92 + 18 + 1);
const started = performance.now();
const { output } = await build({
  root: web,
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  resolve: { dedupe: ['three'] },
  build: {
    write: false,
    rollupOptions: { input: join(import.meta.dirname, 'visual-browser.mjs') },
  },
});
report.bundleMs = performance.now() - started;
const entry = output.find((item) => item.isEntry);
report.entryHash = sha(entry.code);
const origin = 'https://visual.invalid';
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
  <link rel="icon" href="data:,"><main style="position:fixed;inset:0;overflow:hidden"></main>
  <script type="module" src="/${entry.fileName}"></script>`;

async function serve(path, used) {
  if (path === '/') return { contentType: 'text/html', body: html };
  const file = output.find((item) => '/' + item.fileName === path);
  if (file)
    return {
      contentType: path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream',
      body: file.code ?? Buffer.from(file.source),
    };
  const hash = /^\/asset\/([a-f0-9]{64})$/.exec(path)?.[1];
  const asset = assets.get(hash);
  assert(asset, '未登记的资源 ' + path);
  const filename = await realpath(resolve(root, asset.path));
  assert(
    ['scenes/marina-bay/assets', '.scene-audit/assets'].some((dir) =>
      filename.startsWith(resolve(root, dir) + sep),
    ),
  );
  const body = await readFile(filename);
  assert.equal(body.length, asset.bytes, path);
  assert.equal(sha(body), hash, path);
  used.add(hash);
  return { body, contentType: 'application/octet-stream' };
}

async function render(browser, device, name, snapshot, references) {
  const mobile = device === 'mobile';
  const page = await browser.newPage({
    viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    colorScheme: 'light',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
    timezoneId: 'Asia/Singapore',
  });
  const errors = [],
    used = new Set();
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.context().route('**/*', async (route) => {
    try {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      await route.fulfill(await serve(url.pathname, used));
    } catch (error) {
      errors.push(error.message);
      await route.abort();
    }
  });
  try {
    await page.goto(origin);
    const result = await page.evaluate((args) => window.verify(args), {
      snapshot,
      references,
      benchmark: name !== 'negative',
    });
    assert.equal(result.stats.entities, snapshot.entities.length - 1);
    if (name === 'base') {
      assert(result.stats.instancedEntities >= 203 + 18);
      assert.equal(result.models, 18);
      assert(used.size >= 30);
    }
    const images = {};
    for (const frame of result.frames) {
      images[frame.name] = frame.png;
      const bytes = Buffer.from(frame.png.split(',')[1], 'base64');
      delete frame.png;
      frame.sha256 = sha(bytes);
      await writeFile(join(out, [device, name, frame.name].join('-') + '.png'), bytes);
    }
    report.runs.push({ device, name, assets: [...used].sort(), ...result });
    const { runtime } = result.frames[0];
    console.log(
      device,
      name,
      'changed',
      result.frames.map((f) => f.diff?.changed ?? '-'),
      'coverage',
      result.frames.map((f) => f.coverage.toFixed(3)),
      'ready ms',
      result.readyMs.toFixed(1),
      runtime
        ? 'fps ' + runtime.fps.toFixed(1) + ' frame p95 ms ' + runtime.frameMs.p95.toFixed(2)
        : '',
    );
    return images;
  } finally {
    await page.close();
    assert.deepEqual(errors, []);
  }
}

await mkdir(out, { recursive: true });
const browser = await chromium.launch({ channel: process.env.VISUAL_CHANNEL || 'chrome' });
report.chrome = browser.version();
try {
  for (const device of ['desktop', 'mobile']) {
    const images = await render(browser, device, 'base', base);
    await render(browser, device, selfTest ? 'repeat' : 'candidate', candidate, images);
    if (selfTest) await render(browser, device, 'negative', negative, images);
  }
  for (const run of report.runs) {
    const reference = report.runs.find((r) => r.device === run.device && r.name === 'base');
    if (run === reference) continue;
    for (const [i, frame] of run.frames.entries()) {
      const source = reference.frames[i];
      const label = [run.device, run.name, frame.name].join('/');
      assert.deepEqual(frame.matrix, source.matrix, label);
      assert.deepEqual(frame.projection, source.projection, label);
      if (run.name === 'negative') {
        assert(frame.diff.changed > 100, label + ' 未检出目标移除');
      } else {
        assert.equal(frame.diff.changed, 0, label);
        assert.equal(frame.triangles, source.triangles, label);
        assert.equal(frame.calls, source.calls, label);
      }
    }
    if (run.name === 'negative') continue;
    assert.deepEqual(run.assets, reference.assets);
    assert.deepEqual(run.memory, reference.memory);
    assert.equal(run.programs, reference.programs);
    const a = reference.frames[0].runtime,
      b = run.frames[0].runtime;
    report.deltaMs[run.device] = {
      build: run.buildMs - reference.buildMs,
      ready: run.readyMs - reference.readyMs,
      frameP95: b.frameMs.p95 - a.frameMs.p95,
      cpuP95: b.cpuMs.p95 - a.cpuMs.p95,
    };
  }
  report.passed = true;
} finally {
  await browser.close();
  await writeFile(join(out, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
