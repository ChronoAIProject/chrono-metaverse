import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import * as kit from '../../../sdk/typescript/dist/index.js';
import { compileScene } from '../../recipes/scene.mjs';
import build, { buildCatalog } from './main.ts';
import { readWaterfront } from './waterfront.ts';

const source = compileScene(new URL('../../authoring/index.json', import.meta.url));
const base = { ...source, entities: source.entities.map(e => e.body) };
const tower = 'bay.tower1-above-office';
const region = 'marina-bay-exterior';
const live = new Map(base.entities.map(e => [e.entityId, e]));
const scope = kit.AllowedArea.forScope('plot:' + region, base.regions, base.plots);
const ext = base.entities.filter(e =>
  e.layer === 'ext' && e.regionId === region && !e.entityId.startsWith('tide-arena.'),
);
const makeState = entities => new kit.WorkingState({
  entities: new Map(entities.map(e => [e.entityId, e])),
  anchors: new Map(base.anchors.map(a => [a.anchorId, a])),
  palette: base.palette.blocks,
});
const replace = value => ({ ...base, entities: base.entities.map(e => e.entityId === value.entityId ? value : e) });
const edit = (data, from = base) => build(from, kit, { version: 1, ...data }).ops;

test('正式建造和显式清单采纳均不依赖旧模块', async () => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (/\/(legacy-catalog|riverValleyRelief|placement)\.ts$/.test(specifier)) {
        throw new Error('加载了旧模块 ' + specifier);
      }
      return next(specifier, context);
    },
  });
  try {
    const { default: fresh } = await import('./main.ts?isolated');
    const empty = { ...base, entities: [] };
    const first = fresh(empty, kit).ops;
    const id = first[0].entity.entityId;
    assert.deepEqual(fresh(empty, kit, { version: 1, catalog: [{ id, before: null }] }).ops, [first[0]]);
  } finally {
    hook.deregister();
  }
});

test('首次建造外景不改写已有节目与前台链接', () => {
  const hosts = structuredClone(base.entities.filter(e => !ext.includes(e) || e.entityId === tower));
  const cabinet = hosts.find(e => e.entityId === 'rb.cabinet-01');
  const board = hosts.find(e => e.entityId === 'frontdesk-board');
  cabinet.props.liveScreen = { kind: 'hls', plate: [0], url: 'https://example.org/current.m3u8' };
  delete board.props.linkRef;
  board.props.link = 'https://example.org/frontdesk';
  const saved = structuredClone([cabinet, board]);
  const result = build({ ...base, entities: hosts }, kit);
  assert.equal(result.ops.length, 671);
  const state = makeState(hosts);
  state.applySequence(kit.parseOps(result.ops), scope);
  assert.deepEqual(saved.map(e => state.entities.get(e.entityId)), saved);
});

test('全量档案和地块首次建造保留看台、办公室及跨界楼体', t => {
  assert.equal(ext.length, 672);
  const empty = build({ ...base, entities: [] }, kit);
  assert.match(empty.message, /bay\.tower1-above-office.*缺失/);
  assert.deepEqual(empty.ops.map(op => op.entity), ext.filter(e => e.entityId !== tower));
  const hosts = base.entities.filter(e => !ext.includes(e) || e.entityId === tower);
  const start = performance.now();
  const result = build({ ...base, entities: hosts }, kit);
  t.diagnostic(`档案外景 ${ext.length}，首次建造 ${result.ops.length}，耗时 ${(performance.now() - start).toFixed(2)} ms`);
  assert.match(result.message, /bay\.tower1-above-office.*保留原件/);
  assert.equal(result.ops.length, 671);
  const state = makeState(hosts);
  state.applySequence(kit.parseOps(result.ops), scope);
  assert.deepEqual(state.entities, live);
  assert.deepEqual(build({ ...base, entities: [...state.entities.values()] }, kit).ops, []);
  assert.deepEqual(build({ ...base, entities: [live.get('landscape.contact-0-0')] }, kit).ops, []);
  for (const area of [scope, kit.AllowedArea.forScope('physical', base.regions, base.plots)]) {
    assert.throws(() => makeState([]).applySequence([kit.placeEntity(live.get(tower))], area), /范围/);
  }
});

test('既有空间重放不引入旧版模型，也不删除清单外物件', t => {
  const old = buildCatalog(base, kit).ops.map(op => op.entity);
  const stale = old.filter(e => e.assetHash && e.assetHash !== live.get(e.entityId)?.assetHash);
  assert.equal(stale.length, 33);
  const tree = 'bay.marina-south-public-trees.0.0';
  assert.ok(live.has(tree) && !old.some(e => e.entityId === tree));
  const start = performance.now();
  for (let i = 0; i < 20; i++) assert.deepEqual(build(base, kit).ops, []);
  t.diagnostic(`旧模型偏差 ${stale.length}，重放平均 ${((performance.now() - start) / 20).toFixed(3)} ms`);
  const staleModel = stale[0];
  const approved = { catalog: [{ id: staleModel.entityId, before: staleModel }] };
  const [op] = edit(approved, replace(staleModel));
  assert.deepEqual(op.entity, live.get(staleModel.entityId));
  assert.deepEqual(edit(approved), []);
  assert.throws(() => edit(approved, replace({ ...staleModel, label: '手动修订' })), /冲突/);
  const without = { ...base, entities: base.entities.filter(e => e.entityId !== tree) };
  assert.deepEqual(edit({ catalog: [{ id: tree, before: null }] }, without), [kit.placeEntity(live.get(tree))]);
});

test('清单禁止跨区、重复、受保护项和缺失前值', () => {
  const id = 'bay.environment';
  const entry = { id, before: live.get(id) };
  for (const catalog of [
    [entry, entry], [{ id }], [{ ...entry, after: {} }],
    ...['tide-arena.dome', 'basket-01-mat', 'rb.cabinet-01', tower].map(id => [{ id, before: live.get(id) }]),
  ]) assert.throws(() => edit({ catalog }), /清单|受保护/);
  const moved = { ...live.get(id), regionId: 'other' };
  assert.throws(() => edit({ catalog: [{ id, before: moved }] }, replace(moved)), /冲突/);
  const sky = JSON.parse(readFileSync(new URL('./sky.v1.json', import.meta.url), 'utf8'));
  sky.items[0].sky.yaw += 1;
  assert.throws(() => edit({ after: sky, catalog: [entry] }), /重复/);
});

test('步道读取版本化现场数据并保留手动调整，旧版参数仍可重放', () => {
  const after = readWaterfront();
  const old = structuredClone(after);
  delete old.site;
  assert.deepEqual(edit({ waterfront: { after: old } }), []);
  after.site.rail.label += ' · 试样';
  const id = after.site.quay.id + '.rail.1';
  const manual = structuredClone(live.get(id));
  manual.shape.children[0].material.metalness = 0.4;
  const ops = edit({ waterfront: { before: old, after } }, replace(manual));
  assert.equal(ops.length, 92);
  assert.deepEqual(ops.find(op => op.entity.entityId === id).entity, { ...manual, label: after.site.rail.label });
  after.materials.steel.metalness = 0.33;
  assert.throws(() => edit({ waterfront: { after } }, replace(manual)), /冲突/);
  after.site.quay.id = 'tide-arena';
  assert.throws(() => edit({ waterfront: { after } }), /外景范围/);
});
