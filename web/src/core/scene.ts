import { readCameraPose, type CameraPose } from './cameraPose';
import type { ExternalAccess } from './externalSource';
import type {
  Anchor,
  EntityBody,
  GridBox,
  Palette,
  Plot,
  Region,
  ScanRef,
  Snapshot,
  SpaceStyleSpec,
  UniverseLink,
} from './api/types';
import type { SpaceStyle, StyleLook, LightingPreset } from './styles';
import type { PublicClient } from './api/client';
import { GRID_UNIT } from './chunk';
import type { TemplateTable, Vec3 } from './shapes/types';
import type { LayerChunk, VoxelSource } from './voxels';

/**
 * 查看器渲染的场景文档：某个 seq 的快照，区块已经下载并解码。
 * 结构元素和物体都是物件（形状词表），方块风格内容是区块。
 */
export interface SceneDocument {
  readonly entryCamera?: CameraPose;
  readonly external?: ExternalAccess;
  readonly spaceId: string;
  readonly name?: string;
  readonly seq: number;
  readonly at: string;
  readonly regions: readonly Region[];
  readonly plots: readonly Plot[];
  readonly anchors: readonly Anchor[];
  readonly entities: readonly EntityBody[];
  readonly palette: Palette;
  readonly chunks: readonly LayerChunk[];
  readonly scan?: ScanRef | null;
  /** 空间可用的命名样式目录。 */
  readonly styles?: readonly SpaceStyleSpec[];
  readonly defaultStyleId?: string;
}

/** 同时下载的区块数上限。 */
const CHUNK_CONCURRENCY = 6;
let resourceSerial = 0;

/** 加载进度：已完成的区块数和总数。 */
export type ChunkProgress = (done: number, total: number) => void;

/** 快照 → 场景文档：并发下载区块（每个都核对哈希）。 */
export async function loadScene(
  client: Pick<PublicClient, 'chunk' | 'external'>,
  snapshot: Snapshot,
  name?: string,
  onProgress?: ChunkProgress,
): Promise<SceneDocument> {
  const refs = [...snapshot.chunks];
  const chunks: LayerChunk[] = new Array(refs.length);
  let next = 0;
  let done = 0;
  onProgress?.(0, refs.length);
  const worker = async () => {
    while (next < refs.length) {
      const index = next;
      next += 1;
      const ref = refs[index]!;
      chunks[index] = {
        layer: ref.layer,
        cx: ref.cx,
        cy: ref.cy,
        cz: ref.cz,
        cells: await client.chunk(ref.hash),
      };
      done += 1;
      onProgress?.(done, refs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CHUNK_CONCURRENCY, refs.length) }, worker));
  return {
    external: client.external
      ? {
          key: `${snapshot.spaceId}:${snapshot.seq}:${++resourceSerial}`,
          load: (resource, signal) =>
            client.external!(snapshot.spaceId, snapshot.seq, resource, signal),
        }
      : undefined,
    entryCamera: snapshot.entities
      .map(({ body }) => readCameraPose(body.props?.entryCamera))
      .find((pose) => pose !== null),
    spaceId: snapshot.spaceId,
    name,
    seq: snapshot.seq,
    at: snapshot.at,
    regions: snapshot.regions,
    plots: snapshot.plots,
    anchors: snapshot.anchors,
    entities: snapshot.entities.map((record) => record.body),
    palette: snapshot.palette ?? { blocks: [] },
    chunks,
    scan: snapshot.scan ?? null,
    styles: snapshot.styles,
    defaultStyleId: snapshot.defaultStyleId,
  };
}

/** 模板表：物件里 `kind: "template"` 的那些，按 entityId 索引。 */
export function templatesOf(entities: readonly EntityBody[]): TemplateTable {
  const table: Record<string, NonNullable<EntityBody['shape']>> = {};
  for (const entity of entities) {
    if (entity.kind === 'template' && entity.shape !== undefined)
      table[entity.entityId] = entity.shape;
  }
  return table;
}

export type ViewMode = 'raw' | 'optimized' | 'extended';

/** 三种视图（设计 7.1）。 */
export const VIEW_MODES: readonly {
  readonly id: ViewMode;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: 'raw', label: '原始', hint: '扫描得到的原始模型' },
  { id: 'optimized', label: '优化', hint: 'AI 重建的实体区' },
  { id: 'extended', label: '优化 + 扩展', hint: '实体区加上虚拟扩展' },
];

