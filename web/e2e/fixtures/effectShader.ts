import * as THREE from 'three';
import { createResolveMaterial } from '../../src/viewer/effectShader';

/** 用实际 WebGL2 程序读回中心像素，隔离场景材质和驱动截图色彩管理。 */
export function probeResolve() {
  const size = 65;
  const mid = (size - 1) / 2;
  const index = mid * size + mid;
  const renderer = new THREE.WebGLRenderer({ logarithmicDepthBuffer: true });
  const target = new THREE.WebGLRenderTarget(size, size);
  const material = createResolveMaterial();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const camera = new THREE.PerspectiveCamera(60, 1, 0.025, 65535);
  const previous = new THREE.PerspectiveCamera(60, 1, 0.025, 127);
  const src = new Uint8Array(size * size * 4).fill(128);
  for (let i = 3; i < src.length; i += 4) src[i] = 255;
  const z = new Float32Array(size * size).fill(Math.log2(3) / 16);
  const old = new Float32Array(size * size * 4).fill(0.5);
  const color = new THREE.DataTexture(src, size, size);
  const depth = new THREE.DataTexture(z, size, size, THREE.RedFormat, THREE.FloatType);
  const history = new THREE.DataTexture(old, size, size, THREE.RGBAFormat, THREE.FloatType);
  const u = material.uniforms;
  u.currentColor!.value = color;
  u.currentDepth!.value = depth;
  u.history!.value = history;
  u.texelSize!.value.set(1 / size, 1 / size);
  u.inverseProjection!.value.copy(camera.projectionMatrixInverse);
  u.previousFromView!.value = previous.projectionMatrix;
  u.logFar!.value = 16;
  u.previousLogFar!.value = 7;
  renderer.setRenderTarget(target);
  const pixel = new Uint8Array(4);
  function read() {
    color.needsUpdate = depth.needsUpdate = history.needsUpdate = true;
    renderer.render(quad, camera);
    renderer.readRenderTargetPixels(target, mid, mid, 1, 1, pixel);
    return pixel[0]!;
  }
  function wall(distance: number) {
    for (let y = 0; y < size; y++)
      z.fill(Math.log2(1 + distance) / 16, size * y + mid + 2, size * (y + 1));
  }
  try {
    u.useAO!.value = true;
    const flat = read();
    const encodedDepth = pixel[3]!;
    wall(1.9);
    const corner = read();
    src[index * 4 + 3] = 120;
    const transparent = read();
    src[index * 4 + 3] = 255;
    wall(0.5);
    const separated = read();
    z[index] = 1;
    const sky = read();

    u.useAO!.value = false;
    u.useHistory!.value = true;
    z.fill(Math.log2(3) / 16);
    src[(index + 1) * 4] = 161;
    old[index * 4] = 150 / 255;
    old[index * 4 + 3] = Math.log2(3) / 7;
    const matched = read();
    previous.projectionMatrix.elements[8] = -1 / size;
    old[(index + 1) * 4] = 0;
    const partial = read();
    u.jitterDelta!.value.x = 0.5 / size;
    const jittered = read();
    old[index * 4] = 1;
    const clipped = read();
    old[index * 4 + 3] = Math.log2(7) / 7;
    const occluded = read();
    // 中心像素仍在两米处，但右邻像素跟旧历史一样在六米处。
    z[index + 1] = Math.log2(7) / 16;
    const staticEdge = read();
    u.jitterDelta!.value.set(0, 0);
    const movingEdge = read();
    z[index] = 1;
    const movingSky = read();
    u.stationary!.value = true;
    const staticSkyEdge = read();
    z.fill(1);
    const clearSky = read();
    z.fill(Math.log2(3) / 16);
    old[index * 4 + 3] = -1;
    const oldTransparent = read();
    u.stationary!.value = false;
    old.fill(Math.log2(3) / 7);
    src[(index - 1) * 4] = 0;
    previous.projectionMatrix.elements[8] = -2;
    const outside = read();
    return {
      flat,
      encodedDepth,
      corner,
      transparent,
      separated,
      sky,
      matched,
      partial,
      jittered,
      clipped,
      occluded,
      staticEdge,
      movingEdge,
      movingSky,
      staticSkyEdge,
      clearSky,
      oldTransparent,
      outside,
    };
  } finally {
    renderer.setRenderTarget(null);
    for (const resource of [target, material, quad.geometry, color, depth, history, renderer])
      resource.dispose();
  }
}
