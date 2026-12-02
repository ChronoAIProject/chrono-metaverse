import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { CitySun } from './citySun';

it('keeps the theatre and its cast shadow inside the map from the lawn overlook', () => {
  const sun = new CitySun();
  const key = new THREE.DirectionalLight();
  key.position.set(0.554393, 0.741672, 0.377586);
  sun.setLight(key);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const eye = new THREE.Vector3(363.63, -8.301, 645.217);
  const focus = new THREE.Vector3(565.034, -53.324, 721.381);
  sun.update(renderer, eye, focus, false);
  key.updateMatrixWorld();
  key.shadow.updateMatrices(key);
  for (const ground of [focus, new THREE.Vector3(522.1, -59.9, 723.1)]) {
    const projected = ground.clone().applyMatrix4(key.shadow.matrix);
    expect(Math.min(projected.x, projected.y)).toBeGreaterThan(0.01);
    expect(Math.max(projected.x, projected.y)).toBeLessThan(0.99);
  }
  expect(key.shadow.mapSize.toArray()).toEqual([2048, 2048]);
});

it('keeps shadow texels aligned across camera tracking steps at each resolution', () => {
  const sun = new CitySun();
  const key = new THREE.DirectionalLight();
  key.position.set(0.554, 0.742, 0.378);
  sun.setLight(key);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const landmark = new THREE.Vector3(410, -55, 625);
  const pixelAt = (offset: number, distance: number) => {
    const focus = landmark.clone();
    focus.z += offset;
    const eye = focus.clone();
    eye.x -= distance;
    sun.update(renderer, eye, focus, false);
    key.updateMatrixWorld();
    key.shadow.updateMatrices(key);
    const uv = landmark.clone().applyMatrix4(key.shadow.matrix);
    return new THREE.Vector2(uv.x, uv.y).multiply(key.shadow.mapSize);
  };
  for (const distance of [30, 150, 320, 650]) {
    const a = pixelAt(0, distance);
    const movement = pixelAt(27, distance).sub(a);
    expect(movement.length()).toBeGreaterThan(1);
    expect(movement.x).toBeCloseTo(Math.round(movement.x), 6);
    expect(movement.y).toBeCloseTo(Math.round(movement.y), 6);
  }
});

it('extends the sun map to neighbouring buildings in a wide view and preserves the walking resolution', () => {
  const lighting = new CitySun();
  const light = new THREE.DirectionalLight();
  light.position.set(-0.67, 0.68, 0.29);
  lighting.setLight(light);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const focus = new THREE.Vector3(100, 10, 50);
  lighting.update(renderer, focus.clone().add(new THREE.Vector3(0, 0, 655)), focus, false);
  light.updateMatrixWorld();
  light.shadow.updateMatrices(light);
  const neighbour = focus
    .clone()
    .add(new THREE.Vector3(0, 65, -570))
    .applyMatrix4(light.shadow.matrix);
  expect(neighbour.toArray().every((value) => value >= 0 && value <= 1)).toBe(true);
  lighting.update(renderer, focus.clone().add(new THREE.Vector3(5, 0, 0)), focus, false);
  expect(light.shadow.camera.right).toBe(40);
});

it('keeps hysteresis while walking and reframes a distant camera cut like a fresh view', () => {
  const sun = new CitySun();
  const key = new THREE.DirectionalLight();
  key.position.set(0.55, 0.74, 0.38);
  sun.setLight(key);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const pose = (x: number, distance: number) => {
    const target = new THREE.Vector3(x, 0, 0);
    sun.update(renderer, new THREE.Vector3(x, 0, distance), target, false);
    return key.shadow.camera.right;
  };
  expect(pose(0, 160)).toBe(112);
  expect(pose(1, 265)).toBe(112);
  expect(pose(900, 265)).toBe(360);
  sun.setLight(key);
  expect(pose(900, 265)).toBe(360);
});

it('refreshes a stationary near canopy shadow while retaining the distant shadow cadence', () => {
  const clock = vi.spyOn(performance, 'now');
  try {
    for (const [distance, canopyX, redraw] of [
      [30, 0, true],
      [30, 1000, false],
      [30, undefined, false],
      [800, 0, false],
    ] as const) {
      const sun = new CitySun();
      const light = new THREE.DirectionalLight();
      sun.setLight(light);
      const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
      const eye = new THREE.Vector3(0, 0, distance),
        focus = new THREE.Vector3();
      const animated =
        canopyX === undefined
          ? undefined
          : [
              new THREE.Box3(
                new THREE.Vector3(canopyX - 2, 0, -2),
                new THREE.Vector3(canopyX + 2, 10, 2),
              ),
            ];
      clock.mockReturnValue(1000);
      sun.update(renderer, eye, focus, false, animated);
      light.updateMatrixWorld();
      light.shadow.updateMatrices(light);
      light.shadow.needsUpdate = false;
      clock.mockReturnValue(1099);
      sun.update(renderer, eye, focus, false, animated);
      expect(light.shadow.needsUpdate).toBe(false);
      clock.mockReturnValue(1100);
      sun.update(renderer, eye, focus, false, animated);
      expect(light.shadow.needsUpdate).toBe(redraw);
    }
  } finally {
    clock.mockRestore();
  }
});

