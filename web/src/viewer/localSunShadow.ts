import * as THREE from 'three';

const size = 2048;
const supported =
  'defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_PCF ) && NUM_DIR_LIGHT_SHADOWS == 1';

// Fit the depth map to the long axis of the receivers as seen from the sun.
// Use the projected long axis for one dimension and the deck depth for the other.
function fitReceivers(
  light: THREE.DirectionalLight,
  sun: THREE.DirectionalLight,
  meshes: Set<THREE.Mesh>,
) {
  const shadow = light.shadow;
  const camera = shadow.camera;
  const bounds = new THREE.Box3();
  for (const mesh of meshes) bounds.expandByObject(mesh);
  bounds.getCenter(light.target.position);
  light.position
    .subVectors(sun.position, sun.target.position)
    .normalize()
    .multiplyScalar(1000)
    .add(light.target.position);
  light.updateMatrixWorld();
  light.target.updateMatrixWorld();
  camera.up.copy(sun.shadow.camera.up);
  camera.near = sun.shadow.camera.near;
  camera.far = sun.shadow.camera.far;
  shadow.updateMatrices(light);

  const matrix = new THREE.Matrix4();
  const p = new THREE.Vector3();
  let count = 0,
    sx = 0,
    sy = 0,
    xx = 0,
    xy = 0,
    yy = 0;
  const eachPoint = (consume: (point: THREE.Vector3) => void) => {
    for (const mesh of meshes) {
      const positions = mesh.geometry.getAttribute('position');
      matrix.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld);
      for (let i = 0; i < positions.count; i++)
        consume(p.fromBufferAttribute(positions, i).applyMatrix4(matrix));
    }
  };
  eachPoint(({ x, y }) => {
    count++;
    sx += x;
    sy += y;
    xx += x * x;
    xy += x * y;
    yy += y * y;
  });
  if (!count) return false;
  const roll =
    0.5 * Math.atan2(2 * (xy - (sx * sy) / count), xx - yy - (sx * sx - sy * sy) / count);
  camera.up.set(-Math.sin(roll), Math.cos(roll), 0).transformDirection(camera.matrixWorld);
  shadow.updateMatrices(light);
  bounds.makeEmpty();
  eachPoint((point) => bounds.expandByPoint(point));
  camera.left = bounds.min.x - 2;
  camera.right = bounds.max.x + 2;
  camera.bottom = bounds.min.y - 2;
  camera.top = bounds.max.y + 2;
  camera.updateProjectionMatrix();
  shadow.normalBias =
    (0.65 * Math.sqrt((camera.right - camera.left) * (camera.top - camera.bottom))) / size;
  return true;
}

/** One additional sunlight depth map shared by designated static receiving surfaces. */
export class LocalSunShadow {
  private readonly receivers = new Set<THREE.Mesh>();
  private readonly light = new THREE.DirectionalLight();
  private readonly uniforms = {
    localSunDepth: { value: null as THREE.DepthTexture | null },
    localSunMatrix: { value: new THREE.Matrix4() },
    localSunSize: { value: new THREE.Vector2() },
    localSunNormalBias: { value: 0 },
  };
  private sun?: THREE.DirectionalLight;
  private camera?: THREE.Camera;
  private enabled = false;
  private dirty = true;
  private refresh = true;

  constructor() {
    this.light.shadow.mapSize.set(size, size);
    this.light.shadow.autoUpdate = false;
    this.light.castShadow = true;
  }

  add(mesh: THREE.Mesh) {
    const before = mesh.onBeforeRender;
    const bind = this.bind.bind(this);
    // A shadow pass writes the caster model-view matrices. Run it before three
    // computes the color-pass matrices of the receiver being drawn.
    mesh.onBeforeRender = function (renderer, scene, camera, ...rest) {
      before.call(this, renderer, scene, camera, ...rest);
      bind(renderer, scene, camera);
    };
    this.receivers.add(mesh);
    this.dirty = true;
  }

  reset() {
    this.receivers.clear();
    const shadow = this.light.shadow;
    shadow.dispose();
    shadow.map = null;
    this.uniforms.localSunDepth.value = null;
    this.dirty = true;
    this.enabled = false;
    this.sun = undefined;
  }

  beginFrame(sun: THREE.DirectionalLight | undefined, camera: THREE.Camera, extraDetail: boolean) {
    if (sun !== this.sun) this.dirty = true;
    this.sun = sun;
    this.camera = camera;
    const enabled =
      !!sun && extraDetail && sun.shadow.camera.right >= 360 && this.receivers.size > 0;
    this.refresh ||= enabled && (!this.enabled || sun!.shadow.needsUpdate);
    this.enabled = enabled;
  }

  private bind(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const sun = this.sun;
    if (!sun || !renderer.shadowMap.enabled || renderer.shadowMap.type !== THREE.PCFShadowMap)
      return;
    const shadow = this.light.shadow;
    // The regular color draw supplies a valid render state and a visible receiver.
    // Reflections reuse the main pass and never request another depth pass.
    if (this.enabled && camera === this.camera && renderer.capabilities.maxTextureSize >= size) {
      if (this.dirty) {
        this.enabled = fitReceivers(this.light, sun, this.receivers);
        this.dirty = false;
        this.refresh = true;
      }
      if (this.enabled && this.refresh) {
        this.refresh = false;
        shadow.needsUpdate = true;
        const pending = renderer.shadowMap.needsUpdate;
        renderer.shadowMap.needsUpdate = true;
        try {
          renderer.shadowMap.render([this.light], scene, camera);
        } finally {
          renderer.shadowMap.needsUpdate = pending;
        }
      }
    }
    const selected = this.enabled && !this.dirty && shadow.map ? shadow : sun.shadow;
    this.uniforms.localSunDepth.value = selected.map?.depthTexture ?? null;
    this.uniforms.localSunMatrix.value = selected.matrix;
    this.uniforms.localSunSize.value = selected.mapSize;
    this.uniforms.localSunNormalBias.value = selected.normalBias;
  }

  apply(material: THREE.MeshStandardMaterial) {
    const compile = material.onBeforeCompile;
    const programKey = material.customProgramCacheKey();
    const uniforms = this.uniforms;
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = `uniform mat4 localSunMatrix;
        uniform float localSunNormalBias;
        ${shader.vertexShader}`.replace(
        '#include <shadowmap_vertex>',
        `#include <shadowmap_vertex>
          #if ${supported}
            vDirectionalShadowCoord[0] = localSunMatrix * (worldPosition + vec4(shadowWorldNormal * localSunNormalBias, 0.0));
          #endif`,
      );
      const localLighting = THREE.ShaderChunk.lights_fragment_begin
        .replace('directionalShadowMap[ i ]', 'localSunDepth')
        .replace('directionalLightShadow.shadowMapSize', 'localSunSize');
      shader.fragmentShader = `#if ${supported}
        uniform highp sampler2DShadow localSunDepth;
        uniform vec2 localSunSize;
        #endif
        ${shader.fragmentShader}`.replace(
        '#include <lights_fragment_begin>',
        `#if ${supported}
          ${localLighting}
          #else
          #include <lights_fragment_begin>
          #endif`,
      );
    };
    material.customProgramCacheKey = () => programKey + '/local-sun-depth';
  }
}
