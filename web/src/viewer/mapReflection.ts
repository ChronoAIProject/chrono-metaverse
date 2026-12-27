import { isMainView } from './mainViewTarget';
import * as THREE from 'three';
import { CityTurnPrograms } from './cityTurnPrograms';
import { waterReflectionSky } from './skyRadiance';
import { Reflector } from 'three/addons/objects/Reflector.js';

/** 镜像相机只绘制背景建筑、场景灯与天空，不递归绘制水面、界面或室内。 */
export const CITY_REFLECTION_LAYER = 1;

// Only imported rigid geometry opts in. Wind, morph targets, skinning and
// material displacement can move vertices outside their authored bounds.
const reflectionBounds = new WeakMap<THREE.Object3D, THREE.Box3>();

export function registerRigidReflection(mesh: THREE.Mesh) {
  const material = mesh.material;
  if (
    mesh.constructor !== THREE.Mesh ||
    mesh.geometry.morphAttributes.position ||
    !(
      material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial
    ) ||
    (material instanceof THREE.MeshStandardMaterial && material.displacementMap) ||
    material.userData.waterSurface
  )
    return;
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  if (geometry.boundingBox) reflectionBounds.set(mesh, geometry.boundingBox);
}

// Waves and camera turns sample beyond the visible shoreline between mirror captures.
const captureScale = 1.25;
const baseWidth = 512;
const baseHeight = 384;
// Quaternion dot product uses the half angle of the measured walking turn.
const walkingTurnDot = Math.cos(0.002);
const widenProjection = new THREE.Matrix4().makeScale(1 / captureScale, 1 / captureScale, 1);

/** 岸线共用镜像缓冲。临水漫游时跟随相机，切换机位时立即采样新视野。 */
export class MapReflection {
  private readonly turnPrograms = new CityTurnPrograms();
  private readonly mirror = new Reflector(new THREE.BufferGeometry(), {
    textureWidth: baseWidth * captureScale,
    textureHeight: baseHeight * captureScale,
    multisample: 0,
  });
  private readonly eye = new THREE.PerspectiveCamera();
  private readonly inverse = new THREE.Matrix4();
  readonly matrix = new THREE.Matrix4();
  readonly texture = this.mirror.getRenderTarget().texture;
  readonly depth: THREE.DepthTexture;
  private last = -Infinity;
  private readonly submerged: THREE.Object3D[] = [];
  private readonly position = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  readonly capturedPosition = new THREE.Vector3();
  private readonly capturedRotation = new THREE.Quaternion();

  constructor() {
    const target = this.mirror.getRenderTarget();
    this.depth = new THREE.DepthTexture(target.width, target.height, THREE.UnsignedIntType);
    target.depthTexture = this.depth;
    this.mirror.rotation.x = -Math.PI / 2;
    this.eye.layers.set(CITY_REFLECTION_LAYER);
    this.texture.generateMipmaps = true;
    this.texture.minFilter = THREE.LinearMipmapLinearFilter;
    // At a grazing angle a ripple stretches the sample footprint along one axis.
    // Filter along that axis while retaining the narrow reflected shoreline.
    this.texture.anisotropy = 8;
  }

