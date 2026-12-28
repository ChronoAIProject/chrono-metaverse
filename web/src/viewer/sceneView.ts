import { acceptsCityFinish, finishSlot, leafTransmission, photoFinish } from './cityFinishes';
import { addPolishedFloorReflection } from './polishedFloor';
import { type PavingAtlas, pavingAtlas } from './groundScan';
import { outdoorSurfaceVariation, varyShapeTextureOrigin } from './surfaceVariation';
import {
  MAX_CANOPY_BEND,
  applyCanopyWind,
  canopyWindField,
  expandCanopyBounds,
} from './canopyWind';
import { prepareTreeWind, updateTreeWind } from './treeWind';
import { ModelDownloads } from './modelDownloads';
import {
  type CrownSkylight,
  applyCrownSkylight,
  crownSkylightForMaterial,
  cityCutout,
  crownSpecularIntensity,
  matchCutoutShadow,
  softenCrownSpecular,
} from './cityCutout';
import { AdaptivePixelRatio } from './adaptivePixelRatio';
import type { CloudLight } from './cloudLight';
import { RenderEffectsPipeline, type RenderEffects } from './renderEffects';
import { CitySun } from './citySun';
import { LocalSunShadow } from './localSunShadow';
import { cityModelAir } from './mapFacade';
import { CITY_REFLECTION_LAYER, registerRigidReflection } from './mapReflection';
import { externalContentOf } from '../core/externalSource';
import { FirstPersonView, type CameraPerspective } from './cameraPerspective';
import { RoomCeiling } from './roomCeiling';
import { CameraArea } from './cameraArea';
import { attachCameraNavigation, type CameraStep } from './cameraNavigation';
import { ExternalContentView } from './externalContentView';
import * as THREE from 'three';
import type { RenderItem } from 'three/src/renderers/webgl/WebGLRenderLists.js';
import { readCameraPose, type CameraPose, type ViewCameraAction } from './cameraPose';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { displayName, type Anchor, type EntityBody } from '../core/api/types';
import { GRID_UNIT } from '../core/chunk';
import {
  anchorPosition,
  boxContains,
  isBackgroundEntity,
  placePoint,
  sceneChange,
  type MemberContent,
  type Placement,
  type SceneContent,
} from '../core/scene';
import { partsToGeometry, type ShapeGeometry } from '../core/shapes/three';
import { transformMatrix } from '../core/shapes/transform';
import {
  isTextureMaterial,
  type Material,
  type Shape,
  type TemplateTable,
} from '../core/shapes/types';
import { materialKey, shapeBounds } from '../core/shapes/build';
import type { VoxelPart, VoxelSource } from '../core/voxels';
import { voxelGeometry } from './voxelGeometry';
import { sha256Hex } from '../core/hash';
import { anchorKey, linkRoute, type AnchorRef, type Visual } from '../core/visuals';
import {
  type FrameOptions,
  backgroundFarPlane,
  clipBox,
  frameBox,
  scanCeilingHeight,
  scanFrameBox,
} from './framing';
import { iconElement } from './icons';
import { createLights } from './lighting';
import { LiveScreens } from './liveScreen';
import { broadcastConfig, BroadcastVenue, type BroadcastView } from './broadcast/venue';
import {
  LABEL_PADDING,
  MIN_SCREEN_SIZE,
  anchorLabelPriority,
  EVENT_PRIORITY,
  layoutLabels,
  maxLabelsFor,
  type LabelCandidate,
} from './labelLayout';
import {
  bakeInPlace,
  createModelMaterial,
  createShapeMaterial,
  filterModelSurface,
  modelMaterialKey,
  modelOcclusion,
  type ModelOcclusion,
  modelRoofReflectance,
  type ModelRoofReflectance,
  srgb,
  TextureCache,
  type MaterialContext,
  type TextureRole,
} from './materials';
import { applyStyleLook } from './materials';
import { styleLookKey, type StyleLook } from '../core/styles';
import { createMeshService, type MeshService } from './meshService';
import { repairModelNormals } from './modelNormals';
import { fitModelInto, measureModel, modelFit, modelFitWarning, type BoxLike } from './modelFit';
import { placedModelBox, placeRotatedModel } from './modelPlacement';
import type { ShapeJob, ShapeJobResult } from './meshJobs';
import { backgroundLandmark, backgroundView } from './background';
import { environmentOf } from '../core/environment';
import { surfaceLook } from './hologram';
import { EnvironmentView } from './environmentView';

/**
 * 只读查看器的 three.js 场景。React 组件（Viewer.tsx）只负责挂载和传参，
 * 渲染、相机、剖切、标签、事件可视化都在这里。
 *
 * - 物件：形状词表 → 网格在后台线程里生成（meshService），主线程只组装 BufferGeometry；
 *   最外层的 transform 拆出来当实例矩阵，同样的局部形状（同款椅子）共用一份几何体，
 *   两个以上时画成 InstancedMesh；
 * - 材质：颜色或贴图（按资源哈希下载，uv 投影和平铺在网格生成时算好，tint 作颜色）；着色方式
 *   `baked`（默认）的贴图材质一部分按自发光显示，亮度接近不打光的原始扫描，`albedo` 完整受光，
 *   可带法线、粗糙度贴图（materials.ts）；
 * - 灯光：半球光 + 主光 + 补光，强度按物理单位（π 的倍数，lighting.ts）；
 * - 物件模型：按 `bounds` 的底面中心摆放，实际比 `bounds` 大时等比缩进去（modelFit.ts）；
 * - 方块：叠加后的区块 → 可见面网格（后台线程），玻璃半透明、发光方块不受光照、贴图方块按贴图分块；
 * - 扫描：网页用 glb，按对齐变换（列主序 4×4）摆放；
 * - 组合：每个成员一组，按摆放（先绕 y 轴旋转、再平移）放进同一场景；连接画出来，点击飞到另一端；
 * - 虚拟区：边界光效 + "虚拟"标签；事件：高亮、图标、标签、路线、生成物件、热力；
 * - 锚点：纯文本标签，默认只显示有意义的几类，屏幕上避让、远处隐藏、总数有上限，
 *   悬停 / 点按时显示，可切换为显示更多（取舍规则见 labelLayout.ts）；
 * - 镜头：按实体区里内容的包围盒取景（framing.ts），斜上方 45° 俯视，房间占满画面；
 * - 剖切：内容材质共用一个裁剪平面（世界坐标），切掉某个高度以上的物件、方块和扫描。
 */

export interface LoadStep {
  readonly label: string;
  readonly done: number;
  readonly total: number;
}

export interface Selection {
  readonly spaceId: string;
  readonly entity: EntityBody;
}

export interface SceneViewOptions {
  readonly onEffectsFallback?: (reason: string | null) => void;
  /** 地图及外部内容的署名挂载位置。 */
  readonly providerCreditsHost?: HTMLElement;
  readonly onBroadcastTour?: (playing: boolean) => void;
  readonly onBroadcastShot?: (shot: BroadcastView | null) => void;
  readonly onPerspectiveChange?: (mode: CameraPerspective) => void;
  /** 按资源哈希取贴图。没有时贴图材质退回成色调颜色。 */
  readonly loadTexture?: (hash: string) => Promise<THREE.Texture>;
  /** 按资源哈希取处理后的物件模型（glb 字节）。 */
  readonly loadModel?: (hash: string) => Promise<ArrayBuffer>;
  readonly meshService?: MeshService;
  /** 网格生成进度；null 表示完成。 */
  readonly onProgress?: (step: LoadStep | null) => void;
  /** 点选物件。 */
  readonly onNavigateLink?: (target: AnchorRef) => void;
  readonly onSelect?: (selection: Selection | null) => void;
}

export interface SceneStats {
  readonly entities: number;
  readonly triangles: number;
  readonly voxelFaces: number;
  readonly hasScan: boolean;
  /** 原始视图里扫描天花板的高度（米，见 framing.ts 的 scanCeilingHeight）；没有扫描或没扫到天花板时是 null。 */
  readonly scanCeiling: number | null;
  /** 画成 InstancedMesh 的批数（同款物件共用几何体）。 */
  readonly instancedBatches: number;
  /** 共用几何体的物件数。 */
  readonly instancedEntities: number;
  readonly textured: number;
  readonly threaded: boolean;
  readonly members: number;
  readonly warnings: readonly string[];
}

const EMPTY_STATS: SceneStats = {
  entities: 0,
  triangles: 0,
  voxelFaces: 0,
  hasScan: false,
  scanCeiling: null,
  instancedBatches: 0,
  instancedEntities: 0,
  textured: 0,
  threaded: false,
  members: 0,
  warnings: [],
};

interface AnchorInfo {
  readonly ref: AnchorRef;
  readonly anchor: Anchor;
  /** 世界坐标；空间级锚点为 null。 */
  readonly world: THREE.Vector3 | null;
  readonly navigationCamera?: CameraPose;
  readonly element: HTMLElement | null;
  readonly labelObject: CSS2DObject | null;
  readonly label: string;
  /** 挂在这个锚点上的物件的包围盒（世界坐标）。 */
  readonly bounds: THREE.Box3 | null;
  /** 锚点覆盖的范围（世界坐标）：锚点自己的格子盒，没有就用挂在上面的物件；用来估计屏幕上的大小。 */
  readonly extent: THREE.Box3 | null;
  readonly memberName?: string;
}

/** 一个成员的取景来源：内容所在的组、取景范围（世界坐标）、只有模型的物件的包围盒、扫描。 */
interface FrameSource {
  readonly group: THREE.Object3D;
  readonly clips: readonly THREE.Box3[];
  readonly extraBoxes: readonly THREE.Box3[];
  /** 背景只用于远裁面，模型尚未下载时也能保留完整的窗外视距。 */
  readonly backgroundBoxes: readonly THREE.Box3[];
  /** 原始视图的扫描模型（组里的那一份）；取景用它表面的 2%–98% 分位包围盒，不用外包盒。 */
  readonly scan: THREE.Object3D | null;
}

/** 没有范围的锚点按这么大（米）估计屏幕上的大小。 */
const NOMINAL_ANCHOR_SIZE = 0.6;

interface VisualObject {
  readonly objects: THREE.Object3D[];
  update(visual: Visual): void;
}

function cssColor(color: readonly number[], alpha = 1): string {
  return `rgba(${color[0] ?? 0}, ${color[1] ?? 0}, ${color[2] ?? 0}, ${alpha})`;
}

/** 释放对象树；共用的几何体、材质和扫描模型由缓存管理，不在这里释放。 */
function disposeObject(root: THREE.Object3D): void {
  root.traverse((object) => {
    if (object.userData.shared === true) return;
    const mesh = object as THREE.Mesh;
    if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
    if (mesh.isMesh || (object as THREE.Line).isLine) {
      if (!mesh.userData.sharedGeometry) mesh.geometry?.dispose();
      if (!mesh.userData.sharedMaterial) {
        const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const material of materials) material?.dispose();
      }
    }
    if (object instanceof CSS2DObject) object.element.remove();
  });
}

/** 形状最外层的 transform 拆出来当矩阵，剩下的局部形状用来生成（可共用的）几何体。 */
function splitShape(shape: Shape): { local: Shape; matrix: THREE.Matrix4 } {
  if (shape.transform === undefined) return { local: shape, matrix: new THREE.Matrix4() };
  const { transform, ...rest } = shape;
  return { local: rest as Shape, matrix: transformMatrix(transform) };
}

/** 形状用到的模板（递归），只把这些交给后台线程，也作为缓存键的一部分。 */
function usedTemplates(shape: Shape, templates: TemplateTable): TemplateTable {
  const used: Record<string, Shape> = {};
  const visit = (node: Shape, depth: number) => {
    if (depth > 8 || node === null || typeof node !== 'object') return;
    if (node.type === 'instance') {
      const template = templates[node.template];
      if (template !== undefined && used[node.template] === undefined) {
        used[node.template] = template;
        visit(template, depth + 1);
      }
    }
    if (node.type === 'group') for (const child of node.children ?? []) visit(child, depth);
  };
  visit(shape, 0);
  return used;
}

function geometryKey(local: Shape, used: TemplateTable): string {
  return JSON.stringify([
    local,
    Object.keys(used)
      .sort()
      .map((id) => [id, used[id]]),
  ]);
}

/** 按图层、坐标、内容哈希、区域过滤和调色板复用体素几何，不包含样式外观。 */
function voxelGeometryKey(source: VoxelSource): string {
  return JSON.stringify([
    source.chunks.map(({ layer, cx, cy, cz, cells }) => [
      layer,
      cx,
      cy,
      cz,
      sha256Hex(new Uint8Array(cells.buffer, cells.byteOffset, cells.byteLength)),
    ]),
    source.keepBoxes,
    source.excludeBoxes,
    source.palette,
  ]);
}

interface VoxelGeometry {
  readonly parts: readonly { part: VoxelPart; geometry: THREE.BufferGeometry }[];
  readonly faceCount: number;
}

function placementGroup(placement: Placement): THREE.Group {
  const group = new THREE.Group();
  group.rotation.y = (placement.rotation * Math.PI) / 180;
  group.position.set(
    placement.offset[0] * GRID_UNIT,
    placement.offset[1] * GRID_UNIT,
    placement.offset[2] * GRID_UNIT,
  );
  group.updateMatrixWorld(true);
  return group;
}

/** 二次贝塞尔弧线（路线没有连接可走时用）。 */
function arcPoints(a: THREE.Vector3, b: THREE.Vector3, segments = 32): THREE.Vector3[] {
  const distance = a.distanceTo(b);
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  mid.y = Math.max(a.y, b.y) + Math.max(0.6, distance * 0.3);
  const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
  return curve.getPoints(segments);
}

function polylineAt(points: readonly THREE.Vector3[], fraction: number): THREE.Vector3 {
  if (points.length === 0) return new THREE.Vector3();
  if (points.length === 1) return points[0]!.clone();
  const lengths: number[] = [0];
  for (let i = 1; i < points.length; i += 1) {
    lengths.push(lengths[i - 1]! + points[i]!.distanceTo(points[i - 1]!));
  }
  const total = lengths[lengths.length - 1]!;
  const target = Math.min(1, Math.max(0, fraction)) * total;
  for (let i = 1; i < points.length; i += 1) {
    if (lengths[i]! >= target) {
      const span = lengths[i]! - lengths[i - 1]!;
      const t = span > 0 ? (target - lengths[i - 1]!) / span : 0;
      return points[i - 1]!.clone().lerp(points[i]!, t);
    }
  }
  return points[points.length - 1]!.clone();
}

// Three uses this per-material ID as the fallback order in WebGLRenderLists.
type CityRenderItem = RenderItem & { material: THREE.Material & { readonly id: number } };

