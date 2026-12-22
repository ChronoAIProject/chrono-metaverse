import assert from 'node:assert/strict';
import { readFileSync as bytes, realpathSync } from 'node:fs';
import { join, resolve, sep, isAbsolute } from 'node:path';
import { verifyEntityRecordHash } from '../../../../sdk/typescript/dist/index.js';
import { read, root, upgrade, street, sha, image, diff, poses } from './pixels.mjs';

export const previous = 'e02485e382d1273f90c28710b8b48b661d7d255ca59333a481bee2a5ead8df8f';
export const keys = {
  frontage: 'bay.0c252ba3-f96a-4c82-b87b-fa5ef91708f2',
  road: 'bay.fullerton-carriageways',
  trees: 'bay.fullerton-street-trees',
  pavement: 'bay.fullerton-road-sidewalk',
};
export function version(dir, expected, assets) {
  assert.match(expected, /^[a-f0-9]{64}$/);
  const data = bytes(join(dir, 'candidate.json'));
  const hash = sha(data);
  assert.equal(hash, expected, dir);
  const snap = JSON.parse(data);
  const summaryBytes = bytes(join(dir, 'summary.json'));
  const summary = JSON.parse(summaryBytes);
  assert.equal(summary.candidate, hash);
  if (dir === street) assert.equal(summary.source, previous);
  assert.equal(snap.seq, 349);
  assert.equal(snap.spaceId, 'chronoai-lobby');
  assert.equal(snap.entities.length, 765);
  const mapping = bytes(join(dir, 'files.json'));
  const files = JSON.parse(mapping);
  for (const [h, file] of Object.entries(files)) {
    assert.match(h, /^[a-f0-9]{64}$/);
    assert(!isAbsolute(file));
    const path = realpathSync(resolve(root, file));
    assert(path.startsWith(root + sep), file);
    if (assets.get(h)?.path === path) continue;
    const buf = bytes(path);
    assert.equal(sha(buf), h, file);
    assets.set(h, { path, buf });
  }
  const ids = new Set(),
    models = new Set(),
    foliage = [],
    materials = {};
  let modelEntities = 0;
  for (const { id, body, hash: h } of snap.entities) {
    assert.equal(body.entityId, id);
    assert(!ids.has(id));
    ids.add(id);
    assert(verifyEntityRecordHash(snap.spaceId, body, h), id);
    if (!body.assetHash) continue;
    modelEntities++;
    const asset = files[body.assetHash];
    assert(asset, id);
    models.add(body.assetHash);
    const leaves = body.props?.foliageMaterials ?? [];
    if (!leaves.length && !Object.values(keys).includes(id) && !summary.results?.[id]) continue;
    const { buf } = assets.get(body.assetHash);
    assert.equal(buf.toString('ascii', 0, 4), 'glTF', id);
    assert.equal(buf.readUInt32LE(8), buf.length);
    const g = JSON.parse(buf.toString('utf8', 20, 20 + buf.readUInt32LE(12)));
    const tri = g.meshes
      .flatMap((m) => m.primitives)
      .reduce((sum, p) => {
        assert.equal(p.mode ?? 4, 4);
        return sum + g.accessors[p.indices ?? p.attributes.POSITION].count / 3;
      }, 0);
    const target = summary.results?.[id];
    if (target) {
      assert.equal(target.hash, body.assetHash);
      assert.equal(target.bytes, buf.length);
      assert.equal(target.triangles, tri);
    }
    const slots = g.materials.map((m) => ({
      name: m.name,
      alpha: m.alphaMode ?? 'OPAQUE',
      cutoff: m.alphaCutoff ?? 0.5,
      color: !!m.pbrMetallicRoughness?.baseColorTexture,
      normal: !!m.normalTexture,
      roughness: !!m.pbrMetallicRoughness?.metallicRoughnessTexture,
      ao: !!m.occlusionTexture,
    }));
    for (const name of leaves) {
      const slot = slots.find((m) => m.name === name);
      assert(slot?.color && slot.alpha === 'MASK', id + ' ' + name);
      foliage.push({ id, ...slot });
    }
    if (Object.values(keys).includes(id) || (dir === street && target))
      materials[id] = { hash: body.assetHash, bytes: buf.length, triangles: tri, slots };
  }
  assert.equal(modelEntities, 507);
  return {
    snap,
    models,
    files,
    info: {
      sha: hash,
      summary: sha(summaryBytes),
      mapping: sha(mapping),
      seq: snap.seq,
      entities: ids.size,
      modelEntities,
      uniqueModels: models.size,
      files: Object.keys(files).length,
      materials,
      foliage,
      changes: summary.changes,
    },
  };
}

