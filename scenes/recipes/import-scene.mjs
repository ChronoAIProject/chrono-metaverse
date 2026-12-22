import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  canonicalJson,
  entityRecordHash,
  verifyEntityRecordHash,
} from '../../sdk/typescript/dist/index.js';

// 导入与编译方向相反。只在作者采纳一个新的已发布版本时使用。
export function importScene(source, dir) {
  const { entities, anchors, spaceId, seq, at, ...world } = source;
  const libraries = new Map(),
    geometry = {},
    materials = {},
    models = {},
    programs = Object.create(null),
    groups = new Map();
  const known = new Set(anchors.map((x) => x.anchorId));
  if (
    known.size !== anchors.length ||
    anchors.some((a) => typeof a.anchorId !== 'string' || !a.anchorId)
  )
    throw Error('锚点缺失或重复');
  const externalAnchors = Object.create(null),
    legacy = Object.create(null),
    ids = new Set();
  function intern(dict, prefix, value) {
    if (!libraries.has(dict)) libraries.set(dict, new Map());
    const lookup = libraries.get(dict),
      key = canonicalJson(value);
    if (!lookup.has(key)) {
      const name = prefix + '-' + String(lookup.size + 1).padStart(3, '0');
      lookup.set(key, name);
      dict[name] = value;
    }
    return lookup.get(key);
  }
  function packShape(node) {
    const { children, material, ...rest } = node;
    if (children) rest.children = children.map(packShape);
    if (material) rest.finish = intern(materials, 'material', material);
    return rest;
  }
  for (const { id, body, hash } of entities) {
    if (id !== body.entityId || !verifyEntityRecordHash(spaceId, body, hash))
      throw Error('无效记录 ' + id);
    if (ids.has(id)) throw Error('重复物件 ' + id);
    ids.add(id);
    if (hash !== entityRecordHash(spaceId, body)) legacy[id] = hash;
    const { entityId, shape, assetHash, props, material, ...instance } = body;
    if (body.anchorId && !known.has(body.anchorId)) externalAnchors[id] = body.anchorId;
    if (shape) {
      const { transform, ...form } = shape;
      instance.geometry = intern(geometry, 'shape', packShape(form));
      if (transform) instance.pose = transform;
    }
    if (assetHash) instance.model = intern(models, 'model', assetHash);
    if (material) instance.finish = intern(materials, 'material', material);
    if (props) {
      instance.props = Object.create(null);
      for (const [key, value] of Object.entries(props)) {
        if (key === 'link' && typeof value === 'string') {
          instance.props.linkRef = 'api:link:' + id;
        } else if (
          [
            'environment',
            'externalContent',
            'regionalRelief',
            'cloudLayer',
            'broadcastTour',
            'liveScreen',
            'arenaBindings',
            'entryCamera',
            'navigationCamera',
            'landmark',
            'defaultCutaway',
          ].includes(key)
        ) {
          (programs[id] ??= {})[key] =
            key === 'liveScreen' && value?.url
              ? { ...value, sourceRef: 'api:liveScreen:' + id, url: undefined }
              : value;
        } else instance.props[key] = value;
      }
    }
    const group =
      body.kind === 'template'
        ? 'templates'
        : body.layer === 'rebuilt'
          ? 'interior'
          : props?.environment ||
              props?.externalContent ||
              props?.regionalRelief ||
              props?.cloudLayer
            ? 'environment'
            : shape?.type === 'instance'
              ? 'instances'
              : props?.background
                ? shape
                  ? 'structures'
                  : 'landscape'
                : 'objects';
    if (!groups.has(group)) groups.set(group, {});
    Object.defineProperty(groups.get(group), entityId, { value: instance, enumerable: true });
  }
  mkdirSync(dir);
  const save = (name, value, rows = false) => {
    const file = name + '.json';
    const text = rows
      ? '{\n' +
        Object.entries(value)
          .map(([k, v]) => '  ' + JSON.stringify(k) + ': ' + JSON.stringify(v))
          .join(',\n') +
        '\n}'
      : JSON.stringify(value, null, 2);
    writeFileSync(join(dir, file), text + '\n', { flag: 'wx' });
    return file;
  };
  // 编号有稳定顺序，不依赖本地文件系统的遍历顺序。
  const index = {
    version: 1,
    spaceId,
    seq,
    at,
    world: save('world', world),
    anchors: save(
      'anchors',
      Object.fromEntries(anchors.map(({ anchorId, ...a }) => [anchorId, a])),
      true,
    ),
    geometry: save('geometry', geometry),
    models: save('models', models),
    materials: save('materials', materials),
    programs: save('programs', programs),
    groups: [...groups].map(([name, items]) => save(name, items, true)),
    externalAnchors,
    legacy,
  };
  save('index', index);
  return {
    groups: groups.size,
    shapes: Object.keys(geometry).length,
    materials: Object.keys(materials).length,
    models: Object.keys(models).length,
  };
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [input, destination] = process.argv.slice(2);
  if (!input || !destination) throw Error('需要输入快照和新的输出目录');
  console.log(importScene(JSON.parse(readFileSync(input, 'utf8')), destination));
}
