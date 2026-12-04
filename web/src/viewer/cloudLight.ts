import * as THREE from 'three';
import type { CloudLayer, SkyDaylight } from '../core/environment';
import { placePoint, type Placement } from '../core/scene';

/** A sheet of relative sunlight, registered in member metres. Code 128 is neutral. */
export class CloudLight {
  private revision = 0;
  private driftScale = 0;
  private readonly heading = new THREE.Vector2();
  private readonly originUv = new THREE.Vector2();
  private readonly uniforms = {
    cloudSheet: { value: null as THREE.Texture | null },
    cloudReady: { value: false },
    cloudDirectFraction: { value: 0 },
    cloudU: { value: new THREE.Vector4() },
    cloudV: { value: new THREE.Vector4() },
  };

  set(
    layer: CloudLayer,
    daylight: SkyDaylight,
    skyYaw: number,
    placement: Placement,
    load: (hash: string) => Promise<THREE.Texture>,
    groundHeight = 0,
  ) {
    this.clear();
    const revision = this.revision;
    this.uniforms.cloudDirectFraction.value = daylight.directFraction;
    const azimuth = THREE.MathUtils.degToRad(daylight.azimuth - skyYaw);
    const slope = 1 / Math.tan(THREE.MathUtils.degToRad(daylight.elevation));
    const theta = THREE.MathUtils.degToRad(placement.rotation);
    const origin = new THREE.Vector4(...placePoint(placement, layer.center), 0);
    const { cloudU, cloudV } = this.uniforms;
    // Intersect the solar ray with the cloud plane. Convert its XZ coordinates
    // back into the member frame before sampling the registered sheet.
    cloudU.value.set(Math.cos(theta), -slope * Math.cos(azimuth), -Math.sin(theta), 0);
    cloudV.value.set(Math.sin(theta), -slope * Math.sin(azimuth), Math.cos(theta), 0);
    for (const axis of [cloudU.value, cloudV.value]) {
      axis.multiplyScalar(1 / layer.width);
      axis.w = 0.5 - axis.dot(origin);
    }
    this.originUv.set(cloudU.value.w, cloudV.value.w);
    this.heading.set(
      Math.cos(THREE.MathUtils.degToRad(skyYaw)),
      Math.sin(THREE.MathUtils.degToRad(skyYaw)),
    );
    this.driftScale = Math.max(0, layer.center[1] - groundHeight) / layer.width;
    void load(layer.texture)
      .then((source) => {
        if (revision !== this.revision) return;
        const map = source.clone();
        map.colorSpace = THREE.NoColorSpace;
        map.flipY = true;
        map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
        map.generateMipmaps = false;
        map.minFilter = map.magFilter = THREE.LinearFilter;
        map.needsUpdate = true;
        this.uniforms.cloudSheet.value = map;
        this.uniforms.cloudReady.value = true;
      })
      .catch(() => {
        /* Keep the configured daylight when the optional sheet is unavailable. */
      });
  }

  drift(x: number, z: number) {
    // Convert the panorama-plane offset back into the registered member sheet.
    const { cloudU, cloudV } = this.uniforms;
    cloudU.value.w = this.originUv.x + (this.heading.x * x + this.heading.y * z) * this.driftScale;
    cloudV.value.w = this.originUv.y + (-this.heading.y * x + this.heading.x * z) * this.driftScale;
  }

  clear() {
    this.revision++;
    this.uniforms.cloudSheet.value?.dispose();
    this.uniforms.cloudSheet.value = null;
    this.uniforms.cloudReady.value = false;
  }

  applyWater(material: THREE.ShaderMaterial) {
    Object.assign(material.uniforms, this.uniforms);
    material.defines.WATER_CLOUD_LIGHT = 1;
  }

  apply(material: THREE.Material, receiver: 'model' | 'aerial' | 'ground' = 'model') {
    const aerial = receiver === 'aerial';
    if (material.userData.waterSurface || (material.transparent && receiver === 'model')) return;
    const baked = material instanceof THREE.MeshBasicMaterial;
    if (
      !baked &&
      !(
        material instanceof THREE.MeshLambertMaterial ||
        material instanceof THREE.MeshStandardMaterial
      )
    )
      return;
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () =>
      key + '/regional-cloud-' + (aerial ? 'aerial' : baked ? 'baked' : 'lit');
    const uniforms = this.uniforms;
    material.onBeforeCompile = function (shader, renderer) {
      compile.call(this, shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader =
        'uniform vec4 cloudU, cloudV; varying vec2 cloudUv;\n' +
        shader.vertexShader.replace(
          '#include <project_vertex>',
          `#include <project_vertex>
        vec4 cloudWorld = vec4(cameraPosition + transpose(mat3(viewMatrix)) * mvPosition.xyz, 1.0);
        cloudUv = vec2(dot(cloudU,cloudWorld),dot(cloudV,cloudWorld));`,
        );
      shader.fragmentShader =
        `varying vec2 cloudUv; uniform sampler2D cloudSheet;
        uniform bool cloudReady; uniform float cloudDirectFraction;
        float cloudSunlight() {return cloudReady ? texture2D(cloudSheet,cloudUv).r*(255.0/128.0) : 1.0;}
        ` + shader.fragmentShader;
      if (aerial && !baked) {
        // Aerial tiles already contain their illumination. Modulate the directly
        // illuminated portion, preserving both the local shadow and the skylight.
        shader.fragmentShader = shader.fragmentShader.replace(
          'mix(groundShadow, vec3(1.0), getShadowMask())',
          '(groundShadow + (vec3(1.0)-groundShadow)*getShadowMask()*cloudSunlight())',
        );
      } else if (baked) {
        // Offshore reflections recover hull and wave contrast from the unlit
        // aerial image. Keep those source pixels available to that later pass.
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          'outgoingLight *= mix(1.0,cloudSunlight(),cloudDirectFraction);\n#include <opaque_fragment>',
        );
      } else {
        // The daylight setup has one directional source. Attenuate its direct
        // lobes after either shadow path and keep the chunks available to ground hooks.
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <lights_fragment_end>',
          `#include <lights_fragment_end>
          #if NUM_DIR_LIGHTS == 1 && NUM_POINT_LIGHTS == 0 && NUM_SPOT_LIGHTS == 0 && NUM_RECT_AREA_LIGHTS == 0
            float solarGain = cloudSunlight();
            reflectedLight.directDiffuse *= solarGain;
            reflectedLight.directSpecular *= solarGain;
          #endif`,
        );
      }
    };
  }
}
