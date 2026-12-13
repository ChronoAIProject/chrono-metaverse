// 在根目录安装并构建 sdk/typescript 后运行 node tools/cinema/backup.mjs。
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decompressChunk } from '../../sdk/typescript/dist/core/chunk.js';

const api = 'https://chrono-metaverse-chronoai.apps.nyxid.ai/api/public/';
const cdn = 'https://cdn.unidrop.io/chronoai/chrono-metaverse/scene/';
const base = fileURLToPath(new URL('../../desktop/dist/cinema/backup/', import.meta.url));
const versions = {
  'chronoai-lobby': 346,
  'chronoai-office': 3,
  'flower-town': 11,
  'marina-bay': 3,
  'marina-bay-office': 2,
  'street-corner': 6,
};
const sha = (data) => createHash('sha256').update(data).digest('hex');
const offline = process.argv.includes('--verify');
const resume = process.argv.includes('--resume');

async function write(path, data) {
  const full = join(base, path);
  await mkdir(dirname(full), { recursive: true });
  const tmp = full + '.' + randomUUID();
  try {
    await writeFile(tmp, data, { flag: 'wx' });
    await rename(tmp, full);
  } finally {
    await rm(tmp, { force: true });
  }
}
async function get(url) {
  const r = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(45000),
  });
  if (r.status !== 200) throw Error(url + ' HTTP ' + r.status);
  return Buffer.from(await r.arrayBuffer());
}
const docs = [];
async function doc(endpoint) {
  const path = 'api/public/' + endpoint.replace('?', '__');
  const url = api + endpoint;
  const raw = offline || resume ? await readFile(join(base, path)) : await get(url);
  const data = JSON.parse(raw);
  docs.push({ path, url, sha256: sha(raw), bytes: raw.length });
  if (!offline && !resume) await write(path, raw);
  return data;
}
const spaces = {};
for (const [id, seq] of Object.entries(versions)) {
  const snap = await doc('spaces/' + id + '/snapshot?seq=' + seq);
  assert.equal(snap.spaceId, id);
  assert.equal(snap.seq, seq);
  spaces[id] = snap;
}
const at = Object.values(spaces)
  .map((x) => x.at)
  .sort()
  .at(-1);
const scenes = {};
for (const id of Object.keys(spaces)) {
  const scene = await doc('spaces/' + id + '/scene?at=' + encodeURIComponent(at));
  assert.equal(scene.id, id);
  scenes[id] = scene;
  console.log(id, scene.seq, scene.members.length, scene.links.length);
  assert.equal(scene.seq, versions[id]);
  const composition = spaces[id].composition;
  assert.equal(scene.members.length, (composition?.members.length ?? 0) + 1);
  for (const m of scene.members) {
    assert.equal(m.seq, versions[m.sourceSpaceId]);
    if (m.spaceId === id) continue;
    const source = composition.members.find((v) => v.spaceId === m.sourceSpaceId);
    assert.equal(m.spaceId, id + '/' + m.sourceSpaceId);
    for (const k of ['offset', 'rotation', 'styleId']) assert.deepEqual(m[k], source[k]);
  }
  assert.equal(scene.links.length, composition?.links.length ?? 0);
  for (const [i, link] of scene.links.entries()) {
    for (const key of ['from', 'to']) {
      const end = composition.links[i][key];
      assert.equal(link[key].spaceId, id + '/' + end.spaceId);
      assert.equal(link[key].anchorId, end.anchorId);
      assert(spaces[end.spaceId].anchors.some((a) => a.anchorId === end.anchorId));
    }
  }
}

