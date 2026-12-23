// 使用整景验收的 SceneView、资源加载器与时钟。浏览器只访问本地拦截器。
import { readFile, writeFile, mkdtemp, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import {
  assetsOf,
  root,
  externalCache,
  sha,
  audit,
  json,
} from '../../scenes/verify/full-visual-sources.mjs';
import { verifyBaseline } from '../../scenes/verify/baseline.mjs';
import { verifyEntityRecordHash } from '../../sdk/typescript/dist/index.js';

import { probeViews } from './street/probes.mjs';
const street = process.argv.includes('--street');
const dir = join(audit, street ? 'street' : 'upgrade'),
  configDir = street ? join(import.meta.dirname, 'street') : import.meta.dirname,
  require = createRequire(join(root, 'web/package.json'));
const { build } = require('vite'),
  { chromium } = require('playwright');
const get = async (path) => JSON.parse(await readFile(path));
let sets = await get(join(configDir, 'views.json'));
const routes = await get(join(configDir, 'routes.json'));
const name = process.argv[2];
const options = process.argv.slice(3);
assert(['base', 'upgraded'].includes(name));
const mobile = options.includes('--mobile');
const modes = options.filter((o) =>
  ['--movie', '--perf', '--fault', '--controls', '--probes'].includes(o),
);
assert(modes.length <= 1);
const mode = modes[0]?.slice(2) ?? 'frames';
if (mobile) assert(['perf', 'fault', 'controls'].includes(mode));
const base = await verifyBaseline();
const assets = await assetsOf(await get(join(audit, 'manifest.json')));
const baseline = street && name === 'base';
const input = baseline ? join(audit, 'upgrade') : dir;
const summary = await get(join(input, 'summary.json'));
const bytes = await readFile(join(input, 'candidate.json'));
assert.equal(sha(bytes), summary.candidate);
const snap = name === 'base' && !street ? base : JSON.parse(bytes);
if (mode === 'probes') {
  assert(baseline);
  sets = probeViews(snap, await get(join(configDir, 'front.v1.json')));
}
const paths = await get(join(input, 'files.json'));
for (const { body, hash } of snap.entities) {
  assert.ok(verifyEntityRecordHash(snap.spaceId, body, hash), body.entityId);
  if (body.assetHash && !assets.has(body.assetHash)) {
    const path = join(root, paths[body.assetHash]);
    assert(path.startsWith(dir + '/') || path.startsWith(join(audit, 'upgrade') + '/'));
    const data = await readFile(path);
    assert.equal(sha(data), body.assetHash);
    assets.set(body.assetHash, data);
  }
}
const cache = await externalCache(options.includes('--record'), false, join(dir, 'replay-tiles'));
const src = join(root, 'scenes/verify/full-visual-browser.mjs');
const extra = `
window.view=async function(key,pair){
  if(key.startsWith('probe')){
    viewer.camera.fov=96;
    viewer.camera.updateProjectionMatrix();
    time=2000;
  }
  shots[key]=pair;
  const r=await stage(key);
  await nextFrame();draw();draw();
  const {calls,triangles}=renderer.info.render;
  const ao=new Set(), photos=new Set(), leaves=new Set();
  viewer.content.traverse(n=>{
   if(!n.isMesh)return;
   for(const m of [n.material].flat()){
    if(m.aoMap)ao.add(m.aoMap.image?.src?.split('/').pop());
    const program=m.customProgramCacheKey();
    if(program.includes('photo-finish'))photos.add(m);
    if(program.includes('leaf-transmission'))leaves.add(m);
   }
  });
  return {...r, png:renderer.domElement.toDataURL(),calls,triangles,
     ao:[...ao].filter(v=>v?.length===64).sort(), photos:photos.size,leaves:leaves.size,
     target:pair[1],glError:gl.getError()};
};
// 材质恢复后立即在同一渲染时钟重绘。以分组的实际入镜面积验证可见变化。
window.controls=()=>{
  const groups={canopy:new Set(),road:new Set(),facade:new Set(),front:new Set()};
  viewer.content.traverseVisible(node=>{
    const props=node.userData.entities?.[0]?.entity?.props;
    if(props?.foliageMaterials)groups.canopy.add(node);
    if(props?.marginSource)groups.road.add(node);
    if(props?.['街侧开间'])node.traverseVisible(o=>{
      if(o.isMesh && [o.material].flat().some(m=>m.name==='Street glazing'))groups.front.add(o)
    });
  });
  for(const item of viewer.externalContent.items){
    if(item.credit.dataset.format!=='mvt')continue;
    for(const {mesh} of item.nodes.values())if(mesh.visible)
      for(const m of [mesh.material].flat())if(m.visible)groups.facade.add(m);
  }
  const results={};
  draw();
  const original=pixels(renderer.domElement);
  for(const [group,objects] of Object.entries(groups)){
    for(const o of objects)o.visible=false;
    draw();
    const hidden=compare(original,pixels(renderer.domElement));
    for(const o of objects)o.visible=true;
    draw();
    const restored=compare(original,pixels(renderer.domElement));
    results[group]={count:objects.size,hidden,restored};
  }
  return results;
};
window.measureRoute=async pair=>{shots.walk=pair;return await motion()};
window.travel=async function([eye,target]){
  time+=1000/24;
  viewer.moveToPose({eye,target},false);
  draw();
  await settled(()=>host.dataset.mapPending==='0' && credits().every(c=>!+c.pending));
  draw();
  if(gl.getError() || host.dataset.mapReady!=='true')throw Error('路线未就绪');
  return renderer.domElement.toDataURL('image/jpeg',.96);
};`;
const { output } = await build({
  root: join(root, 'web'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  resolve: { dedupe: ['three'] },
  plugins: [
    {
      name: 'scene-replay',
      enforce: 'pre',
      transform(code, id) {
        if (id === src) return code + '\n' + extra;
      },
    },
  ],
  build: { write: false, rollupOptions: { input: src } },
});
const html =
  '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><style>main,canvas{position:fixed;inset:0;overflow:hidden}</style><main></main><script type="module" src="/' +
  output.find((x) => x.isEntry).fileName +
  '"></script>';
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const used = new Set(),
  errors = [],
  missing = new Set(),
  failed = new Map(),
  frames = {};
let injected = 0;
const temp = mode === 'movie' ? await mkdtemp(join(dir, 'route-')) : null;
const decode = (url) => Buffer.from(url.split(',')[1], 'base64');
try {
  const page = await browser.newPage({
    viewport:
      mode === 'probes'
        ? { width: 512, height: 512 }
        : mobile
          ? { width: 390, height: 844 }
          : { width: 1280, height: 720 },
    isMobile: mobile,
    hasTouch: mobile,
    deviceScaleFactor: 1,
    serviceWorkers: 'block',
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('Failed to load resource'))
      errors.push(m.text().slice(-900));
  });
  await page.route('**/*', async (route) => {
    const url = route.request().url(),
      u = new URL(url);
    if (u.hostname === 'demo.local') {
      if (u.pathname === '/') return route.fulfill({ contentType: 'text/html', body: html });
      if (u.pathname.startsWith('/asset/')) {
        const hash = u.pathname.slice(7);
        used.add(hash);
        if (!assets.has(hash)) {
          errors.push(hash);
          return route.abort();
        }
        return route.fulfill({
          body: assets.get(hash),
          contentType: 'application/octet-stream',
        });
      }
      const file = output.find((x) => '/' + x.fileName === u.pathname);
      if (file)
        return route.fulfill({
          body: file.code ?? file.source,
          contentType: 'text/javascript',
        });
      return route.abort();
    }
    if (u.hostname.includes('youtube') || u.hostname.includes('ytimg')) return route.abort();
    const headers = { 'access-control-allow-origin': '*' };
    if (mode === 'fault' && u.hostname === 'wayback.maptiles.arcgis.com') {
      injected++;
      return route.fulfill({ status: 503, headers });
    }
    try {
      const { body, status, type, provider } = await cache.load(url);
      if (status !== 200) failed.set(url, provider + ' ' + status);
      return route.fulfill({
        body,
        status,
        contentType: type || 'application/octet-stream',
        headers,
      });
    } catch (e) {
      if (u.hostname === 'www.onemap.gov.sg' && u.pathname.endsWith('/om_logo_round@2x.png'))
        missing.add(url);
      else errors.push(e.message);
      return route.abort();
    }
  });
  await page.goto('http://demo.local/');
  const init = await page.evaluate((s) => window.audit.init(s), snap);
  let count = 0;
  for (const [key, pair] of Object.entries(sets)) {
    if (mode !== 'frames' && mode !== 'probes' && !(key in routes)) continue;
    const { png, ...meta } = await page.evaluate(([k, p]) => window.view(k, p), [key, pair]);
    assert.equal(meta.glError, 0);
    assert.equal(meta.map.mapReady, 'true', key);
    assert.equal(meta.map.modelsPending, '0');
    assert.equal(meta.map.modelsFailed, '0');
    assert.equal(meta.map.modelsLoaded, '507');
    assert.ok(
      meta.eye.every((v, j) => Math.abs(v - pair[0][j]) < 1e-8),
      key,
    );
    if (name === 'upgraded' || street) {
      assert(meta.leaves > 0 && meta.photos > 0);
      assert.equal(meta.ao.length, 24);
    } else assert.equal(meta.leaves + meta.photos, 0);
    const image = decode(png);
    frames[key] = { ...meta, sha256: sha(image) };
    if (mode === 'controls') {
      assert.equal(name, 'upgraded');
      const controls = await page.evaluate(() => window.controls());
      for (const test of Object.values(controls)) assert.equal(test.restored.changed, 0, key);
      frames[key].controls = controls;
    }
    if (mode === 'frames' || mode === 'probes')
      await writeFile(join(dir, name + '-' + key + '.png'), image);
    if (mode === 'perf')
      frames[key].motion = await page.evaluate((p) => window.measureRoute(p), pair);
    if (temp) {
      for (let i = 0; i < 72; i++) {
        const shifted = pair.map((v) => v.map((x, j) => x + (routes[key][j] * i) / 71));
        const jpg = await page.evaluate((p) => window.travel(p), shifted);
        await writeFile(join(temp, String(count++).padStart(4, '0') + '.jpg'), decode(jpg));
      }
    }
    console.log(key, meta.map.mapFailed, meta.calls, meta.triangles);
  }
  if (mode === 'controls') {
    for (const group of street
      ? ['canopy', 'road', 'facade', 'front']
      : ['canopy', 'road', 'facade'])
      assert(
        Object.values(frames).some((f) => f.controls[group].hidden.strong > 100),
        group,
      );
  }
  const stats = await page.evaluate(() => window.audit.finish());
  errors.push(...stats.errors);
  if (mode === 'fault') assert(injected > 0);
  const index = await cache.finish();
  const report = {
    source: name === 'base' && !street ? summary.source : summary.candidate,
    mode,
    init,
    stats,
    frames,
    index,
    injected,
    missing: [...missing],
    failures: [...new Set(failed.values())],
    assets: used.size,
    errors: [...new Set(errors)],
  };
  const filename = join(dir, name + (mobile ? '-mobile-' : '-') + mode + '.json');
  if (report.errors.length) await json(filename, report);
  assert.deepEqual(report.errors, []);
  if (temp) {
    const output = join(dir, name + '.mp4');
    const encoded = join(temp, 'movie.mp4');
    execFileSync('ffmpeg', [
      '-loglevel',
      'error',
      '-y',
      '-framerate',
      '24',
      '-i',
      join(temp, '%04d.jpg'),
      '-c:v',
      'libx264',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      encoded,
    ]);
    if (street) report.movie = { frames: count, fps: 24, sha256: sha(await readFile(encoded)) };
    await rename(encoded, output);
  }
  await json(filename, report);
  console.log(name, mode, used.size, report.failures, injected, count, index);
} finally {
  await browser.close();
  if (temp) await rm(temp, { recursive: true, force: true });
}
