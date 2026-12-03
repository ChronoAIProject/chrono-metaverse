import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { CloudLight } from './cloudLight';
import { IDENTITY_PLACEMENT, placePoint } from '../core/scene';
import { applyGroundSkyOcclusion } from './groundSurface';
import { LocalSunShadow } from './localSunShadow';
import { urbanGroundMaterial } from './mapGround';

const sky = {
  azimuth: 90,
  elevation: 45,
  directFraction: 0.47,
  skyColor: [1, 1, 1],
  sunColor: [1, 1, 1],
} as const;
const layer = {
  center: [20, 70, -10] as [number, number, number],
  width: 400,
  texture: 'a'.repeat(64),
};

function compile(m: THREE.Material) {
  const shader = { ...THREE.ShaderLib.lambert, uniforms: { ...THREE.ShaderLib.lambert.uniforms } };
  m.onBeforeCompile(
    shader as Parameters<THREE.Material['onBeforeCompile']>[0],
    {} as THREE.WebGLRenderer,
  );
  return shader;
}

it('projects a surface toward the sun in the placed member frame', async () => {
  const cloud = new CloudLight();
  const placement = { rotation: 90, offset: [2, 3, -1] as [number, number, number] };
  const source = new THREE.Texture();
  cloud.set(layer, sky, 0, placement, async () => source);
  await Promise.resolve();
  const m = new THREE.MeshLambertMaterial();
  cloud.apply(m);
  const shader = compile(m);
  const water = new THREE.ShaderMaterial();
  cloud.applyWater(water);
  expect(water.defines.WATER_CLOUD_LIGHT).toBe(1);
  expect(water.uniforms.cloudSheet).toBe(shader.uniforms.cloudSheet);
  const p = new THREE.Vector4(...placePoint(placement, [40, 50, -20]), 1);
  expect(shader.uniforms.cloudU!.value.dot(p)).toBeCloseTo(0.55);
  expect(shader.uniforms.cloudV!.value.dot(p)).toBeCloseTo(0.525);
  expect(shader.uniforms.cloudSheet!.value).not.toBe(source);
  expect(shader.uniforms.cloudSheet!.value.colorSpace).toEqual(THREE.NoColorSpace);
  expect(shader.uniforms.cloudReady!.value).toBe(true);
  const disposed = vi.fn();
  shader.uniforms.cloudSheet!.value.addEventListener('dispose', disposed);
  cloud.clear();
  expect(disposed).toHaveBeenCalledOnce();
  expect(water.uniforms.cloudReady!.value).toBe(false);
  water.dispose();
  expect(shader.uniforms.cloudReady!.value).toBe(false);
});

it('ignores late textures from an earlier environment', async () => {
  const cloud = new CloudLight();
  let finish!: (texture: THREE.Texture) => void;
  cloud.set(
    layer,
    sky,
    0,
    IDENTITY_PLACEMENT,
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  cloud.clear();
  finish(new THREE.Texture());
  await Promise.resolve();
  const m = new THREE.MeshBasicMaterial();
  cloud.apply(m);
  const shader = compile(m);
  expect(shader.uniforms.cloudSheet!.value).toBeNull();
  expect(shader.uniforms.cloudReady!.value).toBe(false);
  expect(shader.fragmentShader).toContain(
    'outgoingLight *= mix(1.0,cloudSunlight(),cloudDirectFraction)',
  );
  expect(shader.fragmentShader).not.toContain('diffuseColor.rgb *= mix(1.0,cloudSunlight()');
});

it('modulates direct light in both shadow branches and preserves shaded aerial ground', () => {
  const cloud = new CloudLight();
  const model = new THREE.MeshStandardMaterial();
  const local = new LocalSunShadow();
  local.apply(model);
  cloud.apply(model);
  const shader = compile(model).fragmentShader;
  expect(shader).toContain('reflectedLight.directDiffuse *= solarGain');
  expect(shader).toContain('reflectedLight.directSpecular *= solarGain');
  const turf = new THREE.MeshStandardMaterial({ transparent: true });
  cloud.apply(turf, 'ground');
  applyGroundSkyOcclusion(turf, new THREE.Texture(), new THREE.Matrix3(), 0.65);
  const turfShader = compile(turf).fragmentShader;
  expect(turfShader).toContain('float groundSkyVisibility =');
  expect(turfShader).toContain('reflectedLight.indirectDiffuse *= groundSkyVisibility;');
  const ground = urbanGroundMaterial(new THREE.Texture(), new THREE.Color());
  cloud.apply(ground, 'aerial');
  expect(compile(ground).fragmentShader).toContain('getShadowMask()*cloudSunlight()');
  const glass = new THREE.MeshStandardMaterial({ transparent: true });
  const previous = glass.onBeforeCompile;
  cloud.apply(glass);
  expect(glass.onBeforeCompile).toBe(previous);
});
