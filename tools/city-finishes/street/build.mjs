// 延续上次提质预览，所有街段文件单独生成，禁止改动旧档案。
import assert from 'node:assert/strict';
import { readFile, writeFile, realpath, rename, mkdir } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { audit, root, sha } from '../../../scenes/verify/full-visual-sources.mjs';
import { verifyBaseline } from '../../../scenes/verify/baseline.mjs';
import { exteriorRules } from '../../../scenes/marina-bay/build/exterior.ts';
import { entityRecordHash, verifyEntityRecordHash } from '../../../sdk/typescript/dist/index.js';
import { rehearse, validateAsset } from '../build.mjs';
const input = join(audit, 'upgrade'),
  out = join(audit, 'street');
const get = async (path) => JSON.parse(await readFile(path));
const previous = 'e02485e382d1273f90c28710b8b48b661d7d255ca59333a481bee2a5ead8df8f';
async function save(name, value) {
  const file = join(out, name + '.json');
  const bytes = JSON.stringify(value, null, 2) + '\n';
  await writeFile(file + '.tmp', bytes);
  await rename(file + '.tmp', file);
  return sha(bytes);
}
export function checkBatch(group, ids, paths, report, bodies) {
  assert.deepEqual(Object.keys(paths).sort(), [...ids].sort(), group);
  const hashes = {};
  for (const id of ids) {
    const record = group === 'verge' ? report[id] : report;
    assert.equal(record.source, bodies.get(id).assetHash, id);
    assert.equal(record.blender?.version, '4.5.17 LTS', id);
    if (group === 'front') assert(record.blender.edges > 0 && record.blender.occluded > 0);
    if (group === 'trees') assert.equal(record.blender.sprays, record.newSprays);
    if (group === 'verge') assert(record.blender.kerb.affectedRows > 0);
    const hash =
      group === 'front' ? record.hash : group === 'trees' ? record.sha256 : record.result;
    assert.match(hash, /^[a-f0-9]{64}$/);
    assert.notEqual(hash, record.source);
    hashes[id] = hash;
  }
  return hashes;
}

export async function assemble() {
  const base = await verifyBaseline();
  const bytes = await readFile(join(input, 'candidate.json'));
  assert.equal(sha(bytes), previous);
  const old = JSON.parse(bytes),
    snap = structuredClone(old);
  const front = await get(join(import.meta.dirname, 'front.v1.json'));
  const edition = await get(join(import.meta.dirname, '../edition.json'));
  const { includes } = exteriorRules();
  const scope = {
    front: [front.entity],
    trees: [edition.streetTrees],
    verge: [edition.margin.road, edition.margin.sidewalk],
  };
  const pinned = await get(join(import.meta.dirname, 'trees.v1.json'));
  assert.equal(pinned.candidate, previous);
  const mapping = await readFile(join(input, 'files.json'));
  assert.equal(sha(mapping), pinned.files);
  const files = JSON.parse(mapping);
  const ids = new Map(snap.entities.map((r) => [r.id, r.body]));
  const env = ids.get(edition.environment).props;
  assert.equal(env.cityFinishes, 1);
  env.streetDetail = 1;
  const results = {};
  for (const group of Object.keys(scope)) {
    const paths = await get(join(out, group, 'assets.json'));
    const details = await get(join(out, group, 'report.json'));
    const hashes = checkBatch(group, scope[group], paths, details, ids);
    for (const [id, file] of Object.entries(paths)) {
      const e = ids.get(id);
      assert(scope[group].includes(id) && includes(e) && !results[id], id);
      const path = await realpath(resolve(root, file));
      assert(path.startsWith(join(out, group) + sep));
      const hash = hashes[id];
      assert(!Object.hasOwn(files, hash));
      const source = e.assetHash;
      results[id] = { ...(await validateAsset(path, hash, e, out)), source };
      if (group === 'front') {
        assert.equal(source, front.source);
        assert.equal(e.props.modelOcclusion.sourceAsset, source);
        // 仅追加几何。原测绘网格、贴图、节点和 UV 由生成器逐字节核验。
        e.props.modelOcclusion.sourceAsset = hash;
        e.props['街侧开间'] =
          '临街轮廓取自原模型。入口、花槽、窗框、石材、遮阳檐和窗后细节为设计估算。玻璃倒影采自本地街景。';
        e.props.skyReflectionMaterials = details.metals;
      }
      if (e.props['三角形数'] !== undefined) e.props['三角形数'] = results[id].triangles;
      files[hash] = file;
      e.assetHash = hash;
    }
  }
  const plan = rehearse(old, snap);
  assert.equal(plan.changes.length, Object.keys(results).length + 1);
  for (const { id, after } of plan.changes) {
    assert(includes(after), id);
    const row = snap.entities.find((r) => r.id === id);
    row.hash = entityRecordHash(snap.spaceId, row.body);
  }
  for (const { body, hash } of snap.entities)
    assert(verifyEntityRecordHash(snap.spaceId, body, hash));
  const total = rehearse(base, snap);
  const summary = {
    source: previous,
    entities: snap.entities.length,
    models: Object.keys(results).length,
    localOnly: true,
    changes: plan.changes.length,
    from349: total.changes.length,
    results,
  };
  await mkdir(out, { recursive: true });
  await save('delta', plan);
  await save('files', files);
  summary.candidate = await save('candidate', snap);
  await save('summary', summary);
  console.log(
    summary.candidate,
    summary.changes,
    summary.from349,
    Object.values(results).map((r) => [r.bytes, r.triangles]),
  );
  return summary;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await assemble();