it('covers the visible ground beneath a high overlook with a floating orbit target', () => {
  const sun = new CitySun();
  const light = new THREE.DirectionalLight();
  light.position.set(0.55, 0.74, 0.38);
  sun.setLight(light);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const eye = new THREE.Vector3(-567, 138, 632);
  const focus = new THREE.Vector3(-663, 116, 677);
  const groundY = -60;
  const hit = focus
    .clone()
    .addScaledVector(focus.clone().sub(eye), (focus.y - groundY) / (eye.y - focus.y));
  const original = focus.clone();
  sun.update(renderer, eye, focus, false, undefined, groundY);
  light.updateMatrixWorld();
  light.shadow.updateMatrices(light);
  expect(light.shadow.getFrustum().containsPoint(hit)).toBe(true);
  expect(light.shadow.getFrustum().containsPoint(focus)).toBe(true);
  expect(light.target.position.distanceTo(hit)).toBeLessThan(50);
  expect(focus).toEqual(original);
});

it('keeps a level skyline view and a ground-level walking view on their orbit targets', () => {
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  for (const [eye, focus] of [
    [new THREE.Vector3(0, 170, 0), new THREE.Vector3(100, 169.9, 0)],
    [new THREE.Vector3(0, 2, 0), new THREE.Vector3(5, 1, 0)],
    [new THREE.Vector3(0, 80, 0), new THREE.Vector3(120, 0, 0)],
  ] as const) {
    const centers = [undefined, 0].map((groundY) => {
      const sun = new CitySun();
      const light = new THREE.DirectionalLight();
      light.position.set(0.55, 0.74, 0.38);
      sun.setLight(light);
      sun.update(renderer, eye, focus, false, undefined, groundY);
      return light.target.position;
    });
    expect(centers[0]).toEqual(centers[1]);
  }
});

it('covers the ground across a wide city overlook and returns to the bay map at street level', () => {
  const lighting = new CitySun();
  const light = new THREE.DirectionalLight();
  light.position.set(0.55, 0.74, 0.38);
  lighting.setLight(light);
  const renderer = { shadowMap: {} } as THREE.WebGLRenderer;
  const focus = new THREE.Vector3();
  lighting.update(
    renderer,
    new THREE.Vector3(0, 340, 1520),
    focus,
    false,
    undefined,
    0,
    false,
    0.88,
  );
  light.updateMatrixWorld();
  light.shadow.updateMatrices(light);
  const farDownSun = light.position.clone().normalize().multiplyScalar(-1200);
  for (const point of [new THREE.Vector3(1100, 120, 0), farDownSun]) {
    expect(light.shadow.getFrustum().containsPoint(point)).toBe(true);
  }
  lighting.update(renderer, new THREE.Vector3(0, 4, 1520), focus, false, undefined, 0, false, 0.88);
  expect(light.shadow.camera.right).toBe(760);
  expect(light.shadow.camera.far).toBe(2100);
});

it('redraws a stationary wide shadow when the available sampling tier changes', () => {
  const sun = new CitySun();
  const light = new THREE.DirectionalLight();
  sun.setLight(light);
  light.shadow.map = new THREE.WebGLRenderTarget(2048, 2048);
  const renderer = {
    shadowMap: {},
    domElement: { width: 3840 },
    capabilities: { maxTextureSize: 8192 },
  } as THREE.WebGLRenderer;
  const eye = new THREE.Vector3(0, 0, 320);
  const update = (detail: boolean) =>
    sun.update(renderer, eye, new THREE.Vector3(), false, undefined, undefined, detail);
  update(false);
  light.shadow.needsUpdate = false;
  update(true);
  expect(light.shadow.mapSize.toArray()).toEqual([4096, 4096]);
  expect(light.shadow.map.width).toBe(4096);
  expect(light.shadow.needsUpdate).toBe(true);
  light.shadow.needsUpdate = false;
  update(false);
  expect(light.shadow.mapSize.toArray()).toEqual([2048, 2048]);
  expect(light.shadow.map.width).toBe(2048);
  expect(light.shadow.needsUpdate).toBe(true);
  light.shadow.dispose();
});