const targets = new Map();
for (const [id, s] of Object.entries(spaces)) {
  function add(kind, hash) {
    assert.match(hash, /^[0-9a-f]{64}$/);
    const key = kind + '/' + hash + '.bin';
    if (!targets.has(key))
      targets.set(key, { kind, hash, path: 'api/public/' + key, url: api + key, spaces: [] });
    const resource = targets.get(key);
    if (!resource.spaces.includes(id)) resource.spaces.push(id);
  }
  function visit(value, key = '') {
    if (
      typeof value === 'string' &&
      /^[a-f0-9]{64}$/.test(value) &&
      /^(assetHash|textures?|normalMap|roughnessMap|metalnessMap|cubeFaces|webModelHashes|.*Texture)$/i.test(
        key,
      )
    )
      add('assets', value);
    if (Array.isArray(value)) value.forEach((v) => visit(v, key));
    else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value)) visit(v, k);
  }
  visit(s);
  for (const c of s.chunks) add('chunks', c.hash);
}
const resources = Array.from(targets.values());
let index;
function verify(r, data) {
  if (r.kind === 'chunks') decompressChunk(data, r.hash);
  else assert.equal(sha(data), r.hash);
  r.bytes = data.length;
  r.sha256 = sha(data);
}
async function restore(r) {
  try {
    verify(r, await readFile(join(base, r.path)));
    return;
  } catch (e) {
    if (offline) throw e;
  }
  index ??= get(cdn + 'index.json')
    .then((x) => JSON.parse(x).files)
    .catch(() => ({}));
  const ext = r.kind === 'assets' && (await index)[sha('cdn:' + r.hash)];
  if (ext && /^(glb|png|jpe?g|webp)$/.test(ext)) {
    try {
      const data = await get(cdn + 'asset.' + r.hash + '.' + ext);
      verify(r, data);
      await write(r.path, data);
      return;
    } catch {}
  }
  const data = await get(r.url);
  verify(r, data);
  await write(r.path, data);
}
console.log('去重后资源数', resources.length);
const errors = [];
let cursor = 0;
await Promise.all(
  Array.from({ length: 6 }, async () => {
    while (cursor < resources.length) {
      const r = resources[cursor++];
      try {
        await restore(r);
      } catch (e) {
        errors.push(e.message);
      }
    }
  }),
);
if (errors.length) throw Error(JSON.stringify(errors));
const manifest = { version: 1, api, at, versions, docs, resources };
const content = JSON.stringify(manifest, null, 2) + '\n';
if (offline) assert.equal(await readFile(join(base, 'manifest.json'), 'utf8'), content);
else {
  const text = [
    '# staging 原生场景备份',
    '',
    '组合解析时刻为 ' + at + '。空间版本以公开快照为准，未向线上写入任何数据。',
    '',
    '| 空间编号 | 版本 | 直接实体 | 实例数（含自身） |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(spaces).map(
      ([id, s]) =>
        '| ' +
        id +
        ' | ' +
        s.seq +
        ' | ' +
        s.entities.length +
        ' | ' +
        scenes[id].members.length +
        ' |',
    ),
    '',
    '## 如何读取',
    '',
    '从 manifest.json 的 docs 按公开地址查找本地 path。先读取根空间的 scene 文档，再按 members 中的 sourceSpaceId 与 seq 选择各成员的 snapshot。保留实例路径、坐标、旋转、样式及 links，按 resources 中的 hash 找到模型、贴图和区块。区块通过 SDK 解压并核对规范字节摘要。原始压缩字节另记 SHA-256。',
    '',
    '可重建上述修订的公开场景、原生实体及材质、扫描网页模型、嵌套组合摆放和通道定义。已核对各成员的版本、偏移、旋转、样式与街角通道的两个锚点。未记录事件时间线、历史各版本、管理字段、草稿及原始扫描。外部地图、实时直播及其他联网源仅保留配置，无法离线回放其远端内容。需要原生场景读取器，不能把 JSON 直接导入 Blender。',
    '',
    '## 本地校验',
    '',
    '从仓库根目录执行 node tools/cinema/backup.mjs --verify 即可在不访问网络的情况下重算全部文件摘要并核对清单。需要先安装并构建 sdk/typescript。加 --resume 可复用已下载的原始文档和资源，并补齐缺件。',
    '',
    '清单 SHA-256 为 ' + sha(content) + '。',
    '',
  ].join('\n');
  await write('README.md', text);
  await write('manifest.json', content);
}
console.log(
  '合计字节',
  resources.reduce((n, r) => n + r.bytes, 0),
  '清单 SHA-256',
  sha(content),
);
