import { Box3, BoxGeometry, Group, Mesh, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { frameScene, initialView } from './camera';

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

describe('在线空间取景', () => {
  function setup() {
    const member = new Group();
    member.userData.spaceId = 'office';
    member.add(new Mesh(new BoxGeometry(16, 3, 10)));
    const background = new Group();
    background.userData.background = true;
    background.add(new Mesh(new BoxGeometry(5000, 2, 3000)));
    member.add(background);
    const scene = new Group().add(member);
    return { member, scene };
  }

  it('入口镜头按成员实际世界矩阵旋转和平移', () => {
    const { member, scene } = setup();
    member.position.set(10, 1, 5);
    member.rotation.y = Math.PI / 2;
    member.userData.navigationCamera = { position: [1, 2, 3], target: [0, 1, 0] };
    const { initial } = frameScene(scene, false);
    expect(initial.position).toEqual([13, 3, expect.closeTo(4)]);
    expect(initial.target).toEqual([10, 2, 5]);
  });

  it('无效镜头用主体斜向俯拍，排除城市背景', () => {
    const { member, scene } = setup();
    member.userData.navigationCamera = { position: [0, 0, 0], target: [0, 0, 0] };
    const { bounds, full, initial } = frameScene(scene, false);
    expect(full.max.x).toBe(2500);
    expect(bounds.max.x).toBe(8);
    expect(initial.position[1]).toBeGreaterThan(bounds.max.y);
    const camera = new PerspectiveCamera(initial.fov, 16 / 9);
    camera.position.fromArray(initial.position);
    camera.lookAt(...initial.target);
    camera.updateMatrixWorld();
    for (const x of [-8, 8]) {
      for (const y of [-1.5, 1.5]) {
        for (const z of [-5, 5]) {
          const v = new Vector3(x, y, z).project(camera);
          expect(Math.max(Math.abs(v.x), Math.abs(v.y))).toBeLessThan(1);
        }
      }
    }
  });

  it('只剩背景时使用完整范围，示例和普通 GLB 保持原构图', () => {
    const { member, scene } = setup();
    member.userData.background = true;
    const { bounds, full } = frameScene(scene, false);
    expect(bounds).toEqual(full);
    expect(frameScene(scene, true).initial).toEqual(initialView(full, true));
    delete member.userData.spaceId;
    expect(frameScene(scene, false).initial).toEqual(initialView(full, false));
  });
});
