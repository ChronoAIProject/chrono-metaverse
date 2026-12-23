import * as THREE from 'three';
import type { StyleLook } from '../core/styles';

/** 仅调色的空间仍保留原来的天空、环境遮蔽和表面法线。白模、全息等沿用各自的画法。 */
export function acceptsCityFinish(look?: StyleLook) {
  return !look || Object.keys(look).every((k) => k === 'tint');
}

/** 按物件明确指定的材质槽应用效果。遮罩图也用于栏杆、土壤和根部落叶。 */
export function finishSlot(slots: unknown, name: string) {
  return Array.isArray(slots) && slots.includes(name);
}

/** 叶簇法线代表平均朝向。让背光穿过单层叶片，厚叶团保留原有遮蔽，沿用灯光阴影。 */
export function leafTransmission(material: THREE.Material) {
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
  const direct = THREE.ShaderChunk.lights_physical_pars_fragment.replace(
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseContribution );',
    `float leafCosine = dot(geometryNormal, directLight.direction);
     float againstSun = max(0., -dot(geometryViewDir, directLight.direction));
     vec3 transmission = vec3(.24,.29,.11) * max(0., -leafCosine) * (.45 + .55 * againstSun);
     vec3 illumination = directLight.color * (vec3(.045 + .90 * max(0., leafCosine)) + transmission);
     reflectedLight.directDiffuse += illumination * BRDF_Lambert(material.diffuseContribution);`,
  );
  material.customProgramCacheKey = () => key + '|leaf-transmission-v1';
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <lights_physical_pars_fragment>', direct)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
       float leafEnergy = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
       diffuseColor.rgb = mix(diffuseColor.rgb,vec3(leafEnergy),.12) * vec3(.88,.78,.89);`,
      );
  };
}

/** 实景图已记录部分光照。只对作者标记且缺少粗糙度的照片表面补间接光。 */
export function photoFinish(material: THREE.Material) {
  if (
    !(material instanceof THREE.MeshStandardMaterial) ||
    !material.map ||
    material.transparent ||
    material.roughness !== 0 ||
    material.metalness !== 0 ||
    material.roughnessMap ||
    material.alphaTest !== 0
  )
    return;
  material.roughness = 0.64;
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + '|photo-finish-v1';
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
       float surveyLuma = dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
       float darker = 1.0-smoothstep(.014,.142,surveyLuma);
       roughnessFactor = mix(.76,.42,darker);`,
      )
      .replace(
        '#include <opaque_fragment>',
        `vec3 facadeN = inverseTransformDirection(normal,viewMatrix);
       float vertical = 1.0-smoothstep(.28,.76,abs(facadeN.y));
       float glancing = 1. - clamp(abs(dot(normal,normalize(vViewPosition))),0.,1.);
       // 限制暗部的环境反射。保留照片中的分缝，避免将背光或屋顶整片视为镜面。
       vec3 bounced = vec3(.12,.155,.18);
       if (cityHasSky) {
         vec3 ray = inverseTransformDirection(reflect(-normalize(vViewPosition),normal),viewMatrix);
         float c=cos(citySkyYaw),s=sin(citySkyYaw);
         ray.xz=mat2(c,s,-s,c)*ray.xz;
         ray.y=max(.02,ray.y);
         bounced = mix(bounced, min(vec3(.66),textureLod(citySky,equirectUv(normalize(ray)),4.).rgb),.45);
       }
       float weakGloss = vertical * (.012 + darker * (.095 + .14 * glancing * glancing));
       outgoingLight = mix(outgoingLight,bounced,weakGloss);
       #include <opaque_fragment>`,
      );
  };
}
