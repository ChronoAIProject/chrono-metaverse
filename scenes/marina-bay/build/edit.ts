import { readFileSync } from 'node:fs';
import type { BuildBase, EntityBody, Kit } from '@chrono-metaverse/sdk';
import { compileRecipe } from '../../recipes/compile.ts';
import { operations, planChanges } from '../../recipes/changes.ts';
import { waterfront } from './waterfront.ts';

function read(name: string) {
  return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
}
type Target = 'office' | 'exterior';

// 只对齐实测受 JSON 往返影响的步道字段。旧值与新值都对齐，避免未编辑字段被重写。
function alignQuay(body: EntityBody, saved?: EntityBody): EntityBody {
  if (!saved || !body.shape || !saved.shape) return body;
  function align(value: unknown, actual: unknown, path: string): unknown {
    if (
      typeof value === 'number' &&
      typeof actual === 'number' &&
      /^(transform\.(position|scale)|children\.\d+\.material\.offset)\.\d$/.test(path) &&
      Math.abs(value - actual) <= Number.EPSILON * Math.max(Math.abs(value), Math.abs(actual))
    )
      return actual;
    if (Array.isArray(value) && Array.isArray(actual))
      return value.map((v, i) => align(v, actual[i], path + '.' + i));
    if (value && actual && typeof value === 'object' && typeof actual === 'object')
      return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [
          k,
          align(v, (actual as Record<string, unknown>)[k], path ? path + '.' + k : k),
        ]),
      );
    return value;
  }
  return { ...body, shape: align(body.shape, saved.shape, '') as EntityBody['shape'] };
}

export function editScene(
  base: BuildBase,
  kit: Kit,
  target: Target,
  edit = read('./' + target + '.edit.json'),
) {
  if (
    edit.version !== 1 ||
    Object.keys(edit).some(
      (key) =>
        !['version', 'before', 'after', ...(target === 'exterior' ? ['waterfront'] : [])].includes(
          key,
        ),
    )
  ) {
    throw new Error('未知的编辑版本或字段');
  }
  if ('before' in edit && !('after' in edit)) throw new Error('需要目标布局');
  const recipe = read(target === 'office' ? './office.v1.json' : './sky.v1.json');
  // 旧空间没有这组模板或天空时，空编辑也必须可重放。
  const previous = edit.before === undefined ? recipe : edit.before;
  const before = 'after' in edit ? compileRecipe(previous, base, kit) : [];
  const after = 'after' in edit ? compileRecipe(edit.after, base, kit) : [];
  if (edit.waterfront !== undefined) {
    const { quay } = read('../context.json');
    const placement = read('./placement.json');
    const finishes = read('../references/waterfront-finishes.json');
    const region = read('./onemap-entities.json')[0]?.regionId;
    if (
      !edit.waterfront ||
      !edit.waterfront.after ||
      Object.keys(edit.waterfront).some((k) => !['before', 'after'].includes(k))
    ) {
      throw new Error('步道缺少目标配置或包含未知字段');
    }
    const existing = new Map(base.entities.map((x) => [x.entityId, x]));
    const generate = (spec: Parameters<typeof waterfront>[5]) =>
      waterfront(kit, quay, placement, finishes, region, spec).map((body) =>
        alignQuay(body, existing.get(body.entityId)),
      );
    before.push(...generate(edit.waterfront.before));
    after.push(...generate(edit.waterfront.after));
  }
  return {
    message: '根据场景描述更新' + (target === 'office' ? '室内' : '滨海湾外景'),
    ops: operations(planChanges(base.entities, before, after), kit),
  };
}
