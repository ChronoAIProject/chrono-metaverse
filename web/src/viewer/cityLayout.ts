import { BufferAttribute, type BufferGeometry } from 'three';

const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));

/**
 * vectorGeometry 每个轮廓的 n 个顶点都在屋面高度，随后是 n 个低低高高的墙面四边形。
 * 依高度分组，避免斜屋面、三角剖分未用的共线顶点或内庭零法线切断轮廓。
 */
export function attachCityLayout(geometry: BufferGeometry) {
  const p = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  if (!p || !uv || uv.count !== p.count) return;
  const layout = new Uint8Array(p.count * 4);
  let start = 0;
  while (start < p.count) {
    const height = uv.getX(start);
    let wall = start + 1;
    while (wall < p.count && uv.getX(wall) === height) wall++;
    const end = wall + 4 * (wall - start);
    if (wall - start < 3 || end > p.count || !(uv.getX(wall) < height)) break;
    // w = 0 表示墙面。首字节高位区分左右端，余下 15 位跨 x、z 存楼高，精度 1/16 米。
    const top = Math.min(32767, Math.round(height * 16));
    let longest = 0,
      u = 1,
      v = 0;
    for (let i = wall; i < end; i += 4) {
      const dx = p.getX(i + 1) - p.getX(i);
      const dz = p.getZ(i + 1) - p.getZ(i);
      const length = Math.sqrt(dx * dx + dz * dz);
      if (length > longest) {
        longest = length;
        u = dx / length;
        v = dz / length;
      }
      const span = byte(length);
      for (let k = 0; k < 4; k++) {
        const offset = (i + k) * 4;
        layout[offset] = (top & 127) | ((k & 1) << 7);
        layout[offset + 1] = span;
        layout[offset + 2] = top >> 7;
      }
    }
    // 屋面在最长边坐标系内归一化，z、w 存以米计的全宽与全深。
    let x0 = Infinity,
      x1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity;
    for (let i = start; i < wall; i++) {
      const x = u * p.getX(i) + v * p.getZ(i);
      const z = u * p.getZ(i) - v * p.getX(i);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
    }
    const width = x1 - x0,
      depth = z1 - z0;
    if (width > 0 && depth > 0) {
      for (let i = start; i < wall; i++) {
        layout[i * 4] = byte((255 * (u * p.getX(i) + v * p.getZ(i) - x0)) / width);
        layout[i * 4 + 1] = byte((255 * (u * p.getZ(i) - v * p.getX(i) - z0)) / depth);
        layout[i * 4 + 2] = Math.max(1, byte(width));
        layout[i * 4 + 3] = Math.max(1, byte(depth));
      }
    }
    start = end;
  }
  geometry.setAttribute('sectorLayout', new BufferAttribute(layout, 4));
}
