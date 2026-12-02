import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { LocalSunShadow } from './localSunShadow';

it('only redraws for visible receivers and projects every end of the bridge into the local map', () => {
  const detail = new LocalSunShadow();
  const scene = new THREE.Scene();
  const view = new THREE.PerspectiveCamera();
  const sun = new THREE.DirectionalLight();
  sun.position.set(40, 110, 65);
  sun.shadow.camera.right = 360;
  const deck = new THREE.Mesh(new THREE.BoxGeometry(405, 8, 17), new THREE.MeshStandardMaterial());
  deck.rotation.y = 0.26;
  deck.position.set(180, 5, 60);
  scene.add(deck);
  scene.updateMatrixWorld();
  detail.apply(deck.material);
  detail.add(deck);
  const draw = vi.fn((lights: THREE.DirectionalLight[]) => {
    const tile = lights[0]!;
    tile.shadow.updateMatrices(tile);
    const points = deck.geometry.getAttribute('position');
    for (let i = 0; i < points.count; i++) {
      const uv = new THREE.Vector3()
        .fromBufferAttribute(points, i)
        .applyMatrix4(deck.matrixWorld)
        .applyMatrix4(tile.shadow.matrix);
      expect(uv.x).toBeGreaterThan(0);
      expect(uv.x).toBeLessThan(1);
      expect(uv.y).toBeGreaterThan(0);
      expect(uv.y).toBeLessThan(1);
    }
    tile.shadow.map = new THREE.WebGLRenderTarget(2048, 2048);
  });
  const renderer = {
    capabilities: { maxTextureSize: 4096 },
    shadowMap: { enabled: true, type: THREE.PCFShadowMap, render: draw, needsUpdate: false },
  } as unknown as THREE.WebGLRenderer;
  const render = (camera: THREE.Camera) =>
    deck.material.onBeforeRender(
      renderer,
      scene,
      camera,
      deck.geometry,
      deck,
      null as unknown as THREE.Group,
    );
  detail.beginFrame(sun, view, false);
  render(view);
  detail.beginFrame(sun, view, true);
  render(new THREE.PerspectiveCamera());
  expect(draw).not.toHaveBeenCalled();
  render(view);
  render(view);
  expect(draw).toHaveBeenCalledTimes(1);
  expect(renderer.shadowMap.needsUpdate).toBe(false);
  detail.reset();
  render(view);
  expect(draw).toHaveBeenCalledTimes(1);
});
