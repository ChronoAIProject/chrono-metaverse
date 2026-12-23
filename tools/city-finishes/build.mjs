// 第 349 版的可逆外景升级。所有输出仅供本地回放，不申请写入令牌。
import assert from 'node:assert/strict';
import { readFile, realpath, writeFile, rename } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { exteriorRules } from '../../scenes/marina-bay/build/exterior.ts';
import * as kit from '../../sdk/typescript/dist/index.js';
import {
  fileSource,
  checkAsset,
  modelFitsEntity,
} from '../../sdk/typescript/dist/core/check/index.js';
import { DEFAULT_UPLOAD_LIMITS } from '../../sdk/typescript/dist/core/limits.js';
import { verifyBaseline } from '../../scenes/verify/baseline.mjs';
import { operations, planChanges, rollback } from '../../scenes/recipes/changes.ts';

const repo = resolve(import.meta.dirname, '../..');
const dir = join(repo, '.scene-audit/upgrade');
const json = async (file) => JSON.parse(await readFile(join(dir, file)));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function save(file, value) {
  const path = join(dir, file);
  const raw = JSON.stringify(value, null, 2) + '\n';
  await writeFile(path + '.tmp', raw);
  await rename(path + '.tmp', path);
  return sha(raw);
}

export async function validateAsset(file, expected, entity, directory = dir) {
  const path = await realpath(resolve(repo, file));
  assert.ok(path.startsWith(directory + sep) && path.endsWith('.glb'), file);
  const bytes = await readFile(path);
  assert.equal(sha(bytes), expected, file);
  const src = await fileSource(path);
  try {
    const check = await checkAsset('model', src, DEFAULT_UPLOAD_LIMITS, 'glb');
    assert.equal(
      modelFitsEntity(check.bounds, entity.bounds, entity.transform),
      null,
      entity.entityId,
    );
    return {
      hash: expected,
      bytes: bytes.length,
      box: check.bounds,
      triangles: check.triangles,
      images: check.images.length,
    };
  } finally {
    await src.close();
  }
}

export function rehearse(snap, candidate) {
  const before = snap.entities.map((e) => e.body),
    after = candidate.entities.map((e) => e.body);
  const changes = planChanges(before, before, after);
  assert.equal(planChanges(after, before, after).length, 0);
  const area = kit.AllowedArea.forScope('plot:marina-bay-exterior', snap.regions, snap.plots);
  const state = new kit.WorkingState({
    entities: new Map(before.map((e) => [e.entityId, e])),
    anchors: new Map(snap.anchors.map((a) => [a.anchorId, a])),
    palette: snap.palette.blocks,
  });
  const apply = (changes) => state.applySequence(kit.parseOps(operations(changes, kit)), area);
  const read = () => before.map((e) => state.entities.get(e.entityId));
  apply(changes);
  assert.deepEqual(read(), after);
  const undo = rollback(read(), changes);
  apply(undo);
  assert.deepEqual(read(), before);
  assert.equal(state.entities.size, before.length);
  return { changes, undo };
}