/**
 * 重建层的画法。同一次扫描既做了形状重建、又做了体素化时，重建层里既有物件又有区块，
 * 叠在一起画会让地面成为马赛克，所以两者只画一种：
 *
 * - 形状（默认）：画重建层物件，不画重建层区块；
 * - 方块：画重建层区块，不画重建层物件。
 *
 * 扩展层的物件和区块两种画法下都画。重建层只有一种内容时不用选。
 */
export type RebuiltStyle = 'shapes' | 'blocks';

export const REBUILT_STYLES: readonly {
  readonly id: RebuiltStyle;
  readonly label: string;
  readonly hint: string;
}[] = [
  { id: 'shapes', label: '形状', hint: '重建层画成形状物件' },
  { id: 'blocks', label: '方块', hint: '重建层画成体素化的方块' },
];

/** 重建层里有哪些内容：形状物件（能画的）、区块。两样都有时页面才给出"形状 / 方块"切换。 */
export function rebuiltContent(scene: SceneDocument): {
  readonly shapes: boolean;
  readonly blocks: boolean;
} {
  return {
    shapes: scene.entities.some((e) => e.layer === 'rebuilt' && isDrawable(e)),
    blocks: scene.chunks.some((c) => c.layer === 'rebuilt'),
  };
}

/** 重建层两种内容都有，需要在形状和方块之间选一种。 */
export function hasStyleChoice(scene: SceneDocument): boolean {
  const content = rebuiltContent(scene);
  return content.shapes && content.blocks;
}

/** 米坐标是否落在格子盒里（左闭右开）。 */
export function boxContains(box: GridBox, point: readonly number[]): boolean {
  for (let k = 0; k < 3; k += 1) {
    const g = (point[k] ?? 0) / GRID_UNIT;
    if (g < box[k]! || g >= box[k + 3]!) return false;
  }
  return true;
}

/** 全局格坐标是否落在格子盒里。 */
export function boxContainsCell(box: GridBox, gx: number, gy: number, gz: number): boolean {
  return gx >= box[0] && gy >= box[1] && gz >= box[2] && gx < box[3] && gy < box[4] && gz < box[5];
}

function entityAnchorPoint(entity: EntityBody): number[] | null {
  if (entity.bounds) {
    return [0, 1, 2].map((k) => (entity.bounds!.min[k]! + entity.bounds!.max[k]!) / 2);
  }
  const position = entity.shape?.transform?.position;
  return position ? [...position] : null;
}

/** 物件属于实体区还是虚拟区。 */
export function entityRegionKind(
  entity: EntityBody,
  regions: readonly Region[],
): 'physical' | 'virtual' {
  if (entity.regionId !== undefined) {
    const region = regions.find((r) => r.id === entity.regionId);
    if (region) return region.kind;
  }
  // 重建层只在实体区（设计 4.2）。
  if (entity.layer === 'rebuilt') return 'physical';
  const point = entityAnchorPoint(entity);
  if (point === null) return 'physical';
  const inVirtual = regions.some(
    (r) => r.kind === 'virtual' && r.boxes.some((b) => boxContains(b, point)),
  );
  return inVirtual ? 'virtual' : 'physical';
}

/** 窗外建筑、天空等背景保持真实尺寸，但不参与主体取景、剖切和点选。 */
export function isBackgroundEntity(entity: EntityBody): boolean {
  return entity.props?.background === true;
}

/** 纯背景区域不画建造边界；混有普通物件或方块的区域仍保留原来的行为。 */
function foregroundRegions(scene: SceneDocument): readonly Region[] {
  return scene.regions.filter((region) => {
    if (region.kind !== 'virtual') return true;
    const entities = scene.entities.filter((entity) => {
      if (!isDrawable(entity)) return false;
      if (entity.regionId !== undefined) return entity.regionId === region.id;
      if (entity.layer === 'rebuilt') return false;
      const point = entityAnchorPoint(entity);
      return point !== null && region.boxes.some((box) => boxContains(box, point));
    });
    return (
      entities.length === 0 ||
      entities.some((entity) => !isBackgroundEntity(entity)) ||
      scene.chunks.some((chunk) => region.boxes.some((box) => chunkTouchesBox(chunk, box)))
    );
  });
}

