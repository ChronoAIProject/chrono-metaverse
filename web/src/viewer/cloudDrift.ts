import * as THREE from 'three';
import type { SkyDaylight } from '../core/environment';
import { CITY_REFLECTION_LAYER } from './mapReflection';

/** Offsets are fractions of the cloud-plane height, in panorama coordinates. */
const still = new THREE.Vector4(0, 0, 0, 0);
const fields = new WeakMap<THREE.Scene, THREE.Vector4>();
export const cloudField = (scene: THREE.Scene) => fields.get(scene) ?? still;

// The photographic solar disc stays registered to the scene light. Displacement
// vanishes at the horizon as the intersection with the cloud plane recedes.
export const cloudSampling = /* glsl */ `
  uniform vec4 cloudDrift;
  vec3 cloudRay(vec3 ray) {
    float disk = dot(ray.xz, cloudDrift.zw) + ray.y * sqrt(max(0.0, 1.0-dot(cloudDrift.zw,cloudDrift.zw)));
    ray.xz += ray.y * smoothstep(0.015,0.12,ray.y) * (1.0-smoothstep(0.97,0.999,disk)) * cloudDrift.xy;
    return normalize(ray);
  }
`;

export class CloudDrift {
  private readonly field = new THREE.Vector4();
  private readonly mesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>;
  private phase = 0;
  private last?: number;

  constructor(
    private readonly scene: THREE.Scene,
    daylight: SkyDaylight,
    yaw: number,
    private readonly angularSpeed: number,
  ) {
    const elevation = THREE.MathUtils.degToRad(daylight.elevation);
    const azimuth = THREE.MathUtils.degToRad(daylight.azimuth);
    this.field.set(
      0,
      0,
      Math.cos(azimuth) * Math.cos(elevation),
      Math.sin(azimuth) * Math.cos(elevation),
    );
    fields.set(scene, this.field);
    const material = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        source: { value: null },
        basis: { value: new THREE.Vector2(Math.cos(yaw), Math.sin(yaw)) },
        cloudDrift: { value: this.field },
      },
      vertexShader: `varying vec3 ray;
        void main() {
          ray=position;
          gl_Position=projectionMatrix*vec4(mat3(viewMatrix)*position,1.0);
          gl_Position.z=gl_Position.w;
        }`,
      fragmentShader: `#include <common>
        uniform sampler2D source; uniform vec2 basis; varying vec3 ray;
        ${cloudSampling}
        void main() {
          vec3 dir=normalize(ray);
          dir.xz=mat2(basis.x,basis.y,-basis.y,basis.x)*dir.xz;
          gl_FragColor=texture2D(source,equirectUv(cloudRay(dir)));
          #include <colorspace_fragment>
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material);
    this.mesh.name = 'Drifting cloud panorama';
    this.mesh.frustumCulled = false;
    this.mesh.layers.enable(CITY_REFLECTION_LAYER);
    this.mesh.renderOrder = 1000000;
    this.mesh.visible = false;
    this.mesh.onBeforeRender = (_renderer, renderScene) => {
      material.uniforms.source!.value = renderScene.background;
    };
    this.scene.add(this.mesh);
  }

  update(ready: boolean, now?: number) {
    if (now !== undefined && this.last !== undefined && ready) {
      const dt = THREE.MathUtils.clamp((now - this.last) / 1000, 0, 0.1);
      // A slowly turning horizontal wind keeps a single photograph continuous
      // indefinitely. It never scrolls past a texture edge or crossfades clouds.
      const radius = 0.115;
      this.phase = (this.phase + (dt * this.angularSpeed) / radius) % (2 * Math.PI);
      this.field.x = radius * Math.sin(this.phase);
      this.field.y = radius * (1 - Math.cos(this.phase));
    }
    this.last = ready ? now : undefined;
    this.mesh.visible = ready && this.phase !== 0;
    return this.field;
  }

  dispose() {
    fields.delete(this.scene);
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
