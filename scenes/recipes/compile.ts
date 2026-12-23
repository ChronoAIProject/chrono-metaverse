import type { BuildBase, EntityBody, Kit, Vec3 } from '@chrono-metaverse/sdk';

type Row = Record<string, unknown>;
type Scene = Pick<BuildBase, 'entities'>;
const limit = 4096;

function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Error('场景描述无效，' + msg);
}

function object(input: unknown, keys?: string[]): Row {
  check(input && typeof input === 'object' && !Array.isArray(input), '应为对象');
  if (keys) for (const k of Object.keys(input)) check(keys.includes(k), '未知字段 ' + k);
  return input as Row;
}

function point(v: unknown): Vec3 {
  check(Array.isArray(v) && v.length === 3 && v.every(Number.isFinite), '坐标必须为三个有限数');
  return [v[0], v[1], v[2]];
}

function bounded(x: unknown, min: number, max: number): number {
  check(typeof x === 'number' && x >= min && x <= max, '超出范围 ' + min + ' 至 ' + max);
  return x;
}

// 在折线的累计弧长上布点，共用端点只出现一次。距离沿三维路径计算。
function stations(row: Row, remaining: number): { at: Vec3; yaw: number }[] {
  check(
    Array.isArray(row.points) && row.points.length > 0 && row.points.length <= limit,
    '点数超限',
  );
  const points = row.points.map(point);
  if (row.kind === 'scatter') {
    check(points.length <= remaining, '实例过多');
    return points.map((at) => ({ at, yaw: 0 }));
  }
  check(points.length > 1, '路径需两个以上的点');
  check(row.align === undefined || typeof row.align === 'boolean', '朝向应为布尔值');
  const step = bounded(row.spacing, 0.000001, Number.MAX_SAFE_INTEGER);
  const result: { at: Vec3; yaw: number }[] = [];
  let length = 0;
  for (let j = 1; j < points.length; j++) {
    const a = points[j - 1]!,
      b = points[j]!;
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      dz = b[2] - a[2];
    const segment = Math.hypot(dx, dy, dz);
    check(Number.isFinite(segment) && segment > 0, '空路径段或路径溢出');
    const yaw = row.align ? (Math.atan2(dx, dz) * 180) / Math.PI : 0;
    const end = length + segment;
    const count = Math.floor(end / step + 1e-10) + 1;
    check(count <= remaining, '实例过多');
    while (result.length < count) {
      const t = Math.min(1, (result.length * step - length) / segment);
      const coordinate = (start: number, d: number) => Number((start + t * d).toFixed(9));
      result.push({ at: [coordinate(a[0], dx), coordinate(a[1], dy), coordinate(a[2], dz)], yaw });
    }
    length = end;
  }
  return result;
}

const skyRanges = {
  yaw: [-360, 360],
  cloudDriftRate: [0.00001, 0.005],
  airHalfDistance: [1, 100000],
} as const;

/** 复用已有实体的地理配准、纹理与昼光，仅替换声明过的天空参数。 */
function environment(row: Row, byId: Map<string, EntityBody>): EntityBody {
  object(row, ['kind', 'id', 'sky']);
  const current = typeof row.id === 'string' && byId.get(row.id);
  check(current && current.layer === 'ext', '找不到扩展层环境');
  const env = object(current.props?.environment),
    sky = object(env.sky);
  check(env.version === 1, '未知环境版本');
  const values = object(row.sky, Object.keys(skyRanges));
  for (const [key, v] of Object.entries(values)) {
    const range = skyRanges[key as keyof typeof skyRanges];
    bounded(v, range[0], range[1]);
  }
  return {
    ...current,
    props: { ...current.props, environment: { ...env, sky: { ...sky, ...values } } },
  };
}

export function compileRecipe(input: unknown, base: Scene, kit: Kit): EntityBody[] {
  const doc = object(input, ['version', 'items']);
  check(
    doc.version === 1 && Array.isArray(doc.items) && doc.items.length <= limit,
    '版本或条目无效',
  );
  const byId = new Map(base.entities.map((x) => [x.entityId, x]));
  const templates = new Map(
    base.entities.flatMap((x) =>
      x.layer === 'ext' && x.kind === 'template' && x.shape ? [[x.entityId, x.shape] as const] : [],
    ),
  );
  const out = new Map<string, EntityBody>();
  function put(x: EntityBody) {
    check(!out.has(x.entityId), '编号重复 ' + x.entityId);
    check(out.size < limit, '实例过多');
    out.set(x.entityId, x);
  }
  for (const raw of doc.items) {
    const row = object(raw);
    if (row.kind === 'environment') {
      put(environment(row, byId));
      continue;
    }
    check(row.kind === 'repeat' || row.kind === 'scatter', '未知布局');
    object(raw, [
      'kind',
      'id',
      'template',
      'start',
      'digits',
      'label',
      'points',
      'regionId',
      ...(row.kind === 'repeat' ? ['spacing', 'align'] : []),
    ]);
    const { template, id, label, regionId } = row;
    check(typeof template === 'string' && templates.has(template), '找不到扩展层模板');
    check(typeof id === 'string' && id.split('{n}').length === 2, '编号应包含一个 {n}');
    check(label === undefined || typeof label === 'string', '名称无效');
    check(regionId === undefined || typeof regionId === 'string', '区域无效');
    const start = bounded(row.start === undefined ? 1 : row.start, 0, 1_000_000_000);
    const width = bounded(row.digits === undefined ? 1 : row.digits, 1, 10);
    check(Number.isInteger(start) && Number.isInteger(width), '序号和位数必须为整数');
    for (const [index, { at, yaw }] of stations(row, limit - out.size).entries()) {
      const n = String(start + index).padStart(width, '0');
      put(
        kit.entity(id.replace('{n}', n), kit.instance(template, { at, ...(yaw && { yaw }) }), {
          templates,
          regionId,
          label: label?.replaceAll('{n}', n),
        }),
      );
    }
  }
  return [...out.values()];
}
