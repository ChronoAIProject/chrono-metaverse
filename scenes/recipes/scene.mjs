import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  entityRecordHash,
  verifyEntityRecordHash,
  validateEntityBody,
  validateAnchorBody,
  contentHash,
  parseOp,
} from '../../sdk/typescript/dist/index.js';

function requireValue(value, label) {
  if (!value) throw new Error('场景包无效，' + label);
}
function lookup(dict, name) {
  requireValue(typeof name === 'string' && Object.hasOwn(dict, name), '缺少引用 ' + name);
  return structuredClone(dict[name]);
}

function readObject(path) {
  const file = lstatSync(path);
  requireValue(
    file.isFile() && file.size <= 32 * 1024 * 1024,
    '不是常规数据文件或超过限制 ' + path,
  );
  const obj = JSON.parse(readFileSync(path, 'utf8'));
  requireValue(obj && typeof obj === 'object' && !Array.isArray(obj), '需要对象 ' + path);
  return obj;
}
function unique(rows, key) {
  const ids = new Set();
  for (const row of rows) {
    const id = row[key];
    requireValue(typeof id === 'string' && id && !ids.has(id), '编号缺失或重复 ' + id);
    ids.add(id);
  }
  return ids;
}

/** 只提取同一空间的业务地址，不能以运行数据覆盖几何、面板路径、机位或其他属性。 */
export function runtimeFromSnapshot({ spaceId, entities }) {
  const sources = new Map();
  for (const record of entities) {
    const body = record.body ?? record;
    const id = body.entityId;
    requireValue(
      id && (!record.body || record.id === id) && !sources.has(id),
      '运行数据编号不符或重复',
    );
    const { liveScreen, link } = body.props ?? {};
    sources.set(id, { kind: liveScreen?.kind, url: liveScreen?.url, link });
  }
  return { spaceId, sources };
}

function bindSources(id, props, runtime) {
  if (!props) return;
  const source = runtime?.sources.get(id);
  const screen = props.liveScreen;
  requireValue(
    !Object.hasOwn(props, 'link') && (!screen || !Object.hasOwn(screen, 'url')),
    '业务地址应由空间 API 提供 ' + id,
  );
  if (screen && Object.hasOwn(screen, 'sourceRef')) {
    requireValue(screen.sourceRef === 'api:liveScreen:' + id, '直播引用无效 ' + id);
    if (runtime) {
      delete screen.sourceRef;
      if (source?.url) {
        requireValue(
          typeof source.url === 'string' && ['youtube', 'hls'].includes(source.kind),
          '直播来源无效 ' + id,
        );
        screen.kind = source.kind;
        screen.url = source.url;
      } else delete screen.kind;
    }
  }
  if (Object.hasOwn(props, 'linkRef')) {
    requireValue(props.linkRef === 'api:link:' + id, '跳转引用无效 ' + id);
    if (runtime) {
      requireValue(source?.link == null || typeof source.link === 'string', '跳转来源无效 ' + id);
      return Object.fromEntries(
        Object.entries(props).flatMap(([key, value]) =>
          key === 'linkRef' ? (source?.link ? [['link', source.link]] : []) : [[key, value]],
        ),
      );
    }
  }
  return props;
}