export interface ViewContent {
  readonly mode: ViewMode;
  /** 原始视图显示扫描模型。 */
  readonly showScan: boolean;
  /** 原始视图下 T 之前没有扫描时为 true，界面提示。 */
  readonly scanMissing: boolean;
  /** 要画的物件（不含模板）：有形状的，或者有处理后模型（assetHash）的。 */
  readonly entities: readonly EntityBody[];
  readonly templates: TemplateTable;
  /** 方块风格内容的来源（两层区块、区域过滤、方块表），在后台线程里叠加并生成网格。 */
  readonly voxels: VoxelSource;
  /** 需要画边界光效和"虚拟"标签的区域。 */
  readonly virtualRegions: readonly Region[];
  readonly anchors: readonly Anchor[];
  /** 重建层这次按哪种画法取的；重建层只有一种内容（或原始视图）时为 null。 */
  readonly style: RebuiltStyle | null;
  /**
   * 挂在锚点上、带包围盒的物件（按视图的区域过滤，但不管这种画法画不画）：
   * 用来画高亮的包围盒、估计锚点在屏幕上有多大。
   */
  readonly anchored: readonly EntityBody[];
  /**
   * 镜头取景的范围（格子盒）：实体区，优化 + 扩展视图再加上非背景虚拟区。
   * 没有定义实体区时为空，取景就用全部内容。
   */
  readonly frameBoxes: readonly GridBox[];
  /** 当前命名样式及其派生外观；旧调用不提供时保持空值。 */
  readonly styleId?: string;
  readonly styleLook?: StyleLook;
  /** 当前样式的公开扩展元数据，不参与几何选择或材质缓存。 */
  readonly extensions?: SpaceStyle['extensions'];
  readonly lighting?: LightingPreset;
  readonly backgroundColor?: string;
  readonly visibleLayers?: SpaceStyle['visibleLayers'];
}

/** 视图里有没有可画的内容（物件或方块）。 */
export function viewHasGeometry(view: ViewContent): boolean {
  return view.entities.length > 0 || view.voxels.chunks.length > 0;
}

/** 物件能不能画：有形状，或者有处理后的模型。模板只作为实例的来源。 */
export function isDrawable(entity: EntityBody): boolean {
  return (
    entity.kind !== 'template' && (entity.shape !== undefined || entity.assetHash !== undefined)
  );
}

/**
 * 视图 = 取哪些图层，按区域过滤（设计 7.1）：
 *
 * | 视图 | 模型 | 物件 | 虚拟区标识 |
 * | 原始 | 扫描（网页用模型） | 不显示 | 无 |
 * | 优化 | 重建层 ⊕ 扩展层，只取实体区 | 实体区物件 | 无 |
 * | 优化 + 扩展 | 重建层 ⊕ 全部扩展层（含虚拟区的方块） | 全部物件 | 有 |
 *
 * 公开锚点三种视图都显示。没有定义任何实体区时，整个空间都算实体区。
 * 重建层既有物件又有区块时按 `style` 只取一种（见 `RebuiltStyle`）。
 */