  fitShorelineViewport(width: number, height: number) {
    // Budget the visible portion against CSS pixels, independently of adaptive supersampling.
    const scale = width * height >= 4 * baseWidth * baseHeight ? 2 : 1;
    const target = this.mirror.getRenderTarget();
    const captureWidth = baseWidth * captureScale * scale;
    if (target.width === captureWidth) return;
    target.setSize(captureWidth, baseHeight * captureScale * scale);
    this.last = -Infinity;
  }

  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, level: number) {
    if (
      !(camera instanceof THREE.PerspectiveCamera) ||
      camera.position.y <= level ||
      camera.position.y - level > 1800 ||
      !isMainView(renderer)
    )
      return false;
    const now = performance.now();
    this.position.setFromMatrixPosition(camera.matrixWorld);
    this.rotation.setFromRotationMatrix(camera.matrixWorld);
    const elapsed = now - this.last;
    if (elapsed < 166) {
      // 同一水域的瓦片可在一帧内多次进入这里。大幅切镜才打断正常的刷新间隔。
      if (Math.abs(this.mirror.position.y - level) >= 0.03) return false;
      const height = this.position.y - level;
      const travelled = this.position.distanceToSquared(this.capturedPosition);
      const alignment = Math.abs(this.rotation.dot(this.capturedRotation));
      // At walking height a stale shoreline silhouette crosses several water pixels.
      // Interleave one capture during motion on the larger geographic target.
      const movingShore =
        elapsed >= 83 &&
        height <= 8 &&
        this.texture.width > baseWidth * captureScale &&
        (travelled > 0.08 ** 2 || alignment < walkingTurnDot);
      const reach = Math.max(8, height * 0.3);
      const projection = camera.projectionMatrix.elements;
      const captured = this.eye.projectionMatrix.elements;
      if (
        !movingShore &&
        this.eye.far === camera.far &&
        travelled <= reach * reach &&
        alignment >= Math.cos(Math.PI / 15) &&
        Math.abs(projection[0]! / captured[0]! - 1) <= 0.2 &&
        Math.abs(projection[5]! / captured[5]! - 1) <= 0.2
      )
        return true;
    }
    this.capturedPosition.copy(this.position);
    this.capturedRotation.copy(this.rotation);
    this.last = -Infinity;
    this.mirror.position.y = level;
    this.mirror.updateMatrixWorld();
    this.eye.matrixWorld.copy(camera.matrixWorld);
    this.eye.projectionMatrix.copy(camera.projectionMatrix);
    this.eye.projectionMatrix.premultiply(widenProjection);
    this.eye.far = camera.far;
    const background = scene.background;
    const radiance =
      background instanceof THREE.Texture ? waterReflectionSky(background) : undefined;
    if (radiance) scene.background = radiance;
    try {
      scene.traverseVisible((object) => {
        const bounds = reflectionBounds.get(object);
        if (!bounds || !object.layers.isEnabled(CITY_REFLECTION_LAYER)) return;
        // Support point along world +Y, including rotation, shear and negative scale.
        const e = object.matrixWorld.elements;
        const top =
          e[13] +
          e[1] * (e[1] > 0 ? bounds.max.x : bounds.min.x) +
          e[5] * (e[5] > 0 ? bounds.max.y : bounds.min.y) +
          e[9] * (e[9] > 0 ? bounds.max.z : bounds.min.z);
        if (top < level - 0.05) {
          this.submerged.push(object);
          object.layers.disable(CITY_REFLECTION_LAYER);
        }
      });
      this.mirror.onBeforeRender(
        renderer,
        scene,
        this.eye,
        this.mirror.geometry,
        this.mirror.material as THREE.Material,
        null!,
      );
    } finally {
      for (const object of this.submerged) object.layers.enable(CITY_REFLECTION_LAYER);
      this.submerged.length = 0;
      scene.background = background;
      // Cache the player projection for the next zoom comparison.
      this.eye.projectionMatrix.copy(camera.projectionMatrix);
    }
    this.last = now;
    const uniforms = (this.mirror.material as THREE.ShaderMaterial).uniforms;
    this.matrix
      .copy(uniforms.textureMatrix!.value)
      .multiply(this.inverse.copy(this.mirror.matrixWorld).invert());
    return true;
  }

  prepareTurn(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera) {
    if (!Number.isFinite(this.last)) return;
    this.turnPrograms.observe(
      renderer,
      scene,
      camera,
      this.eye,
      this.mirror.getRenderTarget(),
      this.mirror.position.y,
    );
  }

  dispose() {
    this.turnPrograms.dispose();
    this.mirror.geometry.dispose();
    this.mirror.dispose();
  }
}
