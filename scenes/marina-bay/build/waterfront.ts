import { readFileSync } from 'node:fs';
import type { Kit, Shape, Vec3 } from '@chrono-metaverse/sdk';
import type { Placement } from './placement.ts';
import type waterfrontV1 from './waterfront.v1.json';

export type WaterfrontDescription = typeof waterfrontV1;

function readWaterfront(): WaterfrontDescription {
  return JSON.parse(readFileSync(new URL('./waterfront.v1.json', import.meta.url), 'utf8'));
}

interface FinishMaps { color: string; normal: string; roughness: string }

export interface Quay {
  id: string;
  label: string;
  source: string;
  granite: FinishMaps;
  /** Centres of crosswise paving bands, in metres from the shoreline start. */
  pavingStations?: number[];
  start: Vec3;
  end: Vec3;
}

function requireValue(ok: boolean, field: string): asserts ok {
  if (!ok) throw new Error(`滨水步道参数无效：${field}`);
}

function positive(n: number) {
  return Number.isFinite(n) && n > 0;
}

/** 预先算出替换铺装的区间和构件数量，再分配几何。 */
function layout(quay: Quay, placement: Placement, description: WaterfrontDescription) {
  requireValue(description?.version === 1, 'version');
  const { stone, paving, rail } = description;
  const { facing, cap } = stone;
  const { rows, rowCuts, joint, chamfer, fieldLength, redWidth, darkWidth } = paving;
  for (const point of [quay.start, quay.end, placement.translation]) {
    requireValue(Array.isArray(point) && point.length === 3 && point.every(Number.isFinite), '岸线坐标或平移');
  }
  requireValue(Number.isFinite(placement.yaw), 'placement.yaw');
  const [x, y, z] = quay.start;
  const dx = quay.end[0] - x,
    dz = quay.end[2] - z;
  const length = Math.hypot(dx, dz);
  requireValue(positive(length), '岸线长度');
  requireValue(positive(stone.spacing) && positive(rail.spacing), 'spacing');
  const count = Math.max(1, Math.round(length / stone.spacing));
  const span = length / count;
  const railCount = Math.max(1, Math.round(length / rail.spacing));
  const railSpan = length / railCount;

  requireValue(Number.isSafeInteger(rows) && rows > 0, 'paving.rows');
  requireValue(positive(paving.rowPitch) && positive(joint) && positive(fieldLength) &&
    Number.isFinite(paving.firstX), 'paving');
  requireValue(redWidth > joint && darkWidth > joint && [redWidth, darkWidth].every(positive), '铺装带宽度');
  requireValue(Array.isArray(rowCuts) && rowCuts.length > 0, 'paving.rowCuts');
  for (const cuts of rowCuts) {
    requireValue(Array.isArray(cuts) && cuts[0] === 0 && cuts.at(-1) === 1 && cuts.every((end, i) =>
      Number.isFinite(end) && (!i || (end - cuts[i - 1]!) * Math.min(span, fieldLength) > joint)),
      'paving.rowCuts');
  }
  requireValue(Array.isArray(rail.bars) && rail.bars.length > 0, 'rail.bars');
  requireValue(Number.isInteger(rail.segments), 'rail.segments');
  requireValue([facing.joint, cap.joint].every(n => Number.isFinite(n) && n >= 0 && n < span), 'stone.joint');
  requireValue([chamfer, cap.chamfer].every(Number.isFinite), 'chamfer');
  const { pavingStations: stations = [] } = quay;
  // 在分配数组前限制单个 group 和整条步道的构件数，防止错误间距放大为巨量实体。
  const maxParts = 65_536;
  requireValue(Array.isArray(stations) && stations.length <= maxParts / 2, 'pavingStations');
  const bounds = stations.map((s) => {
    requireValue(Number.isFinite(s), 'pavingStations');
    return [s - darkWidth / 2 - redWidth, s + darkWidth / 2] as const;
  });
  if (bounds.some(([lo, hi], i) => lo < 0 || hi > length || (i > 0 && lo <= bounds[i - 1]![1]))) {
    throw new Error('滨水步道的铺装带必须按岸线里程升序排列，且相互分离。');
  }
  const first = bounds.length ? Math.floor(bounds[0]![0] / span) : 0;
  const last = bounds.length ? Math.ceil(bounds.at(-1)![1] / span) : 0;
  const gaps = bounds.map(([lo], i) => [i ? bounds[i - 1]![1] : first * span, lo] as const);
  if (bounds.length) gaps.push([bounds.at(-1)![1], last * span]);
  const fields = gaps.map(([lo, hi]) => {
    const width = hi - lo;
    return { lo, width, n: width < joint ? 0 : Math.max(1, Math.round(width / fieldLength)) };
  });
  const slabCount = rows * rowCuts.reduce((max, cuts) => Math.max(max, cuts.length - 1), 0);
  const fieldCount = fields.reduce((n, gap) => n + gap.n, 0);
  const parts = count * 4 + (count - (last - first) + fieldCount) * slabCount +
    bounds.length * rows * 2 + railCount * (rail.bars.length + 2);
  // SDK 每棵形状树含根节点最多 4096 个节点。
  const largestGroup = Math.max(slabCount + 4, rows * 2, rail.bars.length + 2);
  requireValue(largestGroup < 4096 && parts <= maxParts, '构件数量');
  return { x, y, z, dx, dz, length, count, span, railCount, railSpan, bounds, first, last, fields };
}

