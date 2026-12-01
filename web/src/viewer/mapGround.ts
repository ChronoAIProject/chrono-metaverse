import type { OffshorePatch } from './offshoreWater';
import { offshoreLight, offshoreRadiance, offshoreSamplers } from './offshoreWater';
import { surfaceNoise } from './surfaceVariation';
import * as THREE from 'three';
import detailUrl from '../assets/geography/surface-detail.webp';

export interface GroundAir {
  groundSky: THREE.IUniform<THREE.Texture | null>;
  groundSkyYaw: THREE.IUniform<number>;
  groundAirStrength: THREE.IUniform<number>;
  groundAirHalfDistance: THREE.IUniform<number>;
  marinePath?: THREE.IUniform<THREE.Texture | null>;
  marineFrame?: THREE.IUniform<THREE.Matrix4>;
  marineArea?: THREE.IUniform<THREE.Vector3>;
  marineRange?: THREE.IUniform<number>;
  marineExtraDensity?: THREE.IUniform<number>;
}

interface VegetationPatch {
  vegetationMask: THREE.IUniform<THREE.Texture | null>;
  vegetationRect: THREE.IUniform<THREE.Vector4>;
  exposureInGreen: THREE.IUniform<number>;
  vegetationChromaScale?: THREE.IUniform<THREE.Vector3>;
  shadeBlueGain?: THREE.IUniform<number>;
  vegetationStops: THREE.IUniform<number>;
  vegetationSaturation: THREE.IUniform<number>;
}

interface TurfPatch {
  turfMask: THREE.IUniform<THREE.Texture | null>;
  turfScan: THREE.IUniform<THREE.Texture | null>;
  turfRect: THREE.IUniform<THREE.Vector4>;
  turfSkyMask?: THREE.IUniform<THREE.Texture | null>;
  turfSkyTransform?: THREE.IUniform<THREE.Matrix3>;
  turfSkyStrength?: THREE.IUniform<number>;
  lawnChannel: THREE.IUniform<number>;
  turfReflectanceScale: THREE.IUniform<THREE.Vector3>;
}

const greenFraction = `smoothstep(0.05, 0.32, (diffuseColor.g-diffuseColor.b)/max(0.025, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))))
                    * smoothstep(-0.20, 0.05, (diffuseColor.g-diffuseColor.r)/max(0.025, dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722))))`;