export function selectView(
  scene: SceneDocument,
  mode: ViewMode,
  style: RebuiltStyle = 'shapes',
  visibleLayers?: SpaceStyle['visibleLayers'],
  filterKinds?: SpaceStyle['filterKinds'],
): ViewContent {
  const templates = templatesOf(scene.entities);
  const anchors = scene.anchors.filter((a) => a.visibility !== 'internal');
  const palette = scene.palette;
  const drawableEntities = scene.entities.filter(
    (entity) =>
      isDrawable(entity) &&
      (!filterKinds || (entity.kind !== 'template' && filterKinds.includes(entity.kind))),
  );
  const physical = scene.regions.filter((r) => r.kind === 'physical');
  const physicalBoxes = physical.flatMap((r) => r.boxes);
  const anchoredOf = (entities: readonly EntityBody[]) =>
    entities.filter((e) => e.anchorId !== undefined && e.bounds !== undefined);
  if (visibleLayers !== undefined) {
    const scanSelected = visibleLayers.includes('scan');
    const hasScan = (scene.scan?.webModelHashes.length ?? 0) > 0;
    const choice = visibleLayers.includes('rebuilt') && hasStyleChoice(scene) ? style : null;
    const drawable = drawableEntities.filter((entity) => visibleLayers.includes(entity.layer));
    const chunks = scene.chunks.filter(
      (chunk) =>
        visibleLayers.includes(chunk.layer) && !(choice === 'shapes' && chunk.layer === 'rebuilt'),
    );
    const virtualRegions = visibleLayers.includes('ext')
      ? foregroundRegions({ ...scene, entities: drawable, chunks }).filter(
          (region) => region.kind === 'virtual',
        )
      : [];
    const physicalVisible =
      scanSelected ||
      visibleLayers.includes('rebuilt') ||
      drawable.some(
        (entity) =>
          !isBackgroundEntity(entity) && entityRegionKind(entity, scene.regions) === 'physical',
      ) ||
      chunks.some((chunk) => physicalBoxes.some((box) => chunkTouchesBox(chunk, box)));
    return {
      mode,
      showScan: scanSelected && hasScan,
      visibleLayers,
      scanMissing: scanSelected && !hasScan,
      entities: drawable.filter((entity) => !(choice === 'blocks' && entity.layer === 'rebuilt')),
      templates,
      voxels: { chunks, keepBoxes: null, palette },
      virtualRegions,
      anchors,
      style: choice,
      anchored: anchoredOf(drawable),
      frameBoxes: [
        ...(physicalVisible ? physicalBoxes : []),
        ...virtualRegions.flatMap((region) => region.boxes),
      ],
    };
  }
  if (mode === 'raw') {
    const hasScan = (scene.scan?.webModelHashes.length ?? 0) > 0;
    return {
      mode,
      showScan: hasScan,
      scanMissing: !hasScan,
      entities: [],
      templates,
      voxels: { chunks: [], keepBoxes: null, palette },
      virtualRegions: [],
      anchors,
      style: null,
      anchored: anchoredOf(drawableEntities),
      frameBoxes: physicalBoxes,
    };
  }
  // 重建层两种内容都有时只画选中的一种；只有一种时照常画。
  const choice = hasStyleChoice(scene) ? style : null;
  const keepEntity = (e: EntityBody) => !(choice === 'blocks' && e.layer === 'rebuilt');
  const keepChunk = (c: LayerChunk) => !(choice === 'shapes' && c.layer === 'rebuilt');
  const drawable = drawableEntities;
  const styledChunks = scene.chunks.filter(keepChunk);
  if (mode === 'extended') {
    const virtualRegions = foregroundRegions(scene).filter((r) => r.kind === 'virtual');
    return {
      mode,
      showScan: false,
      scanMissing: false,
      entities: drawable.filter(keepEntity),
      templates,
      voxels: { chunks: styledChunks, keepBoxes: null, palette },
      virtualRegions,
      anchors,
      style: choice,
      anchored: anchoredOf(drawable),
      // 没有实体区时整个空间都算实体区，取景用全部内容。
      frameBoxes:
        physicalBoxes.length === 0
          ? []
          : [...physicalBoxes, ...virtualRegions.flatMap((r) => r.boxes)],
    };
  }
  const keepBoxes = physical.length === 0 ? null : physicalBoxes;
  // 只取实体区：区块里完全落在实体区外的整块直接不送去生成网格。
  const chunks =
    keepBoxes === null
      ? styledChunks
      : styledChunks.filter((chunk) => keepBoxes.some((box) => chunkTouchesBox(chunk, box)));
  const excludeBoxes =
    physical.length === 0
      ? scene.regions.flatMap((r) => (r.kind === 'virtual' ? r.boxes : []))
      : undefined;
  const inPhysical = drawable.filter((e) => entityRegionKind(e, scene.regions) === 'physical');
  return {
    mode,
    showScan: false,
    scanMissing: false,
    entities: inPhysical.filter(keepEntity),
    templates,
    voxels: { chunks, keepBoxes, excludeBoxes, palette },
    virtualRegions: [],
    anchors,
    style: choice,
    anchored: anchoredOf(inPhysical),
    frameBoxes: physicalBoxes,
  };
}

