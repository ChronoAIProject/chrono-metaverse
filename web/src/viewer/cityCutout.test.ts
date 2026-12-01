import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import {
  applyCrownSkylight,
  cityCutout,
  crownSkylightForMaterial,
  matchCutoutShadow,
} from './cityCutout';

it('uses each draw group’s visible cutoff in its shadow pass', () => {
  const leaves = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.36 });
  const bark = new THREE.MeshStandardMaterial();
  cityCutout(leaves, 8);
  expect(leaves.map?.anisotropy).toBe(4);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), [bark, leaves]);
  const before = vi.fn();
  mesh.onBeforeShadow = before;
  matchCutoutShadow(mesh);

  const depth = new THREE.MeshDepthMaterial({ alphaTest: 0.5 });
  const draw = (index: number) =>
    mesh.onBeforeShadow(
      {} as THREE.WebGLRenderer,
      new THREE.Scene(),
      new THREE.Camera(),
      new THREE.Camera(),
      mesh.geometry,
      depth,
      // WebGLShadowMap passes a BufferGeometry group here.
      { materialIndex: index } as unknown as THREE.Group,
    );
  draw(0);
  expect(depth.alphaTest).toBe(0.5);
  draw(1);
  expect(depth.alphaTest).toBe(0.36);
  expect(before).toHaveBeenCalledTimes(2);
});

it('keeps legacy crown lighting and weights both atlas regions only on the named cutout', () => {
  const weights = [0.49, -0.01, 0.59, 0.14];
  expect(crownSkylightForMaterial('leaves', 'wood', weights)).toBe(false);
  expect(crownSkylightForMaterial('leaves', 'leaves', undefined)).toBe(true);
  expect(crownSkylightForMaterial('leaves', 'leaves', [0.49, -1, 0.59, 0.14])).toBe(true);
  const configured = crownSkylightForMaterial('leaves', 'leaves', weights);
  expect(configured).toEqual(weights);
  const leaves = new THREE.MeshStandardMaterial({ map: new THREE.Texture(), alphaTest: 0.4 });
  applyCrownSkylight(leaves, configured);
  const shader = {
    uniforms: {},
    fragmentShader: THREE.ShaderLib.physical.fragmentShader,
  } as Parameters<typeof leaves.onBeforeCompile>[0];
  leaves.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
  expect(shader.uniforms.crownNormalMoments?.value.toArray()).toEqual(weights);
  expect(shader.fragmentShader).toContain('vec3 evenSky =');
  expect(shader.fragmentShader).toContain('irradiance += evenSky + directionalSky');
  expect(shader.fragmentShader).toContain('directLight.color * meanCosine');
  expect(shader.fragmentShader).not.toContain(
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution );',
  );
});
