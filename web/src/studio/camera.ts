import { Box3, MathUtils, Vector3 } from 'three';
import type { Camera } from './bridge';

export function initialView(bounds: Box3, demo: boolean): Camera {
  const fov = 33;
  if (demo) return { position: [-3.3, 5, 10.65], target: [0, 0.85, 0], fov };
  // 用包围球对齐，不修改场景坐标。Blender 直接使用同一相机。
  const center = bounds.getCenter(new Vector3());
  const radius = bounds.getSize(new Vector3()).length() / 2;
  const distance = (1.06 * radius) / Math.sin(MathUtils.degToRad(fov / 2));
  const eye = new Vector3(-0.52, 0.65, 1).setLength(distance).add(center);
  return { position: eye.toArray(), target: center.toArray(), fov };
}
