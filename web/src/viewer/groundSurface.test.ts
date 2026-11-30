import * as THREE from 'three';
import { expect, it } from 'vitest';
import { applyGroundSkyOcclusion, groundSurfaceMaterial } from './groundSurface';
import { skyRadiance } from './skyRadiance';

it('follows the calibrated panorama for paving through late loading and scene changes', () => {
  const scene = new THREE.Scene();
  const display = new THREE.Texture();
  display.mapping = THREE.EquirectangularReflectionMapping;
  scene.background = display;
  const pavers = groundSurfaceMaterial('pavers');
  const turf = groundSurfaceMaterial('turf');
  const occlusion = new THREE.Texture();
  applyGroundSkyOcclusion(pavers, occlusion, new THREE.Matrix3(), 0.7);
  const mesh = new THREE.Mesh();
  const camera = new THREE.PerspectiveCamera();
  const group = new THREE.Group();
  const render = () => {
    for (const material of [pavers, turf]) {
      material.onBeforeRender({} as THREE.WebGLRenderer, scene, camera, mesh.geometry, mesh, group);
    }
  };
  render();
  expect(pavers.envMap).toBeNull();
  const dryKey = pavers.customProgramCacheKey();
  const measured = new THREE.DataTexture();
  skyRadiance.set(display, measured);
  render();
  expect(pavers.envMap).toBe(measured);
  expect(pavers.customProgramCacheKey()).not.toBe(dryKey);
  expect(turf.envMap).toBeNull();
  const version = pavers.version;
  scene.backgroundRotation.y = 0.7;
  render();
  expect(pavers.envMapRotation.y).toBe(0.7);
  expect(pavers.version).toBe(version);
  scene.environment = new THREE.Texture();
  render();
  expect(pavers.envMap).toBeNull();
  expect(pavers.customProgramCacheKey()).toBe(dryKey);
  scene.environment = null;
  render();
  expect(pavers.envMap).toBe(measured);
  scene.background = new THREE.Color();
  render();
  expect(pavers.envMap).toBeNull();
  scene.background = display;
  const authored = new THREE.Texture();
  pavers.envMap = authored;
  render();
  expect(pavers.envMap).toBe(authored);
  expect(pavers.customProgramCacheKey()).toBe(dryKey);
  expect(dryKey).toContain('|ground-sky');
  occlusion.dispose();
  pavers.dispose();
  turf.dispose();
});