function validateLinks(scene, externalAnchors) {
  const regions = unique(scene.regions, 'id');
  const anchors = unique(scene.anchors, 'anchorId');
  const ids = unique(scene.entities, 'id');
  unique(scene.plots, 'id');
  unique(scene.styles, 'id');
  if (scene.defaultStyleId)
    requireValue(
      scene.styles.some((x) => x.id === scene.defaultStyleId),
      '默认样式缺失',
    );
  for (const plot of scene.plots)
    requireValue(regions.has(plot.regionId), '地块缺少区域 ' + plot.id);
  for (const anchor of scene.anchors) validateAnchorBody(anchor);
  const templates = new Map(
    scene.entities.flatMap(({ body: b }) => (b.kind === 'template' ? [[b.entityId, b.shape]] : [])),
  );
  const bodyById = new Map(scene.entities.map((x) => [x.id, x.body]));
  for (const { id, body } of scene.entities) {
    parseOp({ op: 'placeEntity', entity: body });
    validateEntityBody(body, templates);
    if (body.anchorId && !anchors.has(body.anchorId))
      requireValue(
        Object.hasOwn(externalAnchors, id) && externalAnchors[id] === body.anchorId,
        '未知锚点 ' + id,
      );
    if (body.regionId) requireValue(regions.has(body.regionId), '未知区域 ' + id);
    const tour = body.props?.broadcastTour;
    if (tour) {
      const stops = unique(tour.stops, 'id');
      requireValue(
        tour.version === 1 &&
          tour.order.length &&
          [...tour.order, tour.initial].every((s) => stops.has(s)),
        '未知机位',
      );
      const validVector = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
      const distances = new Set();
      for (const stop of tour.stops) {
        requireValue(
          validVector(stop.camera?.eye) &&
            validVector(stop.camera?.target) &&
            stop.camera.eye.some((n, i) => n !== stop.camera.target[i]) &&
            ['earth', 'screen', 'local'].includes(stop.frame) &&
            Number.isFinite(stop.holdMs) &&
            stop.holdMs >= 0 &&
            Number.isFinite(stop.minDistance) &&
            stop.minDistance >= 0 &&
            !distances.has(stop.minDistance),
          '机位参数错误 ' + stop.id,
        );
        distances.add(stop.minDistance);
      }
      requireValue(distances.has(0), '缺少近景');
      const equipment = tour.stops.flatMap((s) => s.equipment ?? []);
      requireValue(
        equipment.every(
          (x) =>
            Number.isInteger(x.count ?? 1) &&
            (x.count ?? 1) > 0 &&
            (!x.motion ||
              (['hover', 'route', 'oscillate'].includes(x.motion.kind) &&
                validVector(x.motion.radius) &&
                Number.isFinite(x.motion.period) &&
                x.motion.period > 0)),
        ) && equipment.reduce((n, x) => n + (x.count ?? 1), 0) <= 256,
        '设备或运动超限',
      );
      const refs = [
        tour.program,
        tour.mirror,
        ...(tour.linkedScreens ?? []),
        ...(tour.environment ? [tour.environment] : []),
        ...equipment.filter((x) => typeof x.model === 'object').map((x) => x.model.entity),
      ];
      requireValue(
        refs.every((ref) => ids.has(ref)) && bodyById.get(tour.program)?.props?.liveScreen,
        '巡演引用缺失',
      );
    }
  }
}