export function inputs(expected) {
  const assets = new Map();
  const manifest = read(join(root, '.scene-audit/manifest.json'));
  assert.equal(manifest.assets.length, 638);
  for (const entry of manifest.assets) {
    const path = realpathSync(resolve(root, entry.path));
    assert(
      path.startsWith(join(root, 'scenes/marina-bay/assets') + sep) ||
        path.startsWith(join(root, '.scene-audit/assets') + sep),
      entry.path,
    );
    const buf = bytes(path);
    assert.equal(buf.length, entry.bytes, entry.path);
    assert.equal(sha(buf), entry.hash, entry.path);
    assets.set(entry.hash, { path, buf });
  }
  const old = version(upgrade, previous, assets);
  const next = expected ? version(street, expected, assets) : null;
  const archived = read(join(upgrade, 'upgraded-frames.json'));
  assert.equal(archived.source, previous);
  const references = {};
  for (const [key, [eye, target]] of Object.entries(poses)) {
    const f = archived.frames[key];
    const b = bytes(join(upgrade, 'upgraded-' + key + '.png'));
    assert.equal(sha(b), f.sha256);
    assert(f.eye.every((n, i) => Math.abs(n - eye[i]) < 1e-6));
    assert.deepEqual(f.target, target);
    const im = image(b);
    assert.equal(im.width, 1280);
    assert.equal(im.height, 720);
    assert.equal(diff(im, im).changed, 0);
    references[key] = sha(b);
  }
  const info = { old: old.info, references };
  if (next) {
    info.street = next.info;
    const ids = (v) => v.snap.entities.map((e) => e.id).sort();
    assert.deepEqual(ids(old), ids(next));
    const byId = new Map(old.snap.entities.map((e) => [e.id, e]));
    info.changed = next.snap.entities
      .filter((e) => byId.get(e.id).hash !== e.hash)
      .map(({ id, body }) => {
        const before = byId.get(id).body;
        return {
          id,
          model: before.assetHash !== body.assetHash,
          props: [
            ...new Set([...Object.keys(body.props ?? {}), ...Object.keys(before.props ?? {})]),
          ].filter((k) => JSON.stringify(body.props?.[k]) !== JSON.stringify(before.props?.[k])),
        };
      });
    assert.equal(info.changed.length, next.info.changes);
    assert.deepEqual(
      info.changed.map((e) => e.id).sort(),
      ['bay.environment', ...Object.values(keys)].sort(),
    );
    const env = (s) => s.snap.entities.find((e) => e.id === 'bay.environment').body.props;
    assert(!env(old).streetDetail && env(next).streetDetail === 1);
    assert.equal(env(old).cityFinishes, 1);
    assert.equal(env(next).cityFinishes, 1);
    const summary = read(join(street, 'summary.json'));
    info.modelDelta = {};
    for (const [kind, id] of Object.entries(keys)) {
      const a = old.info.materials[id],
        b = next.info.materials[id];
      assert.equal(summary.results[id].source, a.hash);
      assert.notEqual(a.hash, b.hash);
      info.modelDelta[kind] = {
        id,
        bytes: b.bytes - a.bytes,
        triangles: b.triangles - a.triangles,
      };
    }
    assert.equal(next.info.foliage.length, old.info.foliage.length);
  }
  return { old, street: next, assets, info };
}
