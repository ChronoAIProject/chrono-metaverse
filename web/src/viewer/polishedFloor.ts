import { isMainView, MainViewTarget } from './mainViewTarget';
import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';

/** Capture above a horizontal slab. The regular PBR shader applies its own Fresnel and stone roughness. */
export function addPolishedFloorReflection(
  mesh: THREE.Mesh,
  overlays: THREE.Object3D[],
  materialIndex = 0,
): void {
  const material = Array.isArray(mesh.material) ? mesh.material[materialIndex] : mesh.material;
  if (!(material instanceof THREE.MeshStandardMaterial)) return;

  const mirror = new Reflector(undefined, { textureWidth: 1, textureHeight: 1, multisample: 0 });
  const target = mirror.getRenderTarget();
  target.texture.minFilter = THREE.LinearMipmapLinearFilter;
  target.texture.generateMipmaps = true;
  mirror.rotation.x = -Math.PI / 2;
  const projection = new THREE.Matrix4();
  const buffer = new THREE.Vector2();
  const ready = { value: 0 };
  const visible = overlays.map((o) => o.visible);
  const bounds = new THREE.Box3();
  const localBounds = new THREE.Box3();
  const vertex = new THREE.Vector3();
  // A selected top can share an entity with taller fittings or an apron.
  if (Array.isArray(mesh.material) && mesh.material.length > 1) {
    const geometry = mesh.geometry;
    const positions = geometry.getAttribute('position');
    for (const group of geometry.groups) {
      if (group.materialIndex !== materialIndex) continue;
      for (let i = group.start; i < group.start + group.count; i++) {
        const index = geometry.index?.getX(i) ?? i;
        localBounds.expandByPoint(vertex.fromBufferAttribute(positions, index));
      }
    }
  }
  if (localBounds.isEmpty()) {
    mesh.geometry.computeBoundingBox();
    localBounds.copy(mesh.geometry.boundingBox!);
  }
  const inverseMirror = new THREE.Matrix4();
  const lastView = new THREE.Matrix4();
  const lastProjection = new THREE.Matrix4();
  let lastDraw = -Infinity;
  let lastHeight = Infinity;
  const compile = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.uniforms.floorCapture = { value: target.texture };
    shader.uniforms.floorProjection = { value: projection };
    shader.uniforms.floorCaptureReady = ready;
    shader.vertexShader =
      'uniform mat4 floorProjection; varying vec4 vFloorClip;\n' + shader.vertexShader;
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vFloorClip = floorProjection * modelMatrix * vec4(transformed, 1.0);`,
    );
    shader.fragmentShader =
      'uniform sampler2D floorCapture; uniform float floorCaptureReady; varying vec4 vFloorClip;\n' +
      shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#if defined(RE_IndirectSpecular) && defined(USE_ENVMAP)
        vec2 floorUv = vFloorClip.xy / max(vFloorClip.w, 0.0001);
        vec3 worldNormal = inverseTransformDirection(geometryNormal, viewMatrix);
        vec2 edge = min(floorUv, 1.0 - floorUv);
        float coverage = smoothstep(0.0, 0.025, min(edge.x, edge.y));
        float polished = 1.0 - smoothstep(0.25, 0.55, material.roughness);
        vec2 size = vec2(textureSize(floorCapture, 0));
        float lod = log2(1.0 + material.roughness * material.roughness * max(size.x,size.y) * 0.5);
        vec3 reflected = textureLod(floorCapture, clamp(floorUv, 0.0, 1.0), lod).rgb;
        vec3 fresnel = F_Schlick(material.specularColor, material.specularF90, saturate(dot(geometryNormal, geometryViewDir)));
        // Keep lamp highlights and replace environment specular with local geometry.
        vec3 stone = totalDiffuse * (1.0 - fresnel) + reflectedLight.directSpecular + reflected * fresnel + totalEmissiveRadiance;
        outgoingLight = mix(outgoingLight, stone, floorCaptureReady * coverage * polished * smoothstep(0.9, 0.99, worldNormal.y));
      #endif
      #include <opaque_fragment>`,
    );
  };
  material.customProgramCacheKey = () => 'polished-floor-planar';
  mesh.onBeforeRender = (renderer, scene, camera, geometry, surface, group) => {
    // Only refresh during the main draw. Reflection and picking passes may draw other slabs.
    if (!isMainView(renderer) || renderer.xr.isPresenting) {
      ready.value = 0;
      return;
    }
    if (surface !== material) return;
    bounds.copy(localBounds).applyMatrix4(mesh.matrixWorld);
    mirror.position.y = bounds.max.y;
    ready.value = Number(camera.matrixWorld.elements[13]! > mirror.position.y);
    if (!ready.value) return;
    renderer.getDrawingBufferSize(buffer);
    const scale = Math.min(0.5, 640 / Math.max(buffer.x, buffer.y, 1));
    const width = Math.max(1, Math.round(buffer.x * scale));
    const height = Math.max(1, Math.round(buffer.y * scale));
    const now = performance.now();
    const frame = renderer.getRenderTarget();
    // 子像素抖动不改变镜子的位置，也不应该触发静止镜头的额外反射采集。
    const stable =
      frame instanceof MainViewTarget ? frame.stableProjection : camera.projectionMatrix;
    // A stationary view can still contain video or animated models.
    if (
      target.width === width &&
      target.height === height &&
      lastHeight === mirror.position.y &&
      lastView.equals(camera.matrixWorld) &&
      lastProjection.equals(stable) &&
      now - lastDraw < 100
    )
      return;
    target.setSize(width, height);
    mirror.updateMatrixWorld();
    mesh.visible = false;
    overlays.forEach((o, i) => {
      visible[i] = o.visible;
      o.visible = false;
    });
    try {
      mirror.onBeforeRender(renderer, scene, camera, geometry, surface, group);
      const uniforms = (mirror.material as THREE.ShaderMaterial).uniforms;
      projection
        .copy(uniforms.textureMatrix!.value as THREE.Matrix4)
        .multiply(inverseMirror.copy(mirror.matrixWorld).invert());
      lastDraw = now;
      lastHeight = mirror.position.y;
      lastView.copy(camera.matrixWorld);
      lastProjection.copy(stable);
    } finally {
      mesh.visible = true;
      overlays.forEach((o, i) => {
        o.visible = visible[i]!;
      });
    }
  };
  material.addEventListener('dispose', () => {
    mirror.dispose();
    mirror.geometry.dispose();
  });
}
