import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createRequire } from 'node:module';

export const root = resolve(import.meta.dirname, '../../../..');
export const audit = join(root, '.scene-audit');
export const street = join(audit, 'street');
export const review = join(street, 'review');
export const upgrade = join(audit, 'upgrade');
export const here = review;
export const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const save = (name, value) =>
  writeFileSync(join(review, `${name}.json`), JSON.stringify(value, null, 2) + '\n');

const viewFile = join(root, 'tools/city-finishes/views.json');
const allViews = read(viewFile);
export const poseNames = ['avenue', 'arcade', 'crossing', 'terrace', 'neighbours', 'quay'];
export const poses = Object.fromEntries(poseNames.map((key) => [key, allViews[key]]));
assert.equal(Object.keys(poses).length, poseNames.length);

const { PNG } = createRequire(import.meta.url)(
  join(root, 'web/node_modules/playwright-core/lib/utilsBundle.js'),
);
export function image(bytes) {
  const png = PNG.sync.read(bytes);
  return { data: png.data, width: png.width, height: png.height };
}
export function diff(a, b, mask) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let changed = 0;
  let strong = 0;
  let max = 0;
  let total = 0;
  let opaque = 0;
  let minX = a.width;
  let minY = a.height;
  let maxX = -1;
  let maxY = -1;
  const grid = Array(16).fill(0);
  let pixels = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (mask && !mask[i / 4]) continue;
    pixels++;
    if (a.data[i + 3] === 255 && b.data[i + 3] === 255) opaque++;
    let d = 0;
    for (let j = i; j < i + 4; j++) {
      const value = Math.abs(a.data[j] - b.data[j]);
      d = Math.max(d, value);
      total += value;
    }
    max = Math.max(max, d);
    if (d) changed++;
    if (d <= 8) continue;
    strong++;
    const pixel = i / 4;
    const x = pixel % a.width;
    const y = Math.floor(pixel / a.width);
    grid[
      Math.min(3, Math.floor((y * 4) / a.height)) * 4 + Math.min(3, Math.floor((x * 4) / a.width))
    ]++;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return {
    width: a.width,
    height: a.height,
    pixels,
    opaque,
    changed,
    strong,
    max,
    mae: pixels ? total / (4 * pixels) : null,
    bounds: strong ? [minX, minY, maxX, maxY] : null,
    grid,
  };
}

export function visibility(a, b) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  const mask = new Uint8Array(a.width * a.height);
  for (let i = 0; i < a.data.length; i += 4) {
    for (let j = i; j < i + 4; j++)
      if (Math.abs(a.data[j] - b.data[j]) > 8) {
        mask[i / 4] = 1;
        break;
      }
  }
  return mask;
}
