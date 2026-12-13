import { Box3, MathUtils, Mesh, Object3D, Vector3 } from 'three';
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

function point(value: unknown): value is [number, number, number] {
  return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}

function entry(member: Object3D): Camera | null {
  const saved = member.userData.navigationCamera;
  if (!point(saved?.position) || !point(saved?.target)) return null;
  const eye = new Vector3(...saved.position).applyMatrix4(member.matrixWorld);
  const target = new Vector3(...saved.target).applyMatrix4(member.matrixWorld);
  if (!(eye.distanceTo(target) > 1e-6)) return null;
  return { position: eye.toArray(), target: target.toArray(), fov: 55 };
}

/** 从房间上方斜向俯拍。将包围盒的八个角都放进画幅，长边尽量横向展开。 */
function overview(bounds: Box3): Camera {
  const fov = 44;
  const center = bounds.getCenter(new Vector3());
  const half = bounds.getSize(new Vector3()).multiplyScalar(0.5);
  const axis = (
    half.x > half.z ? new Vector3(-0.32, 1.6, 1) : new Vector3(-1, 1.6, 0.32)
  ).normalize();
  const right = new Vector3(0, 1, 0).cross(axis).normalize();
  const up = axis.clone().cross(right);
  const tangent = Math.tan(MathUtils.degToRad(fov / 2));
  let distance = 0;
  for (const x of [-half.x, half.x]) {
    for (const y of [-half.y, half.y]) {
      for (const z of [-half.z, half.z]) {
        const vertex = new Vector3(x, y, z);
        const span = Math.max(Math.abs(vertex.dot(up)), Math.abs(vertex.dot(right)) * (9 / 16));
        distance = Math.max(distance, vertex.dot(axis) + (1.08 * span) / tangent);
      }
    }
  }
  return {
    position: axis.multiplyScalar(distance).add(center).toArray(),
    target: center.toArray(),
    fov,
  };
}

export function frameScene(scene: Object3D, demo: boolean) {
  const full = new Box3().setFromObject(scene);
  const members = scene.children.filter((child) => typeof child.userData.spaceId === 'string');
  if (demo || !members.length) return { bounds: full, initial: initialView(full, demo), full };
  // 大范围城市背景保留在画面里，但不参与主体取景和阴影分辨率分配。
  const subject = new Box3();
  const visit = (node: Object3D) => {
    if (node.userData.background === true) return;
    if (node instanceof Mesh) {
      if (!node.geometry.boundingBox) node.geometry.computeBoundingBox();
      const box = node.geometry.boundingBox;
      if (box) subject.union(box.clone().applyMatrix4(node.matrixWorld));
    }
    node.children.forEach(visit);
  };
  members.forEach(visit);
  const bounds = subject.isEmpty() || subject.min.equals(subject.max) ? full : subject;
  const initial = members.map(entry).find((camera) => camera !== null) ?? overview(bounds);
  return { bounds, initial, full };
}
