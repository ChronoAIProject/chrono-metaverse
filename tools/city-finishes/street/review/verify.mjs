import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync as bytes } from 'node:fs';
import { inputs } from './inputs.mjs';
import { image, diff, visibility, read, here, save, sha, poseNames } from './pixels.mjs';

const mode = process.argv[2] ?? 'all';
const modes = mode === 'all' ? ['visual', 'fault', 'perf', 'replay'] : ['visual'];
const reports = Object.fromEntries(
  modes.map((name) => [name, read(join(here, name + '-report.json'))]),
);
const { visual, fault, perf, replay } = reports;
const { info } = inputs(visual.info.street.sha);
assert.deepEqual(info, visual.info);
const files = new Set();
let controls = 0;
function load(mode, meta) {
  const file = join(here, mode, meta.file);
  const buffer = bytes(file);
  assert.equal(sha(buffer), meta.sha, file);
  files.add(file);
  return image(buffer);
}
const take = (report, device, name) =>
  report.runs.find((r) => r.device === device && r.name === name);
const devices = ['desktop', 'mobile'];
const versions = ['old', 'street'];
const results = {
  old: info.old.sha,
  street: info.street.sha,
  changed: info.changed,
  geometry: info.modelDelta,
  browser: visual.browser,
  entry: visual.entry,
  modelCount: info.street.modelEntities,
  foliage: info.street.foliage.length,
  summary: {},
  images: {},
  timings: {},
  notes: [],
};
for (const [name, r] of Object.entries(reports)) {
  assert(r.passed, name);
  assert.equal(r.mode, name);
  assert.equal(r.entry, visual.entry);
  assert.equal(r.browser, visual.browser);
  assert.deepEqual(r.info, info);
  assert.deepEqual(r.poses, visual.poses);
  assert.equal(r.runs.length, 4);
  results.summary[name] = [];
  for (const device of devices)
    for (const version of versions) {
      const run = take(r, device, version);
      assert.deepEqual(run.errors, []);
      assert.deepEqual(run.resources.errors, []);
      assert.equal(run.init.records, 765);
      assert.equal(run.init.models, 507);
      const frames = Object.values(run.frames);
      assert.equal(frames.length, name === 'perf' ? 4 : 6);
      const range = (k) => [Math.min(...k), Math.max(...k)];
      const counts = {
        version,
        device,
        used: run.used.length,
        http: run.http,
        injected: run.injected,
        renderer: run.init.renderer,
        three: run.init.three,
        readyMs: run.init.readyMs,
        buildMs: run.init.buildMs,
        memory: run.resources.memory,
        programs: run.resources.programs,
        mapFailed: range(frames.map((f) => +f.layers.map.mapFailed)),
        parents: range(frames.map((f) => f.layers.parents)),
        mapMissing: frames.reduce((n, f) => n + f.layers.missing, 0),
        frames: frames.length,
      };
      results.summary[name].push(counts);
      for (const f of frames) {
        assert.equal(f.layers.missing, 0);
        assert.equal(f.layers.map.mapReady, 'true');
        assert.equal(f.layers.map.mapPending, '0');
        if (name === 'perf') continue;
        if (name !== 'visual') load(name, f.image);
        assert.equal(f.materials.ao.length, 24);
        for (const c of Object.values(f.controls)) {
          assert.equal(c.restored.changed, 0);
          if (c.image && name !== 'visual') load(name, c.image);
          controls++;
        }
        if (version === 'street' && name === 'visual') {
          assert(f.controls.newFront?.count);
          assert(f.controls.vergeLitter?.count);
          assert(f.controls.treeBeds?.count);
        }
      }
    }
}
const fraction = (d) => +((d.strong * 100) / d.pixels).toFixed(4);
const metrics = (d) => ({
  pixels: d.pixels,
  changed: d.changed,
  strong: d.strong,
  percent: d.pixels ? fraction(d) : null,
  mae: d.mae,
});
const mask = (a, c) =>
  c?.image ? visibility(a, load('visual', c.image)) : new Uint8Array(a.width * a.height);
