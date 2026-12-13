import * as THREE from 'three';
import { filterModelTexture } from './materials';

export function crownSpecularIntensity(config: unknown, materialName: string): number | undefined {
  if (!config || typeof config !== 'object') return;
  const { material, intensity } = config as Record<string, unknown>;
  if (material === materialName && typeof intensity === 'number' && intensity >= 0 && intensity < 1)
    return intensity;
}

/** A canopy card averages many leaf orientations into one shading normal. */
export function softenCrownSpecular(material: THREE.Material, intensity: number) {
  if (
    !(material instanceof THREE.MeshStandardMaterial) ||
    material.transparent ||
    material.alphaTest <= 0 ||
    !material.map ||
    material.metalness !== 0
  )
    return;
  const compile = material.onBeforeCompile;
  const previousKey = material.customProgramCacheKey();
  material.customProgramCacheKey = () => previousKey + '|crown-specular';
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.uniforms.crownSpecularIntensity = { value: intensity };
    shader.fragmentShader =
      'uniform float crownSpecularIntensity;\n' +
      shader.fragmentShader.replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
       material.specularColor *= crownSpecularIntensity;
       material.specularF90 *= crownSpecularIntensity;`,
      );
  };
}

export type CrownSkylight = boolean | [number, number, number, number];

/** Each half of a stacked cutout atlas carries its own first and second Legendre moments. */
export function crownSkylightForMaterial(
  configuredMaterial: unknown,
  materialName: string,
  moments: unknown,
): CrownSkylight {
  if (configuredMaterial !== materialName) return false;
  if (!Array.isArray(moments) || moments.length !== 4) return true;
  const [topFirst, topSecond, bottomFirst, bottomSecond] = moments;
  if (
    !moments.every(Number.isFinite) ||
    topFirst < 0 ||
    topFirst > 1 ||
    bottomFirst < 0 ||
    bottomFirst > 1 ||
    topSecond < -0.5 ||
    topSecond > 1 ||
    bottomSecond < -0.5 ||
    bottomSecond > 1
  )
    return true;
  return [topFirst, topSecond, bottomFirst, bottomSecond];
}

/** Diffuse skylight transmitted through a cutout atlas of overlapping broad leaves. */
export function applyCrownSkylight(material: THREE.Material, skylight: CrownSkylight = true) {
  if (
    !(material instanceof THREE.MeshStandardMaterial) ||
    !material.map ||
    material.alphaTest <= 0 ||
    material.transparent ||
    material.metalness !== 0
  )
    return;
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  const moments = Array.isArray(skylight) ? new THREE.Vector4(...skylight) : undefined;
  material.customProgramCacheKey = () =>
    key + (moments ? '|crown-skylight-moments' : '|crown-skylight');
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    let lighting = '#include <lights_fragment_begin>';
    let backSky =
      'getLightProbeIrradiance(lightProbe, -faceforward(geometryNormal, -geometryViewDir, geometryNormal))';
    if (moments) {
      shader.uniforms.crownNormalMoments = { value: moments };
      shader.fragmentShader = 'uniform vec4 crownNormalMoments;\n' + shader.fragmentShader;
      // Average the clamped cosine over the measured leaf orientations in each atlas half.
      // Keep Three's specular response and its per-light shadow filtering.
      const direct = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
        'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution );',
        `vec2 leafMoments = vMapUv.y < 0.5 ? crownNormalMoments.xy : crownNormalMoments.zw;
         float cosineSun = dot(geometryNormal, directLight.direction);
         float secondBand = 0.5 * (3.0 * cosineSun * cosineSun - 1.0);
         float meanCosine = clamp(0.25 + 0.5 * leafMoments.x * cosineSun + 0.3125 * leafMoments.y * secondBand, 0.0, 1.0);
         reflectedLight.directDiffuse += directLight.color * meanCosine * BRDF_Lambert(material.diffuseContribution);`,
      );
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_physical_pars_fragment>',
        direct,
      );
      // Opposite normals have the same even SH bands and opposite first bands.
      // Reuse these terms for both the reflected sky and the transmitted sky.
      lighting = THREE.ShaderChunk.lights_fragment_begin.replace(
        'irradiance += getLightProbeIrradiance( lightProbe, geometryNormal );',
        `vec2 moments = vMapUv.y < 0.5 ? crownNormalMoments.xy : crownNormalMoments.zw;
         vec3 n = inverseTransformDirection(geometryNormal, viewMatrix);
         vec3 oddBand = 1.023328 * (lightProbe[1] * n.y + lightProbe[2] * n.z + lightProbe[3] * n.x);
         vec3 evenSky = mix(0.886227 * lightProbe[0], shGetIrradianceAt(n, lightProbe) - oddBand, moments.y);
         vec3 directionalSky = moments.x * oddBand;
         irradiance += evenSky + directionalSky;`,
      );
      backSky =
        'evenSky + (dot(geometryNormal, geometryViewDir) > 0.0 ? -directionalSky : directionalSky)';
    }
    // The canopy atlas projects the same foliage onto intersecting depth slices.
    // Fade a grazing slice as its projected leaves collapse into thin strips.
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <alphatest_fragment>',
        `vec3 sliceNormal = cross(dFdx(vViewPosition), dFdy(vViewPosition));
         float sliceFacing = abs(dot(sliceNormal, normalize(vViewPosition))) *
           inversesqrt(max(dot(sliceNormal, sliceNormal), 1e-20));
         diffuseColor.a *= smoothstep(0.0, 0.5, sliceFacing);
         #include <alphatest_fragment>`,
      )
      .replace(
        '#include <lights_fragment_begin>',
        `${lighting}
       #if defined(USE_LIGHT_PROBES) && defined(RE_IndirectDiffuse)
         vec3 backSky = max(vec3(0.0), ${backSky});
         // Conditional single-layer probability under random leaf overlap.
         float coverage = clamp(textureLod(map, vMapUv, 3.0).a, 0.001, 0.999);
         float singleLayer = -log(1.0 - coverage) * (1.0 - coverage) / coverage;
         vec3 reflectance = material.diffuseColor;
         // Mature broadleaf transmission relative to reflectance in linear sRGB.
         vec3 transmission = min(reflectance * vec3(1.04, 0.953, 0.0), max(vec3(0.0), 1.0 - reflectance));
         reflectedLight.indirectDiffuse += backSky * BRDF_Lambert(transmission) * singleLayer;
       #endif`,
      );
  };
}

