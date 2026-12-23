import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { operations, rollback } from './changes.ts';

const read = (path) => JSON.parse(readFileSync(path, 'utf8'));

// 在下一次拉取覆盖工作区基线之前，从 SDK 刚刚生成的结果保存变更。
export function archive(space, entities, result) {
  if (
    result.spaceId !== space.spaceId ||
    result.baseSeq !== space.seq ||
    result.outside.length ||
    result.anchorChanges.length ||
    result.chunkChanges.length ||
    result.provisionalBlocks.length ||
    !result.entityChanges.length
  ) {
    throw new Error('仅可归档同一基线、范围内且只修改物件的构建');
  }
  const index = (list) => new Map(list.map((x) => [x.entityId, x]));
  const old = index(entities),
    next = index(result.final.entities);
  const changes = result.entityChanges.map(({ id }) => ({
    id,
    before: old.get(id) ?? null,
    after: next.get(id) ?? null,
  }));
  return {
    version: 1,
    spaceId: result.spaceId,
    baseSeq: result.baseSeq,
    scope: result.scope,
    changes,
  };
}

export function restore(base, kit, record) {
  if (
    record.version !== 1 ||
    record.spaceId !== base.spaceId ||
    base.target.scope !== record.scope ||
    !Number.isSafeInteger(record.baseSeq) ||
    base.seq <= record.baseSeq
  )
    throw new Error('恢复范围或版本不符');
  const seen = new Set();
  for (const { id, before, after } of record.changes) {
    if (
      seen.has(id) ||
      (!before && !after) ||
      [before, after].some((x) => x !== null && (x.layer !== 'ext' || x.entityId !== id))
    )
      throw new Error('恢复物件无效');
    seen.add(id);
  }
  return {
    message: '恢复第 ' + record.baseSeq + ' 版的目标物件',
    ops: operations(rollback(base.entities, record.changes), kit),
  };
}

export default function build(base, kit) {
  if (!process.env.SCENE_RECOVERY) throw new Error('请指定 SCENE_RECOVERY 清单');
  return restore(base, kit, read(process.env.SCENE_RECOVERY));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const record = archive(read('space.json'), read('entities.json'), read('out/result.json'));
  writeFileSync(process.argv[2], JSON.stringify(record), { flag: 'wx', mode: 0o600 });
  console.log('已保存恢复清单，物件数', record.changes.length);
}
