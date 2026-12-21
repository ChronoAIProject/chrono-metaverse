import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  readdirSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { compileScene } from './scene.mjs';
import { importScene } from './import-scene.mjs';
import { entityRecordHash, contentHash } from '../../sdk/typescript/dist/index.js';
import { planChanges, rollback } from './changes.ts';
import { buildPackageEdit } from './edit-package.mjs';
import * as kit from '../../sdk/typescript/dist/index.js';

const src = fileURLToPath(new URL('../authoring/', import.meta.url));
const entry = join(src, 'index.json');
const original = compileScene(entry);
const bodies = (s) => s.entities.map((x) => x.body);
function folder(t) {
  const dir = mkdtempSync(resolve('.scene-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function fixture(t) {
  const dir = folder(t);
  for (const name of readdirSync(src)) copyFileSync(join(src, name), join(dir, name));
  function modify(name, fn) {
    const path = join(dir, name + '.json');
    const data = JSON.parse(readFileSync(path, 'utf8'));
    fn(data);
    writeFileSync(path, JSON.stringify(data));
  }
  return { dir, modify, build: () => compileScene(join(dir, 'index.json')) };
}
test('空目录编译与导入往返不依赖基线文件', (t) => {
  // 固定源自正式公开快照的规范 JSON 摘要，独立于作者数据和原文属性顺序。
  assert.equal(
    contentHash(original),
    '7aeac432fdd4d0b04eabf07a4127bce26754dc18609dfc8861be78b4e4b0dae7',
  );
  assert.equal(original.entities.length, 765);
  assert.equal(original.anchors.length, 1132);
  const dir = folder(t);
  const path = join(dir, 'authoring');
  const info = importScene(original, path);
  assert.deepEqual(info, { groups: 7, shapes: 35, materials: 120, models: 497 });
  const outDir = folder(t);
  const output = join(outDir, 'candidate.json');
  const compiler = fileURLToPath(new URL('scene.mjs', import.meta.url));
  execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=' + compiler,
      '--allow-fs-read=' + resolve(import.meta.dirname, '../../sdk/typescript'),
      '--allow-fs-read=' + path,
      '--allow-fs-read=' + outDir,
      '--allow-fs-write=' + outDir,
      compiler,
      join(path, 'index.json'),
      output,
    ],
    { cwd: dir },
  );
  assert.deepEqual(JSON.parse(readFileSync(output, 'utf8')), original);
  assert.throws(() => importScene(original, path), /EEXIST/);
  const corrupt = structuredClone(original);
  corrupt.entities[0].body.label = '已篡改';
  assert.throws(() => importScene(corrupt, join(dir, 'bad')), /无效记录/);
  assert.throws(
    () =>
      importScene(
        { ...original, anchors: [...original.anchors, original.anchors[0]] },
        join(dir, 'bad'),
      ),
    /锚点缺失或重复/,
  );
  assert.throws(
    () =>
      importScene(
        { ...original, entities: [...original.entities, original.entities[0]] },
        join(dir, 'bad'),
      ),
    /重复物件/,
  );
});

