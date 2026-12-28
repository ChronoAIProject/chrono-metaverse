import * as THREE from 'three';

/**
 * r184 只为画布和显示设备目标保留逐材质 toneMapped 与输出色域。
 * 在这里复用显示目标标记，无需 XR 会话。RGBA8 避免在读回时再次解码 sRGB。
 * 升级 Three.js 时应重跑颜色、透明和反射检查。
 */
export class MainViewTarget extends THREE.WebGLRenderTarget {
  readonly isXRRenderTarget = true;
  readonly stableProjection = new THREE.Matrix4();

  constructor(width: number, height: number, samples: number) {
    super(width, height, {
      depthTexture: new THREE.DepthTexture(width, height, THREE.UnsignedIntType),
      samples,
      colorSpace: THREE.SRGBColorSpace,
      internalFormat: 'RGBA8',
    });
  }
}

/** 反射和拾取也会触发材质回调，只有玩家视图可以再发起倒影采集。 */
export function isMainView(renderer: THREE.WebGLRenderer) {
  const target = renderer.getRenderTarget();
  return target === null || target instanceof MainViewTarget;
}
