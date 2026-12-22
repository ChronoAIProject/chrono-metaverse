import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { compileScene, runtimeFromSnapshot } from './scene.mjs';
import { operations, planChanges } from './changes.ts';
import { AllowedArea, WorkingState, parseOps } from '../../sdk/typescript/dist/index.js';

/** 使用现有 SDK 地块与实体区授权。没有拆分跨区域操作或改变历史记录的捷径。 */
export function buildPackageEdit(base, kit, beforePath, afterPath) {
  const runtime = runtimeFromSnapshot(base);
  const previous = compileScene(beforePath, { runtime }),
    desired = compileScene(afterPath, { runtime });
  if (previous.spaceId !== base.spaceId || desired.spaceId !== base.spaceId)
    throw new Error('描述与目标空间不同');
  if (previous.seq > base.seq || desired.seq !== previous.seq)
    throw new Error('描述版本不匹配，请以同一已发布版本为基础');
  const { entities: before, ...oldWorld } = previous;
  const { entities: after, ...newWorld } = desired;
  if (!isDeepStrictEqual(oldWorld, newWorld))
    throw new Error('锚点、布局、扫描、样式和组合变更需要相应专用接口');
  if (
    !isDeepStrictEqual(previous.regions, base.regions) ||
    !isDeepStrictEqual(previous.plots, base.plots)
  )
    throw new Error('当前空间区域发生变化，请核对边界');
  const changes = planChanges(
    base.entities,
    before.map((r) => r.body),
    after.map((r) => r.body),
  );
  // 定义先于新增实例，删除时先移除实例。相同类别保持稳定顺序。
  function order(c) {
    if (c.after?.kind === 'template') return 0;
    if (!c.after && c.before?.kind === 'template') return 2;
    return 1;
  }
  changes.sort((a, b) => order(a) - order(b));
  const ops = operations(changes, kit);
  const state = new WorkingState({
    entities: new Map(base.entities.map((x) => [x.entityId, x])),
    anchors: new Map(base.anchors.map((x) => [x.anchorId, x])),
    palette: base.palette,
  });
  state.applySequence(
    parseOps(ops),
    AllowedArea.forScope(base.target.scope, base.regions, base.plots),
  );
  return { message: '根据已确认的场景数据变更构建', ops };
}

export default function build(base, kit) {
  const { SCENE_BEFORE, SCENE_AFTER } = process.env;
  if (!SCENE_BEFORE || !SCENE_AFTER || resolve(SCENE_BEFORE) === resolve(SCENE_AFTER))
    throw new Error('请提供独立的 SCENE_BEFORE 和 SCENE_AFTER 入口');
  return buildPackageEdit(base, kit, SCENE_BEFORE, SCENE_AFTER);
}
