import type * as THREE from 'three';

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

const marinePathShader = /* glsl */ `
  uniform sampler2D marinePath;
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
  }
`;

/** Returns the display-linear horizon light and the fraction scattered along a world-space ray. */
export function geographicAirShader(air: GroundAir) {
  return /* glsl */ `
    uniform sampler2D groundSky;
    uniform float groundSkyYaw, groundAirStrength, groundAirHalfDistance;
    ${air.marinePath ? marinePathShader : ''}
    vec4 geographicAirlight(inout vec3 ray, float distanceMeters) {
      float opticalPath = max(0.0, distanceMeters - 250.0);
      ${air.marinePath ? 'if (marineExtraDensity > 0.0) opticalPath += marineExtraDensity * marineDistance(ray, distanceMeters);' : ''}
      float c = cos(groundSkyYaw), s = sin(groundSkyYaw);
      ray.xz = mat2(c,s,-s,c) * ray.xz;
      vec3 horizon = texture2D(groundSky, equirectUv(normalize(vec3(ray.x, 0.012, ray.z)))).rgb;
      float scatter = (1.0 - exp2(-opticalPath / groundAirHalfDistance)) * groundAirStrength;
      return vec4(horizon, scatter);
    }
  `;
}
