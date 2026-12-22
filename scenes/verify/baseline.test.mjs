import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chunkHash, compressChunk, contentHash, entityRecordHash } from '../../sdk/typescript/dist/index.js';
import { buildBaseline, collectReferences } from './baseline.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const spaceId = 'fixture';
const model = hash('model');
const texture = hash('texture');
const original = hash('historical');
const body = {
  entityId: 'test', assetHash: model, textures: [texture],
  props: {
    sourceAsset: original, modelOcclusion: { texture },
    externalContent: { sources: [{ url: 'https://example.org/tiles' }] },
    environment: { map: { sources: [{ urlTemplate: 'https://example.org/{z}' }] } },
    liveScreen: { url: 'https://example.org/live' }, link: 'https://example.org/link',
  },
};
const blocks = [{ id: 2, texture: { top: texture } }];
const paletteHash = contentHash({ spaceId, blocks });
const base = {
  spaceId, seq: 1, at: '2026-01-01T00:00:00Z', paletteHash, palette: { hash: paletteHash, blocks },
  anchors: [], chunks: [], entities: [{ id: 'test', hash: entityRecordHash(spaceId, body), body }],
};

async function fixture(t, snapshot = base) {
  const audit = resolve(import.meta.dirname, '../../.scene-audit');
  await mkdir(audit, { recursive: true });
  const dir = await mkdtemp(join(audit, 'baseline-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'scenes/marina-bay/assets');
  const cache = join(dir, '.scene-audit/assets');
  const input = join(dir, '.scene-audit/base.json');
  const output = join(dir, '.scene-audit/manifest.json');
  await mkdir(repo, { recursive: true });
  await mkdir(cache, { recursive: true });
  const raw = JSON.stringify(snapshot);
  await writeFile(input, raw);
  await writeFile(output, 'previous');
  const expected = { spaceId, seq: 1, sha256: hash(raw) };
  const run = options => buildBaseline({
    dir, expected, fetcher: () => assert.fail('不应发起请求'), ...options,
  });
  return { repo, cache, input, output, run };
}

test('模型、扫描、递归材质和方块表去重，保留外部依赖和来源字段', () => {
  const normalMap = hash('normal');
  const roughnessMap = hash('roughness');
  const shape = { children: [{ children: [{ material: { normalMap, roughnessMap, texture } }] }] };
  const { wanted, sourceOnly, externalContent } = collectReferences({
    ...base, scan: { webModelHashes: [model] }, entities: [...base.entities, { id: 'box', body: { shape } }],
  });
  assert.deepEqual(wanted.map(x => x.hash), [model, texture, normalMap, roughnessMap].sort());
  assert.equal(wanted.find(x => x.hash === texture).references.length, 3);
  assert.equal(wanted.find(x => x.hash === model).references.length, 2);
  assert.deepEqual(sourceOnly, [{ hash: original, path: 'test:props.sourceAsset' }]);
  assert.deepEqual(externalContent.map(x => x.kind), ['map', 'content', 'liveScreen', 'link']);
  assert.throws(() => collectReferences({ ...base, scan: { webModelHashes: ['../escape'] } }), /哈希非法/);
  assert.throws(() => collectReferences({ ...base, scan: { webModelHashes: [texture] } }), /不同资源类型/);
});

test('只下载缺件，离线重建与只读检查都能复现首次结果，拒绝错误清单', async t => {
  const { repo, cache, output, run } = await fixture(t);
  await writeFile(join(repo, model + '.glb'), 'model');
  let requests = 0;
  const online = await run({ fetcher: async (url, options) => {
    requests++;
    assert.equal(url, 'https://chrono-metaverse-prod-chronoai.apps.nyxid.ai/api/public/assets/' + texture + '.bin');
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    return new Response('texture');
  } });
  assert.equal(requests, 1);
  assert.deepEqual(await readdir(cache), [texture + '.bin']);
  assert.equal(online.manifestSha256, hash(await readFile(output)));
  assert.equal((await run({ offline: true })).manifestSha256, online.manifestSha256);
  assert.equal((await run({ check: true })).manifestSha256, online.manifestSha256);
  const changed = JSON.parse(await readFile(output));
  changed.assets.pop();
  await writeFile(output, JSON.stringify(changed));
  await assert.rejects(run({ check: true }), /清单与快照/);
});

test('拒绝错版、同版改写、遗漏成员和损坏的调色板', async t => {
  for (const [snapshot, error] of [
    [{ ...base, entities: [{ ...base.entities[0], hash: model }] }, /实体内容哈希/],
    [{ ...base, seq: 2 }, /版本冲突/],
    [{ ...base, spaceId: 'other' }, /版本冲突/],
    [{ ...base, composition: { members: [{}] } }, /成员/],
    [{ ...base, paletteHash: model }, /调色板/],
    [{ ...base, entities: [...base.entities, ...base.entities] }, /实体编号/],
  ]) {
    const { run } = await fixture(t, snapshot);
    await assert.rejects(run(), error);
  }
  const { run, input } = await fixture(t);
  await writeFile(input, JSON.stringify({ ...base, anchors: [{}] }));
  await assert.rejects(run(), /快照原文/);
});

test('请求失败或内容不符时保留原清单，不落盘坏文件', async t => {
  for (const [response, error] of [
    [() => new Response('truncated'), /SHA-256/],
    [() => new Response(null, { status: 302 }), /HTTP 302/],
    [() => new Response(null, { status: 404 }), /HTTP 404/],
    [() => { throw new Error('timeout'); }, /timeout/],
  ]) {
    const { run, output, cache } = await fixture(t);
    await assert.rejects(run({ fetcher: response }), error);
    assert.equal(await readFile(output, 'utf8'), 'previous');
    assert.deepEqual(await readdir(cache), []);
  }
});

test('读取仓库和缓存都重新校验，拒绝坏文件、缺件与符号链接', async t => {
  const { run, repo, cache, output } = await fixture(t);
  const image = join(cache, texture + '.bin');
  const glb = join(repo, model + '.glb');
  await writeFile(glb, 'model');
  await assert.rejects(run({ check: true }), /缺少资源/);
  await writeFile(image, 'bad');
  await assert.rejects(run({ offline: true }), /SHA-256/);
  assert.equal(await readFile(image, 'utf8'), 'bad');
  await writeFile(image, 'texture');
  await writeFile(glb, 'bad');
  await assert.rejects(run(), /SHA-256/);
  await rm(glb);
  await symlink(image, glb);
  await assert.rejects(run(), /普通文件/);
  assert.equal(await readFile(output, 'utf8'), 'previous');
});

test('下载期间基线切换会中止发布，已校验的缓存可继续使用', async t => {
  const { run, input, repo, output } = await fixture(t);
  await writeFile(join(repo, model + '.glb'), 'model');
  await assert.rejects(run({ fetcher: async () => {
    await writeFile(input, '{}');
    return new Response('texture');
  } }), /基线被替换/);
  assert.equal(await readFile(output, 'utf8'), 'previous');
  await writeFile(input, JSON.stringify(base));
  await run({ offline: true });
});

test('区块按 SDK 解压校验，清单另存压缩文件字节摘要', async t => {
  const cells = new Uint16Array(32 ** 3);
  cells[0] = 2;
  const chunk = { hash: chunkHash(cells), cx: 0, cy: 0, cz: 0, layer: 'ext' };
  const { run, cache, repo } = await fixture(t, { ...base, chunks: [chunk] });
  await writeFile(join(repo, model + '.glb'), 'model');
  await writeFile(join(cache, texture + '.bin'), 'texture');
  const bytes = compressChunk(cells);
  const { manifest } = await run({ fetcher: url => {
    assert.ok(url.endsWith('/api/public/chunks/' + chunk.hash + '.bin'));
    return new Response(bytes);
  } });
  assert.equal(manifest.assets.find(x => x.kind === 'chunk').sha256, hash(bytes));
  cells[0] = 3;
  await writeFile(join(cache, chunk.hash + '.bin'), compressChunk(cells));
  await assert.rejects(run({ check: true }), /区块哈希/);
});

test('并发下载最多四项，重复引用只读取一次', async t => {
  const data = new Map(Array.from({ length: 10 }, (_, i) => [hash(String(i)), String(i)]));
  data.set(model, 'model');
  data.set(texture, 'texture');
  const { run } = await fixture(t, { ...base, scan: { webModelHashes: [...data.keys()].filter(h => h !== texture) } });
  let active = 0, peak = 0, calls = 0;
  await run({ fetcher: async url => {
    calls++;
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return new Response(data.get(url.split('/').at(-1).slice(0, -4)));
  } });
  assert.equal(calls, data.size);
  assert.ok(peak > 0 && peak <= 4);
});
