import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import * as kit from '../../sdk/typescript/dist/index.js';
import build, { buildCatalog } from '../marina-bay/build/main.ts';
import office from '../marina-bay/build/office.ts';
import { editScene } from '../marina-bay/build/edit.ts';
import { compileRecipe } from '../recipes/compile.ts';
import { rollback, operations } from '../recipes/changes.ts';
import { archive, restore } from '../recipes/recovery.mjs';
import { verifyBaseline } from './baseline.mjs';
import { compileScene, runtimeFromSnapshot } from '../recipes/scene.mjs';

const file = (name) => new URL(name, import.meta.url);
const json = (name) => JSON.parse(readFileSync(file(name), 'utf8'));
const load = (name) => json('../marina-bay/build/' + name + '.v1.json');
const source = '../../.scene-audit/base.json';
const published = await verifyBaseline();
const snap = compileScene(file('../authoring/index.json'), {
  runtime: runtimeFromSnapshot(published),
});
assert.deepEqual(snap, published);
assert.equal(snap.seq, 349);
assert.equal(snap.spaceId, 'chronoai-lobby');
assert.equal(snap.entities.length, 765);
for (const { id, body, hash } of snap.entities) {
  assert.equal(id, body.entityId);
  assert.ok(kit.verifyEntityRecordHash(snap.spaceId, body, hash), '实体校验未通过 ' + id);
}
const physical = { scope: 'physical' };
const target = { scope: 'plot:marina-bay-exterior' };
const base = { ...snap, target, entities: snap.entities.map((x) => x.body) };
const live = new Map(base.entities.map((x) => [x.entityId, x]));
const initial = new kit.WorkingState({
  entities: live,
  anchors: new Map(snap.anchors.map((x) => [x.anchorId, x])),
  palette: snap.palette.blocks,
});
function apply(state, ops, scope) {
  const copy = state.clone();
  const area = kit.AllowedArea.forScope(scope.scope, snap.regions, snap.plots);
  copy.applySequence(kit.parseOps(ops), area);
  return copy;
}
const catalog = buildCatalog(base, kit).ops.map((op) => op.entity);
const changed = catalog.filter(
  (x) => x.assetHash && x.assetHash !== live.get(x.entityId)?.assetHash,
);
assert.equal(changed.length, 33);
const adopt = changed[0].entityId;
const stale = {
  ...base,
  entities: base.entities.map((x) => (x.entityId === adopt ? changed[0] : x)),
};
assert.throws(
  () => build(stale, kit, { version: 1, catalog: [{ id: adopt, before: null }] }),
  /清单冲突/,
);
const approved = build(stale, kit, {
  version: 1,
  catalog: [{ id: adopt, before: changed[0] }],
}).ops;
assert.equal(approved.length, 1);
assert.deepEqual(approved[0].entity, live.get(adopt));
assert.deepEqual(
  build(base, kit, {
    version: 1,
    catalog: [{ id: adopt, before: changed[0] }],
  }).ops,
  [],
);
const quays = catalog.filter((x) => x.entityId.startsWith('bay.fullerton-quay.'));
assert.equal(quays.length, 203);
assert.equal(quays.flatMap((x) => x.shape.children).length, 1930);
for (const name of ['sky', 'office']) {
  const bodies = compileRecipe(load(name), base, kit);
  assert.equal(bodies.length, name === 'sky' ? 1 : 18);
  for (const x of bodies) assert.deepEqual(x, live.get(x.entityId));
}
const exteriorOps = build(base, kit).ops;
const officeOps = office({ ...base, target: physical }, kit).ops;
const migrated = apply(apply(initial, exteriorOps, target), officeOps, physical);
assert.equal(exteriorOps.length + officeOps.length, 0);
assert.deepEqual(migrated.entities, live);
const result = {
  ...snap,
  entities: snap.entities.map((x) => ({ ...x, body: migrated.entities.get(x.id) })),
};
assert.deepEqual(result, json(source));
assert.equal(live.has('bay.marina-south-public-trees.0.0'), true);
console.log('场景全字段一致，保留 33 处已变模型与清单外树冠');

// 正向操作经 SDK 实际计算权限边界，反向操作恢复完整实体表。
function exercise(kind, edit, count) {
  const scope = kind === 'office' ? physical : target;
  const { ops } = editScene(base, kit, kind, edit);
  assert.equal(ops.length, count);
  const after = apply(initial, ops, scope);
  const changes = ops.map((op) => {
    const id = op.entityId ?? op.entity.entityId;
    return { id, before: live.get(id) ?? null, after: after.entities.get(id) ?? null };
  });
  assert.deepEqual(
    editScene({ ...base, entities: [...after.entities.values()] }, kit, kind, edit).ops,
    [],
  );
  const inverse = rollback([...after.entities.values()], changes);
  assert.deepEqual(apply(after, operations(inverse, kit), scope).entities, live);
  const saved = archive(snap, base.entities, {
    spaceId: snap.spaceId,
    baseSeq: snap.seq,
    scope: scope.scope,
    entityChanges: changes.map(({ id }) => ({ id })),
    outside: [],
    anchorChanges: [],
    chunkChanges: [],
    provisionalBlocks: [],
    final: { entities: [...after.entities.values()] },
  });
  const published = {
    ...base,
    target: scope,
    seq: base.seq + 1,
    entities: [...after.entities.values()],
  };
  const recovery = restore(published, kit, JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(apply(after, recovery.ops, scope).entities, live);
  assert.throws(() => restore({ ...published, seq: base.seq }, kit, saved), /版本/);
  assert.throws(() => restore({ ...published, spaceId: 'other' }, kit, saved), /范围/);
  return changes;
}
function waterfront(change) {
  const after = load('waterfront');
  change(after);
  return { version: 1, waterfront: { after } };
}
assert.deepEqual(
  editScene(
    base,
    kit,
    'exterior',
    waterfront(() => {}),
  ).ops,
  [],
);
const rail = waterfront((x) => (x.materials.steel.metalness = 0.33));
const rails = exercise('exterior', rail, 92);
for (const { id, before, after } of rails) {
  assert.match(id, /\.rail\./);
  const expected = structuredClone(before);
  for (const part of expected.shape.children) part.material.metalness = 0.33;
  assert.deepEqual(after, expected);
}
exercise(
  'exterior',
  waterfront((x) => (x.rail.spacing *= 2)),
  92,
);
exercise(
  'exterior',
  waterfront((x) => (x.stone.spacing *= 1.1)),
  67,
);
exercise(
  'exterior',
  waterfront((x) => (x.paving.redWidth += 0.02)),
  44,
);
const sky = load('sky');
sky.items[0].sky.yaw += 2;
exercise('exterior', { version: 1, after: sky }, 1);
const mats = load('office');
mats.items[0].points[0][0] += 0.05;
mats.items[0].points[1][0] += 0.05;
exercise('office', { version: 1, after: mats }, 9);
assert.throws(() =>
  apply(initial, editScene(base, kit, 'office', { version: 1, after: mats }).ops, target),
);
const manual = structuredClone(rails[0].before);
manual.shape.children[0].material.metalness = 0.41;
const edited = {
  ...base,
  entities: base.entities.map((x) => (x.entityId === manual.entityId ? manual : x)),
};
assert.throws(() => editScene(edited, kit, 'exterior', rail), /冲突/);
console.log('六组增量编辑、幂等、反向恢复、越界与人工冲突通过');
writeFileSync(file('../../.scene-audit/candidate.json'), JSON.stringify(result));
