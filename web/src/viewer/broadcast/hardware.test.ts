import { Group } from 'three';
import { GLTFLoader, type GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { expect, it, vi } from 'vitest';
import { EquipmentModels } from './hardware';

it.each([1, 2])('共享设备资源遇到 %i 次临时 503 后补齐全部实例', async (failures) => {
  vi.useFakeTimers();
  const load = vi.spyOn(GLTFLoader.prototype, 'loadAsync');
  const failure = Object.assign(new Error('temporary outage'), {
    response: new Response(null, { status: 503 }),
  });
  for (let i = 0; i < failures; i++) load.mockRejectedValueOnce(failure);
  load.mockResolvedValue({ scene: new Group() } as GLTF);
  const models = new EquipmentModels(() => undefined);
  try {
    const first = new Group();
    const second = new Group();
    models.attach('cameraDrone', first);
    models.attach('cameraDrone', second);
    await vi.runAllTimersAsync();
    expect(load).toHaveBeenCalledTimes(failures + 1);
    expect(first.children).toHaveLength(1);
    expect(second.children).toHaveLength(1);
    expect(first.children[0]).not.toBe(second.children[0]);
  } finally {
    models.dispose();
    load.mockRestore();
    vi.useRealTimers();
  }
});