/** 多重采样的像素用原图遮罩控制覆盖率，已绘制的天空保持不透明。 */
export function cityCutout(material: THREE.Material, anisotropy: number, foliage = false) {
  if (
    !(
      material instanceof THREE.MeshStandardMaterial || material instanceof THREE.MeshBasicMaterial
    ) ||
    material.transparent ||
    material.alphaTest <= 0 ||
    !material.map
  )
    return;
  filterModelTexture(material.map, anisotropy);
  material.alphaToCoverage = true;
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.OneFactor;
  material.blendDst = THREE.ZeroFactor;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;

  // Mip filtering averages narrow leaf silhouettes below the authored cutoff.
  // The short dimension of the UV footprint keeps resolved, oblique leaves sharp.
  const minifiedLeaves =
    foliage && !material.alphaMap
      ? `vec2 texel = vMapUv * vec2(textureSize(map, 0));
       vec2 dx = dFdx(texel), dy = dFdy(texel);
       float area = abs(dx.x * dy.y - dx.y * dy.x);
       float span = area * inversesqrt(max(max(dot(dx, dx), dot(dy, dy)), 1e-8));
       diffuseColor.a *= 1.0 + 0.10 * smoothstep(1.0, 4.0, span);`
      : '';

  const multisampled = { value: true };
  const beforeRender = material.onBeforeRender;
  material.onBeforeRender = function (...args) {
    beforeRender.call(this, ...args);
    const target = args[0].getRenderTarget();
    multisampled.value = !target || target.samples > 1;
  };
  const compile = material.onBeforeCompile;
  const programKey = material.customProgramCacheKey();
  material.customProgramCacheKey = () =>
    programKey + (minifiedLeaves ? '|city-foliage-cutout' : '|city-cutout');
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.uniforms.cutoutMultisampled = multisampled;
    shader.fragmentShader =
      'uniform bool cutoutMultisampled;\n' +
      shader.fragmentShader.replace(
        '#include <alphatest_fragment>',
        `if (cutoutMultisampled) {
           ${minifiedLeaves}
           float width = max(fwidth(diffuseColor.a), 0.0001);
           diffuseColor.a = smoothstep(alphaTest - 0.5 * width, alphaTest + 0.5 * width, diffuseColor.a);
           if (diffuseColor.a == 0.0) discard;
         } else {
           if (diffuseColor.a < alphaTest) discard;
           diffuseColor.a = 1.0;
         }`,
      );
  };
}

/** Use the visible leaf mask when three.js draws the single-sample shadow map. */
export function matchCutoutShadow(mesh: THREE.Mesh) {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  if (!materials.some((m) => m.alphaToCoverage && m.alphaTest > 0)) return;
  const beforeShadow = mesh.onBeforeShadow;
  mesh.onBeforeShadow = function (...args) {
    beforeShadow.call(this, ...args);
    const [, , , , , depthMaterial, group] = args;
    // WebGLShadowMap supplies the geometry group for multi-material meshes.
    const index = group && 'materialIndex' in group ? group.materialIndex : undefined;
    const source = Array.isArray(mesh.material)
      ? typeof index === 'number' && mesh.material[index]
      : mesh.material;
    if (source && source.alphaToCoverage && source.alphaTest > 0)
      depthMaterial.alphaTest = source.alphaTest;
  };
}
