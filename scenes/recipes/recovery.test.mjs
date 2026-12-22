import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as kit from '../../sdk/typescript/dist/index.js';
import { archive, restore } from './recovery.mjs';
import { editScene } from '../marina-bay/build/edit.ts';

test('SDK 从磁盘归档、恢复与防覆盖', async (t) => {
  const dir = mkdtempSync(resolve('.recipe-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name, value) => writeFileSync(resolve(dir, name), JSON.stringify(value));
  const read = (name) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
  const space = { spaceId: 'room', name: '室内', seq: 7, regions: [], plots: [] };
  const config = { spaceId: 'room' };
  const template = kit.template('chair', kit.box([1, 1, 1]));
  write('space.json', space);
  write('entities.json', [template]);
  const script = fileURLToPath(new URL('./recovery.mjs', import.meta.url));
  const edit = {
    version: 1,
    before: { version: 1, items: [] },
    after: {
      version: 1,
      items: [
        {
          kind: 'scatter',
          id: 'seat-{n}',
          template: 'chair',
          points: [
            [1, 0, 1],
            [2, 0, 2],
          ],
        },
      ],
    },
  };
  await kit.runBuild(dir, config, {
    script,
    loader: async () => (base, kit) => editScene(base, kit, 'office', edit),
  });
  const output = read('out/result.json');
  assert.equal(output.opCount, 2);
  assert.throws(() => archive(space, [template], { ...output, baseSeq: 1 }));
  assert.throws(() => archive(space, [template], { ...output, outside: [{}] }));
  assert.throws(() => archive(space, [template], { ...output, anchorChanges: [{}] }));
  const save = () =>
    execFileSync(process.execPath, [script, 'plan.json'], { cwd: dir, stdio: 'pipe' });
  save();
  assert.throws(save, /EEXIST/);
  write('space.json', { ...space, seq: 8 });
  write('entities.json', output.final.entities);
  const saved = read('plan.json');
  const base = { ...space, seq: 8, entities: output.final.entities, target: { scope: 'physical' } };
  assert.throws(() => restore({ ...base, target: { scope: 'plot:other' } }, kit, saved));
  const altered = structuredClone(base);
  altered.entities.find((x) => x.entityId === 'seat-1').label = '人工修改';
  assert.throws(() => restore(altered, kit, saved), /冲突/);
  const previous = process.env.SCENE_RECOVERY;
  try {
    process.env.SCENE_RECOVERY = resolve(dir, 'plan.json');
    await kit.runBuild(dir, config, { script });
  } finally {
    if (previous === undefined) delete process.env.SCENE_RECOVERY;
    else process.env.SCENE_RECOVERY = previous;
  }
  assert.deepEqual(read('out/result.json').final.entities, [template]);
});
