import * as THREE from 'three';
import { placePoint, type Placement } from '../core/scene';

export const MAX_CANOPY_BEND = 25 * 0.0085;

// XZ is the direction of travel in world coordinates, Y is the root plane.
export function canopyWindField(heading: unknown, rootY: number, placement: Placement) {
  if (typeof heading !== 'number' || !Number.isFinite(heading)) return undefined;
  const angle = THREE.MathUtils.degToRad(heading + placement.rotation);
  return new THREE.Vector3(
    Math.sin(angle),
    placePoint(placement, [0, rootY, 0])[1],
    Math.cos(angle),
  );
}

export function applyCanopyWind(
  material: THREE.Material,
  field: THREE.Vector3,
  clock: { value: THREE.Vector2 },
) {
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => key + '|canopy-wind';
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.uniforms.canopyWindField = { value: field };
    shader.uniforms.canopyWindClock = clock;
    shader.vertexShader =
      'uniform vec3 canopyWindField;\nuniform vec2 canopyWindClock;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vec3 canopyPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;
        float height = clamp(canopyPosition.y - canopyWindField.y - 1.0, 0.0, 25.0);
        float bend = canopyWindClock.y * 0.0085 * height * smoothstep(0.0, 6.0, height);
        vec2 axis = canopyWindField.xz;
        float gust = sin(dot(canopyPosition.xz, axis) * 0.075 - canopyWindClock.x);
        float flutter = sin(dot(canopyPosition.xz, vec2(0.23, 0.17)) + 0.19 * height + 2.7 * canopyWindClock.x);
        vec2 shift = axis * (bend * (0.78 * gust + 0.22 * flutter));
        transformed += inverse(mat3(modelMatrix)) * vec3(shift.x, 0.0, shift.y);`,
      );
  };
}

/** Three tests object-space bounding spheres before the vertex shader runs. */
export function expandCanopyBounds(mesh: THREE.Mesh) {
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  // The final asset fit and its glTF quantization scale are known at the first cull.
  Object.assign(mesh, {
    boundingSphere: null,
    computeBoundingSphere(this: THREE.Mesh & { boundingSphere: THREE.Sphere }) {
      this.boundingSphere = this.geometry.boundingSphere!.clone();
      const inverse = new THREE.Matrix4().copy(this.matrixWorld).invert();
      this.boundingSphere.radius += MAX_CANOPY_BEND * inverse.getMaxScaleOnAxis();
    },
  });
}
