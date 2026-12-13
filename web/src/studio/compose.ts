import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { readCameraPose } from '../core/cameraPose';
import { createPublicClient, PublicApiError, type PublicClient } from '../core/api/client';
import type { EntityBody, UniverseMember } from '../core/api/types';
import { GRID_UNIT } from '../core/chunk';
import { environmentOf } from '../core/environment';
import { externalContentOf } from '../core/externalSource';
import {
  isBackgroundEntity,
  loadScene,
  selectView,
  selectViewForStyle,
  viewHasGeometry,
  type ViewContent,
} from '../core/scene';
import { shapeToGeometry } from '../core/shapes/three';
import { transformMatrix } from '../core/shapes/transform';
import { resolveSpaceStyles } from '../core/styles';
import { voxelSourceMeshes } from '../core/voxels';
import {
  createModelMaterial,
  createShapeMaterial,
  TextureCache,
  type MaterialContext,
} from '../viewer/materials';
import { fitModelInto, measureModel, modelFit } from '../viewer/modelFit';
import { placedModelBox, placeRotatedModel } from '../viewer/modelPlacement';
import { voxelGeometry } from '../viewer/voxelGeometry';
import { createStagingFetch } from './stagingFetch';

// 窗外城市会引用上千张独立纹理，按远景尺寸解码并尽早释放原始位图。
async function prepareImages(scene: THREE.Group, background: boolean) {
  const sources = new Set<THREE.Texture['source']>();
  scene.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    for (const material of [child.material].flat()) {
      for (const map of Object.values(material)) {
        if (map instanceof THREE.Texture) sources.add(map.source);
      }
    }
  });
  const limit = background ? 512 : 2048;
  for (const source of sources) {
    const image = source.data;
    if (!(image instanceof HTMLImageElement || image instanceof ImageBitmap)) continue;
    const scale = limit / Math.max(image.width, image.height);
    if (scale >= 1) continue;
    source.data = await createImageBitmap(image, {
      resizeWidth: Math.max(1, Math.round(image.width * scale)),
      resizeHeight: Math.max(1, Math.round(image.height * scale)),
      resizeQuality: 'high',
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    if (image instanceof ImageBitmap) image.close();
  }
  return sources;
}

// 下载和解码共享同一上限，避免大型场景同时占用几百份二进制缓冲。
function assets(client: PublicClient, report: (s: string) => void, signal: AbortSignal) {
  let loaded = 0;
  let count = 0;
  const lanes = Array<Promise<void>>(5).fill(Promise.resolve());
  function schedule<T>(job: () => Promise<T>) {
    const lane = count++ % lanes.length;
    const result = lanes[lane]!.then(async () => {
      signal.throwIfAborted();
      const data = await job();
      report(`已读取资源 ${++loaded} / ${count}`);
      return data;
    });
    lanes[lane] = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:'))
      throw Error('线上模型引用了外部文件。');
    return url;
  });
  const loader = new GLTFLoader(manager);
  const models = new Map<string, Promise<THREE.Group>>();
  const images = new Set<THREE.Texture['source']>();
  function model(hash: string, background = false) {
    let pending = models.get(hash);
    if (!pending) {
      pending = schedule(async () => {
        const model = (await loader.parseAsync(await client.asset(hash), '')).scene;
        for (const source of await prepareImages(model, background)) images.add(source);
        return model;
      });
      models.set(hash, pending);
    }
    return pending;
  }
  const textures = new TextureCache(
    (hash) =>
      schedule(async () => {
        const blob = await client.assetBlob(hash);
        const src = URL.createObjectURL(blob);
        try {
          const texture = await new THREE.TextureLoader().loadAsync(src);
          if (blob.type === 'image/jpeg') texture.userData.mimeType = blob.type;
          return texture;
        } finally {
          URL.revokeObjectURL(src);
        }
      }),
    () => 1,
  );
  const pending = new Set<Promise<unknown>>();
  const ctx: MaterialContext = {
    alive: () => !signal.aborted,
    clipping: [],
    texture(hash, role) {
      const texture = textures.get(hash, role)!;
      pending.add(texture);
      return texture;
    },
  };
  function dispose() {
    textures.dispose();
    for (const { data } of images) if (data instanceof ImageBitmap) data.close();
    models.clear();
  }
  return { model, ctx, pending, dispose };
}