/** 远处的影像按视线长度衰减，散射光取当前方位的实景天际线。 */
export function groundAir(
  material: THREE.Material,
  uniforms: GroundAir,
  offshore?: OffshorePatch,
  vegetation?: VegetationPatch,
  turf?: TurfPatch,
) {
  const compile = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () =>
    key +
    '/ground-air' +
    (uniforms.marinePath ? '/marine-path' : '') +
    (offshore ? '/offshore' : '') +
    (vegetation ? '/vegetation' : '') +
    (vegetation?.vegetationChromaScale ? '/chroma' : '') +
    (vegetation?.shadeBlueGain ? '/foliage-shade' : '') +
    (turf ? '/turf' : '') +
    (turf?.turfSkyMask ? '/sky-occlusion' : '');
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    Object.assign(shader.uniforms, uniforms, offshore, vegetation, turf);
    const uvVertex =
      (offshore || vegetation || turf ? 'attribute vec2 tileUv;\n' : '') +
      (offshore ? 'uniform vec4 oceanRect; varying vec2 oceanUv;\n' : '') +
      (vegetation ? 'uniform vec4 vegetationRect; varying vec2 vegetationUv;\n' : '');
    const turfVertex = turf ? 'uniform vec4 turfRect; varying vec2 turfUv;\n' : '';
    const oceanFragment = offshore ? 'varying vec2 oceanUv;\n' + offshoreSamplers : '';
    shader.vertexShader =
      uvVertex +
      turfVertex +
      (turf?.turfSkyMask ? 'uniform mat3 turfSkyTransform; varying vec2 turfSkyUv;\n' : '') +
      'varying vec3 groundView;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\ngroundView = mvPosition.xyz;' +
          (offshore
            ? '\noceanUv = oceanRect.xy + vec2(tileUv.x, tileUv.y-1.0)*oceanRect.zw;'
            : '') +
          (vegetation
            ? '\nvegetationUv = vegetationRect.xy + vec2(tileUv.x,tileUv.y-1.0)*vegetationRect.zw;'
            : '') +
          (turf ? '\nturfUv = turfRect.xy + vec2(tileUv.x,tileUv.y-1.0)*turfRect.zw;' : '') +
          (turf?.turfSkyMask
            ? '\nturfSkyUv = (turfSkyTransform * vec3(transformed.x,-transformed.z,1.0)).xy;'
            : ''),
      );
    shader.fragmentShader =
      (vegetation?.vegetationChromaScale ? 'uniform vec3 vegetationChromaScale;\n' : '') +
      (vegetation?.shadeBlueGain ? 'uniform float shadeBlueGain;\n' : '') +
      (vegetation
        ? 'varying vec2 vegetationUv; uniform sampler2D vegetationMask; uniform float vegetationStops, vegetationSaturation, exposureInGreen;\n'
        : '') +
      (turf
        ? '#define GROUND_TURF\nvarying vec2 turfUv; uniform sampler2D turfMask, turfScan; uniform float lawnChannel; uniform vec3 turfReflectanceScale;\n'
        : '') +
      (turf?.turfSkyMask
        ? '#define TURF_SKY_OCCLUSION\nvarying vec2 turfSkyUv; uniform sampler2D turfSkyMask; uniform float turfSkyStrength;\n'
        : '') +
      oceanFragment +
      (uniforms.marinePath
        ? `uniform sampler2D marinePath;
           uniform mat4 marineFrame;
           uniform vec3 marineArea;
           uniform float marineRange, marineExtraDensity;
           float marineDistance(vec3 ray, float distanceMeters) {
             vec3 eye = cameraPosition - marineFrame[3].xyz;
             vec2 localEye = vec2(dot(eye, marineFrame[0].xyz), dot(eye, marineFrame[2].xyz));
             vec2 w = clamp((localEye - marineArea.xy) / (2.0 * marineArea.z) + 0.5, 0.0, 1.0);
             vec2 localRay = vec2(dot(ray, marineFrame[0].xyz), dot(ray, marineFrame[2].xyz));
             if (dot(localRay, localRay) < 1e-10) return 0.0;
             vec2 size = vec2(textureSize(marinePath, 0));
             float u = atan(localRay.x, localRay.y) / 6.28318530718 + 0.5 / size.x;
             // Four strips ordered by local X, then Z. Sample between texel centres in each strip.
             float row = (clamp(distanceMeters / marineRange, 0.0, 1.0) * (size.y * 0.25 - 1.0) + 0.5) / size.y;
             float left = mix(texture2D(marinePath, vec2(u, row)).r, texture2D(marinePath, vec2(u, row + 0.25)).r, w.y);
             float right = mix(texture2D(marinePath, vec2(u, row + 0.5)).r, texture2D(marinePath, vec2(u, row + 0.75)).r, w.y);
             return mix(left, right, w.x) * marineRange;
           }\n`
        : '') +
      'varying vec3 groundView;\nuniform sampler2D groundSky;\nuniform float groundSkyYaw, groundAirStrength, groundAirHalfDistance;\n' +
      shader.fragmentShader
        .replace(
          '#include <map_fragment>',
          vegetation
            ? `#include <map_fragment>
          #ifdef USE_MAP
          if (all(greaterThanEqual(vegetationUv,vec2(0.0))) && all(lessThanEqual(vegetationUv,vec2(1.0)))) {
            vec3 coverage = texture2D(vegetationMask,vegetationUv).rgb;
            float greenWeight = (${greenFraction});
            if (vegetationSaturation != 1.0) {
              float luma = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
              float minimum = min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b));
              // Limit the chroma adjustment before any linear colour channel falls below zero.
              float chromaDelta = min((vegetationSaturation - 1.0) * (coverage.r * greenWeight),
                                     minimum / max(luma - minimum, 0.000001));
              diffuseColor.rgb += chromaDelta * (diffuseColor.rgb - vec3(luma));
            }
            ${
              vegetation.vegetationChromaScale
                ? `if (coverage.b * greenWeight > 0.0) {
              vec3 weights = vec3(0.2126, 0.7152, 0.0722);
              vec3 tinted = diffuseColor.rgb * mix(vec3(1.0), vegetationChromaScale, coverage.b * greenWeight);
              diffuseColor.rgb = tinted * (dot(diffuseColor.rgb, weights) / max(0.000001, dot(tinted, weights)));
            }`
                : ''
            }
            ${
              vegetation.shadeBlueGain
                ? `
            vec3 lumaWeights = vec3(0.2126, 0.7152, 0.0722);
            float foliageLuma = dot(diffuseColor.rgb, lumaWeights);
            float shadeWeight = coverage.r * greenWeight * (1.0 - smoothstep(0.10, 0.30, foliageLuma));
            diffuseColor.b *= mix(1.0, shadeBlueGain, shadeWeight);
            diffuseColor.rgb *= foliageLuma / max(0.00001, dot(diffuseColor.rgb, lumaWeights));`
                : ''
            }
            float exposureWeight = mix(coverage.r, coverage.g, exposureInGreen) * greenWeight;
            diffuseColor.rgb *= exp2(vegetationStops * exposureWeight);
          }
          #endif`
            : '#include <map_fragment>',
        )
        .replace('#include <common>', '#include <common>\n' + (offshore ? offshoreRadiance : ''))
        .replace(
          '#include <opaque_fragment>',
          /* glsl */ `
          float path = max(0.0, length(groundView) - 250.0);
          if (path > 0.0 && groundAirStrength > 0.0) {
            vec3 ray = inverseTransformDirection(normalize(groundView), viewMatrix);
            float opticalPath = path;
            ${uniforms.marinePath ? 'if (marineExtraDensity > 0.0) opticalPath += marineExtraDensity * marineDistance(ray, length(groundView));' : ''}
            float c = cos(groundSkyYaw), s = sin(groundSkyYaw);
            ray.xz = mat2(c,s,-s,c) * ray.xz;
            vec3 horizon = texture2D(groundSky, equirectUv(normalize(vec3(ray.x, 0.012, ray.z)))).rgb;
            ${offshore ? offshoreLight : ''}
            float scatter = (1.0 - exp2(-opticalPath / groundAirHalfDistance)) * groundAirStrength;
            outgoingLight = mix(outgoingLight, horizon, scatter);
          }
          #include <opaque_fragment>`,
        );
  };
}