test('SDK 命令行构建、操作归档和反向构建在隔离空间完整往返', (t) => {
  const cwd = folder(t);
  const { dir, modify } = fixture(t);
  const save = (file, data) => writeFileSync(join(cwd, file + '.json'), JSON.stringify(data));
  const read = (file) => JSON.parse(readFileSync(join(cwd, file + '.json'), 'utf8'));
  const { spaceId, seq, regions, plots, anchors, palette } = original;
  const space = { spaceId, seq, regions, plots, name: '隔离演练' };
  save('metaverse', { spaceId, mode: 'nyxid', slug: 'chrono-metaverse' });
  save('space', space);
  save('anchors', anchors);
  save('palette', palette);
  save('entities', bodies(original));
  const cli = fileURLToPath(new URL('../../sdk/typescript/dist/cli.js', import.meta.url));
  const recovery = join(cwd, 'undo.json');
  function build(script) {
    execFileSync(
      process.execPath,
      [cli, 'build', '--plot', '', '--script', join(import.meta.dirname, script)],
      {
        cwd,
        env: {
          ...process.env,
          SCENE_BEFORE: entry,
          SCENE_AFTER: join(dir, 'index.json'),
          SCENE_RECOVERY: recovery,
        },
      },
    );
    return read('out/result');
  }
  modify('instances', (d) => {
    d['basket-01-mat'].label = '隔离演练修改';
  });
  const forward = build('edit-package.mjs');
  assert.deepEqual(
    forward.entityChanges.map((x) => x.id),
    ['basket-01-mat'],
  );
  execFileSync(process.execPath, [join(import.meta.dirname, 'recovery.mjs'), recovery], { cwd });
  save('space', { ...space, seq: seq + 1 });
  save('entities', forward.final.entities);
  const restored = build('recovery.mjs');
  assert.deepEqual(
    restored.entityChanges.map((x) => x.id),
    ['basket-01-mat'],
  );
  assert.deepEqual(restored.final.entities, bodies(original));
});
test('跨空间重新寻址，位置、机位和资源不变', () => {
  const scene = compileScene(entry, { spaceId: 'other-space' });
  assert.notEqual(scene.paletteHash, original.paletteHash);
  assert.equal(
    scene.palette.hash,
    contentHash({ blocks: scene.palette.blocks, spaceId: scene.spaceId }),
  );
  assert.deepEqual(bodies(scene), bodies(original));
  assert.deepEqual(scene.anchors, original.anchors);
  for (const [i, x] of scene.entities.entries()) {
    assert.notEqual(x.hash, original.entities[i].hash);
    assert.equal(x.hash, entityRecordHash(scene.spaceId, x.body));
  }
  assert.throws(() => compileScene(entry, { spaceId: '../path' }));
});
test('独立修改巡演与天空，仅目标变化，回滚还原', (t) => {
  const { modify, build } = fixture(t);
  modify('programs', (data) => {
    data['tide-arena.mirror'].broadcastTour.stops[0].holdMs += 500;
    data['bay.environment'].environment.sky.yaw += 1;
  });
  const next = build();
  const changes = planChanges(bodies(original), bodies(original), bodies(next));
  assert.deepEqual(
    changes.map((x) => x.id),
    ['bay.environment', 'tide-arena.mirror'],
  );
  const saved = new Map(next.entities.map((x) => [x.id, x.body]));
  for (const x of rollback(bodies(next), changes)) saved.set(x.id, x.after);
  assert.deepEqual([...saved.values()], bodies(original));
});
test('修改可复用材质后只有相关几何变化', (t) => {
  const { modify, build } = fixture(t);
  const scripts = JSON.parse(readFileSync(join(src, 'structures.json'), 'utf8'));
  const geo = JSON.parse(readFileSync(join(src, 'geometry.json'), 'utf8'));
  const finish = geo[scripts['bay.fullerton-quay.rail.1'].geometry].children[0].finish;
  modify('materials', (all) => {
    all[finish].metalness = 0.32;
  });
  const delta = planChanges(bodies(original), bodies(original), bodies(build()));
  assert.equal(delta.length, 92);
  assert.ok(delta.every((x) => x.id.startsWith('bay.fullerton-quay.rail.')));
});
test('物件新增、删除与人工冲突', (t) => {
  const { modify, build } = fixture(t);
  modify('instances', (d) => {
    d['new-mat'] = d['basket-01-mat'];
    delete d['basket-01-mat'];
  });
  const after = bodies(build());
  const before = bodies(original);
  assert.equal(planChanges(before, before, after).length, 2);
  const live = structuredClone(before);
  live[0].label = '已保留';
  assert.throws(() => planChanges(live, before, after), /冲突/);
});
test('引用、路径、层、调色板及行为故障在写出前失败', (t) => {
  for (const [name, change, why] of [
    ['index', (v) => (v.version = 2), /版本/],
    ['index', (v) => v.groups.push('../private.json'), /路径/],
    ['index', (v) => v.groups.push(v.groups[0]), /重复/],
    ['templates', (v) => delete v['basket-slot-mat'], /模板|template/],
    ['instances', (v) => (v['basket-01-mat'].anchorId = 'missing'), /锚点/],
    ['instances', (v) => (v['basket-01-mat'].geometry = 'unknown'), /缺少引用/],
    ['instances', (v) => (v['basket-01-mat'].layer = 'bad'), /layer|图层/],
    ['world', (v) => (v.palette.hash = 'bad'), /调色板/],
    ['programs', (v) => (v['tide-arena.mirror'].broadcastTour.initial = 'missing'), /机位/],
    [
      'programs',
      (v) => (v['tide-arena.mirror'].broadcastTour.stops[0].camera.eye = [2, 1]),
      /机位/,
    ],
    [
      'programs',
      (v) =>
        (v['tide-arena.mirror'].broadcastTour.stops[0].equipment = [
          { model: 'rocket', count: 257 },
        ]),
      /设备/,
    ],
  ]) {
    const { modify, build } = fixture(t);
    modify(name, change);
    assert.throws(build, why);
  }
  const { dir, build } = fixture(t);
  const path = join(dir, 'materials.json');
  unlinkSync(path);
  assert.throws(build, /ENOENT/);
  symlinkSync(join(src, 'materials.json'), path);
  assert.throws(build, /常规数据文件/);
});
test('整场编译耗时、重复性和跨次实例隔离', () => {
  const times = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    const next = compileScene(entry);
    times.push(performance.now() - start);
    assert.deepEqual(next, original);
    next.entities[0].body.label = '独立副本';
  }
  console.log('全场编译耗时中位数（毫秒）', times.sort((a, b) => a - b)[3]);
});

test('场景包转 SDK 操作只允许目标范围，保留手工新增属性', (t) => {
  const { modify, dir } = fixture(t);
  const path = join(dir, 'index.json');
  const base = {
    ...original,
    entities: structuredClone(bodies(original)),
    palette: original.palette.blocks,
    target: { scope: 'physical' },
  };
  base.entities[0].props.note = '保留';
  const edit = (state = base) => buildPackageEdit(state, kit, entry, path);
  assert.deepEqual(edit().ops, []);
  modify('instances', (d) => {
    d['basket-01-mat'].label = '新地垫';
  });
  const ops = edit().ops;
  assert.equal(ops.length, 1);
  assert.equal(ops[0].entity.props.note, '保留');
  assert.equal(ops[0].entity.label, '新地垫');
  assert.throws(() => edit({ ...base, spaceId: 'other' }), /空间/);
  assert.throws(() => edit({ ...base, seq: 1 }), /版本/);
  assert.throws(() => edit({ ...base, regions: [] }), /边界/);
  assert.throws(
    () => edit({ ...base, target: { scope: 'plot:marina-bay-exterior' } }),
    /范围|区域|越界|scope/,
  );
  base.entities[0].label = '人工改名';
  assert.throws(() => edit(), /冲突/);
  modify('anchors', (d) => {
    d['basket-01'].label = '改锚点';
  });
  assert.throws(() => edit(), /专用接口/);
});