/** 按命名样式取视图；底层 `selectView` 仍保留原有 `mode`/`style` 调用契约。 */
export function selectViewForStyle(
  scene: SceneDocument,
  spaceStyle: SpaceStyle,
  modeOverride?: ViewMode,
): ViewContent {
  // 显式模式覆盖采用旧投影；命名样式自身的图层选择在释放覆盖后恢复。
  const selected = selectView(
    scene,
    modeOverride ?? spaceStyle.mode,
    spaceStyle.rebuiltStyle ?? 'shapes',
    modeOverride === undefined ? spaceStyle.visibleLayers : undefined,
    spaceStyle.filterKinds,
  );
  return {
    ...selected,
    styleId: spaceStyle.id,
    styleLook:
      spaceStyle.extensions?.surface === 'hologram'
        ? { ...spaceStyle.look, hologram: 'detail' }
        : spaceStyle.look,
    ...(spaceStyle.extensions && Object.keys(spaceStyle.extensions).length > 0
      ? { extensions: spaceStyle.extensions }
      : {}),
    lighting: spaceStyle.lighting,
    backgroundColor: spaceStyle.backgroundColor,
  };
}

/** 区块（32³ 格）和格子盒是否相交。 */
function chunkTouchesBox(chunk: LayerChunk, box: GridBox): boolean {
  const size = 32;
  const min = [chunk.cx * size, chunk.cy * size, chunk.cz * size];
  return [0, 1, 2].every((k) => min[k]! < box[k + 3]! && min[k]! + size > box[k]!);
}

/** 组合里一个成员的摆放：偏移（格）和绕 y 轴的旋转（度）。单个空间是零摆放。 */
export interface Placement {
  readonly offset: Vec3;
  readonly rotation: number;
}

export const IDENTITY_PLACEMENT: Placement = { offset: [0, 0, 0], rotation: 0 };

/**
 * 成员空间坐标（米）→ 组合坐标（米）：先绕成员原点按 y 轴旋转，再平移 offset·GRID_UNIT。
 * 旋转方向与形状的 yaw 相同（x' = x cos + z sin，z' = −x sin + z cos）。
 */
export function placePoint(
  placement: Placement,
  point: readonly number[],
): [number, number, number] {
  const theta = (placement.rotation * Math.PI) / 180;
  const cos = Math.round(Math.cos(theta) * 1e12) / 1e12;
  const sin = Math.round(Math.sin(theta) * 1e12) / 1e12;
  const x = point[0] ?? 0;
  const y = point[1] ?? 0;
  const z = point[2] ?? 0;
  return [
    x * cos + z * sin + placement.offset[0] * GRID_UNIT,
    y + placement.offset[1] * GRID_UNIT,
    -x * sin + z * cos + placement.offset[2] * GRID_UNIT,
  ];
}

/** 锚点的位置（米，成员空间坐标）：点锚点取点，盒子锚点取顶面中心；空间级锚点没有位置。 */
export function anchorPosition(anchor: Anchor): [number, number, number] | null {
  if (anchor.position) return [anchor.position[0], anchor.position[1], anchor.position[2]];
  if (anchor.box) {
    const b = anchor.box;
    return [((b[0] + b[3]) / 2) * GRID_UNIT, b[4] * GRID_UNIT, ((b[2] + b[5]) / 2) * GRID_UNIT];
  }
  return null;
}

/** 交给三维场景的一个成员：某个空间在某个视图下的内容和它的摆放。 */
export interface MemberContent {
  readonly entryCamera?: CameraPose;
  readonly external?: ExternalAccess;
  readonly spaceId: string;
  /** 组合页给成员标名字（纯文本）。 */
  readonly name?: string;
  readonly view: ViewContent;
  /** 原始视图的扫描模型（glb 字节）和对齐变换（列主序 4×4）。 */
  readonly scan?: ArrayBuffer | null;
  readonly scanTransform?: readonly number[];
  readonly placement: Placement;
  readonly styleId?: string;
  readonly styleLook?: StyleLook;
  readonly lighting?: LightingPreset;
  readonly backgroundColor?: string;
}

/** 三维场景的全部内容：单个空间就是一个零摆放的成员；组合页有多个成员和连接。 */
export interface SceneContent {
  readonly mode: ViewMode;
  readonly members: readonly MemberContent[];
  readonly links: readonly UniverseLink[];
}