/** 岸线端点与 OneMap 外景用同一米制坐标。截面的 +X 朝陆地，+Z 沿岸。 */
export function waterfront(
  kit: Kit,
  quay: Quay,
  placement: Placement,
  finishes: { concrete: FinishMaps; steel: FinishMaps },
  regionId?: string,
  description: WaterfrontDescription = readWaterfront(),
) {
  const { x, y, z, dx, dz, length, count, span, railCount, railSpan, bounds, first, last, fields } =
    layout(quay, placement, description);
  const { stone, paving, rail, materials } = description;
  const { deck, wall, facing, cap } = stone;
  const { rows, rowCuts, joint, chamfer, fieldLength, redWidth, darkWidth } = paving;
  const { granite, uv, shading } = materials;
  const angle = (placement.yaw * Math.PI) / 180;
  const yaw = placement.yaw + (Math.atan2(dx, dz) * 180) / Math.PI;
  const [tx, ty, tz] = placement.translation;

  requireValue(uv === 'box' || uv === 'planar' || uv === 'cylindrical' || uv === 'mesh', 'materials.uv');
  requireValue(shading === 'albedo' || shading === 'baked', 'materials.shading');
  for (const maps of [quay.granite, finishes.steel, finishes.concrete]) {
    requireValue([maps.color, maps.normal, maps.roughness].every(hash =>
      typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)), '贴图哈希');
  }
  const { pavingTints, rotation, rotationStep, offsetStep } = granite;
  requireValue(Array.isArray(pavingTints) && pavingTints.length > 0, 'granite.pavingTints');
  requireValue(Array.isArray(offsetStep) && offsetStep.length === 2 && offsetStep.every(Number.isFinite) &&
    [rotation, rotationStep, granite.normalScale, materials.steel.metalness].every(Number.isFinite), 'materials');
  const finish = (maps: FinishMaps, material: { tile: number; roughness: number }, tint: string) => {
    requireValue(typeof tint === 'string' && positive(material.tile) && Number.isFinite(material.roughness), 'materials');
    return {
      texture: { hash: maps.color, uv, tint },
      normalMap: maps.normal,
      roughnessMap: maps.roughness,
      shading,
      tile: material.tile,
      roughness: material.roughness,
    } as const;
  };
  const steel = { ...finish(finishes.steel, materials.steel, materials.steel.tint), metalness: materials.steel.metalness };
  const stoneFinish = ({ tint, variant }: { tint: string; variant: number }) => {
    requireValue(Number.isSafeInteger(variant) && variant >= 0, 'granite.variant');
    return {
      ...finish(quay.granite, granite, tint),
      normalScale: granite.normalScale,
      offset: [variant * offsetStep[0]!, variant * offsetStep[1]!] as const,
      rotate: rotation + variant * rotationStep,
    };
  };
  const slab = (row: number, length: number, z: number, material: { tint: string; variant: number }) =>
    kit.box([paving.width, paving.thickness, length - joint], {
      at: [paving.firstX + row * paving.rowPitch, paving.y, z],
      ...stoneFinish(material),
      chamfer,
    });
  const slabsFor = (moduleLength: number) =>
    Array.from({ length: rows }, (_, row) => {
      const ends = rowCuts[row % rowCuts.length]!;
      return ends.slice(1).map((end, col) => {
        const start = ends[col]!;
        const variant = (row + col) % pavingTints.length;
        return slab(row, (end - start) * moduleLength, (0.5 * (start + end) - 0.5) * moduleLength,
          { tint: pavingTints[variant]!, variant });
      });
    }).flat();
  const children = [
    kit.box([deck.width, deck.height, span], {
      at: [deck.x, deck.y, 0],
      ...finish(finishes.concrete, materials.deck, materials.deck.tint),
    }),
    kit.box([wall.width, wall.height, span], {
      at: [wall.x, wall.y, 0],
      ...finish(finishes.concrete, materials.wall, materials.wall.tint),
    }),
    kit.box([facing.width, facing.height, span - facing.joint], {
      at: [facing.x, facing.y, 0],
      ...stoneFinish(granite.facing),
    }),
    kit.box([cap.width, cap.height, span - cap.joint], {
      at: [cap.x, cap.y, 0],
      chamfer: cap.chamfer,
      ...stoneFinish(granite.cap),
    }),
  ];
  const rails = [
    ...[rail.foot, rail.post].map(({ radius, height, y }) =>
      kit.cylinder(radius, height, { at: [rail.x, y, 0], segments: rail.segments, ...steel }),
    ),
    ...rail.bars.map(({ radius, y }) =>
      kit.cylinder(radius, railSpan, {
        at: [rail.x, y, -railSpan / 2],
        pitch: 90,
        segments: rail.segments,
        ...steel,
      }),
    ),
  ];
  const stationEntity = (
    id: string,
    label: string,
    parts: Shape[],
    t: number,
    props: Record<string, string> = {},
    scaleZ = 1,
  ) => {
    const px = x + dx * t,
      pz = z + dz * t;
    const at: Vec3 = [
      tx + Math.cos(angle) * px + Math.sin(angle) * pz,
      ty + y + (quay.end[1] - y) * t,
      tz - Math.sin(angle) * px + Math.cos(angle) * pz,
    ];
    const scale: Vec3 | undefined = scaleZ === 1 ? undefined : [1, 1, scaleZ];
    return kit.entity(id, kit.group(parts, { at, yaw, scale }), {
      label,
      regionId,
      kind: 'structure',
      props: {
        background: true,
        varyTextureOrigin: true,
        来源地址: quay.source,
        版权: '© OpenStreetMap contributors · ODbL',
        ...props,
      },
    });
  };
  const full = [children[0]!, ...slabsFor(span), ...children.slice(1)];
  const stoneEntities = Array.from({ length: count }, (_, i) =>
    stationEntity(
      `${quay.id}.${i + 1}`,
      quay.label,
      i >= first && i < last ? children : full,
      (i + 0.5) / count,
    ),
  );
  const band = Array.from({ length: rows }, (_, row) => [
    slab(row, redWidth, -darkWidth / 2, granite.redBand),
    slab(row, darkWidth, redWidth / 2, granite.darkBand),
  ]).flat();
  const source = {
    正射影像: 'Map Data © Singapore Land Authority / OneMap · OrthoJPG z20',
    实景参考: 'https://commons.wikimedia.org/wiki/File:Singapore_-_panoramio_(109).jpg',
    铺装依据: '深灰带中心沿 OneMap 影像配准估读。宽度、窄红棕边与色泽来自 2014 年照片估值。',
  };
  const pavingEntities = bounds.map(([lo, hi], i) =>
    stationEntity(
      `${quay.id}.band.${i + 1}`,
      '浮尔顿滨水步道 · 双色横向石带',
      band,
      (lo + hi) / (2 * length),
      source,
    ),
  );
  // Fit the ordinary staggered slabs between surveyed bands. Root scaling keeps
  // the common slab mesh instanced even when the measured intervals differ.
  const field = slabsFor(fieldLength);
  for (const [i, { lo, width, n }] of fields.entries()) {
    for (let j = 0; j < n; j++) {
      const mid = lo + ((j + 0.5) * width) / n;
      pavingEntities.push(
        stationEntity(
          `${quay.id}.field.${i + 1}.${j + 1}`,
          '浮尔顿滨水步道 · 错缝花岗岩',
          field,
          mid / length,
          {},
          width / (n * fieldLength),
        ),
      );
    }
  }
  const railProps = {
    实景参考: 'https://commons.wikimedia.org/wiki/File:Singapore_-_panoramio_(109).jpg',
    栏杆依据:
      '2014 年临水立面可辨一道扶手、五道下横杆。按广场嵌石配准估读柱距约 1.8 米。杆径、高度、两端收口与现状均为估值。',
  };
  return [
    ...stoneEntities,
    ...pavingEntities,
    ...Array.from({ length: railCount }, (_, i) =>
      stationEntity(
        `${quay.id}.rail.${i + 1}`,
        '浮尔顿滨水步道 · 六道金属栏杆',
        rails,
        (i + 0.5) / railCount,
        railProps,
      ),
    ),
  ];
}
