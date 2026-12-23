import { expect, it } from 'vitest';
import * as THREE from 'three';
import { acceptsCityFinish, finishSlot, leafTransmission, photoFinish } from './cityFinishes';
import { cityModelAir } from './mapFacade';

function fragment(m: THREE.Material) {
  const state = { ...THREE.ShaderLib.standard, uniforms: {} };
  m.onBeforeCompile(
    state as Parameters<THREE.Material['onBeforeCompile']>[0],
    {} as THREE.WebGLRenderer,
  );
  return state.fragmentShader;
}

it('日间默认和纯调色叠加原始表面，专用风格优先', () => {
  expect(acceptsCityFinish()).toBe(true);
  expect(acceptsCityFinish({ tint: [0.8, 0.8, 0.8] })).toBe(true);
  expect(acceptsCityFinish({ tint: [1, 1, 1], roughness: 0.1 })).toBe(false);
  expect(acceptsCityFinish({ hologram: 'detail' })).toBe(false);
  expect(acceptsCityFinish({ stripTextures: true })).toBe(false);
  expect(acceptsCityFinish({ unlit: true })).toBe(false);
  expect(finishSlot(['gold', 'gold leaf'], 'gold')).toBe(true);
  for (const value of ['gold leaf', ['gold leaf'], {}, undefined])
    expect(finishSlot(value, 'gold')).toBe(false);
});

it('保留双面叶片裁切与已有大气，背光透过材质，独立缓存', () => {
  const m = new THREE.MeshStandardMaterial({
    alphaTest: 0.43,
    map: new THREE.Texture(),
    side: THREE.DoubleSide,
  });
  cityModelAir(m);
  const key = m.customProgramCacheKey();
  leafTransmission(m);
  const shader = fragment(m);
  expect(shader).toContain('float leafCosine');
  expect(shader).toContain('leafEnergy');
  expect(shader).toContain('cityAir');
  expect(shader).toContain('#include <alphatest_fragment>');
  expect(m.customProgramCacheKey()).toBe(key + '|leaf-transmission-v1');
  expect(m.alphaTest).toBe(0.43);
  expect(m.side).toBe(THREE.DoubleSide);
});

it('实景暗部反射使用原天空与原图，保护已具备表面信息的材质', () => {
  const map = new THREE.Texture();
  const m = new THREE.MeshStandardMaterial({ map, roughness: 0 });
  cityModelAir(m);
  const key = m.customProgramCacheKey();
  photoFinish(m);
  const shader = fragment(m);
  expect(shader).toContain('float surveyLuma');
  expect(shader).toContain('weakGloss');
  expect(shader).toContain('uniform sampler2D citySky');
  expect(m.map).toBe(map);
  expect(m.roughness).toBe(0.64);
  expect(m.customProgramCacheKey()).toBe(key + '|photo-finish-v1');
  for (const props of [
    { alphaTest: 0.5 },
    { roughness: 0.5 },
    { roughnessMap: map },
    { metalness: 1 },
    { transparent: true },
    { map: null },
  ]) {
    const keep = new THREE.MeshStandardMaterial({ map, roughness: 0, ...props });
    const compile = keep.onBeforeCompile;
    photoFinish(keep);
    expect(keep.onBeforeCompile).toBe(compile);
  }
});

it('保护不透明树干、半透明植被、金属和无贴图槽', () => {
  for (const props of [
    { alphaTest: 0 },
    { transparent: true },
    { metalness: 0.5 },
    { map: null },
  ]) {
    const keep = new THREE.MeshStandardMaterial({
      map: new THREE.Texture(),
      alphaTest: 0.5,
      ...props,
    });
    const compile = keep.onBeforeCompile;
    leafTransmission(keep);
    expect(keep.onBeforeCompile).toBe(compile);
  }
});
