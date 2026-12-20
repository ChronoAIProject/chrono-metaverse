import * as THREE from 'three';
import { expect, it } from 'vitest';
import { placePoint } from '../core/scene';
import { canopyWindField, expandCanopyBounds } from './canopyWind';

it('places the wind direction and root plane with their member', () => {
  const placement = { rotation: 90, offset: [4, 7, -3] } as const;
  const field = canopyWindField(0, -60, placement)!;
  expect(field.x).toBeCloseTo(1);
  expect(field.z).toBeCloseTo(0);
  expect(field.y).toBe(placePoint(placement, [0, -60, 0])[1]);
  expect(canopyWindField(undefined, 0, placement)).toBeUndefined();
});

it('retains bending branches at the frustum edge after a quantized model is fitted', () => {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
  const mesh = new THREE.Mesh(geometry);
  expandCanopyBounds(mesh);
  mesh.position.set(1.15, 0, 0);
  mesh.scale.setScalar(0.002);
  mesh.updateMatrixWorld();
  const frustum = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4());
  expect(frustum.intersectsObject(mesh)).toBe(true);
  mesh.position.x = 1.23;
  mesh.updateMatrixWorld();
  expect(frustum.intersectsObject(mesh)).toBe(false);
  expect(geometry.boundingSphere!.radius).toBe(0);
});