export class SceneView {
  private readonly windMeshes: THREE.Mesh[] = [];
  private readonly reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  private readonly canopyClock = { value: new THREE.Vector2() };
  private readonly canopyBounds: THREE.Box3[] = [];
  private windTime = 0;
  private lastWindFrame = 0;
  readonly renderer: THREE.WebGLRenderer;
  private readonly effects: RenderEffectsPipeline;
  private readonly labels: CSS2DRenderer;
  private readonly hud: HTMLElement;
  private readonly tooltip: HTMLElement;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(50, 1, 0.05, 500);
  private readonly controls: OrbitControls;
  private cameraArea: CameraArea | null = null;
  private firstPerson: FirstPersonView | null = null;
  private readonly navigation: ReturnType<typeof attachCameraNavigation>;
  private readonly content = new THREE.Group();
  private readonly overlay = new THREE.Group();
  private readonly visualLayer = new THREE.Group();
  private readonly grid: THREE.GridHelper;
  private readonly resize: ResizeObserver;
  private readonly themeObserver: MutationObserver;
  private readonly meshes: MeshService;
  private readonly ownsMeshes: boolean;
  private readonly geometryCache = new Map<string, ShapeGeometry & { triangles: number }>();
  private readonly shapePending = new Map<string, Promise<void>>();
  private readonly voxelCache = new Map<
    string,
    { pending: Promise<VoxelGeometry>; result?: VoxelGeometry }
  >();
  private readonly materialCache = new Map<string, THREE.Material>();
  private readonly textures: TextureCache;
  private readonly citySun = new CitySun();
  private readonly localSun = new LocalSunShadow();
  private daylightCity = false;
  private adaptiveSupersampling = false;
  private modelsReady = false;
  private readonly drawScale = new AdaptivePixelRatio();
  private multisampleCutouts = false;
  private readonly canvasMultisampled: boolean;
  private readonly environment: EnvironmentView;
  private readonly externalContent: ExternalContentView;
  private lights: THREE.Light[] = [];
  private readonly modelDownloads = new ModelDownloads(this.camera);
  private readonly modelCache = new Map<string, Promise<THREE.Object3D>>();
  private readonly scanCache = new WeakMap<ArrayBuffer, Promise<THREE.Object3D>>();
  private readonly modelBoxes = new WeakMap<THREE.Object3D, BoxLike | null>();
  private readonly cut = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1e6);
  private readonly clipping = [this.cut];
  private readonly materialContext: MaterialContext = {
    texture: (hash, role) => this.texture(hash, role),
    clipping: this.clipping,
    alive: () => !this.disposed,
  };
  private readonly liveScreens: LiveScreens;
  private broadcast: BroadcastVenue | null = null;
  private selectedShot: string | null = null;
  private inOrbitalView = false;
  private tour: { stops: string[]; arrivedAt: number | null } | null = null;
  private readonly backgroundColor = new THREE.Color();
  private anchors = new Map<string, AnchorInfo>();
  private visuals = new Map<string, VisualObject>();
  private lastVisuals: readonly Visual[] = [];
  private pickables: THREE.Object3D[] = [];
  private selection: THREE.Box3Helper | null = null;
  private flight: {
    from: THREE.Vector3;
    to: THREE.Vector3;
    rotationFrom: THREE.Quaternion;
    rotationTo: THREE.Quaternion;
    distanceFrom: number;
    targetTo: THREE.Vector3;
    zoomFrom: number;
    elapsed: number;
    lastFrame: number;
    duration: number;
    scaleRatio: number;
  } | null = null;
  private accent = new THREE.Color(0xc8f542);
  private cutHeight: number | null = null;
  private generation = 0;
  private framed = false;
  /** 镜头还停在自动取景的位置（用户没动过）：画面大小变化时可重新取景。 */
  private autoFramed = false;
  private lastContent: SceneContent | null = null;
  private frameSources: FrameSource[] = [];
  private showRoomCeilings = false;
  private roomCeilings: RoomCeiling[] = [];
  private distanceObjects: {
    object: THREE.Object3D;
    focus: THREE.Vector3;
    min: number;
    max: number;
  }[] = [];
  private landmarks: { object: CSS2DObject; focus: THREE.Vector3; min: number; max: number }[] = [];
  private overviewBox: {
    box: THREE.Box3;
    framing?: Pick<FrameOptions, 'azimuths' | 'elevation'>;
  } | null = null;
  /** 扫描的取景包围盒，按组里的那一份缓存（换了内容那一份就没人引用了）。 */
  private readonly scanBoxes = new WeakMap<THREE.Object3D, THREE.Box3>();
  private disposed = false;
  private pointerDown: { x: number; y: number } | null = null;
  /** 悬停：最多每 80 毫秒处理一次，处理的总是最后一个位置（尾随节流）。 */
  private hoverAt = 0;
  private hoverPoint: { readonly clientX: number; readonly clientY: number } | null = null;
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;
  private stats: SceneStats = EMPTY_STATS;
  /** 标签密度与交互状态。 */
  private moreLabels = false;
  private outsideSeatMarkers: THREE.InstancedMesh[] = [];
  private hoverAnchor: string | null = null;
  private focusedAnchorKey: string | null = null;
  private eventAnchors = new Set<string>();
  private labelsDirty = true;
  private readonly labelCamera = new THREE.Matrix4();
  private readonly labelProjection = new THREE.Matrix4();

  constructor(
    private readonly host: HTMLElement,
    private readonly options: SceneViewOptions = {},
  ) {
    this.liveScreens = new LiveScreens(host);
    // 对数深度让厘米级室内和地球远景共享深度缓冲，不用近共面的叠加网格补海面。
    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      logarithmicDepthBuffer: true,
    });
    this.effects = new RenderEffectsPipeline(this.renderer, options.onEffectsFallback);
    const gl = this.renderer.getContext();
    this.canvasMultisampled = gl.getParameter(gl.SAMPLES) > 1;
    const pixelRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    // 剖切只作用在场景内容的材质上（虚拟区光效、标签不被切掉）。
    this.renderer.localClippingEnabled = true;
    this.renderer.domElement.className = 'viewer__canvas';
    const canvas = this.renderer.domElement;
    canvas.title =
      '点击画布后用 WASD 或方向键移动，Q 下降，E 上升。拖动旋转，右键拖动平移，滚轮或双指捏合缩放。';
    canvas.setAttribute('aria-label', '空间的三维视图。' + canvas.title);
    canvas.setAttribute('role', 'group');
    host.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'viewer__labels';
    host.appendChild(this.labels.domElement);

    this.hud = document.createElement('ul');
    this.hud.className = 'viewer__hud';
    this.hud.setAttribute('aria-label', '空间状态');
    host.appendChild(this.hud);

    this.tooltip = document.createElement('div');
    this.tooltip.className = 'viewer__tooltip';
    this.tooltip.hidden = true;
    host.appendChild(this.tooltip);

    this.meshes = options.meshService ?? createMeshService();
    this.ownsMeshes = options.meshService === undefined;
    this.textures = new TextureCache(
      options.loadTexture,
      () => Math.min(8, this.renderer.capabilities.getMaxAnisotropy()),
      (count) => {
        if (!this.disposed) host.dataset.texturesPending = String(count);
      },
    );
    const providerCreditsHost = options.providerCreditsHost ?? host;
    this.environment = new EnvironmentView(
      this.scene,
      host,
      options.loadTexture,
      providerCreditsHost,
      { pixelRatio, anisotropy: Math.min(8, this.renderer.capabilities.getMaxAnisotropy()) },
    );
    this.externalContent = new ExternalContentView(
      this.scene,
      host,
      providerCreditsHost,
      options.loadTexture,
    );

    // 灯光按物理单位设置（强度是 π 的倍数），见 lighting.ts。
    this.lights = createLights();
    this.scene.add(...this.lights);
    this.grid = new THREE.GridHelper(60, 60, 0x6b6f78, 0x3b3f48);
    (this.grid.material as THREE.Material).transparent = true;
    (this.grid.material as THREE.Material).opacity = 0.45;
    // 放在地面板下面，避免和地面抢深度（z-fighting）。
    this.grid.position.y = -0.08;
    this.scene.add(this.grid, this.content, this.overlay, this.visualLayer);

    this.camera.position.set(8, 7, 11);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.minDistance = 0.1;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.495;
    // 触控：单指旋转，双指缩放加平移（OrbitControls 默认）。
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.target.set(3, 0.8, 2.5);
    // 用户动了镜头以后，不再自动重新取景。
    this.controls.addEventListener('start', this.onControlsStart);

    this.navigation = attachCameraNavigation(canvas, this.controls, this.onControlsStart);
    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.labels.domElement.addEventListener('wheel', this.onLabelWheel, { passive: false });
    host.addEventListener('pointermove', this.onPointerMove);
    host.addEventListener('pointerleave', this.onPointerLeave);

    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(host);
    this.themeObserver = new MutationObserver(() => this.applyTheme());
    this.themeObserver.observe(document.body, { attributes: true });
    this.applyTheme();
    this.fit();
    this.renderer.setAnimationLoop((now) => this.frame(now));
  }

  /** 当前场景的统计（测试和端到端截图用来确认真的画出了东西）。 */
  getStats(): SceneStats {
    return this.stats;
  }

  /** 颜色跟着主题走：从 CSS 令牌读取强调色。 */
  private applyTheme(): void {
    this.effects.invalidate();
    const style = getComputedStyle(this.host);
    this.backgroundColor.setStyle(style.backgroundColor);
    this.updateBackground();
    const accent = style.getPropertyValue('--accent').trim();
    if (accent !== '') {
      try {
        this.accent = new THREE.Color().setStyle(accent, THREE.SRGBColorSpace);
      } catch {
        // 解析不了的颜色格式保留原值。
      }
    }
    const dark = document.body.hasAttribute('data-ds-dark-theme');
    const gridMaterial = this.grid.material as THREE.Material;
    gridMaterial.opacity = dark ? 0.45 : 0.3;
    this.overlay.traverse((object) => {
      if (object.userData.accent === true) {
        const material = (object as THREE.Mesh).material as THREE.MeshBasicMaterial;
        material.color.copy(this.accent);
      }
    });
  }

  private updateBackground(): void {
    // 嵌入播放器在画布下方，只有通过深度和剖切测试的面板像素才让播放器露出来。
    this.renderer.setClearColor(this.backgroundColor, this.liveScreens.hasEmbed ? 1 : 0);
  }

  // A material may use different programs in the main view and the reflected view.
  // Its last compiled program is a sorting hint. Three selects the actual variant at draw time.
  private readonly sortCityOpaque = (a: CityRenderItem, b: CityRenderItem): number => {
    const explicitOrder = a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder;
    if (explicitOrder) return explicitOrder;
    if (a.material !== b.material) {
      const properties = this.renderer.properties;
      const first = properties.get(a.material) as { currentProgram?: { id: number } };
      const second = properties.get(b.material) as typeof first;
      // Keep authored overlay and mask order. Uncompiled city materials retain material-id order.
      if (a.renderOrder === 0 && a.groupOrder === 0) {
        const unknown = Number.MAX_SAFE_INTEGER;
        const programOrder =
          (first.currentProgram?.id ?? unknown) - (second.currentProgram?.id ?? unknown);
        if (programOrder) return programOrder;
      }
      return a.material.id - b.material.id;
    }
    return a.materialVariant - b.materialVariant || a.z - b.z || a.id - b.id;
  };

  private configureDrawScale(width: number, height: number): void {
    const ratio = this.drawScale.configure(
      this.adaptiveSupersampling,
      Math.min(window.devicePixelRatio, 2),
      width,
      height,
    );
    if (ratio !== undefined) this.renderer.setPixelRatio(ratio);
  }

  private fit(): void {
    const width = Math.max(1, this.host.clientWidth);
    const height = Math.max(1, this.host.clientHeight);
    this.configureDrawScale(width, height);
    this.renderer.setSize(width, height, false);
    this.liveScreens.resize(width, height);
    this.labels.setSize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.labelsDirty = true;
    // 画面大小变了（转屏、页头换行）而镜头还是自动取景的：按新的宽高比重新取景。
    if (this.autoFramed && !this.flight) this.frameContent(false);
  }

  private frame(now?: number): void {
    if (this.disposed) return;
    if (now !== undefined && this.adaptiveSupersampling) {
      const ratio = this.drawScale.frame(now, !document.hidden);
      if (ratio !== undefined) this.renderer.setPixelRatio(ratio);
    }
    const flight = this.flight;
    if (flight) {
      const now = performance.now();
      // 长帧或切回标签页时，仍渲染中间的镜头位置。
      flight.elapsed += Math.min(100, now - flight.lastFrame);
      flight.lastFrame = now;
      const t = Math.min(1, flight.elapsed / flight.duration);
      const ease = t * t * (3 - 2 * t);
      const positionEase =
        Math.abs(flight.scaleRatio - 1) < 0.01
          ? ease
          : Math.expm1(Math.log(flight.scaleRatio) * ease) / (flight.scaleRatio - 1);
      this.camera.position.lerpVectors(flight.from, flight.to, positionEase);
      this.camera.quaternion.slerpQuaternions(flight.rotationFrom, flight.rotationTo, ease);
      const distance = THREE.MathUtils.lerp(
        flight.distanceFrom,
        flight.to.distanceTo(flight.targetTo),
        positionEase,
      );
      this.camera
        .getWorldDirection(this.controls.target)
        .multiplyScalar(distance)
        .add(this.camera.position);
      if (flight.zoomFrom !== 1) {
        this.camera.zoom = THREE.MathUtils.lerp(flight.zoomFrom, 1, ease);
        this.camera.updateProjectionMatrix();
      }
      if (t >= 1) {
        this.controls.target.copy(flight.targetTo);
        this.flight = null;
      }
    } else {
      this.navigation.update();
      this.controls.update();
    }
    this.constrainCamera();
    const globe =
      this.broadcast?.update(this.camera, this.flight ? null : this.selectedShot) ?? false;
    if (this.inOrbitalView !== globe) this.effects.invalidate();
    this.inOrbitalView = globe;
    this.overlay.visible = this.visualLayer.visible = !globe;
    this.updateTour();
    const groundY = this.environment.update(
      this.camera,
      globe,
      this.drawScale.allowsExtraMapDetail,
      this.reducedMotion.matches || document.hidden ? undefined : now,
    );
    this.externalContent.update(this.camera);
    this.updateBackgroundViews();
    for (const ceiling of this.roomCeilings) ceiling.update(this.camera, this.showRoomCeilings);
    const animateCanopy = this.canopyBounds.length > 0 && !globe && !this.reducedMotion.matches;
    if (this.windMeshes.length || this.canopyBounds.length) {
      const now = performance.now();
      if (this.lastWindFrame && !globe && !this.reducedMotion.matches) {
        this.windTime += Math.min(0.1, (now - this.lastWindFrame) / 1000);
        updateTreeWind(this.windMeshes, this.windTime);
      }
      // Both harmonics complete whole cycles in sixty seconds.
      this.canopyClock.value.set(((this.windTime % 60) * Math.PI) / 3, Number(animateCanopy));
      this.lastWindFrame = now;
    }
    const shadowFocus =
      this.cameraArea?.overlookShadowFocus(
        this.camera.position,
        this.controls.target,
        groundY,
        1 / this.camera.projectionMatrix.elements[5]!,
      ) ?? this.controls.target;
    this.citySun.update(
      this.renderer,
      this.camera.position,
      shadowFocus,
      globe,
      animateCanopy ? this.canopyBounds : undefined,
      groundY,
      this.drawScale.allowsExtraMapDetail,
      1 / this.camera.projectionMatrix.elements[0]!,
    );
    this.localSun.beginFrame(
      this.citySun.keyLight,
      this.camera,
      !globe && this.drawScale.allowsExtraMapDetail,
    );
    // All renderers consume the same world transforms for this frame, including
    // the reflection pass nested inside the WebGL draw and the two DOM overlays.
    const autoUpdate = this.scene.matrixWorldAutoUpdate;
    if (autoUpdate) this.scene.updateMatrixWorld();
    this.scene.matrixWorldAutoUpdate = false;
    try {
      this.effects.render(this.scene, this.camera);
      if (now !== undefined && this.daylightCity && this.modelsReady && !globe)
        this.externalContent.prepareTurn(this.renderer, this.camera);
      this.liveScreens.render(this.scene, this.camera);
      this.updateLabels();
    } finally {
      this.scene.matrixWorldAutoUpdate = autoUpdate;
    }
  }

  // ---------------------------------------------------------------------------
  // 材质、贴图、模型
  // ---------------------------------------------------------------------------

  /** 按（哈希，用途）取贴图（颜色贴图 sRGB，法线、粗糙度贴图线性，见 materials.ts）。 */
  private texture(hash: string, role: TextureRole = 'color'): Promise<THREE.Texture> | null {
    return this.textures.get(hash, role);
  }

  /** 形状材质按材质、玻璃和背景状态共用一份（画法见 materials.ts）。 */
  private shapeMaterial(
    material: Material,
    glass: boolean,
    background = false,
    styleLook?: StyleLook,
    kind: 'structure' | 'object' = 'object',
    varyOrigin = false,
    cityFinishes = false,
  ): THREE.Material {
    const key = `${materialKey(material)}|${glass ? 'g' : 'o'}|${background}|${styleLookKey(styleLook)}|${kind}|${varyOrigin}|${cityFinishes}`;
    let cached = this.materialCache.get(key);
    if (cached === undefined) {
      const context = background ? { ...this.materialContext, clipping: [] } : this.materialContext;
      cached = createShapeMaterial(material, glass, context, styleLook, kind);
      if (
        varyOrigin &&
        !glass &&
        (!styleLook || cityFinishes) &&
        isTextureMaterial(material) &&
        material.tile &&
        material.shading === 'albedo' &&
        cached instanceof THREE.MeshStandardMaterial &&
        !cached.transparent
      ) {
        varyShapeTextureOrigin(cached);
      }
      if (
        background &&
        !glass &&
        (!styleLook || cityFinishes) &&
        (material.metalness ?? 0) > 0 &&
        cached instanceof THREE.MeshStandardMaterial &&
        !cached.transparent
      ) {
        this.environment.addOutdoorMetal(cached);
      }
      this.materialCache.set(key, cached);
    }
    return cached;
  }

  private voxelMaterial(part: VoxelPart, styleLook?: StyleLook): THREE.Material {
    const key = `voxel|${part.key}|${styleLookKey(styleLook)}`;
    const cached = this.materialCache.get(key);
    if (cached !== undefined) return cached;
    let material: THREE.Material;
    if (part.kind === 'emissive' || styleLook?.unlit === true) {
      // 发光方块不受光照，按方块颜色原样显示。
      material = new THREE.MeshBasicMaterial({ vertexColors: true, clippingPlanes: this.clipping });
    } else {
      const glass = part.kind === 'glass';
      const standard = new THREE.MeshStandardMaterial({
        vertexColors: true,
        roughness: glass ? 0.1 : 0.9,
        transparent: glass,
        opacity: glass ? 0.4 : 1,
        depthWrite: !glass,
        clippingPlanes: this.clipping,
      });
      if (part.texture !== undefined && !styleLook?.stripTextures) {
        this.texture(part.texture)
          ?.then((map) => {
            if (this.disposed) return;
            standard.map = map;
            standard.needsUpdate = true;
          })
          .catch(() => undefined);
      }
      material = standard;
    }
    if (styleLook?.wireframe)
      (material as THREE.Material & { wireframe?: boolean }).wireframe = true;
    applyStyleLook(material, styleLook);
    this.materialCache.set(key, material);
    return material;
  }

  /**
   * glb → three.js 对象；材质都加上剖切平面。`bake` 为真时（扫描）受光照的贴图材质就地改成扫描烘焙的看法；
   * 物件模型不改原材质，按每个物件的 `material.shading` 派生（sharedClone）。
   */
  private parseGlb(
    bytes: ArrayBuffer,
    doubleSided: boolean,
    bake: boolean,
  ): Promise<THREE.Object3D> {
    return new Promise((resolve, reject) => {
      new GLTFLoader().parse(
        bytes,
        '',
        (gltf) => {
          const checked = new Set<THREE.BufferGeometry>();
          gltf.scene.traverse((object) => {
            const mesh = object as THREE.Mesh;
            if (!mesh.isMesh) return;
            if (!checked.has(mesh.geometry)) {
              repairModelNormals(mesh.geometry);
              checked.add(mesh.geometry);
            }
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const material of materials) {
              if (doubleSided) material.side = THREE.DoubleSide;
              material.clippingPlanes = this.clipping;
              if (bake) bakeInPlace(material);
            }
          });
          resolve(gltf.scene);
        },
        (error) => reject(error instanceof Error ? error : new Error(String(error))),
      );
    });
  }

  /** 物件模型的实际包围盒（逐个顶点），按模型缓存，时间轴来回拖动时不重算。 */
  private modelBox(model: THREE.Object3D): BoxLike | null {
    if (!this.modelBoxes.has(model)) this.modelBoxes.set(model, measureModel(model));
    return this.modelBoxes.get(model) ?? null;
  }

  private model(hash: string): Promise<THREE.Object3D> | null {
    const load = this.options.loadModel;
    if (load === undefined) return null;
    let model = this.modelCache.get(hash);
    if (model === undefined) {
      const download = this.modelDownloads.add(hash, () => load(hash)) as Promise<ArrayBuffer>;
      model = download.then((bytes) => {
        if (this.disposed) throw new DOMException('查看器已关闭', 'AbortError');
        return this.parseGlb(bytes, false, false);
      });
      this.modelCache.set(hash, model);
      model.catch(() => this.modelCache.delete(hash));
    }
    return model;
  }

  /**
   * 共用的模型实例：几何体和材质属于缓存，释放时跳过。材质按物件的外观（`tint`、`opacity`、`unlit`、
   * `shading`）派生，也进缓存；`albedo` 且没有别的外观时直接用模型里的材质（materials.ts）。
   */
  private sharedClone(
    model: THREE.Object3D,
    entity?: EntityBody,
    background = false,
    styleLook?: StyleLook,
    kind: 'structure' | 'object' = 'object',
    placement?: Placement,
    cloud?: CloudLight,
    cityFinishes = false,
  ): THREE.Object3D {
    const field =
      placement &&
      background &&
      entity?.bounds &&
      entity.props?.surfaceRole === 'landscape' &&
      this.daylightCity &&
      !styleLook?.hologram
        ? canopyWindField(entity.props.canopyWindHeading, entity.bounds.min[1], placement)
        : undefined;
    let hasWind = false;
    const look = entity?.material;
    const roof = entity && modelRoofReflectance(entity);
    const occlusion = entity && modelOcclusion(entity);
    const scans = entity?.props?.groundScanMaterials;
    const detail = entity?.props?.localSunMaterials;
    const detailed = (m: THREE.Material) =>
      background &&
      this.daylightCity &&
      (!styleLook || cityFinishes) &&
      Array.isArray(detail) &&
      detail.includes(m.name) &&
      m instanceof THREE.MeshStandardMaterial;
    const panes = entity?.props?.thinGlassMaterials;
    const reflectors = entity?.props?.skyReflectionMaterials;
    const applyMaterial = (m: THREE.Material, wind?: THREE.Vector3) =>
      this.modelMaterial(
        m,
        look,
        background,
        styleLook,
        kind,
        occlusion,
        roof,
        Array.isArray(scans) && scans.includes(m.name),
        pavingAtlas(entity?.props?.pavingCourseAtlas, m.name),
        Array.isArray(panes) && panes.includes(m.name),
        entity?.props?.surfaceRole === 'landscape',
        crownSpecularIntensity(entity?.props?.crownSpecular, m.name),
        crownSkylightForMaterial(
          entity?.props?.crownSkylightMaterial,
          m.name,
          entity?.props?.crownNormalMoments,
        ),
        Array.isArray(reflectors) && reflectors.includes(m.name),
        wind,
        detailed(m),
        cloud,
        cityFinishes,
        cityFinishes && finishSlot(entity?.props?.foliageMaterials, m.name),
        cityFinishes && finishSlot(entity?.props?.photoMaterials, m.name),
      );
    const clone = model.clone(true);
    clone.traverse((object) => {
      object.userData.sharedGeometry = true;
      object.userData.sharedMaterial = true;
      object.userData.background = background;
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (background) {
        if (mesh.userData.vegetationWind === 'small-tree') {
          prepareTreeWind(mesh);
          this.windMeshes.push(mesh);
        }
        const surfaces = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        if (!surfaces.some((m) => m.userData.waterSurface === 'pool'))
          mesh.layers.enable(CITY_REFLECTION_LAYER);
        mesh.castShadow = true;
        mesh.receiveShadow = look?.shading === 'albedo';
      }
      const wind =
        (mesh as THREE.SkinnedMesh).isSkinnedMesh ||
        (mesh as THREE.InstancedMesh).isInstancedMesh ||
        mesh.morphTargetInfluences?.length ||
        Array.isArray(mesh.material)
          ? undefined
          : field;
      if ((Array.isArray(mesh.material) ? mesh.material : [mesh.material]).some(detailed))
        this.localSun.add(mesh);
      if (Array.isArray(mesh.material)) mesh.material = mesh.material.map((m) => applyMaterial(m));
      else {
        mesh.material = applyMaterial(mesh.material, wind);
        if (wind) {
          const source = mesh.material;
          for (const pass of ['customDepthMaterial', 'customDistanceMaterial'] as const) {
            const key = source.uuid + pass;
            let shadow = this.materialCache.get(key);
            if (!shadow) {
              shadow =
                pass === 'customDepthMaterial'
                  ? new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking })
                  : new THREE.MeshDistanceMaterial();
              applyCanopyWind(shadow, wind, this.canopyClock);
              this.materialCache.set(key, shadow);
            }
            mesh[pass] = shadow;
          }
          expandCanopyBounds(mesh);
          hasWind = true;
        }
      }
      if (background && (!styleLook || cityFinishes) && !wind && !mesh.userData.vegetationWind)
        registerRigidReflection(mesh);
      if (background && this.daylightCity && this.multisampleCutouts) matchCutoutShadow(mesh);
    });
    if (hasWind && placement && entity?.bounds) {
      this.canopyBounds.push(
        placedBox(placement, entity.bounds.min, entity.bounds.max).expandByScalar(MAX_CANOPY_BEND),
      );
    }
    return clone;
  }

  private modelMaterial(
    source: THREE.Material,
    look: EntityBody['material'],
    background = false,
    styleLook?: StyleLook,
    kind: 'structure' | 'object' = 'object',
    occlusion?: ModelOcclusion,
    roof?: ModelRoofReflectance,
    scatter = false,
    paving?: PavingAtlas,
    thinGlass = false,
    landscape = false,
    crownSpecular?: number,
    crownSkylight: CrownSkylight = false,
    reflectSky = false,
    wind?: THREE.Vector3,
    localSun = false,
    cloud?: CloudLight,
    cityFinishes = false,
    leaf = false,
    photo = false,
  ): THREE.Material {
    const lookKey = modelMaterialKey(source, look, styleLook);
    if (lookKey === null && !background) return source;
    const air = background && this.daylightCity && (!styleLook || cityFinishes);
    const coverage = air && this.multisampleCutouts && source.alphaTest > 0;
    const foliage = coverage && landscape && (!cityFinishes || leaf);
    const ao =
      air &&
      look?.shading === 'albedo' &&
      source.name === occlusion?.material &&
      source instanceof THREE.MeshStandardMaterial &&
      source.map &&
      !source.aoMap
        ? occlusion?.texture
        : undefined;
    const roofScale =
      air &&
      look?.shading === 'albedo' &&
      roof?.material === source.name &&
      source instanceof THREE.MeshStandardMaterial &&
      source.map &&
      !source.transparent
        ? roof?.scale
        : undefined;
    const key = `${lookKey ?? source.uuid}|${background}|${styleLookKey(styleLook)}|${kind}|${air}|${coverage}|${foliage}|${ao ?? ''}|${roofScale ?? ''}|${scatter}|${paving ? JSON.stringify(paving) : ''}|${thinGlass}|${crownSpecular ?? ''}|${crownSkylight}|${reflectSky}|${wind?.toArray().join(',') ?? ''}|${localSun}|${!!cloud}|${cityFinishes}|${leaf}|${photo}`;
    let material = this.materialCache.get(key);
    if (material === undefined) {
      material = createModelMaterial(
        source,
        look,
        background ? [] : this.clipping,
        styleLook,
        kind,
      );
      if (air) {
        filterModelSurface(material, this.renderer.capabilities.getMaxAnisotropy());
        cityModelAir(material, roofScale, thinGlass);
        outdoorSurfaceVariation(material, scatter, paving);
        if (reflectSky && look?.shading === 'albedo')
          this.environment.addModelSkyReflection(material);
        if (landscape && crownSpecular !== undefined && look?.shading === 'albedo')
          softenCrownSpecular(material, crownSpecular);
        if (landscape && crownSkylight && look?.shading === 'albedo')
          applyCrownSkylight(material, crownSkylight);
        if (photo && look?.shading === 'albedo') photoFinish(material);
        if (leaf && look?.shading === 'albedo') {
          if (!crownSkylight) applyCrownSkylight(material);
          if (crownSpecular === undefined) softenCrownSpecular(material, 0.32);
          if (!Array.isArray(crownSkylight)) leafTransmission(material);
        }
      }
      if (ao && material instanceof THREE.MeshStandardMaterial) {
        const target = material;
        this.texture(ao, 'model-occlusion')
          ?.then((map) => {
            if (this.disposed) return;
            target.aoMap = map;
            if (cityFinishes) target.aoMapIntensity = 0.74;
            target.needsUpdate = true;
          })
          .catch(() => undefined);
      }
      if (coverage) cityCutout(material, this.renderer.capabilities.getMaxAnisotropy(), foliage);
      if (wind) applyCanopyWind(material, wind, this.canopyClock);
      if (localSun && material instanceof THREE.MeshStandardMaterial) this.localSun.apply(material);
      if (air) cloud?.apply(material);
      this.materialCache.set(key, material);
    }
    return material;
  }

  // ---------------------------------------------------------------------------
  // 内容
  // ---------------------------------------------------------------------------

  /** 正在生成的任务也共用；关闭后的异步结果不再创建几何缓冲。 */
  private cachedVoxels(key: string, source: VoxelSource): Promise<VoxelGeometry> {
    if (source.chunks.length === 0) return Promise.resolve({ parts: [], faceCount: 0 });
    const cached = this.voxelCache.get(key);
    if (cached) {
      this.voxelCache.delete(key);
      this.voxelCache.set(key, cached);
      return cached.pending;
    }
    const entry: { pending: Promise<VoxelGeometry>; result?: VoxelGeometry } = {
      pending: this.meshes
        .voxels(source)
        .then((meshes) => {
          if (this.disposed) return { parts: [], faceCount: 0 };
          const result = {
            parts: meshes.parts
              .filter((part) => part.indices.length > 0)
              .map((part) => ({
                part,
                geometry: voxelGeometry(part),
              })),
            faceCount: meshes.faceCount,
          };
          entry.result = result;
          return result;
        })
        .catch((error: unknown) => {
          this.voxelCache.delete(key);
          throw error;
        }),
    };
    this.voxelCache.set(key, entry);
    return entry.pending;
  }

  /**
   * 换内容。网格在后台线程里生成，生成好之前保留上一份内容，画面不闪；
   * 中途又来了新内容时，旧的一份生成完直接丢掉。
   */
  async setContent(content: SceneContent): Promise<void> {
    if (this.disposed) return;
    const generation = ++this.generation;
    const warnings: string[] = [];

    // 1. 收集要生成的形状（按局部形状去重，已经缓存的跳过）。
    const jobs = new Map<string, ShapeJob>();
    const reusedShapes: Promise<void>[] = [];
    const reusedShapeKeys = new Set<string>();
    const plans = content.members.map((member) => {
      const entities = member.view.entities.map((entity) => {
        if (entity.shape === undefined || environmentOf(entity) || externalContentOf(entity))
          return { entity, key: null, matrix: null };
        const { local, matrix } = splitShape(entity.shape);
        const used = usedTemplates(local, member.view.templates);
        const key = geometryKey(local, used);
        const cached = this.geometryCache.get(key);
        const pending = this.shapePending.get(key);
        if (cached) {
          this.geometryCache.delete(key);
          this.geometryCache.set(key, cached);
        } else if (pending) {
          if (!reusedShapeKeys.has(key)) {
            reusedShapeKeys.add(key);
            reusedShapes.push(pending);
          }
        } else if (!jobs.has(key)) {
          jobs.set(key, { key, shape: local, templates: used });
        }
        return { entity, key, matrix };
      });
      return { member, entities, voxelKey: voxelGeometryKey(member.view.voxels) };
    });

    const report = this.options.onProgress;
    const voxelTotal = content.members.filter((m) => m.view.voxels.chunks.length > 0).length;
    const steps = reusedShapes.length + jobs.size + voxelTotal;
    let shapesDone = 0;
    let reusedShapesDone = 0;
    let voxelsDone = 0;
    const progress = (label: string) => {
      if (steps > 0 && !this.disposed && generation === this.generation)
        report?.({ label, done: shapesDone + reusedShapesDone + voxelsDone, total: steps });
    };
    progress('生成网格');

    try {
      let batchRun: Promise<void> | undefined;
      if (jobs.size > 0) {
        const batchKeys = [...jobs.keys()];
        let shapeRun: Promise<ShapeJobResult[]>;
        try {
          shapeRun = this.meshes.shapes([...jobs.values()], (done) => {
            shapesDone = done;
            progress('生成网格');
          });
        } catch (error) {
          shapeRun = Promise.reject(error);
        }
        batchRun = shapeRun
          .then((shapeResults) => {
            if (this.disposed) return;
            for (const result of shapeResults) {
              if (this.geometryCache.has(result.key)) continue;
              const geometry = partsToGeometry(result.parts, result.warnings);
              this.geometryCache.set(result.key, { ...geometry, triangles: result.triangles });
            }
          })
          .finally(() => {
            for (const key of batchKeys) {
              if (this.shapePending.get(key) === batchRun) this.shapePending.delete(key);
            }
          });
        for (const key of batchKeys) this.shapePending.set(key, batchRun);
      }
      const [, , voxelResults, scans] = await Promise.all([
        batchRun,
        Promise.all(
          reusedShapes.map(async (pending) => {
            await pending;
            reusedShapesDone += 1;
            progress('生成网格');
          }),
        ),
        Promise.all(
          plans.map(async ({ member, voxelKey }) => {
            const result = await this.cachedVoxels(voxelKey, member.view.voxels);
            if (member.view.voxels.chunks.length > 0) {
              voxelsDone += 1;
              progress('生成方块');
            }
            return result;
          }),
        ),
        Promise.all(
          content.members.map(async (member) => {
            if (!member.view.showScan || !member.scan) return null;
            let parsed = this.scanCache.get(member.scan);
            if (parsed === undefined) {
              parsed = this.parseGlb(member.scan, true, true);
              this.scanCache.set(member.scan, parsed);
            }
            try {
              return await parsed;
            } catch (error) {
              warnings.push(`扫描模型解析失败：${String(error)}`);
              return null;
            }
          }),
        ),
      ]);
      if (this.disposed || generation !== this.generation) return;
      this.effects.invalidate();
      this.build(content, plans, voxelResults, scans, warnings);
    } finally {
      if (generation === this.generation) report?.(null);
    }
  }

  /** 组合环境使用同一成员的灯光、样式色与天空，并在当前构建代次内生效。 */
  private updateStyleEnvironment(content: SceneContent): void {
    const generation = this.generation;
    const owner =
      content.members.find((member) =>
        member.view.entities.some((entity) => environmentOf(entity)),
      ) ??
      content.members.find(
        (member) =>
          member.view.lighting !== undefined ||
          member.lighting !== undefined ||
          member.view.backgroundColor !== undefined ||
          member.backgroundColor !== undefined,
      );
    for (const light of this.lights) this.scene.remove(light);
    const preset = owner?.view.lighting ?? owner?.lighting ?? 'daylight';
    const environment = owner?.view.entities.map(environmentOf).find((env) => env !== null);
    this.cameraArea =
      owner && environment?.cameraArea
        ? new CameraArea(environment.cameraArea, owner.placement)
        : null;
    this.daylightCity =
      preset === 'daylight' &&
      !(owner?.view.styleLook ?? owner?.styleLook)?.hologram &&
      !(owner?.view.backgroundColor ?? owner?.backgroundColor) &&
      environment?.map?.surfaceDetail === 'urban';
    this.adaptiveSupersampling = this.daylightCity && environment?.adaptiveSupersampling === true;
    this.renderer.setOpaqueSort(this.adaptiveSupersampling ? this.sortCityOpaque : null);
    this.configureDrawScale(this.host.clientWidth, this.host.clientHeight);
    this.multisampleCutouts = this.canvasMultisampled && environment?.multisampleCutouts === true;
    this.renderer.toneMapping =
      this.daylightCity && environment?.daylightToneMapping === 'agx'
        ? THREE.AgXToneMapping
        : THREE.ACESFilmicToneMapping;
    const sky = environment?.sky;
    this.lights = createLights(
      preset,
      this.daylightCity ? sky?.daylight : undefined,
      (sky?.yaw ?? 0) + (owner?.placement.rotation ?? 0),
    );
    const hasGround = content.members.some(
      (member) =>
        !member.view.styleLook?.hologram &&
        member.view.entities.some((entity) => {
          const external = externalContentOf(entity);
          return external?.format === 'mvt' && !!external.groundLayers?.length;
        }),
    );
    this.citySun.setLight(
      hasGround
        ? this.lights.find(
            (light): light is THREE.DirectionalLight =>
              light instanceof THREE.DirectionalLight && light.name === 'light:key',
          )
        : undefined,
    );
    this.scene.add(...this.lights);
    this.environment.setContent(
      { ...content, members: owner ? [owner] : [] },
      owner?.view.backgroundColor ?? owner?.backgroundColor,
      () => !this.disposed && generation === this.generation,
      this.daylightCity,
    );
  }

  private build(
    content: SceneContent,
    plans: {
      member: MemberContent;
      entities: { entity: EntityBody; key: string | null; matrix: THREE.Matrix4 | null }[];
      voxelKey: string;
    }[],
    voxelResults: VoxelGeometry[],
    scans: (THREE.Object3D | null)[],
    warnings: string[],
  ): void {
    const generation = this.generation;
    this.modelDownloads.clearBounds();
    const wasBroadcast = this.broadcast !== null;
    const previousShot = this.selectedShot;
    this.selectedShot = null;
    this.stopTour();
    this.broadcast?.dispose();
    this.broadcast = null;
    this.liveScreens.clear();
    this.localSun.reset();
    this.windMeshes.length = 0;
    this.canopyBounds.length = 0;
    this.lastWindFrame = 0;
    disposeObject(this.content);
    disposeObject(this.overlay);
    this.content.clear();
    this.overlay.clear();
    this.clearVisuals();
    this.clearSelection();
    this.anchors = new Map();
    this.outsideSeatMarkers = [];
    this.pickables = [];
    this.frameSources = [];
    this.distanceObjects = [];
    this.roomCeilings = [];
    this.landmarks = [];
    this.overviewBox = null;
    this.updateStyleEnvironment(content);
    this.externalContent.setContent(content, this.environment.surfaces);
    this.grid.visible = this.environment.showsGrid;
    // 换了内容，原来选中的物件（信息面板随之关闭）不再固定显示标签。
    this.focusedAnchorKey = null;
    this.labelsDirty = true;
    let triangles = 0;
    let instancedBatches = 0;
    let instancedEntities = 0;
    let textured = 0;
    let entityCount = 0;
    let voxelFaces = 0;
    let hasScan = false;
    let modelsPending = 0;
    let modelsLoaded = 0;
    let modelsFailed = 0;
    const modelProgress = () => {
      if (this.disposed || generation !== this.generation) return;
      this.modelsReady = modelsPending === 0 && modelsLoaded > 0;
      this.host.dataset.modelsPending = String(modelsPending);
      this.host.dataset.modelsLoaded = String(modelsLoaded);
      this.host.dataset.modelsFailed = String(modelsFailed);
    };
    modelProgress();
    const inUse = new Set<string>();

    for (const [index, { member, entities }] of plans.entries()) {
      entityCount += entities.filter(
        ({ entity }) => environmentOf(entity) || externalContentOf(entity),
      ).length;
      const group = placementGroup(member.placement);
      const roomCeilings = member.view.entities.flatMap(
        (entity) => RoomCeiling.from(entity, group) ?? [],
      );
      this.roomCeilings.push(...roomCeilings);
      group.name = `member:${member.spaceId}`;
      this.content.add(group);
      const overlay = placementGroup(member.placement);
      this.overlay.add(overlay);

      const cityFinishes =
        this.environment.surfaces?.spaceId === member.spaceId &&
        this.environment.surfaces.cityFinishes === 1 &&
        acceptsCityFinish(member.view.styleLook ?? member.styleLook);
      const broadcast = broadcastConfig(member);
      // 物件：按（几何体，玻璃）分批，两个以上画成 InstancedMesh。
      const batches = new Map<
        string,
        {
          key: string;
          glass: boolean;
          background: boolean;
          varyOrigin: boolean;
          reflectionSurface: string | true | undefined;
          styleLook?: StyleLook;
          kind: 'structure' | 'object';
          items: { entity: EntityBody; matrix: THREE.Matrix4 }[];
        }
      >();
      for (const { entity, key, matrix } of entities) {
        if (key === null || matrix === null) continue;
        inUse.add(key);
        const glass = entity.props?.glass === true;
        const background = isBackgroundEntity(entity);
        const styleLook = surfaceLook(
          member.view.styleLook ?? member.styleLook,
          entity,
          background,
        );
        const kind = entity.kind === 'structure' ? 'structure' : 'object';
        const varyOrigin = background && entity.props?.varyTextureOrigin === true;
        const topTexture = entity.props?.planarReflectionTexture;
        const reflectionSurface =
          glass || background || styleLook?.hologram
            ? undefined
            : typeof topTexture === 'string'
              ? topTexture
              : entity.props?.polishedFloorReflection === true || undefined;
        const ceilingIndex = roomCeilings.findIndex((ceiling) => ceiling.includes(entity.entityId));
        const batchKey = `${ceilingIndex}|${key}|${glass}|${background}|${varyOrigin}|${kind}|${styleLookKey(styleLook)}|${JSON.stringify(entity.props?.backgroundView ?? null)}|${entity === broadcast?.mirror}|${reflectionSurface ? entity.entityId : ''}`;
        const batch = batches.get(batchKey) ?? {
          key,
          glass,
          background,
          varyOrigin,
          reflectionSurface,
          styleLook,
          kind,
          items: [],
        };
        batch.items.push({ entity, matrix });
        batches.set(batchKey, batch);
      }
      for (const batch of batches.values()) {
        const built = this.geometryCache.get(batch.key);
        if (built === undefined) continue;
        for (const item of batch.items) {
          warnings.push(...built.warnings.map((w) => `${item.entity.entityId}：${w}`));
        }
        if (built.geometry.index === null || built.geometry.index.count === 0) continue;
        const reflectionIndex =
          typeof batch.reflectionSurface === 'string'
            ? built.materials.findIndex(
                (m) => isTextureMaterial(m) && m.texture === batch.reflectionSurface,
              )
            : batch.reflectionSurface && built.materials.length === 1
              ? 0
              : -1;
        const polished = reflectionIndex >= 0;
        const materials = built.materials.map((m) =>
          polished
            ? createShapeMaterial(m, false, this.materialContext, batch.styleLook, batch.kind)
            : this.shapeMaterial(
                m,
                batch.glass,
                batch.background,
                batch.styleLook,
                batch.kind,
                batch.varyOrigin,
                cityFinishes && batch.background,
              ),
        );
        textured += built.materials.filter(isTextureMaterial).length;
        const payload = batch.items.map((item) => ({
          spaceId: member.spaceId,
          entity: item.entity,
        }));
        let mesh: THREE.Mesh;
        if (batch.items.length > 1) {
          const instanced = new THREE.InstancedMesh(built.geometry, materials, batch.items.length);
          batch.items.forEach((item, i) => instanced.setMatrixAt(i, item.matrix));
          instanced.instanceMatrix.needsUpdate = true;
          instanced.computeBoundingSphere();
          instanced.computeBoundingBox();
          mesh = instanced;
          instancedBatches += 1;
          instancedEntities += batch.items.length;
        } else {
          mesh = new THREE.Mesh(built.geometry, materials);
          mesh.matrixAutoUpdate = false;
          mesh.matrix.copy(batch.items[0]!.matrix);
        }
        if (batch.background) {
          mesh.layers.enable(CITY_REFLECTION_LAYER);
          mesh.castShadow = !batch.glass;
          mesh.receiveShadow = !batch.glass;
        }
        mesh.userData = {
          sharedGeometry: true,
          sharedMaterial: true,
          entities: payload,
          background: batch.background,
        };
        if (polished) {
          mesh.userData.sharedMaterial = false;
          addPolishedFloorReflection(
            mesh,
            [this.overlay, this.visualLayer, this.grid],
            reflectionIndex,
          );
        }
        mesh.name = batch.items.map((item) => item.entity.entityId).join(',');
        if (batch.glass) mesh.renderOrder = 2;
        // 直播与面板共用距离显示条件，切换时一起隐藏或显示。
        let holder: THREE.Group | undefined;
        for (const { entity } of batch.items) {
          const relay =
            broadcast &&
            (entity === broadcast.mirror || broadcast.tour.linkedScreens?.includes(entity.entityId))
              ? broadcast.source
              : undefined;
          const screen = this.liveScreens.create(entity, this.clipping, batch.background, relay);
          if (screen === null) continue;
          holder ??= new THREE.Group().add(mesh);
          holder.add(screen);
          if (!this.broadcast && broadcast?.mirror === entity) {
            this.broadcast = new BroadcastVenue(
              broadcast,
              screen,
              (shot) => {
                this.host.dataset.broadcastShot = shot.active;
                this.options.onBroadcastShot?.(shot);
              },
              (id) => {
                const hash = member.view.entities.find((entry) => entry.entityId === id)?.assetHash;
                return hash ? this.options.loadModel?.(hash) : undefined;
              },
            );
            const mirror = mesh.clone(false);
            mirror.material = built.materials.map((m) =>
              this.shapeMaterial(
                m,
                batch.glass,
                true,
                batch.styleLook,
                batch.kind,
                batch.varyOrigin,
                cityFinishes && batch.background,
              ),
            );
            this.broadcast.setMirror(mirror);
            this.scene.add(this.broadcast.root);
          }
        }
        const object = holder ?? mesh;
        group.add(object);
        for (const ceiling of roomCeilings) ceiling.attach(batch.items[0]!.entity.entityId, object);
        this.addBackgroundView(object, batch.items[0]!.entity, member);
        if (!batch.background) this.pickables.push(mesh);
        triangles += (built.geometry.index.count / 3) * batch.items.length;
        entityCount += batch.items.length;
      }

      // 只有物件模型（assetHash）的物件：按物件的 transform 转好，转过之后的外包盒底面中心对齐 bounds 的
      // 底面中心（modelPlacement.ts）；这个外包盒实际比 bounds 大时等比缩小兜进 bounds（modelFit.ts，
      // 服务端已经实测过，这里只是兜底）。
      for (const { entity } of entities) {
        if (
          entity.shape !== undefined ||
          entity.assetHash === undefined ||
          environmentOf(entity) ||
          externalContentOf(entity)
        )
          continue;
        entityCount += 1;
        const background = isBackgroundEntity(entity);
        const holder = new THREE.Group();
        holder.userData = { entities: [{ spaceId: member.spaceId, entity }] };
        const bounds = entity.bounds;
        if (bounds) {
          holder.position.set(
            (bounds.min[0] + bounds.max[0]) / 2,
            bounds.min[1],
            (bounds.min[2] + bounds.max[2]) / 2,
          );
        }
        group.add(holder);
        this.addBackgroundView(holder, entity, member);
        if (!background) this.pickables.push(holder);
        const pending = this.model(entity.assetHash);
        if (pending === null) continue;
        if (bounds && this.modelDownloads.has(entity.assetHash)) {
          this.modelDownloads.include(
            entity.assetHash,
            placedBox(member.placement, bounds.min, bounds.max),
          );
        }
        modelsPending++;
        modelProgress();
        pending
          .then((model) => {
            if (!this.disposed && generation === this.generation && holder.parent !== null) {
              const box = bounds ? this.modelBox(model) : null;
              const placed = box ? placedModelBox(box, entity.transform) : null;
              const fit = bounds && placed ? modelFit(placed, bounds) : null;
              if (fit !== null) {
                const warning = modelFitWarning(entity.entityId, fit);
                console.warn(warning);
                warnings.push(warning);
              }
              const clone = this.sharedClone(
                model,
                entity,
                background,
                surfaceLook(member.view.styleLook ?? member.styleLook, entity, background),
                entity.kind === 'structure' ? 'structure' : 'object',
                member.placement,
                background && this.environment.surfaces?.spaceId === member.spaceId
                  ? this.environment.surfaces.cloud
                  : undefined,
                cityFinishes && background,
              );
              placeRotatedModel(clone, entity.transform, box ?? undefined);
              const modelRoot = fitModelInto(clone, fit);
              for (const ceiling of roomCeilings) ceiling.attach(entity.entityId, modelRoot);
              holder.add(modelRoot);
            }
            modelsLoaded++;
          })
          .catch(() => {
            modelsFailed++;
            warnings.push(`${entity.entityId}：模型下载失败`);
          })
          .finally(() => {
            modelsPending--;
            modelProgress();
          });
      }

      // 方块。
      const voxels = voxelResults[index]!;
      voxelFaces += voxels.faceCount;
      for (const { part, geometry } of voxels.parts) {
        const mesh = new THREE.Mesh(
          geometry,
          this.voxelMaterial(part, member.view.styleLook ?? member.styleLook),
        );
        mesh.userData.sharedGeometry = true;
        mesh.userData.sharedMaterial = true;
        mesh.name = `voxels:${part.key}`;
        if (part.kind === 'glass') mesh.renderOrder = 3;
        if (part.texture !== undefined) textured += 1;
        group.add(mesh);
        triangles += part.indices.length / 3;
      }

      // 扫描。
      const scan = scans[index];
      let scanInstance: THREE.Object3D | null = null;
      if (scan) {
        hasScan = true;
        const instance = scan.clone(true);
        instance.traverse((object) => {
          object.userData.sharedGeometry = true;
          object.userData.sharedMaterial = true;
          // 取景时扫描单独算（分位包围盒），不按网格的外包盒算。
          object.userData.scanPart = true;
        });
        instance.userData.shared = true;
        if (member.scanTransform && member.scanTransform.length === 16) {
          instance.matrixAutoUpdate = false;
          instance.matrix.fromArray(member.scanTransform as number[]);
        }
        instance.name = 'scan';
        group.add(instance);
        scanInstance = instance;
        instance.traverse((object) => {
          const mesh = object as THREE.Mesh;
          if (mesh.isMesh) triangles += (mesh.geometry.index?.count ?? 0) / 3;
        });
      }

      this.buildOverlay(member, overlay, content.members.length > 1);
      this.frameSources.push(frameSourceOf(member, group, scanInstance));
    }

    this.links = content.links;
    this.buildLinks(content);
    this.updateBackground();

    // 缓存只保留最近的一批，时间轴来回拖动时不会无限增长；正在用的不清。
    if (this.geometryCache.size > 400) {
      for (const [key, cached] of this.geometryCache) {
        if (this.geometryCache.size <= 300) break;
        if (inUse.has(key)) continue;
        cached.geometry.dispose();
        this.geometryCache.delete(key);
      }
    }
    // 体素缓冲较大，保留最近的内容；当前成员与尚未完成的任务不驱逐。
    if (this.voxelCache.size > 40) {
      const voxelKeys = new Set(plans.map((plan) => plan.voxelKey));
      for (const [key, cached] of this.voxelCache) {
        if (this.voxelCache.size <= 30) break;
        if (voxelKeys.has(key) || !cached.result) continue;
        for (const { geometry } of cached.result.parts) geometry.dispose();
        this.voxelCache.delete(key);
      }
    }

    // 扫描天花板的高度：几个成员都有扫描时取最低的（剖切要把每一份的天花板都切掉）。
    let scanCeiling: number | null = null;
    for (const source of this.frameSources) {
      if (source.scan === null) continue;
      source.scan.updateWorldMatrix(true, true);
      const height = scanCeilingHeight(source.scan);
      if (height !== null)
        scanCeiling = scanCeiling === null ? height : Math.min(scanCeiling, height);
    }
    this.stats = {
      entities: entityCount,
      triangles,
      voxelFaces,
      hasScan,
      scanCeiling,
      instancedBatches,
      instancedEntities,
      textured,
      threaded: this.meshes.threaded,
      members: content.members.length,
      warnings,
    };
    this.host.dataset.anchors = String(
      [...this.anchors.values()].filter((info) => info.element).length,
    );
    this.applyCut();
    this.setVisuals(this.lastVisuals);
    const change = sceneChange(this.lastContent, content);
    this.lastContent = content;
    if (change === 'extension') {
      // 离开巡演时停在当前眼位。用户主动发起的普通镜头动作继续执行。
      if (previousShot) {
        if (!this.flight) this.selectedShot = previousShot;
        this.flight = null;
      }
      this.autoFramed = false;
    }
    const entryMember = content.members.find((member) => member.entryCamera);
    if (
      !this.framed ||
      change === 'space' ||
      (!entryMember &&
        ((change !== 'extension' && wasBroadcast !== !!this.broadcast) ||
          (this.autoFramed && change === 'scan')))
    ) {
      this.frameContent(false);
      if (entryMember?.entryCamera) {
        const { eye, target } = entryMember.entryCamera;
        this.moveToPose(
          {
            kind: 'pose',
            eye: placePoint(entryMember.placement, eye),
            target: placePoint(entryMember.placement, target),
          },
          false,
        );
        this.framed = true;
      } else if (this.broadcast) this.showBroadcast(this.broadcast.config.tour.initial, false);
    } else if (change !== 'extension' && this.broadcast && previousShot) {
      const { tour } = this.broadcast.config;
      this.showBroadcast(
        tour.stops.some((s) => s.id === previousShot) ? previousShot : tour.initial,
        false,
      );
    } else {
      // 用户移动过镜头时保留位置，新增的背景仍须能落入远裁面。
      this.camera.far = backgroundFarPlane(
        this.camera.position,
        this.camera.far,
        this.frameSources.flatMap((source) => source.backgroundBoxes),
      );
      this.camera.updateProjectionMatrix();
    }
    if (!this.broadcast) {
      this.stopTour();
      delete this.host.dataset.broadcastShot;
      this.options.onBroadcastShot?.(null);
    }
    this.host.dataset.triangles = String(Math.round(triangles));
  }

  /** 成员的锚点、虚拟区光效、组合里的成员名。 */
  private buildOverlay(member: MemberContent, overlay: THREE.Group, universe: boolean): void {
    const placement = member.placement;
    for (const entity of member.view.entities) {
      const landmark = backgroundLandmark(entity);
      if (!landmark) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'viewer__landmark';
      button.dataset.labelPriority = String(EVENT_PRIORITY + 4);
      button.title = '点击查看此处';
      const caption = document.createElement('span');
      caption.className = 'viewer__landmark-caption';
      caption.textContent = landmark.label;
      const pin = document.createElement('span');
      pin.className = 'viewer__landmark-pin';
      pin.setAttribute('aria-hidden', 'true');
      button.append(caption, pin);
      const object = new CSS2DObject(button);
      object.center.set(0.5, 1);
      object.position.set(...landmark.position);
      object.visible = false;
      overlay.add(object);
      const box = placedBox(placement, landmark.bounds.min, landmark.bounds.max);
      if (landmark.overview && !universe && member.view.mode === 'extended')
        this.overviewBox ??= { box, framing: landmark.framing };
      button.addEventListener('click', () => this.frameBounds(box, true, landmark.framing));
      this.landmarks.push({
        object,
        focus: box.getCenter(new THREE.Vector3()),
        min: landmark.minDistance,
        max: landmark.maxDistance ?? Infinity,
      });
    }
    for (const region of member.view.virtualRegions) {
      for (const box of region.boxes) {
        const min = new THREE.Vector3(box[0], box[1], box[2]).multiplyScalar(GRID_UNIT);
        const max = new THREE.Vector3(box[3], box[4], box[5]).multiplyScalar(GRID_UNIT);
        const size = new THREE.Vector3().subVectors(max, min);
        const center = new THREE.Vector3().addVectors(min, max).multiplyScalar(0.5);
        const shell = new THREE.BoxGeometry(size.x, size.y, size.z);
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(shell),
          new THREE.LineBasicMaterial({ color: this.accent, transparent: true, opacity: 0.9 }),
        );
        edges.userData.accent = true;
        edges.position.copy(center);
        const glow = new THREE.Mesh(
          shell,
          new THREE.MeshBasicMaterial({
            color: this.accent,
            transparent: true,
            opacity: 0.07,
            depthWrite: false,
            side: THREE.DoubleSide,
          }),
        );
        glow.userData.accent = true;
        glow.position.copy(center);
        const tag = navigationLabel(() => this.frameBounds(placedGridBox(placement, box)));
        tag.className = 'viewer__virtual-tag';
        tag.dataset.labelPriority = String(EVENT_PRIORITY);
        const name = displayName(region);
        tag.textContent = name ? `虚拟 · ${name}` : '虚拟';
        const label = new CSS2DObject(tag);
        label.position.set(center.x, max.y + 0.15, center.z);
        overlay.add(edges, glow, label);
      }
    }

    // 挂在锚点上的物件包围盒（高亮用；方块画法下不画的重建层物件也算）。
    const bounds = new Map<string, THREE.Box3>();
    const cameras = new Map<string, CameraPose>();
    for (const entity of member.view.anchored) {
      if (entity.anchorId === undefined || entity.bounds === undefined) continue;
      const pose = readCameraPose(entity.props?.navigationCamera);
      if (pose && !cameras.has(entity.anchorId)) {
        cameras.set(entity.anchorId, {
          kind: 'pose',
          eye: placePoint(placement, pose.eye),
          target: placePoint(placement, pose.target),
        });
      }
      const box = new THREE.Box3();
      for (const x of [entity.bounds.min[0], entity.bounds.max[0]]) {
        for (const y of [entity.bounds.min[1], entity.bounds.max[1]]) {
          for (const z of [entity.bounds.min[2], entity.bounds.max[2]]) {
            box.expandByPoint(new THREE.Vector3(...placePoint(placement, [x, y, z])));
          }
        }
      }
      const existing = bounds.get(entity.anchorId);
      bounds.set(entity.anchorId, existing ? existing.union(box) : box);
    }

    // Nearby markers share a draw call and a culling bound in member space.
    const markerCells = new Map<string, { positions: THREE.Vector3[]; outsideSeats: boolean }>();
    const roomBoxes = member.view.voxels.keepBoxes;
    const markerCellSize = 16;
    for (const anchor of member.view.anchors) {
      const local = anchorPosition(anchor);
      const ref = { spaceId: member.spaceId, anchorId: anchor.anchorId };
      const label = anchor.label ?? anchor.anchorId;
      let object: CSS2DObject | null = null;
      let element: HTMLElement | null = null;
      let world: THREE.Vector3 | null = null;
      if (local !== null) {
        world = new THREE.Vector3(...placePoint(placement, local));
        element = navigationLabel(() => this.focusAnchor(ref));
        element.className = 'viewer__anchor';
        element.dataset.anchorId = anchor.anchorId;
        element.dataset.spaceId = member.spaceId;
        element.textContent = label;
        object = new CSS2DObject(element);
        object.position.set(...local);
        overlay.add(object);
        const cell = local.map((value) => Math.floor(value / markerCellSize)).join(',');
        // 优化视图裁掉室外看台时，座位仍可通过导览、事件和「更多标签」查看。
        const outsideSeats =
          anchor.kind === 'seat' &&
          roomBoxes !== null &&
          roomBoxes.length > 0 &&
          !bounds.has(anchor.anchorId) &&
          !roomBoxes.some((box) => boxContains(box, local));
        const batchKey = cell + (outsideSeats ? ':outside-seats' : '');
        const batch = markerCells.get(batchKey);
        if (batch) batch.positions.push(object.position);
        else markerCells.set(batchKey, { positions: [object.position], outsideSeats });
      }
      const attached = bounds.get(anchor.anchorId) ?? null;
      this.anchors.set(anchorKey(ref), {
        ref,
        anchor,
        world,
        element,
        labelObject: object,
        label,
        navigationCamera: cameras.get(anchor.anchorId),
        bounds: attached,
        extent: anchor.box ? placedGridBox(placement, anchor.box) : attached,
        memberName: member.name,
      });
    }

    for (const { positions: markerPositions, outsideSeats } of markerCells.values()) {
      const markers = new THREE.InstancedMesh(
        new THREE.SphereGeometry(0.035, 12, 8),
        new THREE.MeshBasicMaterial({ color: this.accent, clippingPlanes: this.clipping }),
        markerPositions.length,
      );
      const matrix = new THREE.Matrix4();
      markerPositions.forEach((position, i) =>
        markers.setMatrixAt(i, matrix.makeTranslation(position)),
      );
      markers.computeBoundingSphere();
      markers.userData.accent = true;
      if (outsideSeats) {
        markers.visible = this.moreLabels;
        this.outsideSeatMarkers.push(markers);
      }
      overlay.add(markers);
    }

    if (universe && member.name) {
      const box = new THREE.Box3();
      for (const entity of member.view.entities) {
        if (entity.bounds) {
          box.expandByPoint(new THREE.Vector3(...entity.bounds.min));
          box.expandByPoint(new THREE.Vector3(...entity.bounds.max));
        }
      }
      if (box.isEmpty()) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(3, 2.5, 3));
      const tag = navigationLabel(() => this.focusMember(member.spaceId));
      tag.className = 'viewer__member-tag';
      tag.dataset.labelPriority = String(EVENT_PRIORITY + 1);
      tag.textContent = member.name;
      const object = new CSS2DObject(tag);
      const center = box.getCenter(new THREE.Vector3());
      object.position.set(center.x, box.max.y + 0.5, center.z);
      overlay.add(object);
    }
  }

  /** 组合的连接：两端锚点画连接标识和一条弧线，点击标识飞到另一端。 */
  private buildLinks(content: SceneContent): void {
    for (const link of content.links) {
      const from = this.anchors.get(anchorKey(link.from));
      const to = this.anchors.get(anchorKey(link.to));
      if (from?.world == null || to?.world == null) continue;
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(arcPoints(from.world, to.world, 24)),
        new THREE.LineDashedMaterial({
          color: this.accent,
          dashSize: 0.25,
          gapSize: 0.15,
          transparent: true,
          opacity: 0.8,
        }),
      );
      line.computeLineDistances();
      line.userData.accent = true;
      this.overlay.add(line);
      for (const [here, there] of [
        [from, to],
        [to, from],
      ] as const) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'viewer__link';
        button.dataset.labelPriority = String(EVENT_PRIORITY + 3);
        button.dataset.kind = link.kind;
        button.textContent = `${{ door: '门', portal: '传送门', street: '街道' }[link.kind] ?? '连接'} → ${there.memberName ?? there.ref.spaceId}`;
        button.title = `飞到 ${there.memberName ?? there.ref.spaceId} 的 ${there.label}`;
        button.addEventListener('click', () => {
          if (this.options.onNavigateLink) this.options.onNavigateLink(there.ref);
          else this.focusAnchor(there.ref);
        });
        const object = new CSS2DObject(button);
        object.position.copy(here.world!).add(new THREE.Vector3(0, 0.45, 0));
        this.overlay.add(object);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // 事件可视化
  // ---------------------------------------------------------------------------

  private clearVisuals(): void {
    for (const visual of this.visuals.values()) {
      for (const object of visual.objects) {
        disposeObject(object);
        object.removeFromParent();
      }
    }
    this.visuals.clear();
    this.hud.replaceChildren();
    for (const info of this.anchors.values()) {
      if (info.element) {
        info.element.classList.remove('is-active');
        info.element.style.removeProperty('--event-color');
        info.element.textContent = info.label;
      }
    }
  }

  /** 事件可视化：按编号复用对象，T 变化时只更新位置和进度。 */
  setVisuals(visuals: readonly Visual[]): void {
    this.lastVisuals = visuals;
    if (this.disposed) return;
    const seen = new Set<string>();
    const highlights = new Map<string, { color: readonly number[]; texts: string[] }>();
    const hudItems: { key: string; text: string; color: readonly number[]; icon?: string }[] = [];

    // 有事件的锚点：标签最优先显示。
    const eventAnchors = new Set<string>();
    for (const visual of visuals) {
      if (visual.kind === 'path') {
        if (visual.from) eventAnchors.add(anchorKey(visual.from));
        if (visual.to) eventAnchors.add(anchorKey(visual.to));
      } else {
        eventAnchors.add(anchorKey(visual.anchor));
      }
    }
    if (!sameKeys(eventAnchors, this.eventAnchors)) {
      this.eventAnchors = eventAnchors;
      this.labelsDirty = true;
    }

    for (const visual of visuals) {
      if (visual.kind === 'path') {
        seen.add(visual.id);
        this.upsertPath(visual);
        continue;
      }
      const info = this.anchors.get(anchorKey(visual.anchor));
      if (info === undefined) continue;
      if (info.world === null) {
        // 空间级锚点（营业状态这类）没有位置，放在左上角的状态栏里。
        if (visual.kind === 'label' || visual.kind === 'highlight' || visual.kind === 'icon') {
          const text = visual.text ?? visual.type;
          hudItems.push({
            key: visual.id,
            text: info.memberName ? `${info.memberName}：${text}` : text,
            color: visual.color,
            icon: visual.kind === 'icon' ? visual.icon : undefined,
          });
        }
        continue;
      }
      if (visual.kind === 'highlight') {
        const key = anchorKey(visual.anchor);
        const entry = highlights.get(key) ?? { color: visual.color, texts: [] };
        if (visual.text) entry.texts.push(visual.text);
        highlights.set(key, entry);
      }
      seen.add(visual.id);
      const existing = this.visuals.get(visual.id);
      if (existing) existing.update(visual);
      else {
        const created = this.createVisual(visual, info);
        if (created) this.visuals.set(visual.id, created);
      }
    }

    for (const [id, visual] of this.visuals) {
      if (seen.has(id)) continue;
      for (const object of visual.objects) {
        disposeObject(object);
        object.removeFromParent();
      }
      this.visuals.delete(id);
    }

    // 锚点标签：处于状态里的高亮，并显示状态文本（纯文本）。
    for (const [key, info] of this.anchors) {
      if (info.element === null) continue;
      const highlight = highlights.get(key);
      info.element.classList.toggle('is-active', highlight !== undefined);
      const text =
        highlight && highlight.texts.length > 0
          ? `${info.label} · ${highlight.texts.join('，')}`
          : info.label;
      if (highlight) info.element.style.setProperty('--event-color', cssColor(highlight.color));
      else info.element.style.removeProperty('--event-color');
      if (info.element.textContent !== text) {
        info.element.textContent = text;
        this.labelsDirty = true;
      }
    }

    this.hud.replaceChildren(
      ...hudItems.map((item) => {
        const li = document.createElement('li');
        li.className = 'viewer__hud-item';
        li.style.setProperty('--event-color', cssColor(item.color));
        if (item.icon) li.appendChild(iconElement(item.icon));
        const span = document.createElement('span');
        span.textContent = item.text;
        li.appendChild(span);
        return li;
      }),
    );
    this.hud.hidden = hudItems.length === 0;
    this.host.dataset.visuals = String(this.visuals.size + hudItems.length);
    this.applyCut();
  }

  private eventTag(
    onClick: () => void,
    className: string,
    color: readonly number[],
    icon?: string,
    text?: string,
  ) {
    const element = navigationLabel(onClick);
    element.className = className;
    element.dataset.labelPriority = String(EVENT_PRIORITY + 2);
    element.style.setProperty('--event-color', cssColor(color));
    if (icon) element.appendChild(iconElement(icon));
    if (!text && icon) element.setAttribute('aria-label', icon);
    if (text) {
      const span = document.createElement('span');
      span.textContent = text;
      element.appendChild(span);
    }
    return element;
  }

  private createVisual(visual: Visual, info: AnchorInfo): VisualObject | null {
    const world = info.world!;
    switch (visual.kind) {
      case 'highlight': {
        const box = info.bounds?.clone().expandByScalar(0.04);
        const geometry = box
          ? new THREE.BoxGeometry(...box.getSize(new THREE.Vector3()).toArray())
          : new THREE.CylinderGeometry(0.35, 0.35, 0.02, 32);
        const mesh = new THREE.Mesh(
          geometry,
          new THREE.MeshBasicMaterial({
            color: srgb(visual.color),
            transparent: true,
            opacity: 0.22,
            depthWrite: false,
            clippingPlanes: this.clipping,
          }),
        );
        const edges = new THREE.LineSegments(
          new THREE.EdgesGeometry(geometry),
          new THREE.LineBasicMaterial({ color: srgb(visual.color), clippingPlanes: this.clipping }),
        );
        if (box) {
          const center = box.getCenter(new THREE.Vector3());
          mesh.position.copy(center);
          edges.position.copy(center);
        } else {
          mesh.position.set(world.x, world.y - 0.4, world.z);
          edges.position.copy(mesh.position);
        }
        mesh.name = `highlight:${visual.id}`;
        this.visualLayer.add(mesh, edges);
        return {
          objects: [mesh, edges],
          update: (next) => {
            const color = srgb(next.color);
            (mesh.material as THREE.MeshBasicMaterial).color.copy(color);
            (edges.material as THREE.LineBasicMaterial).color.copy(color);
          },
        };
      }
      case 'icon':
      case 'label': {
        const element = this.eventTag(
          () => this.focusAnchor(info.ref),
          visual.kind === 'icon' ? 'viewer__event viewer__event--icon' : 'viewer__event',
          visual.color,
          visual.kind === 'icon' ? visual.icon : undefined,
          visual.text,
        );
        element.dataset.visual = visual.kind;
        element.dataset.type = visual.type;
        const object = new CSS2DObject(element);
        object.position
          .copy(world)
          .add(new THREE.Vector3(0, visual.kind === 'icon' ? 0.4 : 0.6, 0));
        this.visualLayer.add(object);
        return { objects: [object], update: () => undefined };
      }
      case 'spawn': {
        const holder = new THREE.Group();
        holder.position.copy(world);
        holder.name = `spawn:${visual.id}`;
        this.visualLayer.add(holder);
        this.model(visual.asset)
          ?.then((model) => {
            if (!this.disposed && holder.parent !== null) holder.add(this.sharedClone(model));
          })
          .catch(() => undefined);
        return { objects: [holder], update: () => undefined };
      }
      case 'heat': {
        // 柔和的圆斑：中心不透明、边缘透明（顶点颜色带透明度）。
        const geometry = new THREE.CircleGeometry(0.75, 48);
        geometry.rotateX(-Math.PI / 2);
        const count = geometry.getAttribute('position').count;
        const colors = new Float32Array(count * 4);
        const base = srgb(visual.color);
        for (let i = 0; i < count; i += 1) {
          colors.set([base.r, base.g, base.b, i === 0 ? 1 : 0], i * 4);
        }
        geometry.setAttribute('color', new THREE.BufferAttribute(colors, 4));
        const material = new THREE.MeshBasicMaterial({
          vertexColors: true,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
        });
        const disc = new THREE.Mesh(geometry, material);
        // 贴在锚点所在空间的地面上。
        const floor = this.memberFloor(visual.anchor.spaceId);
        disc.position.set(world.x, floor + 0.02, world.z);
        disc.renderOrder = 4;
        disc.name = `heat:${visual.id}`;
        const apply = (next: Visual) => {
          if (next.kind !== 'heat') return;
          disc.scale.setScalar(0.45 + 0.55 * next.intensity);
          material.opacity = 0.25 + 0.6 * next.intensity;
        };
        apply(visual);
        this.visualLayer.add(disc);
        return { objects: [disc], update: apply };
      }
      default:
        return null;
    }
  }

  private memberFloor(spaceId: string): number {
    for (const group of this.content.children) {
      if (group.name === `member:${spaceId}`) return group.position.y;
    }
    return 0;
  }

  /** 路线：沿连接走最短路径（经过每条连接两端的锚点），没有连接就画弧线；不完整时只在起点显示图标。 */
  private routePoints(
    from: AnchorInfo,
    to: AnchorInfo,
    links: readonly LinkLike[],
  ): THREE.Vector3[] {
    const hops = linkRoute(from.ref.spaceId, to.ref.spaceId, links);
    if (hops === null || hops.length === 0) {
      if (from.ref.spaceId === to.ref.spaceId) {
        const lift = new THREE.Vector3(0, 0.2, 0);
        return arcPoints(from.world!.clone().add(lift), to.world!.clone().add(lift), 24);
      }
      return arcPoints(from.world!, to.world!, 48);
    }
    const waypoints: THREE.Vector3[] = [from.world!];
    for (const hop of hops) {
      const exit = this.anchors.get(anchorKey(hop.exit))?.world;
      const enter = this.anchors.get(anchorKey(hop.enter))?.world;
      if (exit) waypoints.push(exit);
      if (enter) waypoints.push(enter);
    }
    waypoints.push(to.world!);
    const points: THREE.Vector3[] = [];
    for (let i = 1; i < waypoints.length; i += 1) {
      const segment = arcPoints(waypoints[i - 1]!, waypoints[i]!, 16);
      points.push(...(i === 1 ? segment : segment.slice(1)));
    }
    return points;
  }

  private links: readonly LinkLike[] = [];

  private upsertPath(visual: Extract<Visual, { kind: 'path' }>): void {
    const from = visual.from ? this.anchors.get(anchorKey(visual.from)) : undefined;
    const to = visual.to ? this.anchors.get(anchorKey(visual.to)) : undefined;
    const signature = `${from?.world ? anchorKey(from.ref) : ''}>${to?.world ? anchorKey(to.ref) : ''}`;
    let existing = this.visuals.get(visual.id) as
      (VisualObject & { signature?: string }) | undefined;
    if (existing && existing.signature !== signature) {
      for (const object of existing.objects) {
        disposeObject(object);
        object.removeFromParent();
      }
      this.visuals.delete(visual.id);
      existing = undefined;
    }
    if (existing) {
      existing.update(visual);
      return;
    }
    const objects: THREE.Object3D[] = [];
    let update: (next: Visual) => void = () => undefined;
    if (from?.world && to?.world) {
      const points = this.routePoints(from, to, this.links);
      // 用细管子画路线（WebGL 的线宽固定 1 像素，远看几乎看不见）。
      const line = new THREE.Mesh(
        new THREE.TubeGeometry(
          new THREE.CatmullRomCurve3(points, false, 'centripetal'),
          Math.max(16, points.length * 2),
          0.025,
          8,
          false,
        ),
        new THREE.MeshBasicMaterial({
          color: srgb(visual.color),
          transparent: true,
          opacity: 0.85,
        }),
      );
      line.name = `path:${visual.correlationId}`;
      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(0.08, 16, 12),
        new THREE.MeshBasicMaterial({ color: srgb(visual.color) }),
      );
      const tag = this.eventTag(
        () => this.flyTo(marker.position),
        'viewer__event viewer__event--icon',
        visual.color,
        visual.icon,
        visual.text,
      );
      tag.dataset.visual = 'path';
      tag.dataset.type = visual.type;
      const label = new CSS2DObject(tag);
      objects.push(line, marker, label);
      update = (next) => {
        if (next.kind !== 'path') return;
        const position = polylineAt(points, next.progress ?? 0);
        marker.position.copy(position);
        label.position.copy(position).add(new THREE.Vector3(0, 0.3, 0));
      };
    } else {
      // 不完整：只在有位置的那一端显示图标。
      const end = from?.world ? from : to?.world ? to : undefined;
      if (end === undefined) return;
      const tag = this.eventTag(
        () => this.focusAnchor(end.ref),
        'viewer__event viewer__event--icon',
        visual.color,
        visual.icon,
        visual.text,
      );
      tag.dataset.visual = 'path';
      tag.dataset.type = visual.type;
      tag.dataset.pending = from?.world ? 'origin' : 'destination';
      const label = new CSS2DObject(tag);
      label.position.copy(end.world!).add(new THREE.Vector3(0, 0.4, 0));
      objects.push(label);
    }
    this.visualLayer.add(...objects);
    const created: VisualObject & { signature: string } = { objects, update, signature };
    update(visual);
    this.visuals.set(visual.id, created);
  }

  // ---------------------------------------------------------------------------
  // 相机、剖切、点选
  // ---------------------------------------------------------------------------

  /**
   * 取景用的包围盒：每个成员里内容（物件、方块、扫描）的包围盒和它的取景范围（实体区，
   * 优化 + 扩展视图再加非背景虚拟区）求交后合并；背景不参与主体取景。
   * 扫描按表面（三角形按面积加权）的 2%–98% 分位包围盒算，去掉零星的离群点（framing.ts 的 `scanFrameBox`）。
   * 开着剖切时顶部压到剖切高度（上面的内容反正看不见）。
   */
  private frameTarget(): THREE.Box3 {
    this.content.updateMatrixWorld(true);
    const out = new THREE.Box3();
    for (const source of this.frameSources) {
      const box = new THREE.Box3();
      source.group.traverse((object) => {
        if (
          (object as THREE.Mesh).isMesh &&
          object.userData.scanPart !== true &&
          object.userData.background !== true
        ) {
          box.union(new THREE.Box3().expandByObject(object));
        }
      });
      if (source.scan !== null) box.union(this.scanBox(source.scan));
      for (const extra of source.extraBoxes) box.union(extra);
      out.union(clipBox(box, source.clips));
    }
    // 只有背景、没有主体的空间仍能查看全貌。
    if (out.isEmpty())
      for (const source of this.frameSources)
        for (const box of source.backgroundBoxes) out.union(box);
    if (out.isEmpty()) return out;
    if (this.cutHeight !== null && this.cutHeight > out.min.y + 0.2) {
      out.max.y = Math.min(out.max.y, this.cutHeight);
    }
    return out;
  }

  private scanBox(scan: THREE.Object3D): THREE.Box3 {
    let box = this.scanBoxes.get(scan);
    if (box === undefined) {
      box = scanFrameBox(scan);
      this.scanBoxes.set(scan, box);
    }
    return box;
  }

  /**
   * 镜头取景（第一次有内容时自动执行；"回到全景"也用它）：斜上方约 45° 俯视，
   * 实体区里的内容占满画面，四边各留 6%（合计约 12%）的边距。
   */
  frameContent(animate = true): void {
    this.frameBounds(
      this.overviewBox?.box ?? this.frameTarget(),
      animate,
      this.overviewBox?.framing,
    );
    this.autoFramed = this.framed;
  }

  /** 聚焦组合中的一个成员空间；传 `null` 时回到全景总览。 */
  focusMember(spaceId: string | null): void {
    if (spaceId === null) {
      this.frameContent();
      return;
    }
    const source = this.frameSources.find((item) => item.group.name === `member:${spaceId}`);
    if (!source) return;
    this.content.updateMatrixWorld(true);
    const box = new THREE.Box3();
    source.group.traverse((object) => {
      if ((object as THREE.Mesh).isMesh && object.userData.background !== true)
        box.union(new THREE.Box3().setFromObject(object));
    });
    for (const clip of source.clips) box.union(clip);
    for (const extra of source.extraBoxes) box.union(extra);
    if (!box.isEmpty()) this.frameBounds(box);
  }

  /** 聚焦公开锚点并保留标签高亮；传 `null` 清除锚点聚焦。 */
  focusAnchor(
    ref: { readonly spaceId: string; readonly anchorId: string } | null,
    moveCamera = true,
  ): void {
    const key = ref === null ? null : anchorKey(ref);
    this.setFocus(key);
    if (key === null || !moveCamera) return;
    const info = this.anchors.get(key);
    if (info?.navigationCamera) this.moveToPose(info.navigationCamera, true);
    else if (info?.world) this.flyTo(info.world);
  }

  setPerspective(mode: CameraPerspective): void {
    if ((this.firstPerson !== null) === (mode === 'first')) return;
    this.effects.invalidate();
    this.onControlsStart();
    if (mode === 'first') {
      this.firstPerson = new FirstPersonView(this.camera, this.controls, this.frameTarget());
    } else {
      this.firstPerson?.exit();
      this.firstPerson = null;
    }
    this.constrainCamera();
    this.options.onPerspectiveChange?.(mode);
  }

  toggleTour(): void {
    if (this.tour) {
      this.onControlsStart();
      return;
    }
    if (!this.broadcast) return;
    const [first, ...stops] = this.broadcast.config.tour.order;
    this.showBroadcast(first!, false);
    this.tour = { stops, arrivedAt: null };
    this.options.onBroadcastTour?.(true);
  }

  private stopTour(): void {
    if (!this.tour) return;
    this.tour = null;
    this.options.onBroadcastTour?.(false);
  }

  private updateTour(): void {
    if (!this.tour || this.flight) return;
    this.tour.arrivedAt ??= performance.now();
    const current = this.broadcast?.config.tour.stops.find((s) => s.id === this.selectedShot);
    if (!current) return this.stopTour();
    if (performance.now() - this.tour.arrivedAt < current.holdMs) return;
    const next = this.tour.stops.shift();
    if (!next) return this.stopTour();
    this.tour.arrivedAt = null;
    this.flyBroadcast(next, true);
  }

  showBroadcast(shot: string, animate = true): void {
    this.stopTour();
    this.flyBroadcast(shot, animate);
  }

  private flyBroadcast(shot: string, animate: boolean): void {
    if (!this.broadcast) return;
    this.leaveFirstPersonForFlight();
    this.autoFramed = false;
    const pose = this.broadcast.camera(shot, this.camera.aspect);
    if (!pose) return;
    this.selectedShot = shot;
    this.camera.near = 0.025;
    this.camera.updateProjectionMatrix();
    this.moveCamera(pose.to, pose.target, animate, true);
  }

  private constrainCamera(): void {
    // Releasing an authored shot gives control to the user in the current frame.
    // The city bounds apply again when the venue returns to a local stage.
    if (this.broadcast && (this.selectedShot !== null || (this.inOrbitalView && !this.firstPerson)))
      return;
    const moved = this.cameraArea?.constrain(
      this.controls.object.position,
      this.controls.target,
      this.firstPerson !== null,
    );
    if (this.firstPerson) this.firstPerson.sync();
    else if (moved) {
      this.camera.lookAt(this.controls.target);
      this.camera.updateMatrixWorld();
    }
  }

  stepCamera(action: CameraStep): void {
    this.navigation.step(action, this.firstPerson !== null);
    this.constrainCamera();
  }

  private frameBounds(
    box: THREE.Box3,
    animate = true,
    framing?: Pick<FrameOptions, 'azimuths' | 'elevation'>,
  ): void {
    this.stopTour();
    const frame = frameBox(box, { fov: this.camera.fov, aspect: this.camera.aspect, ...framing });
    if (frame === null) return;
    this.leaveFirstPersonForFlight();
    this.moveCamera(frame.position, frame.target, animate);
    const diagonal = box.getSize(new THREE.Vector3()).length();
    // 地图浏览可从全城连续移动到街面，沿用广播步行镜头的近裁距。
    this.camera.near = this.environment.hasMap ? 0.025 : Math.max(0.02, frame.distance / 500);
    this.camera.far = backgroundFarPlane(
      frame.position,
      Math.max(50, frame.distance * 20 + diagonal * 2),
      this.frameSources.flatMap((source) => source.backgroundBoxes),
    );
    this.camera.updateProjectionMatrix();
    this.framed = true;
    this.autoFramed = !animate;
    this.labelsDirty = true;
    this.host.dataset.frame = [...box.min.toArray(), ...box.max.toArray()]
      .map((v) => v.toFixed(2))
      .join(',');
  }

  private addBackgroundView(
    object: THREE.Object3D,
    entity: EntityBody,
    member: MemberContent,
  ): void {
    const config = backgroundView(entity);
    if (!config) return;
    this.distanceObjects.push({
      object,
      focus: new THREE.Vector3(...placePoint(member.placement, config.focus)),
      min: config.min,
      max: config.max,
    });
    object.visible = false;
  }

  private updateBackgroundViews(): void {
    for (const item of this.distanceObjects) {
      const distance = this.camera.position.distanceTo(item.focus);
      item.object.visible = distance >= item.min && distance < item.max;
    }
    const projected = new THREE.Vector3();
    for (const item of this.landmarks) {
      item.object.getWorldPosition(projected).project(this.camera);
      const distance = this.camera.position.distanceTo(item.focus);
      item.object.visible =
        distance >= item.min &&
        distance < item.max &&
        projected.z >= -1 &&
        projected.z <= 1 &&
        Math.abs(projected.x) < 1.05 &&
        Math.abs(projected.y) < 1.05;
    }
    const count = this.distanceObjects.filter((item) => item.min > 0 && item.object.visible).length;
    this.host.dataset.overviewObjects = String(count);
  }

  private moveToPose(pose: CameraPose, animate: boolean): void {
    const eye = new THREE.Vector3(...pose.eye);
    const target = new THREE.Vector3(...pose.target);
    this.stopTour();
    this.leaveFirstPersonForFlight();
    this.autoFramed = false;
    // 近地机位可能从下方观察建筑。让 OrbitControls 在后续帧保持该仰角。
    const polar = new THREE.Spherical().setFromVector3(eye.clone().sub(target)).phi;
    this.controls.maxPolarAngle = Math.max(this.controls.maxPolarAngle, polar);
    if (this.environment.hasMap) this.camera.near = 0.025;
    this.moveCamera(eye, target, animate);
  }

  /** 应用镜头命令或来自预览链接的固定机位。 */
  applyCamera(action: ViewCameraAction, content: SceneContent): boolean {
    this.effects.invalidate();
    if (action.kind === 'pose') {
      this.moveToPose(action, false);
      return true;
    }
    if (action.kind === 'overview') {
      this.flight = null;
      this.frameContent();
      return true;
    }
    if (action.kind === 'focus') {
      // 物件编号仅在成员空间内唯一，匹配前先限定成员范围。
      for (const member of content.members) {
        if (action.spaceId && member.spaceId !== action.spaceId) continue;
        const entity = member.view.entities.find((item) => item.entityId === action.entityId);
        if (!entity) continue;
        const bounds =
          entity.bounds ??
          (entity.shape ? shapeBounds(entity.shape, { templates: member.view.templates }) : null);
        if (!bounds) continue;
        const point = bounds.min.map((n, i) => (n + bounds.max[i]!) / 2) as [
          number,
          number,
          number,
        ];
        this.flyTo(new THREE.Vector3(...placePoint(member.placement, point)));
        this.select({ spaceId: member.spaceId, entity });
        this.options.onSelect?.({ spaceId: member.spaceId, entity });
        return true;
      }
      return false;
    }
    this.stopTour();
    this.selectedShot = null;
    this.flight = null;
    this.autoFramed = false;
    const offset = new THREE.Vector3().subVectors(
      this.controls.object.position,
      this.controls.target,
    );
    const spherical = new THREE.Spherical().setFromVector3(offset);
    if (action.kind === 'zoom')
      spherical.radius = THREE.MathUtils.clamp(
        spherical.radius * action.factor,
        Math.max(this.camera.near * 4, 0.1),
        this.camera.far * 0.8,
      );
    else {
      spherical.theta += THREE.MathUtils.degToRad(action.yaw);
      spherical.phi = THREE.MathUtils.clamp(
        spherical.phi + THREE.MathUtils.degToRad(action.pitch),
        0.05,
        Math.PI - 0.05,
      );
    }
    this.controls.object.position
      .copy(this.controls.target)
      .add(offset.setFromSpherical(spherical));
    this.controls.update();
    this.constrainCamera();
    return true;
  }

  private leaveFirstPersonForFlight(): void {
    if (!this.firstPerson) return;
    this.firstPerson.exit(true);
    this.firstPerson = null;
    this.options.onPerspectiveChange?.('third');
  }

  private moveCamera(
    to: THREE.Vector3,
    target: THREE.Vector3,
    animate = true,
    broadcast = false,
  ): void {
    if (!broadcast) this.selectedShot = null;
    if (!broadcast && this.cameraArea) {
      to = to.clone();
      target = target.clone();
      this.cameraArea.fitDestination(to, target);
    }
    if (!animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.flight = null;
      this.camera.position.copy(to);
      this.controls.target.copy(target);
      this.camera.zoom = 1;
      this.camera.updateProjectionMatrix();
      this.controls.update();
      return;
    }
    const distance = this.camera.position.distanceTo(to);
    this.flight = {
      from: this.camera.position.clone(),
      to,
      rotationFrom: this.camera.quaternion.clone(),
      rotationTo: new THREE.Quaternion().setFromRotationMatrix(
        new THREE.Matrix4().lookAt(to, target, this.camera.up),
      ),
      distanceFrom: this.controls.getDistance(),
      targetTo: target.clone(),
      zoomFrom: this.camera.zoom,
      elapsed: 0,
      lastFrame: performance.now(),
      duration: broadcast
        ? Math.min(5200, 1600 + 200 * Math.log1p(distance))
        : Math.min(1650, 700 + distance * 12),
      scaleRatio: broadcast
        ? THREE.MathUtils.clamp(
            to.distanceTo(target) / Math.max(0.1, this.controls.getDistance()),
            0.000001,
            1000000,
          )
        : 1,
    };
  }

  /** 从当前眼位靠近目标，沿用当前方位。 */
  flyTo(point: THREE.Vector3): void {
    this.stopTour();
    this.leaveFirstPersonForFlight();
    this.autoFramed = false;
    const orbit = new THREE.Spherical().setFromVector3(
      this.camera.position.clone().sub(this.controls.target),
    );
    orbit.phi = THREE.MathUtils.clamp(orbit.phi, 0.01, this.controls.maxPolarAngle);
    orbit.radius = Math.min(orbit.radius, 6);
    this.moveCamera(new THREE.Vector3().setFromSpherical(orbit).add(point), point);
    this.host.dataset.flyTarget = point
      .toArray()
      .map((v) => v.toFixed(2))
      .join(',');
  }

  setRenderEffects(effects: RenderEffects): void {
    this.effects.set(effects);
  }

  setShowRoomCeilings(enabled: boolean): void {
    if (this.showRoomCeilings !== enabled) this.effects.invalidate();
    this.showRoomCeilings = enabled;
  }

  /** 剖切：切掉 height 以上的内容；null 表示不剖切。 */
  setCutaway(height: number | null): void {
    if (this.cutHeight !== height) this.effects.invalidate();
    this.cutHeight = height;
    this.applyCut();
  }

  private applyCut(): void {
    // 所有内容材质共用同一个平面对象，只改常数，不用重新编译着色器。
    this.cut.constant = this.cutHeight ?? 1e6;
    // 剖切高度以上的锚点标签隐藏，在标签布局里统一处理。
    this.labelsDirty = true;
  }

  // ---------------------------------------------------------------------------
  // 锚点标签
  // ---------------------------------------------------------------------------

  /** 扩大标签候选范围和数量上限，继续避让。 */
  setMoreLabels(more: boolean): void {
    if (this.moreLabels === more) return;
    this.moreLabels = more;
    for (const markers of this.outsideSeatMarkers) markers.visible = more;
    this.labelsDirty = true;
  }

  private cutHides(world: THREE.Vector3): boolean {
    return this.cutHeight !== null && world.y > this.cutHeight + 0.3;
  }

  /** 锚点在屏幕上的大小（像素）：范围盒 8 个角投影后的外接矩形的长边。 */
  private screenSize(info: AnchorInfo, width: number, height: number): number {
    const world = info.world!;
    if (info.extent === null) {
      const depth = -world.clone().applyMatrix4(this.camera.matrixWorldInverse).z;
      if (depth <= 0) return 0;
      const halfFov = THREE.MathUtils.degToRad(this.camera.getEffectiveFOV()) / 2;
      return (NOMINAL_ANCHOR_SIZE * height) / 2 / (depth * Math.tan(halfFov));
    }
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    const corner = new THREE.Vector3();
    const box = info.extent;
    for (const x of [box.min.x, box.max.x]) {
      for (const y of [box.min.y, box.max.y]) {
        for (const z of [box.min.z, box.max.z]) {
          corner.set(x, y, z).project(this.camera);
          // 有角在镜头后面：离得非常近，当作很大。
          if (corner.z > 1) return Math.max(width, height);
          minX = Math.min(minX, corner.x);
          maxX = Math.max(maxX, corner.x);
          minY = Math.min(minY, corner.y);
          maxY = Math.max(maxY, corner.y);
        }
      }
    }
    return Math.max(((maxX - minX) * width) / 2, ((maxY - minY) * height) / 2);
  }

  /** 投影参与布局的标签，再统一读取边界与处理避让。 */
  private updateLabels(): void {
    if (this.labelsDirty) {
      // CSS2DRenderer also projects and sorts HTML elements hidden by the browser.
      // Apply eligibility to the scene object before projecting newly visible labels.
      for (const [key, info] of this.anchors) {
        if (!info.labelObject) continue;
        const hidden =
          !this.moreLabels &&
          key !== this.hoverAnchor &&
          key !== this.focusedAnchorKey &&
          anchorLabelPriority(info.anchor.kind, this.eventAnchors.has(key)) === 0;
        info.labelObject.visible = !hidden;
        const element = info.labelObject.element;
        if (element.hidden !== hidden) element.hidden = hidden;
      }
    }
    this.labels.render(this.scene, this.camera);
    const cameraMoved =
      !this.labelCamera.equals(this.camera.matrixWorld) ||
      !this.labelProjection.equals(this.camera.projectionMatrix);
    if (!this.labelsDirty && !cameraMoved) return;
    this.labelsDirty = false;
    this.labelCamera.copy(this.camera.matrixWorld);
    this.labelProjection.copy(this.camera.projectionMatrix);

    const viewport = this.labels.domElement.getBoundingClientRect();
    const elements = Array.from(this.labels.domElement.children) as HTMLElement[];
    const candidates: LabelCandidate[] = [];
    for (const [index, element] of elements.entries()) {
      if (element.hidden) continue;
      const rect = element.getBoundingClientRect();
      if (
        !rect.width ||
        !rect.height ||
        rect.left < viewport.left ||
        rect.right > viewport.right ||
        rect.top < viewport.top ||
        rect.bottom > viewport.bottom
      )
        continue;
      const { spaceId, anchorId } = element.dataset;
      const key = spaceId && anchorId ? anchorKey({ spaceId, anchorId }) : '';
      const info = this.anchors.get(key);
      let forced = element === document.activeElement;
      let priority = Number(element.dataset.labelPriority ?? 0);
      let screenSize = 0;
      let group: string | undefined;
      if (info?.world) {
        if (this.cutHides(info.world)) continue;
        const hasEvent = this.eventAnchors.has(key);
        priority = anchorLabelPriority(info.anchor.kind, hasEvent);
        forced = key === this.hoverAnchor || key === this.focusedAnchorKey;
        if (key === this.hoverAnchor) priority = EVENT_PRIORITY + 20;
        screenSize = this.screenSize(info, viewport.width, viewport.height);
        if (!hasEvent && !forced) group = JSON.stringify([spaceId, info.label]);
      }
      candidates.push({
        key: String(index),
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        width: rect.width,
        height: rect.height,
        priority,
        screenSize,
        forced,
        group,
      });
    }
    const shown = layoutLabels(candidates, {
      moreLabels: this.moreLabels,
      maxLabels: maxLabelsFor(viewport.width, viewport.height, this.moreLabels),
      minScreenSize: MIN_SCREEN_SIZE,
      padding: LABEL_PADDING,
    });
    let anchorsShown = 0;
    for (const [index, element] of elements.entries()) {
      const visible = shown.has(String(index));
      const visibility = visible ? '' : 'hidden';
      if (visibility !== element.style.visibility) element.style.visibility = visibility;
      if (visible && element.dataset.anchorId) anchorsShown += 1;
    }
    this.host.dataset.labels = String(anchorsShown);
    const hover = this.hoverAnchor === null ? undefined : this.anchors.get(this.hoverAnchor);
    if (hover?.element?.style.visibility === '' && hover.label === this.tooltip.textContent)
      this.tooltip.hidden = true;
  }

  /** 离屏幕上某一点最近、在 radius 像素以内的锚点（剖切掉的不算）。 */
  private anchorNear(clientX: number, clientY: number, radius: number): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const point = new THREE.Vector3();
    let best: string | null = null;
    let bestDistance = radius;
    for (const [key, info] of this.anchors) {
      if (info.element === null || info.world === null || this.cutHides(info.world)) continue;
      point.copy(info.world).project(this.camera);
      if (point.z > 1 || point.z < -1) continue;
      const x = rect.left + ((point.x + 1) / 2) * rect.width;
      const y = rect.top + ((1 - point.y) / 2) * rect.height;
      const distance = Math.hypot(x - clientX, y - clientY);
      if (distance <= bestDistance) {
        bestDistance = distance;
        best = key;
      }
    }
    return best;
  }

  /** 物件挂的锚点（有标签的才算）。 */
  private anchorOf(selection: Selection | null): string | null {
    if (selection === null || selection.entity.anchorId === undefined) return null;
    const key = anchorKey({ spaceId: selection.spaceId, anchorId: selection.entity.anchorId });
    return this.anchors.get(key)?.element ? key : null;
  }

  private setHover(key: string | null): void {
    if (this.hoverAnchor === key) return;
    this.hoverAnchor = key;
    this.labelsDirty = true;
  }

  private setFocus(key: string | null): void {
    if (this.focusedAnchorKey === key) return;
    if (this.focusedAnchorKey !== null)
      this.anchors.get(this.focusedAnchorKey)?.element?.removeAttribute('data-focused');
    this.focusedAnchorKey = key;
    if (key !== null) this.anchors.get(key)?.element?.setAttribute('data-focused', 'true');
    this.labelsDirty = true;
  }

  private raycast(event: { readonly clientX: number; readonly clientY: number }): Selection | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((event.clientX - rect.left) / rect.width) * 2 - 1,
      -((event.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.camera);
    const hits = raycaster.intersectObjects(this.pickables, true);
    for (const hit of hits) {
      // 剖切掉的部分点不到。
      if (this.cutHeight !== null && hit.point.y > this.cutHeight) continue;
      let ancestor: THREE.Object3D | null = hit.object;
      while (ancestor?.visible) ancestor = ancestor.parent;
      if (ancestor) continue;
      let object: THREE.Object3D | null = hit.object;
      while (object !== null && object.userData.entities === undefined) object = object.parent;
      const entities = object?.userData.entities as Selection[] | undefined;
      if (entities === undefined) continue;
      const index = hit.instanceId ?? 0;
      return entities[index] ?? entities[0] ?? null;
    }
    return null;
  }

  private clearSelection(): void {
    if (this.selection) {
      this.selection.removeFromParent();
      this.selection.dispose();
      this.selection = null;
    }
  }

  /** 选中的物件画一个包围盒。 */
  select(selection: Selection | null): void {
    this.clearSelection();
    // 选中的物件挂着锚点时，它的标签一直显示（手机上点按物件就能看到标签）。
    this.setFocus(this.anchorOf(selection));
    if (selection === null || selection.entity.bounds === undefined) return;
    const group = this.content.children.find((g) => g.name === `member:${selection.spaceId}`);
    const box = new THREE.Box3(
      new THREE.Vector3(...selection.entity.bounds.min),
      new THREE.Vector3(...selection.entity.bounds.max),
    );
    if (group) box.applyMatrix4(group.matrixWorld);
    this.selection = new THREE.Box3Helper(box, this.accent);
    this.visualLayer.add(this.selection);
  }

  private onPointerDown = (event: PointerEvent) => {
    this.pointerDown =
      event.isPrimary && event.button === 0 ? { x: event.clientX, y: event.clientY } : null;
  };

  private onPointerCancel = () => {
    this.pointerDown = null;
  };

  private onPointerUp = (event: PointerEvent) => {
    const down = this.pointerDown;
    this.pointerDown = null;
    if (down === null || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 5) return;
    const picked = this.raycast(event);
    this.select(picked);
    // 点在锚点附近（没点到物件，或物件没挂锚点）：显示这个锚点的标签。
    if (this.focusedAnchorKey === null) {
      this.setFocus(
        this.anchorNear(event.clientX, event.clientY, event.pointerType === 'mouse' ? 18 : 28),
      );
    }
    this.options.onSelect?.(picked);
  };

  private onLabelWheel = (event: WheelEvent) => {
    event.preventDefault();
    this.renderer.domElement.dispatchEvent(new WheelEvent('wheel', event));
  };

  private onControlsStart = () => {
    this.selectedShot = null;
    this.stopTour();
    this.onPointerLeave();
    this.flight = null;
    this.autoFramed = false;
  };

  /** 悬浮标签：props.label（保留键），没有时用物件的 label。 */
  private onPointerMove = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse' || this.pointerDown !== null) return;
    if (
      event.target !== this.renderer.domElement &&
      !this.labels.domElement.contains(event.target as Node)
    ) {
      this.onPointerLeave();
      return;
    }
    this.hoverPoint = { clientX: event.clientX, clientY: event.clientY };
    if (this.hoverTimer !== null) return;
    const wait = Math.max(0, this.hoverAt + 80 - performance.now());
    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;
      this.hover();
    }, wait);
  };

  private hover(): void {
    const event = this.hoverPoint;
    if (this.disposed || event === null) return;
    this.hoverAt = performance.now();
    const picked = this.raycast(event);
    // 悬停在物件或锚点上：显示它的锚点标签。
    const pickedKey = this.anchorOf(picked);
    const info = pickedKey === null ? undefined : this.anchors.get(pickedKey);
    this.setHover(
      info?.world && !this.cutHides(info.world)
        ? pickedKey
        : this.anchorNear(event.clientX, event.clientY, 18),
    );
    const text = picked
      ? ((typeof picked.entity.props?.label === 'string' ? picked.entity.props.label : undefined) ??
        picked.entity.label)
      : undefined;
    if (
      text === undefined ||
      (pickedKey === this.hoverAnchor &&
        text === info?.label &&
        info?.element?.style.visibility !== 'hidden')
    ) {
      this.tooltip.hidden = true;
      return;
    }
    const rect = this.host.getBoundingClientRect();
    this.tooltip.textContent = text;
    this.tooltip.style.left = `${event.clientX - rect.left + 12}px`;
    this.tooltip.style.top = `${event.clientY - rect.top + 12}px`;
    this.tooltip.hidden = false;
  }

  private onPointerLeave = () => {
    this.hoverPoint = null;
    this.tooltip.hidden = true;
    this.setHover(null);
  };

  dispose(): void {
    this.disposed = true;
    this.modelDownloads.removeByFilter(() => true);
    this.modelDownloads.clearBounds();
    this.generation += 1;
    this.windMeshes.length = 0;
    if (this.hoverTimer !== null) clearTimeout(this.hoverTimer);
    this.renderer.setAnimationLoop(null);
    this.effects.dispose();
    this.resize.disconnect();
    this.themeObserver.disconnect();
    const canvas = this.renderer.domElement;
    canvas.removeEventListener('pointerdown', this.onPointerDown);
    canvas.removeEventListener('pointerup', this.onPointerUp);
    canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.labels.domElement.removeEventListener('wheel', this.onLabelWheel);
    this.host.removeEventListener('pointermove', this.onPointerMove);
    this.host.removeEventListener('pointerleave', this.onPointerLeave);
    this.controls.removeEventListener('start', this.onControlsStart);
    this.navigation.dispose();
    this.controls.dispose();
    this.broadcast?.dispose();
    this.broadcast = null;
    this.liveScreens.clear();
    this.clearVisuals();
    this.clearSelection();
    disposeObject(this.content);
    disposeObject(this.overlay);
    this.shapePending.clear();
    for (const { geometry } of this.geometryCache.values()) geometry.dispose();
    this.geometryCache.clear();
    for (const cached of this.voxelCache.values()) {
      for (const { geometry } of cached.result?.parts ?? []) geometry.dispose();
    }
    this.voxelCache.clear();
    for (const material of this.materialCache.values()) material.dispose();
    this.materialCache.clear();
    this.textures.dispose();
    this.localSun.reset();
    this.citySun.setLight(undefined);
    this.environment.dispose();
    this.externalContent.dispose();
    if (this.ownsMeshes) this.meshes.dispose();
    this.renderer.dispose();
    canvas.remove();
    this.labels.domElement.remove();
    this.hud.remove();
    this.tooltip.remove();
  }
}

