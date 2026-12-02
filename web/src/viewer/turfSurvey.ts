import * as THREE from 'three';
import type { SurfaceRaster, TurfColorSurvey } from '../core/environment';
import type { GeoReference } from './geography';

/** Bed colour and grass blades sample the same patch at the same world position. */
export const turfSampling = /* glsl */ `
  float turfCoordinates(vec2 metres, out vec2 uvA, out vec2 uvB) {
    vec2 offsets = vec2(surfaceField(metres*.067), surfaceField(metres*.083+19.4));
    uvA = metres/4.2 + offsets*1.4;
    uvB = mat2(.6,-.8,.8,.6)*metres/4.2 + offsets.yx*.91;
    return smoothstep(.22,.78,surfaceField(metres*.21+offsets));
  }
  vec3 aerialTurfColor(vec3 scan, vec3 photo) {
    const vec3 luma = vec3(.2126, .7152, .0722);
    // Centre the red-green difference on the median of the visible lawns and limit the influence of deep aerial shadows.
    float warmth = clamp((photo.r - photo.g) / max(dot(photo, luma), .015) + .20, -.45, .45);
    vec3 tinted = scan * (1.0 + warmth * vec3(.95, -.29, -.70));
    return tinted * (dot(scan, luma) / max(dot(tinted, luma), .000001));
  }
`;

/** Polygon UVs are member metres (x, -z), including geographic heading and origin. */
export function surfaceRasterTransform(reference: GeoReference, corners: SurfaceRaster['corners']) {
  const [origin, east, north] = corners.map(([lon, lat]) => reference.point(lon, lat));
  if (!origin || !east || !north) return;
  east.sub(origin);
  north.sub(origin);
  const basis = new THREE.Matrix3().set(
    east.x,
    north.x,
    origin.x,
    -east.z,
    -north.z,
    -origin.z,
    0,
    0,
    1,
  );
  if (Math.abs(basis.determinant()) < 1e-6) return;
  return basis.invert();
}

export function applyTurfSurvey(
  material: THREE.MeshStandardMaterial,
  reference: GeoReference,
  survey: TurfColorSurvey,
  load: (hash: string) => Promise<THREE.Texture>,
) {
  const transform = surfaceRasterTransform(reference, survey.corners);
  if (!transform) return;
  let texture: THREE.Texture | undefined;
  let disposed = false;
  material.addEventListener('dispose', () => {
    disposed = true;
    texture?.dispose();
  });
  void load(survey.texture)
    .then((source) => {
      if (disposed) return;
      texture = source.clone();
      texture.colorSpace = THREE.NoColorSpace;
      texture.flipY = true;
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.minFilter = THREE.LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.needsUpdate = true;
      const compile = material.onBeforeCompile.bind(material);
      const key = material.customProgramCacheKey();
      const scale =
        survey.reflectanceScale && new THREE.Vector3().fromArray(survey.reflectanceScale);
      material.customProgramCacheKey = () => key + (scale ? '|turf-survey-scale' : '|turf-survey');
      material.onBeforeCompile = (shader, renderer) => {
        compile(shader, renderer);
        shader.uniforms.turfSurvey = { value: texture };
        if (scale) shader.uniforms.turfScale = { value: scale };
        shader.uniforms.turfTransform = { value: transform };
        shader.vertexShader =
          'uniform mat3 turfTransform;\nvarying vec2 turfSurveyUv;\n' +
          shader.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\nturfSurveyUv = (turfTransform * vec3(uv, 1.0)).xy;',
          );
        shader.fragmentShader =
          (scale ? '#define HAS_TURF_COVERAGE\nuniform vec3 turfScale;\n' : '') +
          'uniform sampler2D turfSurvey;\nvarying vec2 turfSurveyUv;\n' +
          shader.fragmentShader.replace(
            '#include <clipping_planes_fragment>',
            `
          #include <clipping_planes_fragment>
          bool inSurvey = all(greaterThanEqual(turfSurveyUv, vec2(0.0))) &&
                          all(lessThanEqual(turfSurveyUv, vec2(1.0)));
          vec4 surveySample = texture2D(turfSurvey, turfSurveyUv);
          vec3 turfGain = surveySample.rgb * (255.0 / 128.0);
          #ifdef HAS_TURF_COVERAGE
            float turfCoverage = inSurvey ? clamp((surveySample.a * 255.0 - 128.0) / 127.0, 0.0, 1.0) : 0.0;
            turfGain *= mix(vec3(1.0), turfScale, turfCoverage);
          #endif
          // Polygon UVs are metres. Compute derivatives before the parcel boundary branch.
          vec2 dx = dFdx(vMapUv), dy = dFdy(vMapUv);
          float pixelMetres = sqrt(abs(dx.x * dy.y - dx.y * dy.x));
          if (inSurvey) {
            diffuseColor.rgb *= turfGain;
            // As each pixel covers more grass, let the underlying imagery carry its colour.
            vec2 edge = min(turfSurveyUv, 1.0 - turfSurveyUv) * vec2(textureSize(turfSurvey, 0));
            float coverage = smoothstep(0.0, 2.0, min(edge.x, edge.y));
            diffuseColor.a *= mix(1.0, 0.40, coverage * smoothstep(0.25, 1.25, pixelMetres));
          }`,
          );
      };
      material.needsUpdate = true;
    })
    .catch(() => {
      /* The existing turf scan remains available when the geographic asset cannot load. */
    });
}
