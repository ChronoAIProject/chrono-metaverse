// 从 web/ 运行 node --experimental-strip-types build/studioModel.ts 重建内置会客厅。
import { mkdir, writeFile } from 'node:fs/promises';
import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

const room = new T.Scene();
const oak = 0xbb7b48;
const walnut = 0x633921;
const linen = 0xeee2ca;
const ink = 0x252c2b;
const fern = 0x1b544a;
const clay = 0xbc5433;
const gold = 0xd4a963;
const colors = new Map<number, T.MeshStandardMaterial>();
let seed = 704;
function random() {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
}

function add(
  geometry: T.BufferGeometry,
  color: number,
  x: number,
  y: number,
  z: number,
  parent: T.Object3D = room,
) {
  if (!colors.has(color)) {
    colors.set(
      color,
      new T.MeshStandardMaterial({
        color,
        metalness: color === gold ? 0.65 : 0,
        roughness: color === gold ? 0.28 : 0.78,
        emissive: color === 0xffd18d ? 0xffaf55 : 0,
      }),
    );
  }
  const mesh = new T.Mesh(geometry, colors.get(color));
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

// 几何复用减少静态网格尺寸，避免给原始预览和 Blender 分别创建模型。
const cube = new T.BoxGeometry();
const ball = new T.SphereGeometry(1, 16, 10);
const discs = new T.CylinderGeometry(1, 1, 1, 48);
const cushions = new Map<string, T.BufferGeometry>();
function box(
  color: number,
  x: number,
  y: number,
  z: number,
  w: number,
  h: number,
  d: number,
  r = 0,
  parent: T.Object3D = room,
) {
  if (r) {
    const key = [w, h, d, r].join(',');
    if (!cushions.has(key)) {
      const geometry = new RoundedBoxGeometry(w, h, d, 2, r);
      geometry.deleteAttribute('uv');
      cushions.set(key, mergeVertices(geometry));
    }
    return add(cushions.get(key)!, color, x, y, z, parent);
  }
  const mesh = add(cube, color, x, y, z, parent);
  mesh.scale.set(w, h, d);
  return mesh;
}
function disc(color: number, x: number, y: number, z: number, r: number, h: number) {
  const mesh = add(discs, color, x, y, z);
  mesh.scale.set(r, h, r);
  return mesh;
}
function oval(color: number, x: number, y: number, z: number, w: number, h: number, d: number) {
  const mesh = add(ball, color, x, y, z);
  mesh.scale.set(w, h, d);
  return mesh;
}

// 白蜡木错缝地板，灰泥背墙与右侧格栅。
box(walnut, 0, -0.16, 0, 7.2, 0.29, 5.2, 0.055);
for (let i = 0; i < 26; i++) {
  const seam = ((i % 3) - 1) * 1.1;
  for (const [a, b] of [
    [-3.6, seam],
    [seam, 3.6],
  ] as const)
    box(
      random() < 0.55 ? 0xd9a36b : 0xd49b66,
      (a + b) / 2,
      -0.025,
      i * 0.2 - 2.5,
      b - a - 0.005,
      0.05,
      0.196,
    );
}
box(0xeedcc3, 0, 1.64, -2.51, 7.2, 3.28, 0.18);
box(walnut, 3.53, 1.64, 0.06, 0.14, 3.28, 5.08);
for (let i = 0; i < 37; i++)
  box(i % 3 === 0 ? 0x9a5d32 : oak, 3.42, 1.64, -2.39 + i * 0.136, 0.105, 3.28, 0.092);
box(oak, -0.2, 0.07, -2.388, 6.8, 0.14, 0.06);
for (let i = 0; i < 13; i++) box(oak, -3.56 + i * 0.105, 1.64, -2.38, 0.063, 3.28, 0.095);

// 三联版画，圆形色块与细黄铜框。
for (let i = 0; i < 3; i++) {
  const x = (i - 1) * 0.83;
  box(walnut, x, 2.05, -2.36, 0.77, 1.25, 0.085);
  box(linen, x, 2.05, -2.31, 0.72, 1.2, 0.02);
  const color = [fern, clay, 0xc79643][i]!;
  disc(color, x, 2 + (i === 1 ? 0.25 : -0.12), -2.29, 0.28, 0.014).rotation.x = Math.PI / 2;
  box(color, x, 2 + (i === 1 ? 0.12 : 0.05), -2.29, 0.56, 0.34, 0.013);
  for (let j = 0; j < 5; j++) box(ink, x, 1.65 + j * 0.052, -2.276, 0.55, 0.013, 0.01);
}

// 模块沙发、靠枕、地毯。
box(ink, 0, 0.145, -1.65, 3.32, 0.18, 1.12, 0.055);
box(0xba4e29, 0, 0.31, -1.65, 3.72, 0.26, 1.28, 0.08);
for (const x of [-1.72, 1.72]) box(clay, x, 0.62, -1.65, 0.32, 0.79, 1.31, 0.105);
for (const x of [-1.03, 0, 1.03]) {
  box(0xe57743, x, 0.52, -1.52, 1.025, 0.25, 1.03, 0.087);
  box(0xd66637, x, 0.87, -2.025, 1.025, 0.89, 0.32, 0.105).rotation.x = -0.15;
}
for (const x of [-1.22, 1.2]) {
  const pillow = box(x < 0 ? linen : fern, x, 0.948, -1.67, 0.6, 0.61, 0.24, 0.118);
  pillow.rotation.set(-0.25, x < 0 ? 0.38 : -0.44, x < 0 ? 0.21 : -0.22);
}
box(0xd6c7ae, -0.16, 0.018, 0.35, 4.55, 0.036, 2.93, 0.016);
for (const z of [-0.94, 1.628]) {
  for (let j = 0; j < 3; j++) box(fern, -0.16, 0.037, z + j * 0.052, 4.48, 0.004, 0.023);
}
for (let x = -2.32; x < 2.12; x += 0.115) box(0xb79d7a, x, 0.024, 0.351, 0.042, 0.016, 3.018);

// 茶几、陶器与书。
disc(walnut, -0.1, 0.29, -0.008, 0.43, 0.5);
disc(0x3d241c, -0.1, 0.52, -0.008, 0.745, 0.064);
disc(0xf4e1c1, -0.1, 0.595, -0.008, 0.77, 0.105);
for (let i = 0; i < 3; i++)
  box([fern, clay, linen][i]!, -0.375, 0.681 + 0.065 * i, 0.124, 0.43, 0.06, 0.29).rotation.y =
    0.28 - 0.14 * i;
disc(ink, 0.22, 0.671, -0.09, 0.182, 0.044);
oval(fern, 0.22, 0.84, -0.09, 0.155, 0.192, 0.155);
disc(fern, 0.22, 1.02, -0.09, 0.065, 0.14);
disc(gold, 0.22, 1.086, -0.09, 0.076, 0.018);
disc(ink, 0.22, 1.096, -0.09, 0.056, 0.009);
const chair = new T.Group();
chair.position.set(-1.93, 0, 0.49);
chair.rotation.y = 2.04;
room.add(chair);
for (const x of [-0.44, 0.44]) {
  for (const z of [-0.39, 0.39])
    box(walnut, x, 0.36, z, 0.065, 0.72, 0.08, 0, chair).rotation.x = z * 0.32;
  box(oak, x, 0.734, 0, 0.11, 0.076, 1.036, 0.024, chair);
}
box(walnut, 0, 0.31, 0, 0.89, 0.11, 0.926, 0.034, chair);
box(linen, 0, 0.48, 0.02, 0.865, 0.265, 0.92, 0.095, chair);
box(linen, 0, 0.831, -0.435, 0.91, 0.853, 0.29, 0.111, chair).rotation.x = -0.28;

// 唱片柜、音箱、黑胶唱盘。
box(ink, 2.968, 0.12, 0.2, 0.56, 0.195, 2.72);
box(oak, 2.966, 0.565, 0.2, 0.766, 0.776, 2.91, 0.044);
for (let i = 0; i < 4; i++) {
  box(walnut, 2.581, 0.556, -0.859 + i * 0.706, 0.033, 0.695, 0.684);
  if (i === 2) {
    for (let j = 0; j < 15; j++)
      box([ink, linen, clay, fern][j % 4]!, 2.554, 0.476, 0.24 + j * 0.043, 0.056, 0.523, 0.031);
  } else {
    box(0xad6f3e, 2.543, 0.556, -0.859 + i * 0.706, 0.042, 0.67, 0.647);
    box(gold, 2.502, 0.78, -0.859 + i * 0.706, 0.044, 0.025, 0.221);
  }
}
for (const z of [-0.96, 1.32]) {
  box(ink, 2.957, 1.25, z, 0.415, 0.602, 0.39, 0.023);
  disc(0x544d45, 2.745, 1.164, z, 0.147, 0.033).rotation.z = Math.PI / 2;
  disc(ink, 2.72, 1.164, z, 0.081, 0.03).rotation.z = Math.PI / 2;
  disc(gold, 2.735, 1.422, z, 0.065, 0.033).rotation.z = Math.PI / 2;
}
box(ink, 2.97, 1.02, 0.24, 0.565, 0.129, 0.794, 0.023);
disc(0x483f3b, 2.946, 1.102, 0.214, 0.249, 0.047);
disc(0x121417, 2.946, 1.13, 0.214, 0.236, 0.017);
disc(clay, 2.946, 1.143, 0.214, 0.083, 0.013);
box(gold, 2.967, 1.175, 0.488, 0.409, 0.018, 0.018).rotation.y = -0.48;

// 松枝与分层树冠，使用固定随机种子。
disc(0xb58762, -2.68, 0.247, -1.667, 0.39, 0.47);
disc(ink, -2.68, 0.486, -1.667, 0.35, 0.018);
disc(walnut, -2.65, 1.346, -1.667, 0.056, 1.82).rotation.z = -0.06;
for (let i = 0; i < 7; i++) {
  const dir = i % 2 ? -1 : 1;
  const wide = 0.48 - 0.028 * i;
  const y = 1.19 + i * 0.189;
  disc(walnut, -2.65 + dir * wide * 0.5, y - 0.08, -1.66, 0.024, wide + 0.059).rotation.z =
    -1.21 * dir;
  for (let k = 0; k < 13; k++)
    oval(
      [fern, 0x2d6948, 0x3c834e][k % 3]!,
      -2.65 + dir * wide + (random() - 0.5) * 0.46,
      y + random() * 0.17,
      -1.66 + (random() - 0.5) * 0.53,
      0.23,
      0.102,
      0.215,
    );
}

// 落地灯。
disc(ink, 2.278, 0.044, -1.826, 0.324, 0.088);
disc(gold, 2.278, 1.114, -1.826, 0.024, 2.21);
oval(0xffd18d, 2.278, 2.217, -1.826, 0.464, 0.398, 0.464);
for (let i = -4; i <= 4; i++) {
  disc(0xf6c586, 2.278, 2.217 + i * 0.073, -1.826, 0.47 * Math.sqrt(1 - (i * 0.181) ** 2), 0.01);
}

// 无贴图时导出器只使用 FileReader 的二进制读取分支。
class BinaryReader {
  result?: ArrayBuffer;
  onloadend?: () => void;
  async readAsArrayBuffer(blob: Blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend?.();
  }
}
Object.defineProperty(globalThis, 'FileReader', { value: BinaryReader });
const data = await new GLTFExporter().parseAsync(room, { binary: true });
const dir = new URL('../../desktop/assets/', import.meta.url);
await mkdir(dir, { recursive: true });
await writeFile(new URL('studio.glb', dir), new Uint8Array(data as ArrayBuffer));
