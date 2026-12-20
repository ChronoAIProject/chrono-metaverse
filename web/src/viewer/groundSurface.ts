import { surfaceNoise } from './surfaceVariation';
import { skyRadiance } from './skyRadiance';
import * as THREE from 'three';
import type { GroundLayer } from '../core/externalSource';
import turfColor from '../assets/geography/turf-quilt-color.webp';
import turfSurface from '../assets/geography/turf-quilt-surface.webp';
import paversColor from '../assets/geography/pavers-color.webp';
import paversSurface from '../assets/geography/pavers-surface.webp';

/** 两张贴图还原一套实物材质，线性表面图的 R、G 为切线法线，B 为粗糙度。 */
export function groundSurfaceMaterial(
  kind: GroundLayer['material'],
  paverGrain = 1,
  weatheringStops = 0,
  faceDampness = 0.68,
) {
  const turf = kind === 'turf';
  const loader = new THREE.TextureLoader();
  let loaded = 0;
  const ready = () => {
    if (++loaded === 2) material.visible = true;
  };
  const map = loader.load(turf ? turfColor : paversColor, ready);
  const surface = loader.load(turf ? turfSurface : paversSurface, ready);
  map.colorSpace = THREE.SRGBColorSpace;
  for (const texture of [map, surface]) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.anisotropy = 8;
  }
  const material = new THREE.MeshStandardMaterial({
    color: turf ? 0xc9dbbe : 0xffffff,
    map,
    normalMap: surface,
    // Grass picks up variation from the aerial image. Stone covers the mapped ground below it.
    transparent: turf,
    opacity: turf ? 0.76 : 1,
    roughness: 1,
    metalness: 0,
    side: THREE.DoubleSide,
  });
  material.visible = false;
  material.forceSinglePass = true;
  material.name = 'ground:' + kind;
  material.normalScale.setScalar(turf ? 0.72 : 0.82);
  let filmSky: THREE.Texture | null = null;
  if (!turf) {
    material.onBeforeRender = (_renderer, scene) => {
      // An explicitly lit scene or a material with its own environment keeps its usual lighting.
      if (material.envMap !== filmSky) {
        if (filmSky) material.needsUpdate = true;
        filmSky = null;
        if (material.envMap) return;
      }
      const sky = scene.background;
      const radiance =
        !scene.environment &&
        sky instanceof THREE.Texture &&
        sky.mapping === THREE.EquirectangularReflectionMapping
          ? (skyRadiance.get(sky) ?? null)
          : null;
      if (filmSky !== radiance) {
        filmSky = material.envMap = radiance;
        material.needsUpdate = true;
      }
      if (filmSky) material.envMapRotation.copy(scene.backgroundRotation);
    };
  }
  const adjustGrain = !turf && paverGrain < 1;
  const weathered = !turf && weatheringStops > 0;
  material.customProgramCacheKey = () =>
    'ground:' +
    kind +
    (filmSky ? ':film-sky' : '') +
    (adjustGrain ? ':stone-grain' : '') +
    (weathered ? ':weathering' : '');
  material.onBeforeCompile = (shader) => {
    if (!turf) {
      shader.uniforms.paverFaceDampness = { value: faceDampness };
      shader.fragmentShader = 'uniform float paverFaceDampness;\n' + shader.fragmentShader;
    }
    if (weathered) {
      shader.uniforms.paverWeatheringStops = { value: weatheringStops };
      shader.fragmentShader = 'uniform float paverWeatheringStops;\n' + shader.fragmentShader;
    }
    if (adjustGrain) {
      shader.uniforms.paverGrain = { value: paverGrain };
      shader.fragmentShader = 'uniform float paverGrain;\n' + shader.fragmentShader;
    }
    if (!turf) {
      // 面与压顶石各自展开 UV，米制位置让一片湿痕能连续绕过石缘。
      shader.vertexShader =
        'varying vec2 pavingMeters;\n' +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          '#include <begin_vertex>\n pavingMeters=position.xz;',
        );
      shader.fragmentShader = 'varying vec2 pavingMeters;\n' + shader.fragmentShader;
      if (filmSky) {
        // Existing sky lighting covers diffuse response. Only the retained water film reflects the panorama.
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_maps>',
          `vec3 dryIrradiance = iblIrradiance;
           vec3 dryRadiance = radiance;
           #include <lights_fragment_maps>
           iblIrradiance = dryIrradiance;
           float reflectedFilm = film;
           #ifdef HAS_GROUND_SKY
             reflectedFilm *= groundSkyVisibility;
           #endif
           radiance = mix(dryRadiance, radiance, reflectedFilm);`,
        );
      }
    }
    // 几何 UV 以米为单位。石材定向铺设，草皮交错采样两个方向，消除周期纹。
    const sample = turf
      ? /* glsl */ `
      // Two continuous areas of grass use independent scan phases. Warp the boundaries
      // at two metre scales so neither the edge nor the sample repeats in parallel bands.
      vec2 offsets=vec2(surfaceField(vMapUv*.067),surfaceField(vMapUv*.083+19.4));
      vec2 uvA=vMapUv/4.2+offsets*1.4;
      mat2 turn=mat2(0.6,-0.8,0.8,0.6);
      vec2 uvB=turn*(vMapUv/4.2)*0.91+vec2(0.37,0.71)-offsets.yx;
      float blend=smoothstep(.29,.71,surfaceField(vMapUv*.21+offsets));
      vec3 albedo=mix(texture2D(map,uvA).rgb,texture2D(map,uvB).rgb,blend);
      vec3 propsA=texture2D(normalMap,uvA).rgb, propsB=texture2D(normalMap,uvB).rgb;
      vec2 slope=mix(propsA.rg*2.0-1.0,(propsB.rg*2.0-1.0)*turn,blend);
      float rough=mix(propsA.b,propsB.b,blend);
      float lawn=surfaceField(vMapUv*.048+offsets*.82);
      float wear=0.52*surfaceField(vMapUv*0.044)+0.32*surfaceField(vMapUv*0.14)+0.16*surfaceField(vMapUv*0.46);
      float dryFraction = smoothstep(0.25, 0.73, wear);
      #ifdef HAS_TURF_COVERAGE
        // The survey already supplies parcel-scale wear. Keep the scan and its mean tint.
        dryFraction = mix(dryFraction, 0.5, 0.8 * turfCoverage);
        lawn = mix(lawn, 0.5, 0.8 * turfCoverage);
      #endif
      vec3 turfTone=mix(vec3(0.79,0.87,0.83),vec3(1.32,1.10,0.90),dryFraction);
      diffuseColor.rgb*=albedo*turfTone*mix(.77,1.17,lawn);`
      : /* glsl */ `
      vec2 uvA=vMapUv/2.0;
      // Measured mortar centres start at U = .0955 and V = 0 in the square scan.
      ivec2 slab=ivec2(floor((uvA-vec2(.0955,0.))*5.0));
      float batch=surfaceCorner(slab);
      vec2 offset=floor(vec2(batch,surfaceCorner(slab+ivec2(73,11)))*4.99)/5.0;
      vec2 dx=dFdx(uvA), dy=dFdy(uvA);
      vec3 albedo=textureGrad(map,uvA+offset,dx,dy).rgb;
      ${
        adjustGrain
          ? `// Average the interior of this slab at the corresponding mip level.
      vec2 cell=fract((uvA-vec2(.0955,0.))*5.0);
      vec2 centre=uvA+offset+(0.5-cell)/5.0;
      float lod=log2(float(textureSize(map,0).x)/10.0);
      vec3 meanColor=max(textureLod(map,centre,lod).rgb,vec3(0.0001));
      vec2 edges=min(cell,1.0-cell);
      float interior=smoothstep(0.013,0.042,min(edges.x,edges.y));
      vec3 grain=max(albedo/meanColor,vec3(0.0001));
      albedo=mix(albedo,meanColor*pow(grain,vec3(paverGrain)),interior);
      `
          : ''
      }
      ${
        weathered
          ? `// Continuous surface wear can cross both a joint and its raised edge.
      float wear=surfaceField(pavingMeters*0.37)-0.5;
      // Shift part of the per-slab variation into the continuous field.
      float slabRange=1.0-0.5*min(paverWeatheringStops/1.3,1.0);
      albedo*=mix(1.0,mix(.88,1.13,batch),slabRange)*exp2(paverWeatheringStops*wear);`
          : 'albedo*=mix(.88,1.13,batch);'
      }
      vec4 props=textureGrad(normalMap,uvA+offset,dx,dy);
      float retention=clamp((props.a*255.0-128.0)/124.0,0.0,1.0);
      float moisture=surfaceField(pavingMeters*0.13)*0.72+surfaceField(pavingMeters*0.38)*0.28;
      // A joint holds more water only within a damp stretch of paving.
      float wetArea=smoothstep(0.42,0.77,moisture);
      float damp=wetArea*mix(paverFaceDampness,1.0,retention);
      float film=damp*smoothstep(0.28,0.84,retention);
      vec2 slope=(props.rg*2.0-1.0)*(1.0-0.65*film);
      // 斜视时一个像素覆盖更多细纹，扩大湿石高光以减少闪点。
      float footprint=1024.0*max(length(dFdx(uvA)),length(dFdy(uvA)));
      float wetRoughness=mix(0.34,0.54,smoothstep(1.0,14.0,footprint));
      float rough=mix(max(props.b,0.48),wetRoughness,film);
      diffuseColor.rgb*=albedo*mix(vec3(1.04),vec3(0.43,0.47,0.50),damp);`;
    shader.fragmentShader =
      surfaceNoise +
      shader.fragmentShader
        .replace('#include <map_fragment>', sample)
        .replace(
          '#include <roughnessmap_fragment>',
          turf ? 'float roughnessFactor=mix(0.84,0.99,rough);' : 'float roughnessFactor=rough;',
        )
        .replace(
          '#include <lights_fragment_end>',
          turf
            ? '#include <lights_fragment_end>\nreflectedLight.directSpecular *= 0.10;'
            : '#include <lights_fragment_end>',
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
        vec3 surfaceNormal=vec3(slope*normalScale,sqrt(max(0.0001,1.0-dot(slope,slope))));
        normal=normalize(tbn*surfaceNormal);`,
        );
  };
  material.addEventListener('dispose', () => {
    map.dispose();
    surface.dispose();
  });
  return material;
}

export function applyGroundSkyOcclusion(
  material: THREE.MeshStandardMaterial,
  texture: THREE.Texture,
  transform: THREE.Matrix3,
  strength: number,
) {
  const compile = material.onBeforeCompile.bind(material);
  const key = material.customProgramCacheKey.bind(material);
  material.customProgramCacheKey = () => key() + '|ground-sky';
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    shader.uniforms.groundOcclusionMask = { value: texture };
    shader.uniforms.groundSkyTransform = { value: transform };
    shader.uniforms.groundSkyStrength = { value: strength };
    shader.vertexShader =
      'uniform mat3 groundSkyTransform;\nvarying vec2 groundSkyUv;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        // Curbs have strip UVs. Their positions use the same member metres as the paving.
        '#include <begin_vertex>\ngroundSkyUv = (groundSkyTransform * vec3(position.x, -position.z, 1.0)).xy;',
      );
    shader.fragmentShader =
      '#define HAS_GROUND_SKY\nuniform sampler2D groundOcclusionMask;\nuniform float groundSkyStrength;\nvarying vec2 groundSkyUv;\n' +
      shader.fragmentShader
        .replace(
          '#include <lights_fragment_begin>',
          `vec2 edgeDistance = min(groundSkyUv, 1.0 - groundSkyUv);
           float cover = smoothstep(0.0, 0.016, min(edgeDistance.x, edgeDistance.y));
           float blocked = texture2D(groundOcclusionMask, groundSkyUv).r * cover;
           float groundSkyVisibility = 1.0 - groundSkyStrength * blocked;
           #include <lights_fragment_begin>`,
        )
        .replace(
          '#include <aomap_fragment>',
          '#include <aomap_fragment>\nreflectedLight.indirectDiffuse *= groundSkyVisibility;',
        );
  };
  material.needsUpdate = true;
}
