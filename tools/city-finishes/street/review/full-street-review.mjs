import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync as bytes, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { externalCache } from '../../../../scenes/verify/full-visual-sources.mjs';
import { inputs, keys } from './inputs.mjs';
import {
  root,
  audit,
  here,
  upgrade,
  read,
  poses,
  poseNames,
  image,
  diff,
  sha,
  save,
} from './pixels.mjs';

const [mode = '--prepare', expected, ...options] = process.argv.slice(2);
const recording = options.includes('--record');
assert(['--prepare', 'visual', 'perf', 'fault', 'replay'].includes(mode));
if (mode !== '--prepare') assert.match(expected ?? '', /^[a-f0-9]{64}$/, '需负责人提供最终 SHA');
assert(options.every((k) => k === '--record'));
assert(!recording || mode === 'visual' || mode === 'fault', '性能和复演均使用离线缓存');
const data = inputs(expected);
const routes = read(join(root, 'tools/city-finishes/routes.json'));
const src = join(root, 'scenes/verify/full-visual-browser.mjs');
const req = createRequire(join(root, 'web/package.json'));
const { build } = req('vite');
const init = performance.now();
mkdirSync(here, { recursive: true });
const observer = bytes(join(import.meta.dirname, 'observer.js'), 'utf8');
const { output } = await build({
  root: join(root, 'web'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  resolve: { dedupe: ['three'] },
  plugins: [
    {
      name: 'street-review',
      enforce: 'pre',
      transform(code, id) {
        if (id === src) return code + '\n' + observer;
      },
    },
  ],
  build: { write: false, rollupOptions: { input: src } },
});
const entry = output.find((o) => o.isEntry);
const report = {
  mode,
  started: new Date().toISOString(),
  info: data.info,
  poses,
  routes,
  entry: sha(entry.code),
  buildMs: performance.now() - init,
  runs: [],
  issues: [],
  passed: false,
};
assert(entry.code.includes('inspectShot'));
if (mode === '--prepare') {
  save('prepared', { info: report.info, entry: report.entry, poses, routes });
  console.log(
    '离线预检',
    data.old.info.sha,
    data.old.info.files,
    data.old.info.foliage.length,
    data.street?.info.sha ?? '只检查上版',
    report.info.changed,
    '构建',
    report.buildMs,
  );
  process.exit(0);
}
const perf = mode === 'perf',
  fault = mode === 'fault',
  replay = mode === 'replay';
const ordered = Object.keys(read(join(root, 'tools/city-finishes/views.json'))).filter((k) =>
  poseNames.includes(k),
);
const names = perf ? ordered.filter((k) => k in routes) : ordered;
const evidence = join(here, mode);
mkdirSync(evidence, { recursive: true });
const caches = [
  'street/replay-tiles',
  'upgrade/replay-tiles',
  'upgrade/tiles',
  'upgrade/review/tiles',
  'district/tiles',
  'full-visual-tiles',
  'street/review/tiles',
].filter((k) => existsSync(join(audit, k, 'index.json')));
const digest = () =>
  Object.fromEntries(caches.map((k) => [k, sha(bytes(join(audit, k, 'index.json')))]));
report.caches = digest();
const indices = caches.map((k) => read(join(audit, k, 'index.json')));
const extra = recording ? await externalCache(true, false, join(here, 'tiles')) : null;
async function loadTile(url) {
  const i = indices.findIndex((idx) => Object.hasOwn(idx, url));
  if (i < 0) {
    if (!extra) throw Error('未冻结 ' + url);
    return { ...(await extra.load(url)), source: 'street/review/tiles' };
  }
  const e = indices[i][url];
  assert.match(e.hash, /^[0-9a-f]{64}$/);
  const body = bytes(join(audit, caches[i], e.hash));
  assert.equal(sha(body), e.hash);
  return { ...e, body, source: caches[i] };
}
const html =
  '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="icon" href="data:,"><main style="position:fixed;inset:0;overflow:hidden"></main><script type="module" src="/' +
  entry.fileName +
  '"></script>';
const previous = replay ? read(join(here, 'visual-report.json')) : null;
if (replay) {
  assert.equal(previous.info.street.sha, expected);
  assert.equal(previous.entry, report.entry);
  assert(previous.passed);
}
const browser = await req('playwright').chromium.launch({ channel: 'chrome', headless: true });
report.browser = browser.version();
const saveImage = (file, url) => {
  const b = Buffer.from(url.split(',')[1], 'base64');
  writeFileSync(join(evidence, file), b);
  return { file, sha: sha(b) };
};
const check = (ok, ...detail) => {
  if (!ok) report.issues.push(detail);
};
function ready(state, tag) {
  const m = state.map;
  check(
    m.mapReady === 'true' &&
      m.sky === 'ready' &&
      m.modelsLoaded === '507' &&
      m.modelsPending === '0' &&
      m.modelsFailed === '0' &&
      m.mapPending === '0' &&
      m.texturesPending === '0' &&
      state.chosen > 0 &&
      state.chosen === state.patches &&
      state.chosen === +m.mapTiles &&
      !state.missing,
    tag,
    '地图、天空或模型未就绪',
    m,
    state.missing,
  );
  check(
    state.credits.filter((c) => c.format === 'mvt').length === 2 &&
      state.credits.every(
        (c) =>
          !+c.pending &&
          c.state !== 'error' &&
          (!(c.format === 'mvt' || +c.visibleTiles) || c.state === 'ready'),
      ),
    tag,
    '未就绪的可见图层',
  );
}
async function run(device, name) {
  const mobile = device === 'mobile';
  const run = {
    device,
    name,
    frames: {},
    errors: [],
    http: {},
    requests: {},
    injected: 0,
    blocked: {},
  };
  report.runs.push(run);
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1280, height: 720 };
  const page = await browser.newPage({
    viewport,
    deviceScaleFactor: 1,
    isMobile: mobile,
    hasTouch: mobile,
    serviceWorkers: 'block',
  });
  const used = new Set();
  const count = (o, key) => (o[key] = (o[key] ?? 0) + 1);
  const server = createServer((request, response) => {
    const hash = /^\/asset\/([a-f0-9]{64})$/.exec(request.url)?.[1];
    const outputFile = output.find((x) => '/' + x.fileName === request.url);
    const body = hash
      ? data[name].files[hash] && data.assets.get(hash)?.buf
      : request.url === '/'
        ? html
        : (outputFile?.code ?? outputFile?.source);
    if (!body) {
      run.errors.push('本地缺失 ' + request.url);
      return response.writeHead(404).end();
    }
    if (hash) used.add(hash);
    response
      .writeHead(200, {
        'Content-Type':
          request.url === '/'
            ? 'text/html'
            : request.url.endsWith('.js')
              ? 'text/javascript'
              : 'application/octet-stream',
      })
      .end(body);
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const origin = 'http://127.0.0.1:' + server.address().port;
  page.on('pageerror', (e) => run.errors.push(e.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('Failed to load resource'))
      run.errors.push(msg.text().slice(0, 900));
  });
  page.on('requestfailed', (r) => {
    if (r.url().startsWith(origin + '/asset/'))
      run.errors.push(r.url() + ' ' + r.failure()?.errorText);
  });
  await page.context().route(/^https?:\/\//, async (route) => {
    const url = route.request().url(),
      u = new URL(url);
    if (u.origin === origin) return route.continue();
    if (
      /youtube|ytimg|^t\.me$/.test(u.hostname) ||
      (u.hostname === 'www.onemap.gov.sg' && u.pathname.endsWith('/om_logo_round@2x.png'))
    ) {
      count(run.blocked, u.hostname);
      return route.abort();
    }
    try {
      const headers = { 'access-control-allow-origin': '*' };
      const host = new URL(u.searchParams.get('url') ?? url).hostname;
      if (fault && u.hostname === 'wayback.maptiles.arcgis.com') {
        run.injected++;
        return await route.fulfill({ status: 503, body: '', headers });
      }
      const { status, body, hash, source, type } = await loadTile(url);
      count(run.http, host + '/' + status);
      if (status !== 200 && !(host === 'www.onemap.gov.sg' && status === 404))
        run.errors.push(host + '/' + status + ' ' + sha(url));
      run.requests[sha(url)] = { hash, status, source };
      await route.fulfill({
        body,
        status,
        headers,
        contentType: type || 'application/octet-stream',
      });
    } catch (e) {
      run.errors.push(e.message);
      await route.abort();
    }
  });
  try {
    await page.goto(origin);
    run.init = await page.evaluate((s) => window.audit.init(s), data[name].snap);
    check(
      run.init.records === 765 && run.init.models === 507 && run.init.stats.entities === 764,
      device,
      name,
      '全景不完整',
    );
    for (const key of names) {
      const tag = [device, name, key].join('-');
      const f = await page.evaluate((p) => window.audit.inspectShot(p), {
        pair: poses[key],
        key,
        mode,
        ids: keys,
        delta: routes[key],
      });
      run.frames[key] = f;
      ready(f.layers, tag);
      check(f.calls && f.triangles, tag, '空帧');
      const c = f.camera;
      check(
        c.width === viewport.width &&
          c.height === viewport.height &&
          [c.eye, c.target].every((v, i) =>
            v.every((n, j) => Math.abs(n - poses[key][i][j]) < 1e-6),
          ),
        tag,
        '机位漂移',
      );
      if (perf) {
        ready(f.runtime.last, tag + '-end');
        console.log(
          mode,
          tag,
          f.runtime.fps.toFixed(1),
          f.runtime.frameMs.p95.toFixed(2),
          f.runtime.cpuMs.p95.toFixed(2),
        );
        continue;
      }
      f.image = saveImage(tag + '.png', f.png);
      delete f.png;
      for (const [group, x] of Object.entries(f.controls)) {
        if (x.png) {
          x.image = saveImage(tag + '-' + group + '.png', x.png);
          delete x.png;
        }
        check(!x.restored.changed, tag, group, '恢复差异', x.restored.changed);
      }
      if (!fault && !replay)
        check(
          Object.values(f.controls).some((x) => x.hidden.strong > 100),
          tag,
          '无有效负对照',
        );
      check(
        f.materials.blocks.length &&
          f.materials.blocks.every((m) => m.city && m.street === (name === 'street')),
        tag,
        '楼群材质标记',
        f.materials.blocks,
      );
      check(
        f.materials.leaf > 0 && f.materials.photo > 0 && f.materials.ao.length === 24,
        tag,
        '材质未就绪',
      );
      if (!mobile && name === 'old' && !fault)
        f.archive = diff(
          image(bytes(join(evidence, f.image.file))),
          image(bytes(join(upgrade, 'upgraded-' + key + '.png'))),
        );
      if (replay) {
        const baseline = previous.runs.find((r) => r.device === device && r.name === name).frames[
          key
        ];
        assert.deepEqual(c, baseline.camera);
        f.repeated = diff(
          image(bytes(join(evidence, f.image.file))),
          image(bytes(join(here, 'visual', baseline.image.file))),
        );
        if (f.repeated.changed)
          console.log('独立重放差异', tag, f.repeated.changed, f.repeated.strong);
      }
      console.log(
        mode,
        tag,
        '祖先瓦片',
        f.layers.parents,
        '可见组',
        Object.entries(f.controls)
          .filter(([, x]) => x.hidden.strong > 0)
          .map(([k, x]) => k + '=' + x.hidden.strong)
          .join(' '),
      );
    }
    if (mode === 'visual' && recording && name === 'old') {
      run.stillHttp = { ...run.http };
      await page.evaluate((p) => window.audit.prepareTiles(p), {
        poses: Object.fromEntries(names.map((k) => [k, poses[k]])),
        routes,
      });
    }
    run.resources = await page.evaluate(() => window.audit.finish());
    run.used = [...used].sort();
    check(
      [...data[name].models].every((h) => used.has(h)),
      device,
      name,
      '模型未全部请求',
    );
    if (fault)
      check(
        run.injected > 0 &&
          run.http['clarity.maptiles.arcgis.com/200'] > 0 &&
          Object.values(run.frames).some((f) => f.layers.parents > 0),
        device,
        name,
        '回退证据不足',
      );
    else check(run.http['wayback.maptiles.arcgis.com/200'] > 0, device, name, '正常图源无成功响应');
  } finally {
    await page.close();
    server.close();
    check(
      !run.errors.length && !run.resources?.errors.length,
      device,
      name,
      '加载异常',
      run.errors.slice(0, 3),
    );
  }
}
try {
  for (const device of ['desktop', 'mobile']) {
    const order = perf && device === 'mobile' ? ['street', 'old'] : ['old', 'street'];
    for (const name of order) await run(device, name);
    const [a, b] = report.runs.slice(-2);
    for (const key of names) {
      const f = a.frames[key],
        g = b.frames[key];
      assert.deepEqual(f.camera, g.camera, device + '/' + key);
      if (perf) {
        const track = (s) => [s.time, s.eye, s.target, s.matrix, s.projection, s.width, s.height];
        assert.deepEqual(
          f.runtime.samples.map(track),
          g.runtime.samples.map(track),
          device + '/' + key,
        );
      }
    }
  }
  assert.deepEqual(digest(), report.caches);
  assert.equal(sha(bytes(join(audit, 'street/candidate.json'))), expected);
  assert.deepEqual(report.issues, []);
  report.passed = true;
} finally {
  await browser.close();
  if (extra) report.recorded = await extra.finish();
  report.finished = new Date().toISOString();
  save(mode + '-report', report);
}