type Assets = ReturnType<typeof assets>;

function addEntities(group: THREE.Group, view: ViewContent, pool: Assets) {
  // 同一个模板仅生成一份几何，摆放写到节点上，方便在 Blender 里逐件编辑。
  const shapes = new Map<string, THREE.Mesh>();
  const models = new Map<string, Promise<THREE.Object3D>>();
  for (const entity of view.entities) {
    if (environmentOf(entity) || externalContentOf(entity)) continue;
    const kind = entity.kind === 'structure' ? 'structure' : 'object';
    const label = entity.label || entity.entityId;
    const background = isBackgroundEntity(entity);
    if (entity.shape) {
      const { transform, ...shape } = entity.shape;
      const glass = entity.props?.glass === true;
      const key = JSON.stringify([shape, glass, kind]);
      let mesh = shapes.get(key);
      if (!mesh) {
        const { geometry, materials, warnings } = shapeToGeometry(shape, {
          templates: view.templates,
        });
        if (!materials.length) throw Error(`${label} 的形状无法解析。${warnings[0] ?? ''}`);
        mesh = new THREE.Mesh(
          geometry,
          materials.map((m) => createShapeMaterial(m, glass, pool.ctx, view.styleLook, kind)),
        );
        shapes.set(key, mesh);
      }
      const copy = mesh.clone();
      copy.name = label;
      if (background) copy.userData.background = true;
      copy.applyMatrix4(transformMatrix(transform));
      group.add(copy);
    } else if (entity.assetHash) {
      const holder = new THREE.Group();
      holder.name = label;
      if (background) holder.userData.background = true;
      group.add(holder);
      const key = JSON.stringify([entity.assetHash, entity.material, kind]);
      let base = models.get(key);
      if (!base) {
        base = pool.model(entity.assetHash, background).then((model) => {
          const instance = model.clone();
          const adapt = (material: THREE.Material) =>
            createModelMaterial(material, entity.material, [], view.styleLook, kind);
          instance.traverse((child) => {
            if (child instanceof THREE.Mesh)
              child.material = Array.isArray(child.material)
                ? child.material.map(adapt)
                : adapt(child.material);
          });
          return instance;
        });
        models.set(key, base);
      }
      pool.pending.add(base.then((model) => placeModel(holder, model.clone(), entity)));
    }
  }
}

function placeModel(holder: THREE.Group, model: THREE.Object3D, entity: EntityBody) {
  const bounds = entity.bounds;
  if (bounds) {
    const { min, max } = bounds;
    holder.position.set((min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2);
  }
  const box = bounds ? measureModel(model) : null;
  const fit = box && bounds ? modelFit(placedModelBox(box, entity.transform), bounds) : null;
  placeRotatedModel(model, entity.transform, box ?? undefined);
  holder.add(fitModelInto(model, fit));
}

function addBlocks(group: THREE.Group, view: ViewContent, pool: Assets) {
  for (const part of voxelSourceMeshes(view.voxels).parts) {
    const glass = part.kind === 'glass';
    const material =
      part.kind === 'emissive'
        ? new THREE.MeshBasicMaterial({ vertexColors: true })
        : new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: glass ? 0.1 : 0.9,
            transparent: glass,
            opacity: glass ? 0.4 : 1,
          });
    if (part.texture) {
      pool.pending.add(
        pool.ctx.texture(part.texture, 'color')!.then((texture) => {
          material.map = texture;
        }),
      );
    }
    group.add(new THREE.Mesh(voxelGeometry(part), material));
  }
}

