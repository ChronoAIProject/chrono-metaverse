import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { rehearse, validateAsset } from './build.mjs';
import { verifyBaseline } from '../../scenes/verify/baseline.mjs';
import { exteriorRules } from '../../scenes/marina-bay/build/exterior.ts';
import { planChanges, rollback } from '../../scenes/recipes/changes.ts';
import { verifyEntityRecordHash } from '../../sdk/typescript/dist/index.js';

const dir = join(import.meta.dirname, '../../.scene-audit/upgrade');
const load = async (file) => JSON.parse(await readFile(join(dir, file)));
const source = await verifyBaseline();
const raw = await readFile(join(dir, 'candidate.json'));
const candidate = JSON.parse(raw);
const summary = await load('summary.json');
const { changes, undo } = await load('delta.json');
const bodies = candidate.entities.map((r) => r.body);
const baseline = source.entities.map((r) => r.body);
const current = (id) => bodies.find((e) => e.entityId === id);
const rules = exteriorRules();

test('数据可按原范围应用、重放和撤销，不重写历史哈希和其它空间', () => {
  assert.equal(createHash('sha256').update(raw).digest('hex'), summary.candidate);
  assert.deepEqual({ ...candidate, entities: source.entities }, source);
  assert.deepEqual(rehearse(source, candidate), { changes, undo });
  assert.equal(changes.length, 371);
  assert.deepEqual(planChanges(bodies, baseline, bodies), []);
  assert.equal(candidate.entities.length, 765);
  for (const [i, r] of candidate.entities.entries()) {
    assert.equal(r.id, source.entities[i].id);
    assert(verifyEntityRecordHash(source.spaceId, r.body, r.hash));
    if (!rules.includes(r.body) || !changes.some((c) => c.id === r.id))
      assert.deepEqual(r, source.entities[i]);
    assert.deepEqual(r.body.bounds, baseline[i].bounds);
    assert.deepEqual(r.body.transform, baseline[i].transform);
  }
});

test('外景效果显式开启，影像只改取样范围，原服务地址和回退链不变', async () => {
  const recipe = JSON.parse(await readFile(join(import.meta.dirname, 'edition.json')));
  const { before, after } = changes.find((c) => c.id === recipe.environment);
  const copy = structuredClone(before);
  copy.props.cityFinishes = 1;
  const { minZoom, bounds, source: index } = recipe.imagery;
  Object.assign(copy.props.environment.map.sources[index], { minZoom, bounds });
  assert.deepEqual(copy, after);
  assert.equal(changes.filter((c) => c.before.assetHash !== c.after.assetHash).length, 119);
  assert.equal(changes.filter((c) => c.after.props?.photoMaterials).length, 251);
  assert.equal(
    changes.filter(
      (c) =>
        c.before.props?.modelOcclusion?.sourceAsset !== c.after.props?.modelOcclusion?.sourceAsset,
    ).length,
    10,
  );
  for (const e of bodies)
    if (e.props?.modelOcclusion) {
      assert.equal(e.assetHash, e.props.modelOcclusion.sourceAsset, e.entityId);
      assert.ok(e.textures.includes(e.props.modelOcclusion.texture));
    }
});

test('人工编辑与越界写入均报冲突，允许独立字段编辑', () => {
  const copy = structuredClone(bodies),
    target = copy.find((e) => e.entityId === 'bay.fullerton-carriageways');
  target.label = '现场调整';
  assert.equal(planChanges(copy, baseline, bodies).length, 0);
  assert.throws(() => rollback(copy, changes), /回滚冲突/);
  target.assetHash = 'c'.repeat(64);
  assert.throws(() => planChanges(copy, baseline, bodies), /人工编辑冲突/);
  for (const id of [...rules.protectedIds, 'tide-arena.shell-inner']) {
    const wrong = structuredClone(source);
    wrong.entities.find((e) => e.id === id).body.label = '不可写';
    assert.throws(
      () => rehearse(source, wrong),
      (e) => e.kind === 'scope',
    );
  }
});

test('逐模型复核二进制、三角形、尺寸和对应关系，新增路缘可追溯', async () => {
  const files = await load('files.json');
  const ids = Object.keys(summary.results);
  assert.equal(ids.length, 119);
  let n = 0,
    bytes = 0;
  for (const id of ids) {
    const e = current(id);
    const actual = await validateAsset(files[e.assetHash], e.assetHash, e);
    assert.deepEqual(actual, summary.results[id]);
    n += actual.triangles;
    bytes += actual.bytes;
  }
  assert.equal(n, 2745125);
  assert.equal(bytes, summary.bytes);
  const meta = summary.margin;
  const road = current('bay.fullerton-carriageways');
  const file = (await load('ground/assets.json'))[road.entityId];
  const old = await validateAsset(file, meta.source, road);
  assert.equal(meta.sha256, road.assetHash);
  assert.equal(meta.addedTriangles, 995);
  assert.equal(summary.results[road.entityId].triangles - old.triangles, 995);
  assert.ok(meta.area > 2958 && meta.area < 2959);
});

test('拒绝错摘要、错尺寸和输入目录外的资源', async () => {
  const e = current('bay.fullerton-carriageways');
  const { asset, sha256 } = summary.margin;
  await assert.rejects(validateAsset(asset, '0'.repeat(64), e), assert.AssertionError);
  await assert.rejects(
    validateAsset(asset, sha256, { ...e, bounds: { min: [0, 0, 0], max: [1, 1, 1] } }),
    assert.AssertionError,
  );
  await assert.rejects(
    validateAsset('tools/city-finishes/build.mjs', sha256, e),
    assert.AssertionError,
  );
});