/** 按已经显示的内容识别视图切换，组合的成员顺序也参与判断。 */
export function sceneChange(previous: SceneContent | null, next: SceneContent) {
  if (
    !previous ||
    previous.members.length !== next.members.length ||
    previous.members.some((m, i) => m.spaceId !== next.members[i]?.spaceId)
  )
    return 'space';
  if (previous.mode === next.mode) return 'content';
  return previous.mode === 'raw' || next.mode === 'raw' ? 'scan' : 'extension';
}

/** 场景的高度范围（米），用于剖切滑块的上下限。 */
export function sceneHeightRange(scene: SceneDocument): { min: number; max: number } {
  let max = 0;
  for (const entity of scene.entities) {
    if (entity.kind !== 'template' && entity.bounds && !isBackgroundEntity(entity))
      max = Math.max(max, entity.bounds.max[1]);
  }
  for (const region of foregroundRegions(scene)) {
    for (const box of region.boxes) max = Math.max(max, box[4] * GRID_UNIT);
  }
  return { min: 0, max: max > 0 ? max : 3 };
}

/** 默认剖切高度比墙顶低多少（米）：天花板在墙顶的高度上，稍低一点才能切干净。 */
export const CEILING_CUT_MARGIN = 0.05;

/**
 * 默认的剖切高度：只切掉天花板，墙和高柜都留着。
 *
 * 天花板高度取结构墙（`kind: "structure"`、高于 1.5 米的墙和玻璃）顶部的中位数——处理服务把各面墙的
 * 顶部统一到了天花板线上（本地重建工具的 `processing/structure.py`），AI 物件集里的墙也是这样写的；再低
 * {@link CEILING_CUT_MARGIN}，让原始视图里扫描的天花板切干净，优化视图里墙几乎完整。
 * 没有结构墙时（例如还没重建、只有扫描）返回 null，由调用方用 {@link FALLBACK_CUT_HEIGHT}。
 */
export function ceilingCutHeight(scene: SceneDocument, mode?: ViewMode): number | null {
  // A modelled ceiling can opt in to being visible at the default indoor viewing height.
  // Raw scans retain the existing wall/scan cut and the slider can still cut below it.
  let ceilingTop: number | null = null;
  const tops: number[] = [];
  for (const entity of scene.entities) {
    if (entity.kind !== 'structure' || !entity.bounds || isBackgroundEntity(entity)) continue;
    const { min, max } = entity.bounds;
    if (
      mode &&
      mode !== 'raw' &&
      (entity.layer === 'rebuilt' || entity.props?.ceilingInterior !== undefined) &&
      entity.props?.structure === 'ceiling' &&
      entity.props?.defaultCutaway === 'above'
    ) {
      ceilingTop = Math.max(ceilingTop ?? -Infinity, max[1]);
    }
    if (max[1] - min[1] > 1.5) tops.push(max[1]);
  }
  if (ceilingTop !== null) return ceilingTop + 0.002;
  if (tops.length === 0) return null;
  tops.sort((a, b) => a - b);
  const mid = tops.length >> 1;
  const median = tops.length % 2 === 1 ? tops[mid]! : (tops[mid - 1]! + tops[mid]!) / 2;
  return Math.max(median - CEILING_CUT_MARGIN, 0.5);
}

/** 找不到结构墙时的默认剖切高度（米）：比常见的天花板低，保证从上往下能看见屋里。 */
export const FALLBACK_CUT_HEIGHT = 2.2;

/**
 * 默认剖切高度按视图算：原始视图看的是扫描，扫描里有天花板（含比墙顶低的吊顶），按扫描天花板的高度
 * 再低 {@link CEILING_CUT_MARGIN}；优化视图里没有天花板，按结构墙的顶部（{@link ceilingCutHeight}）。
 */
export function defaultCutHeight(
  mode: ViewMode,
  wallCeiling: number | null,
  scanCeiling: number | null,
): number | null {
  if (mode === 'raw' && scanCeiling !== null)
    return Math.max(scanCeiling - CEILING_CUT_MARGIN, 0.5);
  return wallCeiling;
}

/** 剖切高度：用户拖过滑块就用用户的，否则按天花板算（算不出来用 {@link FALLBACK_CUT_HEIGHT}）。 */
export function effectiveCutHeight(chosen: number | null, ceiling: number | null): number {
  return chosen ?? ceiling ?? FALLBACK_CUT_HEIGHT;
}
