import { isDeepStrictEqual as same } from 'node:util';
import type { EntityBody, Kit } from '@chrono-metaverse/sdk';

export interface Change {
  id: string;
  before: EntityBody | null;
  after: EntityBody | null;
}

function index(entities: readonly EntityBody[]) {
  const result = new Map<string, EntityBody>();
  for (const entity of entities) {
    if (result.has(entity.entityId)) throw new Error('重复编号 ' + entity.entityId);
    result.set(entity.entityId, entity);
  }
  return result;
}

// 保留快照中未经本次编辑触碰的精确值。数组长度变化时按整体判断冲突。
function merge(old: unknown, next: unknown, actual: unknown, path: string): unknown {
  if (same(old, next) || same(next, actual)) return actual;
  if (same(old, actual)) return next;
  if (
    Array.isArray(old) &&
    Array.isArray(next) &&
    Array.isArray(actual) &&
    old.length === next.length &&
    old.length === actual.length
  ) {
    return old.map((v, i) => merge(v, next[i], actual[i], path + '.' + i));
  }
  const plain = (x: unknown): x is Record<string, unknown> =>
    x !== null && typeof x === 'object' && !Array.isArray(x);
  if (plain(old) && plain(next) && plain(actual)) {
    const result = { ...actual };
    for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
      const value = merge(old[key], next[key], actual[key], path + '.' + key);
      if (value === undefined) delete result[key];
      else
        Object.defineProperty(result, key, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
    return result;
  }
  throw new Error('人工编辑冲突 ' + path);
}

/** 只处理两个声明明确拥有的编号。操作和回退清单保留完整原值。 */
export function planChanges(
  snapshot: readonly EntityBody[],
  previous: readonly EntityBody[],
  desired: readonly EntityBody[],
): Change[] {
  const current = index(snapshot),
    from = index(previous),
    to = index(desired);
  const changes: Change[] = [];
  for (const id of new Set([...from.keys(), ...to.keys()])) {
    const old = from.get(id) ?? null,
      next = to.get(id) ?? null;
    if (same(old, next)) continue;
    const before = current.get(id) ?? null;
    if (same(before, next)) continue;
    if ([before, old, next].some((x) => x && x.layer !== 'ext'))
      throw new Error('不是扩展层 ' + id);
    if (
      (old?.props?.environment || next?.props?.environment) &&
      (!old?.props?.environment || !next?.props?.environment)
    )
      throw new Error('不允许增删环境 ' + id);
    if (old && before && (old.kind !== before.kind || old.regionId !== before.regionId))
      throw new Error('物件种类或区域冲突 ' + id);
    const after = merge(old, next, before, id) as EntityBody | null;
    if (!same(before, after)) changes.push({ id, before, after });
  }
  return changes;
}

export function operations(changes: readonly Change[], kit: Kit) {
  return changes.map(({ id, after }) => (after ? kit.placeEntity(after) : kit.removeEntity(id)));
}

export function rollback(snapshot: readonly EntityBody[], changes: readonly Change[]): Change[] {
  const current = index(snapshot);
  return [...changes].reverse().map(({ id, before, after }) => {
    if (!same(current.get(id) ?? null, after)) throw new Error('回滚冲突 ' + id);
    return { id, before: after, after: before };
  });
}