async function memberGroup(
  client: PublicClient,
  member: UniverseMember,
  pool: Assets,
  report: (s: string) => void,
  signal: AbortSignal,
) {
  const id = member.sourceSpaceId ?? member.spaceId;
  const scoped = client.forComposition(member.accessPath ?? null);
  const snapshot = await scoped.snapshot(id, { seq: member.seq! });
  if (snapshot.spaceId !== id || snapshot.seq !== member.seq)
    throw Error('在线空间版本已变化，请重新载入。');
  const scene = await loadScene(scoped, snapshot, member.name, (done, total) => {
    if (total) report(`读取区块 ${done} / ${total}`);
  });
  signal.throwIfAborted();
  const style = resolveSpaceStyles(scene).find(
    (s) => s.id === (member.styleId ?? scene.defaultStyleId),
  );
  const view = style ? selectViewForStyle(scene, style) : selectView(scene, 'extended');
  const group = new THREE.Group();
  group.name = member.name || member.spaceId;
  group.rotation.y = THREE.MathUtils.degToRad(member.rotation);
  group.position.fromArray(member.offset).multiplyScalar(GRID_UNIT);
  group.userData = { spaceId: id, seq: member.seq };
  // 静态导出保留外墙和屋顶，优先采用室内导航点，避免室外入口被遮挡。
  const entry =
    snapshot.entities
      .map(({ body }) => readCameraPose(body.props?.navigationCamera))
      .find((camera) => camera != null) ?? scene.entryCamera;
  if (entry) {
    const { eye, target } = entry;
    group.userData.navigationCamera = { position: eye, target };
  }
  addEntities(group, view, pool);
  addBlocks(group, view, pool);
  if (scene.scan && (view.showScan || !viewHasGeometry(view))) {
    const transform = scene.scan.transform;
    for (const hash of scene.scan.webModelHashes) {
      pool.pending.add(
        pool.model(hash).then((model) => {
          const instance = model.clone();
          if (transform?.length === 16)
            instance.applyMatrix4(new THREE.Matrix4().fromArray(transform));
          group.add(instance);
        }),
      );
    }
  }
  await Promise.all(pool.pending);
  pool.pending.clear();
  return group;
}

// GLB 写回标准浮点属性，兼容本地校验器与 Blender 的静态网格导入。
export function prepareGeometry(root: THREE.Object3D) {
  const done = new Set<THREE.BufferGeometry>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points))
      return;
    const geo: THREE.BufferGeometry = obj.geometry;
    if (done.has(geo)) return;
    done.add(geo);
    for (const [name, a] of Object.entries(geo.attributes)) {
      if (!/^(position|normal|tangent|uv[123]?|color|skinWeight|skinIndex)$/.test(name)) {
        geo.deleteAttribute(name);
      } else if (name !== 'skinIndex' && !(a.array instanceof Float32Array)) {
        const values = new Float32Array(a.count * a.itemSize);
        for (let i = 0; i < a.count; i++) {
          for (let j = 0; j < a.itemSize; j++) values[i * a.itemSize + j] = a.getComponent(i, j);
        }
        geo.setAttribute(name, new THREE.BufferAttribute(values, a.itemSize));
      }
    }
  });
}

export async function composeSpace(
  id: string,
  report: (message: string) => void,
  signal: AbortSignal,
  reader?: typeof fetch,
): Promise<{ glb: ArrayBuffer; name: string; seq: number }> {
  signal.throwIfAborted();
  const cancel = new AbortController();
  const stop = () => cancel.abort();
  signal.addEventListener('abort', stop, { once: true });
  const client = createPublicClient({ fetch: reader ?? createStagingFetch(cancel.signal) });
  const resources = assets(client, report, cancel.signal);
  try {
    report('读取线上场景');
    const scene = await client.scene(id);
    if (scene.id !== id || !scene.seq) throw Error('此空间尚无可导入版本。');
    const root = new THREE.Scene();
    root.name = scene.name;
    for (const member of scene.members) {
      signal.throwIfAborted();
      if (!member.seq) continue;
      report(`载入 ${member.name ?? member.spaceId}`);
      root.add(await memberGroup(client, member, resources, report, signal));
    }
    signal.throwIfAborted();
    if (!root.getObjectByProperty('isMesh', true)) throw Error('此版本没有可导出的静态模型。');
    report('打包本地模型与贴图');
    prepareGeometry(root);
    const glb = await new GLTFExporter().parseAsync(root, { binary: true });
    signal.throwIfAborted();
    if (!(glb instanceof ArrayBuffer)) throw Error('未能生成 GLB。');
    return { glb, name: scene.name, seq: scene.seq };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof PublicApiError && error.status === 404)
      throw Error('空间或资源不可见，请检查匿名访问权限。');
    throw Error(`载入在线空间失败。${error instanceof Error ? error.message : String(error)}`);
  } finally {
    signal.removeEventListener('abort', stop);
    cancel.abort();
    resources.dispose();
  }
}
