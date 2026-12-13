import { Box3, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { initialView } from './camera';

describe('本地取景相机', () => {
  it.each([
    { min: [-7, -2, -1], max: [7, 2, 1] },
    { min: [0, 120, 3000], max: [0.004, 120.01, 3000.02] },
    { min: [405, -210, -560], max: [406, 4810, 260] },
  ])('包围盒位于画幅内，保留 GLB 原始坐标 $min 到 $max', ({ min, max }) => {
    const bounds = new Box3(new Vector3().fromArray(min), new Vector3().fromArray(max));
    const view = initialView(bounds, false);
    const camera = new PerspectiveCamera(view.fov, 16 / 9);
    camera.position.fromArray(view.position);
    camera.lookAt(new Vector3().fromArray(view.target));
    camera.updateMatrixWorld();
    expect(view.target).toEqual(bounds.getCenter(new Vector3()).toArray());
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const projected = new Vector3(x, y, z).project(camera);
          expect(Math.abs(projected.x)).toBeLessThan(1);
          expect(Math.abs(projected.y)).toBeLessThan(1);
        }
      }
    }
  });
});
