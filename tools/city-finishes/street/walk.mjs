// 静态预览只包含已校验的本地资源。复用项目的 SceneView、模型加载、相机和地图。
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir, realpath, copyFile, constants } from 'node:fs/promises';
import { join, sep, relative } from 'node:path';
import assert from 'node:assert/strict';
import { audit, root, sha, json } from '../../../scenes/verify/full-visual-sources.mjs';
import { verifyEntityRecordHash } from '../../../sdk/typescript/dist/index.js';
const { build } = createRequire(join(root, 'web/package.json'))('vite');
const dir = join(audit, 'street'),
  out = join(dir, 'walk');
const get = async (file) => JSON.parse(await readFile(join(dir, file)));
const summary = await get('summary.json');
const paths = await get('files.json');
const bytes = await readFile(join(dir, 'candidate.json'));
assert.equal(sha(bytes), summary.candidate);
assert.equal(summary.changes, 5);
const snap = JSON.parse(bytes);
for (const { body, hash } of snap.entities) {
  assert(verifyEntityRecordHash(snap.spaceId, body, hash));
  if (body.assetHash) assert(paths[body.assetHash]);
}
const files = {};
const repo = join(root, 'scenes/marina-bay/assets');
await mkdir(join(out, 'models'), { recursive: true });
for (const [hash, file] of Object.entries(paths)) {
  const path = await realpath(join(root, file));
  assert(
    [repo, dir, join(audit, 'assets'), join(audit, 'upgrade')].some((base) =>
      path.startsWith(base + sep),
    ),
  );
  assert.equal(sha(await readFile(path)), hash);
  if (path.startsWith(repo + sep)) {
    const target = join(out, 'models', hash);
    await copyFile(path, target, constants.COPYFILE_FICLONE);
    files[hash] = relative(out, target);
  } else files[hash] = relative(out, path);
}
// 移动和横屏需要不同层级的瓦片。优先主回放，额外机位只取本机已采集的响应。
const tiles = {};
for (const cache of [
  'street/replay-tiles',
  'street/review/tiles',
  'upgrade/replay-tiles',
  'upgrade/review/tiles',
  'district/tiles',
  'full-visual-tiles',
]) {
  const source = join(audit, cache);
  let entries;
  try {
    entries = JSON.parse(await readFile(join(source, 'index.json')));
  } catch (error) {
    if (cache !== 'street/replay-tiles' && error.code === 'ENOENT') continue;
    throw error;
  }
  for (const [url, { hash, type, status }] of Object.entries(entries)) {
    if (Object.hasOwn(tiles, url)) continue;
    assert.match(hash, /^[a-f0-9]{64}$/);
    const tile = join(source, hash);
    assert.equal(sha(await readFile(tile)), hash);
    tiles[url] = { path: relative(out, tile), type, status };
  }
}
const proxy = Object.keys(tiles).find((url) =>
  url.includes('/api/public/spaces/' + snap.spaceId + '/external?'),
);
assert(proxy, '未采集当前空间的图源响应');
await json(join(out, 'tiles.json'), tiles);
const { output } = await build({
  root: join(root, 'web'),
  configFile: false,
  publicDir: false,
  logLevel: 'error',
  base: './',
  resolve: { dedupe: ['three'] },
  build: { write: false, rollupOptions: { input: join(import.meta.dirname, 'walk-browser.mjs') } },
});
for (const entry of output) {
  const dest = join(out, entry.fileName);
  await mkdir(join(dest, '..'), { recursive: true });
  await writeFile(dest, entry.code ?? entry.source);
}
const html = await readFile(join(import.meta.dirname, 'walk.html'), 'utf8');
await json(join(out, 'inputs.json'), {
  files,
  source: summary.candidate,
  proxy: proxy.split('?')[0],
});
await writeFile(
  join(out, 'index.html'),
  html.replace('walk-browser.mjs', output.find((f) => f.isEntry).fileName),
);
console.log(summary.candidate, Object.keys(files).length, Object.keys(tiles).length);