async function main() {
  const base = await verifyBaseline();
  const snap = structuredClone(base);
  const edition = JSON.parse(await readFile(join(import.meta.dirname, 'edition.json')));
  assert.equal(edition.version, 1);
  const { protectedIds, includes } = exteriorRules();
  const entities = new Map(snap.entities.map((e) => [e.id, e.body]));
  const manifest = await json('../manifest.json');
  const files = Object.fromEntries(manifest.assets.map((a) => [a.hash, a.path]));
  const env = entities.get(edition.environment).props;
  env.cityFinishes = edition.version;
  const { source, bounds, minZoom } = edition.imagery;
  Object.assign(env.environment.map.sources[source], { bounds, minZoom });
  const meta = await json('margin.json');
  const seen = new Set(),
    results = {};
  for (const kind of ['vegetation', 'ground']) {
    const assets = await json(kind + '/assets.json'),
      report = await json(kind + '/report.json');
    const vegetation = kind === 'vegetation';
    assert.equal(Object.keys(assets).length, vegetation ? 72 : 47);
    for (const [id, file] of Object.entries(assets)) {
      assert.ok(!seen.has(id), id);
      seen.add(id);
      const e = entities.get(id);
      assert.ok(e?.props?.background && e.layer === 'ext', id);
      const record = vegetation ? report.records[id] : report[id];
      assert.equal(record.source, e.assetHash, id);
      let hash = record.sha256 ?? record.result,
        path = file;
      if (id === edition.margin.road) {
        assert.equal(hash, meta.source);
        path = meta.asset;
        hash = meta.sha256;
        e.props.pavingCourseAtlas = {
          ...e.props.pavingCourseAtlas,
          [edition.margin.slab]: { grid: [5, 5], bond: 'stack' },
        };
        e.props.marginSource = 'Granite Tile 04 · Poly Haven · CC0，路缘内插范围为估算';
      }
      results[id] = await validateAsset(path, hash, e);
      files[hash] = path;
      e.assetHash = hash;
      if (vegetation) {
        const leaves = record.materials.filter((m) => m.role !== 'bark').map((m) => m.name);
        if (leaves.length) {
          e.props.foliageMaterials = leaves;
          // 测量的区域树冠保留静态地形，只对近处单独的树群启用原风场。
          if (
            record.materials.some((m) => m.role === 'leaf' || m.role === 'palm') &&
            e.props.surfaceRole === 'landscape'
          )
            e.props.canopyWindHeading ??= edition.windHeading;
        }
      }
    }
  }
  // 只记录原有建筑照片的材质名，不修改实景测绘 GLB。
  let photographic = 0;
  for (const e of entities.values()) {
    if (!includes(e)) continue;
    if (
      !e.props?.['官方建筑编号'] ||
      !e.props.background ||
      e.material?.shading !== 'albedo' ||
      !e.assetHash ||
      seen.has(e.entityId)
    )
      continue;
    const raw = await readFile(join(repo, files[e.assetHash]));
    const g = JSON.parse(raw.subarray(20, 20 + raw.readUInt32LE(12)));
    const slots = g.materials
      .filter((m) => {
        const p = m.pbrMetallicRoughness;
        return (
          m.name &&
          p?.baseColorTexture &&
          p.roughnessFactor === 0 &&
          p.metallicFactor === 0 &&
          !p.metallicRoughnessTexture &&
          (!m.alphaMode || m.alphaMode === 'OPAQUE')
        );
      })
      .map((m) => m.name);
    if (slots.length) {
      e.props.photoMaterials = slots;
      photographic += slots.length;
    }
  }
  const matches = await json('occlusion.json');
  assert.equal(matches.length, 10);
  for (const x of matches) {
    const e = entities.get(x.id);
    assert.ok(x.nodeMatch && x.matchingFaces && x.common > 0 && !x.embeddedAO.some(Boolean));
    assert.equal(e.assetHash, x.current);
    assert.deepEqual(e.props.modelOcclusion, x.externalAO);
    e.props.modelOcclusion.sourceAsset = x.current;
  }
  for (const id of protectedIds)
    assert.deepEqual(entities.get(id), base.entities.find((r) => r.id === id).body, id);
  const { changes, undo } = rehearse(base, snap);
  for (const { after } of changes) assert.ok(includes(after), after.entityId);
  const touched = new Set(changes.map((c) => c.id));
  assert.ok(
    [...seen, ...matches.map((x) => x.id), edition.environment].every((id) => touched.has(id)),
  );
  for (const e of snap.entities) {
    if (touched.has(e.id)) e.hash = kit.entityRecordHash(snap.spaceId, e.body);
    assert.ok(kit.verifyEntityRecordHash(snap.spaceId, e.body, e.hash));
  }
  const summary = {
    localOnly: true,
    source: manifest.snapshot.sha256,
    models: seen.size,
    entities: snap.entities.length,
    changes: changes.length,
    photographic,
    occlusion: matches.length,
    margin: meta,
    bytes: Object.values(results).reduce((s, m) => s + m.bytes, 0),
  };
  await save('delta.json', { changes, undo });
  await save('files.json', files);
  summary.candidate = await save('candidate.json', snap);
  await save('summary.json', { ...summary, results });
  console.log(summary);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
