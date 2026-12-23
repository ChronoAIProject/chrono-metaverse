import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import type { BuildBase, EntityBody, Kit } from '@chrono-metaverse/sdk';
import { compileScene, runtimeFromSnapshot } from '../../recipes/scene.mjs';
import { editScene } from './edit.ts';
import { exteriorRules } from './exterior.ts';

function catalogFor(includes: (entity: EntityBody) => boolean, base: BuildBase) {
  const catalog = new Map<string, EntityBody>();
  const snapshot = compileScene(new URL('../../authoring/index.json', import.meta.url), {
    runtime: runtimeFromSnapshot(base),
  });
  for (const { body } of snapshot.entities) {
    if (!includes(body)) continue;
    if (catalog.has(body.entityId)) throw new Error('清单编号重复 ' + body.entityId);
    catalog.set(body.entityId, body);
  }
  if (!catalog.size) throw new Error('清单中没有匹配的外景');
  return catalog;
}

export default function build(
  base: BuildBase,
  kit: Kit,
  edit = JSON.parse(readFileSync(new URL('./exterior.edit.json', import.meta.url), 'utf8')),
) {
  if (edit?.version !== 1) throw new Error('未知的编辑版本');
  const rules = exteriorRules();
  // 已有可写外景或显式编辑时，一律走增量路径。
  if (Object.keys(edit).length === 1 && !base.entities.some((x) => rules.ownsId(x.entityId))) {
    const bodies = catalogFor(rules.includes, base);
    const protectedItems = rules.protectedIds.map(
      (id) =>
        id +
        (base.entities.some((x) => x.entityId === id) ? '（保留原件）' : '（缺失，地块无权补建）'),
    );
    const message = [rules.message, ...protectedItems.map((item) => '受保护项 ' + item)].join('。');
    return { message, ops: Array.from(bodies.values(), (body) => kit.placeEntity(body)) };
  }

  const { catalog, ...recipe } = edit;
  const changes = editScene(base, kit, 'exterior', recipe);
  if (catalog === undefined) return changes;
  if (!Array.isArray(catalog)) throw new Error('更新清单应为数组');
  if (!catalog.length) return changes;

  const proposed = catalogFor(rules.includes, base);
  const saved = new Map(base.entities.map((x) => [x.entityId, x]));
  const seen = new Set(
    changes.ops.map((op) => (op.op === 'placeEntity' ? op.entity.entityId : op.entityId)),
  );
  for (const entry of catalog) {
    if (rules.protectedIds.includes(entry?.id)) throw new Error('受保护项 ' + entry.id);
    const body = proposed.get(entry?.id);
    if (
      !body ||
      seen.has(entry.id) ||
      !Object.hasOwn(entry, 'before') ||
      Object.keys(entry).some((key) => key !== 'id' && key !== 'before')
    ) {
      throw new Error('清单编号缺失或重复，或条目无效');
    }
    seen.add(entry.id);
    const current = saved.get(entry.id) ?? null;
    if (isDeepStrictEqual(current, body)) continue;
    if ((current && !rules.includes(current)) || !isDeepStrictEqual(current, entry.before)) {
      throw new Error('清单冲突 ' + entry.id);
    }
    changes.ops.push(kit.placeEntity(body));
  }
  return changes;
}

/** 保留迁移审计的同步接口，正式构建不加载旧脚本。 */
export function buildCatalog(base: BuildBase, kit: Kit) {
  const legacy: typeof import('./legacy-catalog.ts') = createRequire(import.meta.url)(
    './legacy-catalog.ts',
  );
  return legacy.buildCatalog(base, kit);
}