for (const device of devices) {
  const visible = new Set();
  for (const key of poseNames) {
    const tag = device + '-' + key;
    const [old, street] = versions.map((v) => take(visual, device, v).frames[key]);
    assert.deepEqual(old.camera, street.camera);
    assert.deepEqual(old.layers.tileKeys, street.layers.tileKeys);
    const a = load('visual', old.image),
      b = load('visual', street.image);
    const delta = diff(a, b);
    assert(delta.opaque > 0.95 * delta.pixels, tag);
    const img = (results.images[tag] = {
      delta,
      ...metrics(delta),
      masks: {},
      calls: [old.calls, street.calls],
      triangles: [old.triangles, street.triangles],
      archive: old.archive && metrics(old.archive),
    });
    if (delta.strong === 0) results.notes.push([tag, '全幅无通道差超过8的像素']);
    for (const [group, ctrl] of Object.entries(street.controls)) {
      const x = mask(a, old.controls[group]),
        y = mask(b, ctrl);
      const affected = y.slice();
      for (let i = 0; i < x.length; i++) affected[i] |= x[i];
      const stats = metrics(diff(a, b, affected));
      img.masks[group] = {
        ...stats,
        old: old.controls[group]?.hidden.strong ?? 0,
        street: ctrl.hidden.strong,
      };
      if (ctrl.hidden.strong > 100) visible.add(group);
    }
    if (fault) {
      img.fault = {};
      for (const [i, v] of versions.entries()) {
        const f = take(fault, device, v).frames[key];
        assert.deepEqual(f.camera, street.camera);
        img.fault[v] = {
          ...metrics(diff(i ? b : a, load('fault', f.image))),
          parents: f.layers.parents,
          normalParents: (i ? street : old).layers.parents,
          groundControl: f.controls.ground?.hidden.strong,
        };
      }
    }
    if (replay) {
      const [c, d] = versions.map((v) => load('replay', take(replay, device, v).frames[key].image));
      const aa = diff(a, c),
        bb = diff(b, d);
      const stable = new Uint8Array(a.width * a.height);
      for (let i = 0; i < stable.length; i++)
        stable[i] = +(
          a.data.readUInt32LE(i * 4) === c.data.readUInt32LE(i * 4) &&
          b.data.readUInt32LE(i * 4) === d.data.readUInt32LE(i * 4)
        );
      img.replay = { old: metrics(aa), street: metrics(bb), stable: metrics(diff(a, b, stable)) };
      if (aa.changed || bb.changed) results.notes.push([tag, '重放漂移', aa.changed, bb.changed]);
    }
    console.log(
      tag,
      img.percent,
      img.strong,
      '稳定差异',
      img.replay?.stable.strong,
      '故障差异',
      img.fault?.street.strong,
    );
  }
  for (const k of [
    'streetTree',
    'leaves',
    'road',
    'pavement',
    'frontage',
    'newFront',
    'blocks',
    'shore',
  ])
    assert(visible.has(k), device + ' 未见 ' + k);
  for (const k of ['vergeLitter', 'treeBeds'])
    if (!visible.has(k)) results.notes.push([device, k, '隐藏影响未超过100个像素']);
  if (!perf) continue;
  for (const k of Object.keys(perf.routes)) {
    const [a, b] = versions.map((v) => take(perf, device, v).frames[k].runtime);
    const metrics = (t) => ({
      samples: t.samples.length,
      fps: t.fps,
      p95: t.frameMs.p95,
      mean: t.frameMs.mean,
      cpuP95: t.cpuMs.p95,
      cpuMean: t.cpuMs.mean,
      calls: t.calls.mean,
      triangles: t.triangles.mean,
      pending: t.pending,
      ready: t.ready,
      first: t.samples.at(0).eye,
      last: t.samples.at(-1).eye,
    });
    assert.equal(a.samples.length, 120);
    assert.equal(b.samples.length, 120);
    assert(a.fps > 0 && b.fps > 0 && a.frameMs.p95 > 0 && b.frameMs.p95 > 0);
    const tag = device + '-' + k;
    results.timings[tag] = {
      old: metrics(a),
      street: metrics(b),
      deltaMs: b.frameMs.p95 - a.frameMs.p95,
      deltaCpu: b.cpuMs.p95 - a.cpuMs.p95,
    };
    console.log(
      tag,
      '帧间隔 P95',
      a.frameMs.p95.toFixed(2),
      b.frameMs.p95.toFixed(2),
      'CPU P95',
      a.cpuMs.p95.toFixed(2),
      b.cpuMs.p95.toFixed(2),
    );
  }
}
results.savedPNGs = files.size;
results.controls = controls;
save(mode === 'all' ? 'report' : 'visual-comparison', results);
console.log(results.controls, results.savedPNGs, results.notes);
