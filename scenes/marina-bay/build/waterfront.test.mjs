import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import * as kit from '../../../sdk/typescript/dist/index.js';
import { waterfront } from './waterfront.ts';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const { quay } = read('../context.json');
const placement = read('./placement.json');
const finishes = read('../references/waterfront-finishes.json');
const region = read('./onemap-entities.json')[0].regionId;
const description = read('./waterfront.v1.json');
const build = (data, coast = quay) => waterfront(kit, coast, placement, finishes, region, data);
const original = waterfront(kit, quay, placement, finishes, region);
const ids = entities => entities.map(e => e.entityId);
const byType = name => original.filter(e => e.entityId.startsWith(`${quay.id}.${name}.`));

test('v1 默认重现迁移前的完整实体和顺序', () => {
  assert.equal(original.length, 203);
  assert.equal(new Set(ids(original)).size, 203);
  assert.equal(byType('band').length, 15);
  assert.equal(byType('field').length, 30);
  assert.equal(byType('rail').length, 92);
  // 旧 waterfront.ts 配合同一套 SDK 与输入的规范 JSON 摘要，包含材质、位置和 bounds。
  assert.equal(kit.contentHash(original), 'ae7227f01472993e9e683f302a78de896b1bc38ef7ca866562f3614e2905cffb');
  const copy = structuredClone(description);
  assert.deepEqual(build(copy), original);
  assert.deepEqual(copy, description);
});

test('只修改指定分组，恢复默认值后没有残留', () => {
  for (const [group, change] of [
    ['rail', d => { d.rail.bars.at(-1).radius = 0.04; }],
    ['rail', d => { d.materials.steel.metalness = 0.6; }],
    ['band', d => { d.materials.granite.redBand.tint = '#884455'; }],
  ]) {
    const data = structuredClone(description);
    change(data);
    const next = build(data);
    assert.deepEqual(ids(next), ids(original));
    assert.deepEqual(ids(next.filter((e, i) => !isDeepStrictEqual(e, original[i]))), ids(byType(group)));
  }
  assert.deepEqual(build(), original);
});

test('栏杆间距只改变栏杆，去掉测站后仍铺满整段岸线', () => {
  const data = structuredClone(description);
  data.rail.spacing *= 2;
  const next = build(data);
  const rail = e => e.entityId.startsWith(`${quay.id}.rail.`);
  assert.equal(next.filter(rail).length, 46);
  assert.deepEqual(next.filter(e => !rail(e)), original.filter(e => !rail(e)));
  const plain = build(description, { ...quay, pavingStations: undefined });
  assert.deepEqual(plain.filter(rail), byType('rail'));
  assert.equal(plain.filter(e => !rail(e)).length, 66);
  for (const e of plain.filter(e => !rail(e))) assert.equal(e.shape.children.length, 16);
});

test('拒绝无效版本、铺装、材质和会产生过量构件的参数', () => {
  for (const change of [
    d => { d.version = 2; },
    d => { d.stone.spacing = 0; },
    d => { d.rail.spacing = 1e-12; },
    d => { d.rail.bars = []; },
    d => { d.rail.segments = 2; },
    d => { delete d.rail.segments; },
    d => { d.paving.rows = 1e9; },
    d => { d.paving.rows = 1.5; },
    d => { d.paving.redWidth = 0; },
    d => { d.paving.fieldLength = Infinity; },
    d => { d.paving.rowCuts = [[0, 0.4, 0.4, 1]]; },
    d => { d.materials.granite.pavingTints = []; },
    d => { d.materials.granite.redBand.tint = '#xyz'; },
    d => { d.materials.granite.normalScale = -1; },
    d => { d.materials.steel.metalness = 1.5; },
    d => { d.materials.wall.roughness = NaN; },
  ]) {
    const data = structuredClone(description);
    change(data);
    assert.throws(() => build(data), String(change));
  }
  for (const pavingStations of [null, [0], [5, 4], [5, 6], [200], [NaN], ['7']]) {
    assert.throws(() => build(description, { ...quay, pavingStations }), /步道/);
  }
  assert.throws(() => build(description, { ...quay, end: quay.start }), /岸线长度/);
  const granite = { ...quay.granite, normal: undefined };
  assert.throws(() => build(description, { ...quay, granite }), /贴图哈希/);
});

test('重复使用几何模板，记录本机构建开销', t => {
  const templates = new Set();
  const measuredKit = {
    ...kit,
    group(parts, options) {
      for (const part of parts) templates.add(part);
      return kit.group(parts, options);
    },
  };
  const entities = waterfront(measuredKit, quay, placement, finishes, region);
  assert.equal(templates.size, 46);
  assert.equal(entities.reduce((sum, e) => sum + e.shape.children.length, 0), 1930);
  const times = [];
  for (let i = 0; i < 10; i++) {
    const start = performance.now();
    build();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  t.diagnostic(`10 次步道构建中位数 ${((times[4] + times[5]) / 2).toFixed(2)} ms`);
});