/** 编译只依赖作者的版本化数据目录和 SDK，不接受快照作为回退输入。 */
export function compileScene(entry, { spaceId, runtime } = {}) {
  const path = entry instanceof URL ? fileURLToPath(entry) : resolve(entry);
  const index = readObject(path);
  requireValue(
    Object.keys(index).every((k) =>
      [
        'version',
        'spaceId',
        'seq',
        'at',
        'world',
        'anchors',
        'geometry',
        'models',
        'materials',
        'programs',
        'groups',
        'externalAnchors',
        'legacy',
      ].includes(k),
    ),
    '未知入口字段',
  );
  requireValue(
    index.version === 1 && Array.isArray(index.groups) && index.groups.length <= 256,
    '入口版本或分组错误',
  );
  const target = spaceId ?? index.spaceId;
  requireValue(!runtime || runtime.spaceId === target, '运行来源与目标空间不同');
  requireValue(typeof target === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(target), '空间编号');
  requireValue(
    Number.isSafeInteger(index.seq) && index.seq > 0 && Number.isFinite(Date.parse(index.at)),
    '空间版本',
  );
  const used = new Set();
  function load(name) {
    requireValue(
      typeof name === 'string' && /^[a-zA-Z0-9_-]+\.json$/.test(name) && !used.has(name),
      '路径无效或重复 ' + name,
    );
    used.add(name);
    return readObject(join(dirname(path), name));
  }
  const world = load(index.world),
    anchors = load(index.anchors),
    geometry = load(index.geometry),
    materials = load(index.materials),
    models = load(index.models),
    programs = load(index.programs);
  requireValue(
    Object.keys(world).every((k) =>
      [
        'regions',
        'plots',
        'paletteHash',
        'palette',
        'chunks',
        'styles',
        'defaultStyleId',
        'composition',
        'scan',
      ].includes(k),
    ),
    '未知空间字段',
  );
  const palette = contentHash({ blocks: world.palette.blocks, spaceId: index.spaceId });
  requireValue(palette === world.palette.hash && palette === world.paletteHash, '调色板摘要不符');
  if (target !== index.spaceId) {
    world.paletteHash = world.palette.hash = contentHash({
      blocks: world.palette.blocks,
      spaceId: target,
    });
  }
  const entries = index.groups.flatMap((name) => Object.entries(load(name)));
  requireValue(entries.length <= 100000, '实体超限');
  function shapeOf(node) {
    const { children, finish, ...rest } = node;
    if (children) rest.children = children.map(shapeOf);
    if (finish !== undefined) rest.material = lookup(materials, finish);
    return rest;
  }
  const entities = entries
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, item]) => {
      const { geometry: ref, model, pose, finish, ...fields } = item;
      requireValue(
        ['id', 'entityId', 'assetHash', 'material', 'shape', 'hash'].every((k) => !(k in fields)),
        '实例包含重复定义 ' + id,
      );
      requireValue((ref !== undefined) !== (model !== undefined), '实例需要模型或几何 ' + id);
      const body = { entityId: id, ...fields };
      if (ref !== undefined) {
        body.shape = shapeOf(lookup(geometry, ref));
        if (pose !== undefined) body.shape.transform = pose;
      } else {
        requireValue(pose === undefined, '模型不能使用形状变换');
        body.assetHash = lookup(models, model);
      }
      if (finish !== undefined) body.material = lookup(materials, finish);
      if (Object.hasOwn(programs, id)) {
        const control = programs[id];
        requireValue(
          Object.keys(control).every((k) => !Object.hasOwn(body.props ?? {}, k)),
          '行为字段重复 ' + id,
        );
        body.props = { ...body.props, ...control };
        delete programs[id];
      }
      if (body.props) body.props = bindSources(id, body.props, runtime);
      const historical = index.legacy?.[id];
      const hash =
        historical && verifyEntityRecordHash(target, body, historical)
          ? historical
          : entityRecordHash(target, body);
      return { id, hash, body };
    });
  requireValue(!Object.keys(programs).length, '行为目标缺失');
  const scene = {
    ...world,
    spaceId: target,
    seq: index.seq,
    at: index.at,
    entities,
    anchors: Object.keys(anchors)
      .sort()
      .map((anchorId) => ({ ...anchors[anchorId], anchorId })),
  };
  validateLinks(scene, index.externalAnchors ?? {});
  return scene;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [index, output, spaceId] = process.argv.slice(2);
  if (!index || !output) throw Error('需要场景入口和输出路径');
  if (dirname(resolve(index)) === dirname(resolve(output))) throw Error('禁止覆盖作者数据目录');
  const runtime = process.env.SCENE_RUNTIME
    ? runtimeFromSnapshot(readObject(process.env.SCENE_RUNTIME))
    : undefined;
  const result = compileScene(index, { spaceId, runtime });
  const temp = output + '.' + process.pid + '.tmp';
  writeFileSync(temp, JSON.stringify(result), { flag: 'wx' });
  renameSync(temp, output);
  console.log(
    '已编译',
    result.spaceId,
    result.entities.length,
    '个实体',
    result.anchors.length,
    '个锚点',
  );
}
