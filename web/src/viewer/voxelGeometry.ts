import * as THREE from 'three';
import type { VoxelPart } from '../core/voxels';

export function voxelGeometry(part: VoxelPart): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const colors = new Float32Array(part.colors.length);
  const c = new THREE.Color();
  for (let i = 0; i < part.colors.length; i += 3) {
    c.setRGB(part.colors[i]!, part.colors[i + 1]!, part.colors[i + 2]!, THREE.SRGBColorSpace);
    colors[i] = c.r;
    colors[i + 1] = c.g;
    colors[i + 2] = c.b;
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(part.uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(part.indices, 1));
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}
