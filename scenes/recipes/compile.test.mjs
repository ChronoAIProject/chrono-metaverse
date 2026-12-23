import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as kit from '../../sdk/typescript/dist/index.js';
import { compileRecipe } from './compile.ts';
import { planChanges, operations, rollback } from './changes.ts';
import { editScene } from '../marina-bay/build/edit.ts';
import build from '../marina-bay/build/main.ts';

const template = kit.template('lamp', kit.box([1, 1, 1]));
const line = {
  kind: 'repeat',
  template: 'lamp',
  id: 'lamp-{n}',
  points: [
    [0, 0, 0],
    [0, 0, 2],
    [2, 0, 2],
  ],
  spacing: 1,
  align: true,
};
const base = { entities: [template] };
const compile = (...items) => compileRecipe({ version: 1, items }, base, kit);

test('路径转角、朝向与显式点位', () => {
  const items = compile(line);
  assert.equal(items.length, 5);
  assert.deepEqual(items[3].shape.transform.position, [1, 0, 2]);
  assert.equal(items[3].shape.transform.yaw, 90);
  const points = [
    [5, 6, 7],
    [8, 9, 10],
  ];
  assert.deepEqual(
    compile({ kind: 'scatter', points, template: 'lamp', id: 's-{n}' }).map(
      (x) => x.shape.transform.position,
    ),
    points,
  );
});

test('错误输入与越界批次整批失败', () => {
  for (const override of [
    { kind: 'code' },
    { template: 'absent' },
    { points: [] },
    {
      points: [
        [0, 0, 0],
        [0, 0, 0],
      ],
    },
    {
      points: [
        [NaN, 0, 0],
        [1, 2, 3],
      ],
    },
    { spacing: 0 },
    { spacing: 1e-6 },
    { spacing: Infinity },
    { start: 0.5 },
    { id: 'no-counter' },
    { digits: 200 },
    { unknown: 1 },
  ])
    assert.throws(() => compile({ ...line, ...override }));
  assert.throws(() => compile(line, line), /重复/);
  assert.throws(() => compileRecipe({ version: 2, items: [] }, base, kit));
  assert.throws(() => editScene(base, kit, 'office', { version: 1, before: {} }));
});

test('空编辑兼容旧空间，不读取不存在的天空或室内模板', () => {
  const old = { entities: [{ entityId: 'bay.manual' }] };
  assert.deepEqual(build(old, kit).ops, []);
  assert.deepEqual(editScene(old, kit, 'office').ops, []);
});

test('手工字段保留、重放幂等、反向恢复和冲突', () => {
  const old = compile(line);
  const next = compile({ ...line, spacing: 2 });
  const live = structuredClone(old);
  live[1].props = { note: '保留' };
  const changes = planChanges(live, old, next);
  const updated = changes.filter((x) => x.after).map((x) => x.after);
  const result = [live[0], ...updated];
  assert.equal(updated[0].props.note, '保留');
  assert.equal(operations(changes, kit).filter((x) => x.op === 'removeEntity').length, 2);
  assert.deepEqual(planChanges(result, old, next), []);
  assert.deepEqual(
    rollback(result, changes).map((x) => x.after),
    live.slice(1).reverse(),
  );
  assert.throws(() => rollback([...result, old.at(-1)], changes), /回滚冲突/);
  live[1].shape.transform.position[2] = 0.123;
  assert.throws(() => planChanges(live, old, next), /冲突/);
  assert.throws(() => planChanges([{ ...old[0], label: '占用' }], [], old), /冲突/);
  assert.throws(() => planChanges([{ ...old[0], layer: 'rebuilt' }], old, []), /扩展层/);
  assert.throws(() => planChanges([{ ...old[0], props: { note: '拒绝删除' } }], old, []), /冲突/);
});

test('环境保留贴图和其他参数，禁止删除、越界与任意属性注入', () => {
  const env = {
    entityId: 'sky',
    layer: 'ext',
    props: { environment: { version: 1, sky: { yaw: 1, texture: '保留' } } },
  };
  const sky = (values) =>
    compileRecipe(
      { version: 1, items: [{ kind: 'environment', id: 'sky', sky: values }] },
      { entities: [env] },
      kit,
    );
  assert.deepEqual(sky({ yaw: 0 })[0].props.environment.sky, { yaw: 0, texture: '保留' });
  assert.throws(() => sky({ yaw: 361 }));
  assert.throws(() => sky({ texture: '替换' }));
  assert.throws(() => planChanges([env], [env], []), /增删环境/);
  assert.throws(() => planChanges([env], sky({ yaw: 0 }), sky({ yaw: 2 })), /冲突/);
});

test('批量生成上限及确定性', () => {
  const large = {
    ...line,
    points: [
      [0, 0, 0],
      [0, 0, 4095],
    ],
  };
  const started = performance.now();
  const list = compile(large);
  console.log('4096 个实例耗时（毫秒）', performance.now() - started);
  assert.equal(list.length, 4096);
  assert.deepEqual(compile(large), list);
  assert.throws(() => compile(large, line), /过多/);
});