/** 三种地表扫描共用一张线性数据贴图，平均亮度为中性灰。 */
export function groundDetailTexture(anisotropy: number) {
  const texture = new THREE.TextureLoader().load(detailUrl);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = Math.min(4, anisotropy);
  return texture;
}

/** 米制坐标跨瓦片连续，父影像替换为精细影像时材质颗粒仍在原位。 */
export function urbanGroundMaterial(detail: THREE.Texture, shadow: THREE.Color) {
  const material = new THREE.MeshLambertMaterial({ color: 0x557e8e, toneMapped: false });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.groundShadow = { value: shadow };
    shader.uniforms.groundDetail = { value: detail };
    shader.vertexShader =
      'varying vec2 groundMeters;\n' +
      shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n groundMeters = (modelMatrix * vec4(transformed, 1.0)).xz;',
      );
    shader.fragmentShader =
      surfaceNoise +
      'uniform vec3 groundShadow;\nuniform sampler2D groundDetail;\nvarying vec2 groundMeters;\n' +
      shader.fragmentShader
        .replace(
          '#include <shadowmap_pars_fragment>',
          '#include <shadowmap_pars_fragment>\n#include <shadowmask_pars_fragment>',
        )
        .replace(
          '#include <opaque_fragment>',
          // 保留航拍影像的日光，只混入场景几何投到地面的阴影。
          `outgoingLight = diffuseColor.rgb * mix(groundShadow, vec3(1.0), getShadowMask());
          #if defined(TURF_SKY_OCCLUSION) && defined(USE_MAP)
            outgoingLight -= blockedTurf * groundShadow * detailGain;
          #endif
          #include <opaque_fragment>`,
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `#include <map_fragment>
        #ifdef USE_MAP
        vec3 photo = diffuseColor.rgb;
        float luminance = dot(photo, vec3(0.2126, 0.7152, 0.0722));
        float grass = ${greenFraction};
        float paving = smoothstep(0.10, 0.29, luminance);
        vec3 weights = vec3(grass, (1.0-grass)*paving, (1.0-grass)*(1.0-paving));
        vec2 uv = groundMeters / 2.2;
        vec2 phase = vec2(surfaceField(groundMeters*.09),surfaceField(groundMeters*.07+17.9));
        vec3 micro = texture2D(groundDetail, uv+phase*.48).rgb - 0.5;
        // 放大的第二频段只取无方向的草土起伏，保留铺装接缝的单一朝向。
        float turf = texture2D(groundDetail, mat2(0.8,-0.6,0.6,0.8)*uv*0.18-phase.yx*.25).r - 0.5;
        float visible = 1.0-smoothstep(0.25, 2.0, max(fwidth(uv.x),fwidth(uv.y)));
        #ifdef GROUND_TURF
        vec2 coverage = texture2D(turfMask,turfUv).rg;
        // An aerial shadow can hide green grass inside a mapped lawn.
        float inside = float(all(greaterThanEqual(turfUv,vec2(0.0))) && all(lessThanEqual(turfUv,vec2(1.0))));
        float turfCoverage = max(coverage.r * grass, coverage.g * lawnChannel * inside);
        float nearGround = 1.0 - smoothstep(100.0,220.0,length(groundView));
        vec2 offsets = vec2(surfaceField(groundMeters*.067),surfaceField(groundMeters*.083+19.4));
        vec2 uvA = groundMeters/4.2 + offsets*1.4;
        vec2 uvB = mat2(.6,-.8,.8,.6)*groundMeters/4.2 + offsets.yx*.91;
        float blend = smoothstep(.22,.78,surfaceField(groundMeters*.21+offsets));
        vec3 scan = mix(texture2D(turfScan,uvA).rgb,texture2D(turfScan,uvB).rgb,blend);
        // Retain parcel-scale variation from the aerial photo under the scanned surface.
        vec3 scannedTurf = scan * turfReflectanceScale * mix(1.0,luminance/.148,.55);
        float scanWeight = .75*turfCoverage*nearGround;
        photo = mix(photo, scannedTurf, scanWeight);
        #ifdef TURF_SKY_OCCLUSION
          vec2 edge = min(turfSkyUv, 1.0-turfSkyUv);
          float covered = smoothstep(0.0,.016,min(edge.x,edge.y));
          // The aerial image already includes shade. Only the added scan receives a sky-light correction.
          vec3 blockedTurf = scannedTurf * scanWeight * covered * turfSkyStrength * texture2D(turfSkyMask,turfSkyUv).r;
        #endif
        #endif
        float detailGain = 1.0 + visible * clamp(2.6 * dot(weights, micro) + grass * 1.2*turf,-0.65,0.85);
        diffuseColor.rgb = photo * detailGain;
        #endif`,
        );
  };
  return material;
}
