import { readFileSync } from 'node:fs';
import type { BuildBase, EntityBody, Kit } from '@chrono-metaverse/sdk';
import { compileRecipe } from '../../recipes/compile.ts';
import { operations, planChanges } from '../../recipes/changes.ts';
import { exteriorRules } from './exterior.ts';
import { readWaterfront, waterfront, type WaterfrontDescription } from './waterfront.ts';

function read(name: string) {
  return JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
}
type Target = 'office' | 'exterior';

// 只对齐实测受 JSON 往返影响的步道字段。旧值与新值都对齐，避免未编辑字段被重写。
function alignQuay(body: EntityBody, saved: EntityBody | undefined, paths: Set<string>, epsilon: number): EntityBody {
  if (!saved || !body.shape || !saved.shape) return body;
  function align(value: unknown, actual: unknown, path: string): unknown {
    if (
      typeof value === 'number' &&
      typeof actual === 'number' &&
      paths.has(path) &&
      Math.abs(value - actual) <= epsilon * Math.max(Math.abs(value), Math.abs(actual))
    )
      return actual;
    if (Array.isArray(value) && Array.isArray(actual))
      return value.map((v, i) => align(v, actual[i], path + '.*'));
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
  // 旧空间没有这组模板或天空时，空编辑也必须可重放。
  const file = target === 'office' ? './office.v1.json' : './sky.v1.json';
  const before = 'after' in edit
    ? compileRecipe(edit.before === undefined ? read(file) : edit.before, base, kit)
    : [];
  const after = 'after' in edit ? compileRecipe(edit.after, base, kit) : [];
  const rules = target === 'exterior' ? exteriorRules() : undefined;
  if (rules && edit.waterfront !== undefined) {
    if (
      !edit.waterfront ||
      !edit.waterfront.after ||
      Object.keys(edit.waterfront).some((k) => !['before', 'after'].includes(k))
    ) {
      throw new Error('步道缺少目标配置或包含未知字段');
    }
    const defaults = readWaterfront();
    const { shapePaths, relativeEpsilon } = rules.waterfrontAlignment;
    if (!Number.isFinite(relativeEpsilon) || relativeEpsilon < 0 || relativeEpsilon > 1) {
      throw new Error('步道对齐误差超出范围');
    }
    const paths = new Set(shapePaths.map(path => path + '.*'));
    const existing = new Map(base.entities.map((x) => [x.entityId, x]));
    const generate = (spec: WaterfrontDescription = defaults) => {
      const { quay, placement, finishes } = spec.site ?? defaults.site;
      return waterfront(kit, quay, placement, finishes, rules.regionId, spec).map((body) =>
        alignQuay(body, existing.get(body.entityId), paths, Number.EPSILON * relativeEpsilon),
      );
    };
    before.push(...generate(edit.waterfront.before));
    after.push(...generate(edit.waterfront.after));
  }
  if (rules && (!before.every(rules.includes) || !after.every(rules.includes))) {
    throw new Error('编辑超出外景范围');
  }
  return {
    message: '根据场景描述更新' + (target === 'office' ? '室内' : '滨海湾外景'),
    ops: operations(planChanges(base.entities, before, after), kit),
  };
}
