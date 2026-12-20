import * as THREE from 'three';
import type { GeographicMap } from '../core/environment';
import { coverageRect, type Tile } from './geography';
import { waterReflectionSky } from './skyRadiance';
import reflectanceUrl from '../assets/geography/reservoir-reflectance.png';

type Coverage = NonNullable<GeographicMap['offshore']>;
type Uniforms = OffshoreWater['uniforms'];
export type OffshorePatch = Uniforms & { oceanRect: THREE.IUniform<THREE.Vector4> };

/** The mask follows the geographic tile UVs even when a lower-resolution photograph is displayed. */
export class OffshoreWater {
  readonly uniforms = {
    oceanMask: { value: null as THREE.Texture | null },
    oceanSky: { value: null as THREE.Texture | null },
    oceanReflectance: { value: null as THREE.Texture | null },
    oceanPhotoChannel: { value: 0 },
    oceanReady: { value: 0 },
    oceanRoughness: { value: 0 },
    oceanSkyLod: { value: 0 },
  };
  private disposed = false;

  constructor(
    private readonly config: Coverage,
    load: (hash: string) => Promise<THREE.Texture>,
  ) {
    this.uniforms.oceanPhotoChannel.value = config.photoChannel === 'green' ? 1 : 0;
    this.uniforms.oceanRoughness.value = Math.cbrt(config.rmsSlope / 6);
    const table = new THREE.TextureLoader().loadAsync(reflectanceUrl).then((texture) => {
      if (this.disposed) {
        texture.dispose();
        return;
      }
      texture.flipY = false;
      texture.generateMipmaps = false;
      texture.minFilter = THREE.LinearFilter;
      this.uniforms.oceanReflectance.value = texture;
    });
    const mask = load(config.texture).then((source) => {
      if (this.disposed) return;
      const texture = source.clone();
      texture.colorSpace = THREE.NoColorSpace;
      texture.flipY = true;
      texture.wrapS = texture.wrapT = THREE.ClampToEdgeWrapping;
      texture.needsUpdate = true;
      this.uniforms.oceanMask.value = texture;
    });
    void Promise.all([table, mask])
      .then(() => {
        if (!this.disposed) this.uniforms.oceanReady.value = 1;
      })
      .catch(() => {
        /* Keep the geographic imagery while either resource is unavailable. */
      });
  }

  setSky(sky: THREE.Texture | null) {
    const radiance = sky && (waterReflectionSky(sky) ?? sky);
    this.uniforms.oceanSky.value = radiance;
    // A facet tilt changes the reflected angle by twice the tilt. Convert this
    // angular width to texels in the latitude direction of the panorama.
    const height = radiance?.height ?? 1;
    this.uniforms.oceanSkyLod.value = Math.log2(
      Math.max(1, (2 * Math.atan(this.config.rmsSlope) * height) / Math.PI),
    );
  }

  patch(tile: Tile): OffshorePatch | undefined {
    const rect = coverageRect(tile, this.config.rect);
    if (rect) return { ...this.uniforms, oceanRect: { value: rect } };
  }

  dispose() {
    this.disposed = true;
    this.uniforms.oceanMask.value?.dispose();
    this.uniforms.oceanReflectance.value?.dispose();
  }
}

export const offshoreSamplers = /* glsl */ `
  uniform sampler2D oceanMask, oceanSky, oceanReflectance;
  uniform float oceanPhotoChannel, oceanReady, oceanRoughness, oceanSkyLod;
`;

export const offshoreRadiance = /* glsl */ `
  float seaWindCell(vec2 cell) {
    vec3 p = fract(cell.xyx * vec3(0.1031,0.1030,0.0973));
    p += dot(p,p.yzx + 33.33);
    return fract((p.x+p.y)*p.z);
  }
  // Unresolved gusts converge to the surveyed roughness at the horizon.
  float seaWindBand(vec2 p) {
    vec2 cell = floor(p), f = fract(p);
    f = f*f*(3.0-2.0*f);
    float band = mix(mix(seaWindCell(cell),seaWindCell(cell+vec2(1,0)),f.x),
                     mix(seaWindCell(cell+vec2(0,1)),seaWindCell(cell+vec2(1)),f.x),f.y);
    vec2 footprint = fwidth(p);
    return (band-0.5)*(1.0-smoothstep(0.25,1.0,max(footprint.x,footprint.y)));
  }
  vec3 openSeaRadiance(vec3 reflected, float cosine, vec3 body, vec2 worldXZ) {
    vec2 downwind = mat2(0.8,-0.6,0.6,0.8)*worldXZ;
    float windBand = seaWindBand(downwind/vec2(370.0,880.0))
                   + 0.42*seaWindBand(downwind/vec2(105.0,390.0)+19.3);
    // The lookup uses the cube root of RMS slope. The sky filter uses angular width.
    float logSlopeGain = windBand;
    vec2 size = vec2(textureSize(oceanReflectance,0));
    vec2 entry = vec2(sqrt(cosine),min(1.0,oceanRoughness*exp2(logSlopeGain/3.0)));
    vec3 lookup = texture2D(oceanReflectance,(entry*(size-1.0)+0.5)/size).rgb;
    float fresnel = lookup.r;
    // Visible wave faces reflect sky above the geometric horizon at grazing angles.
    // The LUT stores the displacement in units of pi, directly in panorama V.
    float elevationShift = (dot(lookup.gb,vec2(65280.0,255.0))-32768.0)/32767.0;
    vec2 skyUv = equirectUv(reflected);
    skyUv.y = clamp(skyUv.y + elevationShift,0.5,1.0);
    vec3 sky = textureLod(oceanSky,skyUv,max(0.0,oceanSkyLod+logSlopeGain)).rgb;
    return mix(body,sky,fresnel);
  }
`;

export const offshoreLight = /* glsl */ `
  if (oceanReady > 0.0 && path > 1800.0 && all(greaterThanEqual(oceanUv,vec2(0))) &&
      all(lessThanEqual(oceanUv,vec2(1)))) {
    vec2 mask = texture2D(oceanMask,oceanUv).rg;
    // In a surveyed anchorage, modeled hulls replace the vessels in the imagery.
    // Legacy grayscale maps have equal channels and retain the full photographic detail.
    float modeled = max(0.0,mask.r-mask.g) * oceanPhotoChannel;
    float fade = mix(smoothstep(1800.0,4000.0,path),smoothstep(1800.0,2400.0,path),modeled);
    float coverage = mask.r * fade * groundAirStrength;
    if (coverage > 0.0) {
      float cosine = clamp(-ray.y,0.0,1.0);
      vec3 sea = openSeaRadiance(vec3(ray.x,cosine,ray.z),cosine,vec3(0.03190,0.09084,0.08650),
                                 cameraPosition.xz + ray.xz*length(groundView));
      #ifdef USE_MAP
        // Transfer the photograph's local luminance contrast to the reflected sky.
        // At grazing angles an additive residual loses dark hulls against the bright sea.
        const vec3 luma = vec3(0.2126,0.7152,0.0722);
        float localMean = dot(texture2D(map,vMapUv,3.0).rgb,luma);
        float detail = dot(diffuseColor.rgb,luma) - localMean;
        sea *= mix(clamp(1.0 + detail / max(localMean,0.015),0.55,1.55),1.0,modeled);
      #endif
      gl_FragColor.rgb = mix(gl_FragColor.rgb,sea,coverage);
    }
  }`;
