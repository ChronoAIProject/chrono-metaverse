import { image, diff, visibility, upgrade } from './pixels.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

test('相同帧必须零差，三个像素变更只有一处超过 8，右下角坐标可复查', () => {
  const a = image(readFileSync(join(upgrade, 'upgraded-avenue.png')));
  const b = { ...a, data: Buffer.from(a.data) };
  assert.equal(diff(a, b).changed, 0);
  b.data[0] ^= 1;
  b.data[4 * 1280 + 4] ^= 8;
  b.data[b.data.length - 2] ^= 128;
  const mask = visibility(a, b);
  assert.equal(diff(a, b).strong, 1);
  assert.equal(diff(a, b).changed, 3);
  assert.equal(diff(a, b, mask).pixels, 1);
  assert.deepEqual(diff(a, b, mask).bounds, [1279, 719, 1279, 719]);
});
test('移动屏最末行、透明度和空遮罩', () => {
  const a = { width: 390, height: 844, data: Buffer.alloc(390 * 844 * 4, 255) };
  const b = { ...a, data: Buffer.from(a.data) };
  b.data[b.data.length - 1] = 0;
  const d = diff(a, b);
  assert.equal(d.strong, 1);
  assert.equal(d.opaque, d.pixels - 1);
  assert.equal(d.grid[15], 1);
  assert.deepEqual(d.bounds, [389, 843, 389, 843]);
  const empty = diff(a, b, visibility(a, a));
  assert.equal(empty.pixels, 0);
  assert.equal(empty.mae, null);
  assert.throws(() => diff(a, { ...b, width: 844, height: 390 }));
});
