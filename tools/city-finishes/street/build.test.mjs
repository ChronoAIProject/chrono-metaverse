import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sha, audit } from '../../../scenes/verify/full-visual-sources.mjs';
import { verifyEntityRecordHash } from '../../../sdk/typescript/dist/index.js';
import { planChanges, rollback } from '../../../scenes/recipes/changes.ts';
import { exteriorRules } from '../../../scenes/marina-bay/build/exterior.ts';
import { rehearse, validateAsset } from '../build.mjs';
import { checkBatch } from './build.mjs';
import { probeViews } from './probes.mjs';

const dir = join(audit, 'street');
const read = async (file) => JSON.parse(await readFile(join(dir, file)));
const source = await read('../upgrade/candidate.json'),
  candidate = await read('candidate.json');
const summary = await read('summary.json'),
  delta = await read('delta.json');
const files = await read('files.json');
const ids = new Map(source.entities.map((r) => [r.id, r.body]));
const edition = JSON.parse(await readFile(join(import.meta.dirname, '../edition.json')));
const config = JSON.parse(await readFile(join(import.meta.dirname, 'front.v1.json')));

test('上版与本版只差四个 GLB 和一个环境标记，旧实体记录原样保留', async () => {
  assert.equal(sha(await readFile(join(dir, '../upgrade/candidate.json'))), summary.source);
  assert.equal(sha(await readFile(join(dir, 'candidate.json'))), summary.candidate);
  assert.equal(summary.localOnly, true);
  assert.equal(candidate.entities.length, 765);
  assert.deepEqual({ ...candidate, entities: [] }, { ...source, entities: [] });
  assert.deepEqual(
    delta.changes.map((c) => c.id).sort(),
    [
      edition.environment,
      config.entity,
      edition.streetTrees,
      edition.margin.road,
      edition.margin.sidewalk,
    ].sort(),
  );
  for (const [i, r] of candidate.entities.entries()) {
    const old = source.entities[i];
    assert.equal(old.id, r.id);
    assert(verifyEntityRecordHash(candidate.spaceId, r.body, r.hash));
    if (!delta.changes.some((c) => c.id === r.id)) assert.deepEqual(r, old);
    assert.deepEqual(r.body.bounds, old.body.bounds);
    assert.deepEqual(r.body.transform, old.body.transform);
    if (r.id === edition.environment) {
      const env = structuredClone(old.body);
      env.props.streetDetail = 1;
      assert.deepEqual(r.body, env);
    }
    if (r.body.props?.modelOcclusion)
      assert.equal(r.body.props.modelOcclusion.sourceAsset, r.body.assetHash);
  }
});

test('地块内可幂等重放、精确回退，保留用户编辑和超界保护', async () => {
  assert.deepEqual(rehearse(source, candidate), delta);
  assert.equal(rehearse(await read('../base.json'), candidate).changes.length, summary.from349);
  const current = structuredClone(candidate.entities.map((r) => r.body));
  current.find((e) => e.entityId === config.entity).assetHash = 'f'.repeat(64);
  assert.throws(() => rollback(current, delta.changes), /回滚冲突/);
  assert.throws(
    () =>
      planChanges(
        current,
        [...ids.values()],
        candidate.entities.map((r) => r.body),
      ),
    /人工编辑冲突/,
  );
  const bad = structuredClone(candidate);
  bad.entities.find((e) => exteriorRules().protectedIds.includes(e.id)).body.label = '越界';
  assert.throws(
    () => rehearse(source, bad),
    (e) => e.kind === 'scope',
  );
});

test('Blender 记录、模型长度和边界经 SDK 复核，拒绝摘要、缺件、替换与错误版本', async () => {
  for (const [group, keys] of Object.entries({
    verge: [edition.margin.road, edition.margin.sidewalk],
    trees: [edition.streetTrees],
    front: [config.entity],
  })) {
    const paths = await read(group + '/assets.json'),
      report = await read(group + '/report.json');
    const hashes = checkBatch(group, keys, paths, report, ids);
    const first = keys[0];
    for (const id of keys) {
      const old = ids.get(id),
        expected = summary.results[id];
      assert.equal(expected.source, old.assetHash);
      assert.equal(files[hashes[id]], paths[id]);
      assert.deepEqual(
        {
          ...(await validateAsset(files[hashes[id]], hashes[id], old, dir)),
          source: old.assetHash,
        },
        expected,
      );
    }
    const missing = { ...paths };
    delete missing[first];
    assert.throws(() => checkBatch(group, keys, missing, report, ids));
    assert.throws(() => checkBatch(group, keys, { ...paths, extra: paths[first] }, report, ids));
    for (const attr of ['source', 'blender']) {
      const wrong = structuredClone(report);
      delete (group === 'verge' ? wrong[first] : wrong)[attr];
      assert.throws(() => checkBatch(group, keys, paths, wrong, ids));
    }
    await assert.rejects(
      validateAsset(paths[first], ids.get(first).assetHash, ids.get(first), dir),
    );
    await assert.rejects(
      validateAsset(files[ids.get(first).assetHash], ids.get(first).assetHash, ids.get(first), dir),
    );
  }
});

test('24 个反射镜头均取自上版，玻璃、树、路和楼群确实入镜并可恢复', async () => {
  const probes = await read('base-probes.json');
  assert.equal(probes.source, summary.source);
  const poses = probeViews(source, config);
  assert.equal(Object.keys(poses).length, 24);
  for (const [name, [eye, target]] of Object.entries(poses)) {
    const f = probes.frames[name];
    assert.deepEqual(target, f.target);
    assert(eye.every((v, i) => Math.abs(v - f.eye[i]) < 1e-7));
    assert.equal(sha(await readFile(join(dir, 'base-' + name + '.png'))), f.sha256);
  }
  const report = await read('upgraded-controls.json');
  assert.equal(report.source, summary.candidate);
  assert.deepEqual(report.errors, []);
  const frames = Object.values(report.frames);
  for (const key of ['canopy', 'road', 'facade', 'front']) {
    assert(frames.some((f) => f.controls[key].hidden.strong > 10000));
    assert(frames.every((f) => f.controls[key].restored.changed === 0));
  }
  const project = await read('blender.json');
  assert.equal(project.candidate, summary.candidate);
  assert.equal(project.files.Street.images, project.files.Materials.images);
  assert.equal(project.files.Street.materials, project.files.Materials.materials);
});
