import * as THREE from 'three';
import { tileBounds, type GeoReference, type Tile } from './geography';

// Three horizontal bearings approximate the cosine-weighted sky in front of a vertical wall.
const bearings = [-Math.PI / 3, 0, Math.PI / 3].map((angle) => ({
  cos: Math.cos(angle),
  sin: Math.sin(angle),
  weight: angle === 0 ? 0.5 : 0.25,
}));
const distances = [18, 32, 58, 105, 190, 342];

/** Bake diffuse sky visibility as the tile is decoded. Positions are in the map member's metres. */
export function facadeSkylight(
  geometry: THREE.BufferGeometry,
  reference: GeoReference,
  tile: Tile,
) {
  const position = geometry.getAttribute('position');
  const normal = geometry.getAttribute('normal');
  const values = new Uint8Array(position.count).fill(255);
  const attribute = new THREE.Uint8BufferAttribute(values, 1, true);
  const indices = geometry.index;
  if (!indices || !position.count) return attribute;

  const [west, south, east, north] = tileBounds(tile);
  const sw = reference.point(west, south, 0);
  const dx = reference.point(east, south, 0).sub(sw);
  const dz = reference.point(west, north, 0).sub(sw);
  const width = Math.hypot(dx.x, dx.z),
    depth = Math.hypot(dz.x, dz.z);
  const det = dx.x * dz.z - dx.z * dz.x;
  if (Math.abs(det) < 1) return attribute;
  const cells = THREE.MathUtils.clamp(Math.ceil(Math.max(width, depth) / 12), 8, 192);
  const ux = (cells * dz.z) / det,
    uz = (-cells * dz.x) / det;
  const vx = (-cells * dx.z) / det,
    vz = (cells * dx.x) / det;
  const u = new Float32Array(position.count),
    v = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i) - sw.x,
      z = position.getZ(i) - sw.z;
    u[i] = ux * x + uz * z;
    v[i] = vx * x + vz * z;
  }

  const heights = new Float32Array(cells * cells).fill(-Infinity);
  let work = 0;
  for (let i = 0; i < indices.count; i += 3) {
    const a = indices.getX(i),
      b = indices.getX(i + 1),
      c = indices.getX(i + 2);
    if (normal.getY(a) < 0.95 || normal.getY(b) < 0.95 || normal.getY(c) < 0.95) continue;
    const ax = u[a]!,
      ay = v[a]!,
      bx = u[b]!,
      by = v[b]!,
      cx = u[c]!,
      cy = v[c]!;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-7) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
    const x1 = Math.min(cells - 1, Math.floor(Math.max(ax, bx, cx) - 0.5));
    const y0 = Math.max(0, Math.ceil(Math.min(ay, by, cy) - 0.5));
    const y1 = Math.min(cells - 1, Math.floor(Math.max(ay, by, cy) - 0.5));
    // Pathological overlapping footprints must still fit the tile decoder's work budget.
    work += Math.max(0, x1 - x0 + 1) * Math.max(0, y1 - y0 + 1);
    if (work > 8_000_000) return attribute;
    const top = position.getY(a);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5 - ax,
          py = y + 0.5 - ay;
        const s = (px * (cy - ay) - py * (cx - ax)) / area;
        const t = ((bx - ax) * py - (by - ay) * px) / area;
        if (s >= 0 && t >= 0 && s + t <= 1) {
          const index = y * cells + x;
          heights[index] = Math.max(heights[index]!, top);
        }
      }
    }
  }

  for (let i = 0; i < position.count; i++) {
    if (Math.abs(normal.getY(i)) > 0.35) continue;
    const x = u[i]!,
      y = v[i]!;
    // A clipped footprint has no observations across its tile boundary. Ease out along that edge.
    const edge = Math.min(Math.min(x, cells - x) * width, Math.min(y, cells - y) * depth) / cells;
    const support = THREE.MathUtils.smoothstep(edge, 0, 120);
    if (support === 0) continue;
    const nx = normal.getX(i),
      nz = normal.getZ(i),
      base = position.getY(i);
    let blocked = 0;
    for (const { sin, cos, weight } of bearings) {
      const rx = nx * cos - nz * sin,
        rz = nx * sin + nz * cos;
      const du = ux * rx + uz * rz,
        dv = vx * rx + vz * rz;
      let slope = 0;
      for (const distance of distances) {
        const col = Math.floor(x + distance * du),
          row = Math.floor(y + distance * dv);
        if (col >= 0 && col < cells && row >= 0 && row < cells)
          slope = Math.max(slope, (heights[row * cells + col]! - base) / distance);
      }
      // Integral of cosine-weighted radiance from elevation zero to the obstructing skyline.
      blocked += (weight * (2 * Math.atan(slope) + (2 * slope) / (1 + slope * slope))) / Math.PI;
    }
    // Part of the occluded light returns from nearby walls and the street.
    attribute.setX(i, 1 - 0.74 * support * blocked);
  }
  return attribute;
}