type LinkLike = Parameters<typeof linkRoute>[2][number];

function sameKeys(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

/** 成员坐标里的米制盒子 → 世界坐标的盒子（摆放只绕 y 轴转 90° 的倍数，外接盒就是精确的）。 */
function navigationLabel(onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function placedBox(
  placement: Placement,
  min: readonly number[],
  max: readonly number[],
): THREE.Box3 {
  const box = new THREE.Box3();
  for (const x of [min[0] ?? 0, max[0] ?? 0]) {
    for (const y of [min[1] ?? 0, max[1] ?? 0]) {
      for (const z of [min[2] ?? 0, max[2] ?? 0]) {
        box.expandByPoint(new THREE.Vector3(...placePoint(placement, [x, y, z])));
      }
    }
  }
  return box;
}

/** 格子盒（格）→ 世界坐标的盒子。 */
function placedGridBox(placement: Placement, box: readonly number[]): THREE.Box3 {
  return placedBox(
    placement,
    [0, 1, 2].map((k) => (box[k] ?? 0) * GRID_UNIT),
    [3, 4, 5].map((k) => (box[k] ?? 0) * GRID_UNIT),
  );
}

/** 成员的取景来源：取景范围（实体区，扩展视图加虚拟区），只有模型、可能还没加载完的物件，虚拟区，扫描。 */
function frameSourceOf(
  member: MemberContent,
  group: THREE.Object3D,
  scan: THREE.Object3D | null,
): FrameSource {
  return {
    group,
    scan,
    clips: member.view.frameBoxes.map((box) => placedGridBox(member.placement, box)),
    backgroundBoxes: member.view.entities
      .filter((entity) => isBackgroundEntity(entity) && entity.bounds !== undefined)
      .map((entity) => placedBox(member.placement, entity.bounds!.min, entity.bounds!.max)),
    extraBoxes: [
      ...member.view.entities
        .filter((e) => e.shape === undefined && e.bounds !== undefined && !isBackgroundEntity(e))
        .map((e) => placedBox(member.placement, e.bounds!.min, e.bounds!.max)),
      // 优化 + 扩展视图画出了虚拟区的边界光效，整块虚拟区都纳入取景。
      ...member.view.virtualRegions.flatMap((r) =>
        r.boxes.map((box) => placedGridBox(member.placement, box)),
      ),
    ],
  };
}
