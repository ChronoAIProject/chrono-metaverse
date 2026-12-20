import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { expect, it } from 'vitest';
import { facadeSkylight } from './facadeSkylight';
import { GeoReference, tileCoordinates } from './geography';

const tile = { x: 8180, y: 8192, z: 14 };
const [longitude, latitude] = tileCoordinates(tile.x + 0.5, tile.y + 0.5, tile.z);
const reference = new GeoReference({ longitude, latitude, heading: 0, origin: [0, 0, 0] });

it('shades the lower facade facing a tall neighbour while the open facade and roof receive sky', () => {
  const row = new THREE.BoxGeometry(20, 80, 40).translate(0, 40, 0);
  const tower = new THREE.BoxGeometry(55, 100, 100).translate(55, 50, 0);
  const geometry = mergeGeometries([row, tower]);
  const visibility = facadeSkylight(geometry, reference, tile);
  const position = row.getAttribute('position');
  const normal = row.getAttribute('normal');
  const low: number[] = [],
    high: number[] = [];
  for (let i = 0; i < position.count; i++) {
    if (normal.getX(i) === 1) (position.getY(i) === 0 ? low : high).push(visibility.getX(i));
    if (normal.getX(i) === -1 || normal.getY(i) === 1) expect(visibility.getX(i)).toBe(1);
  }
  expect(low).toHaveLength(2);
  expect(Math.max(...low)).toBeLessThan(0.8);
  expect(Math.min(...high)).toBeGreaterThan(Math.max(...low));
  const isolated = facadeSkylight(row, reference, tile);
  expect(Array.from(isolated.array).every((v) => v === 255)).toBe(true);
});
