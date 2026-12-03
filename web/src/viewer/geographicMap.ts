import turfScanUrl from '../assets/geography/turf-park-color.webp';
import { OffshoreWater } from './offshoreWater';
import { surfaceRasterTransform } from './turfSurvey';
import { grassPatch } from './mapGrass';
import { GrassFootprints } from './grassFootprints';
import type { ExternalAccess } from '../core/externalSource';
import * as THREE from 'three';
import type { CloudLight } from './cloudLight';
import type { GroundAir } from './geographicAir';
import { groundAir, groundDetailTexture, urbanGroundMaterial } from './mapGround';
import { hologramMaterial } from './hologram';
import type { GeographicMap as MapConfig } from '../core/environment';
import {
  ancestorUv,
  children,
  coverageRect,
  ecef,
  EARTH_RADIUS,
  GeoReference,
  MERCATOR_LATITUDE,
  POLAR_TO_EQUATORIAL_SCALE,
  tileBounds,
  tileCoordinates,
  tileKey,
  tileSources,
  tileUrl,
  type Tile,
} from './geography';
import { mapTileImage } from './mapTileCache';
import { sourceCredit } from './sourceCredit';

const MAX_LEAVES = 96;
const OVERLOOK_LEAVES = 160;
const MAX_TEXTURES = 192;
const CONCURRENCY = 6;
// 两个单位四元数的点积是转角一半的余弦。转过 1° 时，及时补上新露出的地面。
const refreshTurnDot = Math.cos(THREE.MathUtils.degToRad(0.5));

interface Node extends Tile {
  readonly center: THREE.Vector3;
  readonly sphere: THREE.Sphere;
  readonly bounds: THREE.Box3;
  readonly direction: THREE.Vector3;
  readonly angle: number;
  readonly width: number;
  readonly sources: ReturnType<typeof tileSources>;
  readonly canRefine: boolean;
  texture?: THREE.Texture<ImageBitmap>;
  failedAt?: number;
  lastUsed: number;
}

interface Patch {
  readonly mesh: THREE.Mesh<
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial | THREE.MeshLambertMaterial
  >;
  readonly node: Node;
  ancestor: string | null;
  grass?: ReturnType<typeof grassPatch>;
}

export interface MapStats {
  readonly tiles: number;
  readonly pending: number;
  readonly failed: number;
  readonly zoom: number;
}

/** 同一个渲染器中的 WGS84 地图；网格不重叠，未加载的细节使用祖先影像。 */
export class GeographicMap {
  readonly group = new THREE.Group();
  readonly reference: GeoReference;
  private readonly nodes = new Map<string, Node>();
  private readonly patches = new Map<string, Patch>();
  private readonly pending = new Set<string>();
  private readonly abort = new AbortController();
  private readonly credit = document.createElement('section');
  private queue: Node[] = [];
  private active: Node[] = [];
  private visible: Node[] = [];
  private disposed = false;
  private lastUpdate = -Infinity;
  private readonly localEye = new THREE.Vector3();
  private readonly cameraWorld = new THREE.Matrix4();
  private readonly lastOrientation = new THREE.Quaternion();
  private readonly orientation = new THREE.Quaternion();
  private readonly cameraProjection = new THREE.Matrix4();
  private viewport = '';
  private readonly groundShadow = new THREE.Color(0.55, 0.61, 0.68);
  readonly offshore?: OffshoreWater;
  private readonly turfMask = { value: null as THREE.Texture | null };
  private readonly turfSkyMask = { value: null as THREE.Texture | null };
  private readonly turfSkyTransform?: THREE.Matrix3;
  private readonly turfScan = { value: null as THREE.Texture | null };
  private readonly vegetationMask = { value: null as THREE.Texture | null };
  private readonly detail?: THREE.Texture;
  private readonly paving?: GrassFootprints;
  private readonly lawns?: GrassFootprints;
  private readonly air: GroundAir = {
    groundSky: { value: null },
    groundSkyYaw: { value: 0 },
    groundAirStrength: { value: 0 },
    groundAirHalfDistance: { value: 5200 },
  };
  private readonly finestTexelMetres: number;
  private stats: MapStats = { tiles: 0, pending: 0, failed: 0, zoom: 0 };

  constructor(
    private readonly config: MapConfig,
    private readonly host: HTMLElement,
    private readonly resource?: {
      entity: string;
      cloud?: CloudLight;
      access?: ExternalAccess;
      hologram?: boolean;
      reliefCredit?: import('../core/externalSource').SourceCredit;
    },
    providerCreditsHost = host,
    private readonly sampling = { pixelRatio: 1, anisotropy: 4 },
    loadTexture?: (hash: string) => Promise<THREE.Texture>,
  ) {
    this.reference = new GeoReference(config);
    const maxZoom = Math.max(...config.sources.map((source) => source.maxZoom));
    const circumference =
      2 * Math.PI * EARTH_RADIUS * Math.cos(THREE.MathUtils.degToRad(config.latitude));
    this.finestTexelMetres = circumference / (256 * 2 ** maxZoom);
    if (config.mownLawns?.length) this.lawns = new GrassFootprints(config.mownLawns);
    if (config.grassExclusions?.length) this.paving = new GrassFootprints(config.grassExclusions);
    if (config.surfaceDetail === 'urban' && !resource?.hologram)
      this.detail = groundDetailTexture(sampling.anisotropy);
    if (this.detail && config.offshore && loadTexture)
      this.offshore = new OffshoreWater(config.offshore, loadTexture);
    if (this.detail && loadTexture) {
      const marine = config.marineAir;
      if (marine) {
        const path = (this.air.marinePath = {
          value: null,
        } as THREE.IUniform<THREE.Texture | null>);
        const gain = (this.air.marineExtraDensity = { value: 0 });
        this.air.marineRange = { value: marine.range };
        this.air.marineArea = { value: new THREE.Vector3(...marine.center, marine.radius) };
        this.air.marineFrame = { value: this.group.matrixWorld };
        void this.loadCoverage(marine.texture, loadTexture).then((texture) => {
          if (!texture) return;
          if (this.disposed || texture.width < 2 || texture.height < 8 || texture.height % 4) {
            texture.dispose();
            return;
          }
          texture.flipY = false;
          texture.wrapS = THREE.RepeatWrapping;
          texture.generateMipmaps = false;
          texture.minFilter = texture.magFilter = THREE.LinearFilter;
          texture.needsUpdate = true;
          path.value = texture;
          gain.value = marine.density - 1;
        });
      }
      if (config.vegetationExposure) {
        void this.loadCoverage(config.vegetationExposure.texture, loadTexture).then((mask) => {
          if (mask) this.vegetationMask.value = mask;
        });
      }
      if (config.turfDetailCoverage) {
        const sky = config.groundSkyOcclusion;
        if (sky?.strength) {
          this.turfSkyTransform = surfaceRasterTransform(this.reference, sky.corners);
          if (this.turfSkyTransform)
            void this.loadCoverage(sky.texture, loadTexture).then((mask) => {
              if (mask) this.turfSkyMask.value = mask;
            });
        }
        void this.loadCoverage(config.turfDetailCoverage.texture, loadTexture).then(
          async (mask) => {
            if (!mask) return;
            try {
              const scan = await new THREE.TextureLoader().loadAsync(turfScanUrl);
              if (this.disposed) {
                scan.dispose();
                mask.dispose();
                return;
              }
              scan.colorSpace = THREE.SRGBColorSpace;
              scan.wrapS = scan.wrapT = THREE.RepeatWrapping;
              scan.anisotropy = Math.min(8, this.sampling.anisotropy);
              this.turfScan.value = scan;
              this.turfMask.value = mask;
            } catch {
              mask.dispose();
            }
          },
        );
      }
    }
    this.group.name = 'geographic-map';
    this.credit.className = 'viewer__map-credit';
    this.credit.setAttribute('aria-label', '地图来源');
    const heading = document.createElement('h3');
    heading.textContent = '地图来源';
    this.credit.append(heading);
    for (const source of config.sources) this.credit.append(sourceCredit(source));
    if (resource?.reliefCredit) this.credit.append(sourceCredit(resource.reliefCredit));
    if (config.turfColorSurvey?.credit)
      this.credit.append(sourceCredit(config.turfColorSurvey.credit));
    providerCreditsHost.append(this.credit);
    // 两极超出 Web Mercator 覆盖的部分仍有地球表面，不露出透明背景。
    for (const north of [true, false]) {
      const geometry = this.cap(north);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0xd8e3e6 }));
      if (resource?.hologram) hologramMaterial(mesh.material, 'terrain');
      mesh.userData.background = true;
      this.group.add(mesh);
    }
  }

  getStats(): MapStats {
    return this.stats;
  }

  setSky(background: THREE.Scene['background'], yaw: number, groundShadow?: THREE.Color) {
    if (groundShadow) this.groundShadow.copy(groundShadow);
    else this.groundShadow.setRGB(0.55, 0.61, 0.68);
    this.air.groundSky.value =
      background instanceof THREE.Texture &&
      background.mapping === THREE.EquirectangularReflectionMapping
        ? background
        : null;
    this.air.groundSkyYaw.value = yaw;
    this.air.groundAirHalfDistance.value =
      this.air.groundSky.value?.userData.airHalfDistance ?? 5200;
    this.offshore?.setSky(this.air.groundSky.value);
    this.updateAirStrength();
  }

  get groundAtmosphere(): GroundAir | undefined {
    return this.detail ? this.air : undefined;
  }

  private updateAirStrength() {
    const altitude =
      this.localEye.distanceTo(this.reference.center) -
      this.reference.origin.distanceTo(this.reference.center);
    this.air.groundAirStrength.value = this.air.groundSky.value
      ? 1 - THREE.MathUtils.smoothstep(altitude, 3000, 16000)
      : 0;
  }

  private cap(north: boolean): THREE.BufferGeometry {
    const vertices: number[] = [],
      indices: number[] = [];
    for (let row = 0; row <= 4; row++) {
      const latitude =
        (north ? 1 : -1) * (MERCATOR_LATITUDE + ((90 - MERCATOR_LATITUDE) * row) / 4);
      for (let col = 0; col <= 64; col++)
        vertices.push(...this.reference.point((col / 64) * 360 - 180, latitude).toArray());
    }
    for (let row = 0; row < 4; row++)
      for (let col = 0; col < 64; col++) {
        const i = row * 65 + col;
        indices.push(i, i + 1, i + 66, i, i + 66, i + 65);
      }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.setIndex(north ? indices : indices.reverse());
    geometry.computeVertexNormals();
    return geometry;
  }

  private async loadCoverage(hash: string, load: (hash: string) => Promise<THREE.Texture>) {
    try {
      const source = await load(hash);
      if (this.disposed) return;
      const mask = source.clone();
      mask.colorSpace = THREE.NoColorSpace;
      mask.flipY = true;
      mask.wrapS = mask.wrapT = THREE.ClampToEdgeWrapping;
      mask.needsUpdate = true;
      return mask;
    } catch {
      return;
    }
  }

  private node(tile: Tile): Node {
    const key = tileKey(tile);
    const existing = this.nodes.get(key);
    if (existing) return existing;
    const [west, south, east, north] = tileBounds(tile);
    const center = this.reference.point((west + east) / 2, (south + north) / 2);
    const box = new THREE.Box3();
    for (let y = 0; y <= 4; y++)
      for (let x = 0; x <= 4; x++)
        box.expandByPoint(
          this.reference.point(west + ((east - west) * x) / 4, south + ((north - south) * y) / 4),
        );
    const relief = this.reference.relief;
    if (relief?.intersects([west, south, east, north])) box.expandByScalar(relief.peak);
    const direction = ecef((west + east) / 2, (south + north) / 2);
    direction.z *= POLAR_TO_EQUATORIAL_SCALE;
    const value: Node = {
      ...tile,
      center,
      bounds: box,
      sources: tileSources(tile, this.config.sources),
      canRefine: this.config.sources.some(
        (source) =>
          tile.z < source.maxZoom &&
          (!source.bounds ||
            (west < source.bounds[2] &&
              east > source.bounds[0] &&
              south < source.bounds[3] &&
              north > source.bounds[1])),
      ),
      sphere: box.getBoundingSphere(new THREE.Sphere()),
      direction: direction.normalize(),
      angle: Math.min(
        Math.PI,
        THREE.MathUtils.degToRad((east - west + (north - south) * POLAR_TO_EQUATORIAL_SCALE) / 2),
      ),
      width: Math.max(
        1,
        EARTH_RADIUS *
          THREE.MathUtils.degToRad(
            Math.max(
              (east - west) * Math.cos(THREE.MathUtils.degToRad((north + south) / 2)),
              north - south,
            ),
          ),
      ),
      lastUsed: performance.now(),
    };
    // 地球曲面可能在包围盒采样点之间达到极值，按采样间距的弦高留余量。
    const spacing = value.width / 4;
    box.expandByScalar(spacing ** 2 / (4 * EARTH_RADIUS) + 0.05);
    this.nodes.set(key, value);
    return value;
  }

  private geometry(node: Node): THREE.BufferGeometry {
    const base = node.z < 5 ? 32 : node.z < 10 ? 16 : 4;
    const relief = this.reference.relief;
    const divisions = relief?.subdivisions(tileBounds(node), base) ?? base;
    const positions: number[] = [],
      uv: number[] = [],
      indices: number[] = [];
    for (let row = 0; row <= divisions; row++) {
      for (let col = 0; col <= divisions; col++) {
        const [lon, lat] = tileCoordinates(
          node.x + col / divisions,
          node.y + row / divisions,
          node.z,
        );
        positions.push(
          ...this.reference.point(lon, lat, relief?.sample(lon, lat)).sub(node.center).toArray(),
        );
        uv.push(col / divisions, 1 - row / divisions);
      }
    }
    for (let row = 0; row < divisions; row++)
      for (let col = 0; col < divisions; col++) {
        const i = row * (divisions + 1) + col;
        indices.push(i, i + divisions + 1, i + 1, i + 1, i + divisions + 1, i + divisions + 2);
      }
    // 相邻精度的边界弦长不同，用向地心下垂的裙边遮住曲面裂缝。
    const boundary = [
      ...Array.from({ length: divisions }, (_, i) => i),
      ...Array.from({ length: divisions }, (_, i) => i * (divisions + 1) + divisions),
      ...Array.from({ length: divisions }, (_, i) => (divisions + 1) ** 2 - 1 - i),
      ...Array.from({ length: divisions }, (_, i) => (divisions - i) * (divisions + 1)),
    ];
    const skirtStart = positions.length / 3;
    const depth = Math.max(10, node.width * 0.03);
    for (const index of boundary) {
      const point = new THREE.Vector3().fromArray(positions, index * 3).add(node.center);
      point.addScaledVector(point.clone().sub(this.reference.center).normalize(), -depth);
      positions.push(...point.sub(node.center).toArray());
      uv.push(uv[index * 2]!, uv[index * 2 + 1]!);
    }
    for (let i = 0; i < boundary.length; i++) {
      const next = (i + 1) % boundary.length;
      indices.push(boundary[i]!, skirtStart + i, boundary[next]!);
      indices.push(boundary[next]!, skirtStart + i, skirtStart + next);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setAttribute('tileUv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(indices);
    geometry.computeBoundingSphere();
    return geometry;
  }

  private select(camera: THREE.PerspectiveCamera, extraMapDetail: boolean): Node[] {
    const inverse = this.group.matrixWorld.clone().invert();
    const position = camera.position.clone().applyMatrix4(inverse);
    const earthCamera = this.reference.toEcef(position);
    earthCamera.z *= POLAR_TO_EQUATORIAL_SCALE;
    const radius = earthCamera.length();
    // 地表以内没有外部切线，交给视锥裁剪处理。
    const horizon = radius <= EARTH_RADIUS ? Math.PI : Math.acos(EARTH_RADIUS / radius);
    const direction = earthCamera.normalize();
    const mapToView = new THREE.Matrix4().multiplyMatrices(
      camera.matrixWorldInverse,
      this.group.matrixWorld,
    );
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, mapToView),
    );
    const pixels =
      (this.host.clientHeight * this.sampling.pixelRatio) /
      (2 * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)));
    const altitude = Math.max(0, radius - EARTH_RADIUS);
    // The nearest visible ground in an oblique view lies beyond the camera's nadir.
    // Use the lowest frustum corner in the local tangent frame, including camera roll.
    const surfaceUp = position.clone().sub(this.reference.center).transformDirection(mapToView);
    const lowestRay = new THREE.Vector3(
      -Math.sign(surfaceUp.x),
      -Math.sign(surfaceUp.y),
      0,
    ).applyMatrix4(camera.projectionMatrixInverse);
    const fallPerViewMetre = lowestRay.dot(surfaceUp) / lowestRay.z;
    const nearestDepth = fallPerViewMetre > 0 ? altitude / fallPerViewMetre : altitude;
    const metresPerDisplayPixel = (nearestDepth * this.sampling.pixelRatio) / pixels;
    const overview = THREE.MathUtils.smoothstep(
      metresPerDisplayPixel,
      this.finestTexelMetres / 2,
      this.finestTexelMetres,
    );
    const leafLimit = extraMapDetail
      ? Math.round(THREE.MathUtils.lerp(MAX_LEAVES, OVERLOOK_LEAVES, overview))
      : MAX_LEAVES;
    const visible = (node: Node) =>
      Math.acos(THREE.MathUtils.clamp(node.direction.dot(direction), -1, 1)) <=
        horizon + node.angle &&
      (node.z < 10 ? frustum.intersectsSphere(node.sphere) : frustum.intersectsBox(node.bounds));
    const forward = camera.getWorldDirection(new THREE.Vector3()).transformDirection(inverse);
    const toTile = new THREE.Vector3();
    const priorities = new Map<Node, number>();
    const error = (node: Node) => {
      const cached = priorities.get(node);
      if (cached !== undefined) return cached;
      const distance = Math.max(1, node.bounds.distanceToPoint(position));
      const extent = node.width * pixels;
      const span = extent / distance;
      let priority = span;
      if (overview > 0 && node.z >= 10) {
        // In an oblique view the projected ground area shrinks faster than its longest edge.
        // Use the square root of that area as a second estimate of visible tile detail.
        const depth = Math.max(distance, toTile.subVectors(node.center, position).dot(forward));
        const projectedSpan = extent / depth;
        const areaSpan = projectedSpan * Math.sqrt(Math.min(1, altitude / depth));
        priority = THREE.MathUtils.lerp(span, Math.sqrt(span * areaSpan), overview);
      }
      priorities.set(node, priority);
      return priority;
    };
    let leaves = [this.node({ z: 0, x: 0, y: 0 })];
    const blocked = new Set<Node>();
    for (let pass = 0; pass < leafLimit * 2; pass++) {
      let best: Node | null = null,
        score = 256; // 标准影像瓦片宽 256 纹素，按实际绘制像素选择精度。
      for (const leaf of leaves) {
        const value = error(leaf);
        if (!blocked.has(leaf) && leaf.canRefine && value > score) {
          score = value;
          best = leaf;
        }
      }
      if (!best) break;
      const next = children(best)
        .map((tile) => this.node(tile))
        .filter(visible);
      if (leaves.length - 1 + next.length > leafLimit) {
        blocked.add(best);
        continue;
      }
      leaves = leaves.filter((leaf) => leaf !== best).concat(next);
    }
    return leaves;
  }

  update(camera: THREE.PerspectiveCamera, force = false, extraMapDetail = false): void {
    if (this.disposed) return;
    const now = performance.now();
    camera.getWorldQuaternion(this.orientation);
    if (
      !force &&
      now - this.lastUpdate < 180 &&
      Math.abs(this.orientation.dot(this.lastOrientation)) > refreshTurnDot &&
      this.cameraProjection.equals(camera.projectionMatrix)
    )
      return;
    this.group.updateWorldMatrix(true, false);
    camera.updateMatrixWorld();
    const viewport = `${this.host.clientWidth}/${this.host.clientHeight}/${extraMapDetail}`;
    // 镜头静止时由下载完成回调补贴图；仅定期重新选择以重试失败来源。
    if (
      !force &&
      now - this.lastUpdate < 30000 &&
      this.viewport === viewport &&
      this.cameraWorld.equals(camera.matrixWorld) &&
      this.cameraProjection.equals(camera.projectionMatrix)
    )
      return;
    this.lastUpdate = now;
    this.lastOrientation.copy(this.orientation);
    this.viewport = viewport;
    this.cameraWorld.copy(camera.matrixWorld);
    this.cameraProjection.copy(camera.projectionMatrix);
    this.group.worldToLocal(this.localEye.copy(camera.position));
    if (this.detail) this.updateAirStrength();
    this.visible = this.select(camera, extraMapDetail);
    const wanted = new Map<string, Node>();
    const keep = new Set(this.visible.map(tileKey));
    const active = new Map<string, Node>();
    for (const leaf of this.visible) {
      let node = leaf;
      let nearestAvailable = false;
      for (;;) {
        const key = tileKey(node);
        active.set(key, node);
        node.lastUsed = now;
        // 逐四级保留低精度回退，避免每次移动都下载完整的祖先链。
        const available = node.sources.length > 0;
        if (available && (!nearestAvailable || node.z % 4 === 0)) wanted.set(key, node);
        if (available) nearestAvailable = true;
        if (node.z === 0) break;
        node = this.node({ z: node.z - 1, x: Math.floor(node.x / 2), y: Math.floor(node.y / 2) });
      }
    }
    this.active = [...active.values()];
    this.queue = [...wanted.values()]
      .filter(
        (node) =>
          !node.texture &&
          node.sources.length > 0 &&
          !this.pending.has(tileKey(node)) &&
          (!node.failedAt || now - node.failedAt > 30000),
      )
      .sort(
        (a, b) =>
          a.z - b.z || a.center.distanceTo(camera.position) - b.center.distanceTo(camera.position),
      );
    for (const [key, patch] of this.patches) {
      if (!keep.has(key)) {
        this.group.remove(patch.mesh);
        disposeGrass(patch.grass);
        patch.mesh.geometry.dispose();
        patch.mesh.material.dispose();
        this.patches.delete(key);
      }
    }
    this.paint();
    this.pump();
    this.prune();
  }

  private paint(): void {
    let loaded = 0;
    let failed = 0;
    for (const node of this.visible) {
      const key = tileKey(node);
      let patch = this.patches.get(key);
      if (!patch) {
        const mesh = new THREE.Mesh(
          this.geometry(node),
          this.detail && node.z >= 15
            ? urbanGroundMaterial(this.detail, this.groundShadow)
            : new THREE.MeshBasicMaterial({ color: 0x557e8e }),
        );
        if (this.resource?.hologram) hologramMaterial(mesh.material, 'terrain');
        else {
          mesh.material.toneMapped = false;
          if (this.detail) {
            const survey =
              mesh.material instanceof THREE.MeshLambertMaterial && this.config.vegetationExposure;
            const rect = survey && coverageRect(node, survey.rect);
            const turfCoverage =
              mesh.material instanceof THREE.MeshLambertMaterial && this.config.turfDetailCoverage;
            const turfRect = turfCoverage && coverageRect(node, turfCoverage.rect);
            groundAir(
              mesh.material,
              this.air,
              this.offshore?.patch(node),
              survey && rect
                ? {
                    vegetationMask: this.vegetationMask,
                    vegetationRect: { value: rect },
                    exposureInGreen: { value: survey.exposureChannel === 'green' ? 1 : 0 },
                    ...(survey.chromaScale
                      ? {
                          vegetationChromaScale: {
                            value: new THREE.Vector3(...survey.chromaScale),
                          },
                        }
                      : {}),
                    ...(survey.shadeBlueGain !== undefined && {
                      shadeBlueGain: { value: survey.shadeBlueGain },
                    }),
                    vegetationStops: { value: survey.stops },
                    vegetationSaturation: { value: survey.saturation ?? 1 },
                  }
                : undefined,
              turfRect
                ? {
                    turfMask: this.turfMask,
                    ...(this.turfSkyTransform && {
                      turfSkyMask: this.turfSkyMask,
                      turfSkyTransform: {
                        value: this.turfSkyTransform
                          .clone()
                          .multiply(
                            new THREE.Matrix3().makeTranslation(node.center.x, -node.center.z),
                          ),
                      },
                      turfSkyStrength: { value: this.config.groundSkyOcclusion!.strength },
                    }),
                    turfScan: this.turfScan,
                    turfRect: { value: turfRect },
                    lawnChannel: { value: turfCoverage.lawnChannel === 'green' ? 1 : 0 },
                    turfReflectanceScale: {
                      value: new THREE.Vector3(...(turfCoverage.reflectanceScale ?? [1, 1, 1])),
                    },
                  }
                : undefined,
            );
          }
          this.resource?.cloud?.apply(mesh.material, 'aerial');
          if (mesh.material instanceof THREE.MeshLambertMaterial) {
            mesh.geometry.computeVertexNormals();
            mesh.receiveShadow = true;
          }
        }
        mesh.position.copy(node.center);
        mesh.userData.background = true;
        mesh.name = `map:${key}`;
        this.group.add(mesh);
        patch = { node, mesh, ancestor: null };
        this.patches.set(key, patch);
      }
      if (this.detail && node.texture && node.z >= 18 && node.width < 50) {
        const near = node.bounds.distanceToPoint(this.localEye) < 28;
        if (near && !patch.grass) {
          const surface = this.config.turfDetailCoverage;
          const rect = surface && coverageRect(node, surface.rect);
          patch.grass = grassPatch(
            patch.mesh.geometry,
            node.texture,
            node.width,
            node,
            this.paving,
            this.lawns,
            this.config.mownLawnSurfaceOffset,
            surface && rect
              ? {
                  mask: this.turfMask,
                  scan: this.turfScan,
                  rect,
                  scale: new THREE.Vector3(...(surface.reflectanceScale ?? [1, 1, 1])),
                  lawnChannel: surface.lawnChannel === 'green',
                }
              : undefined,
          );
          patch.mesh.add(...patch.grass);
        }
        if (patch.grass) for (const mesh of patch.grass) mesh.visible = near;
      }
      let ancestor = node;
      let unavailable = false;
      while (!ancestor.texture) {
        if (ancestor.failedAt !== undefined) unavailable = true;
        if (ancestor.z === 0) break;
        ancestor = this.node({
          z: ancestor.z - 1,
          x: Math.floor(ancestor.x / 2),
          y: Math.floor(ancestor.y / 2),
        });
      }
      if (unavailable) failed++;
      const ancestorKey = ancestor.texture ? tileKey(ancestor) : null;
      if (ancestorKey) loaded++;
      if (ancestorKey === patch.ancestor) continue;
      patch.ancestor = ancestorKey;
      patch.mesh.material.map = ancestor.texture ?? null;
      patch.mesh.material.color.setHex(ancestor.texture ? 0xffffff : 0x557e8e);
      patch.mesh.material.needsUpdate = true;
      if (ancestor.texture) {
        const offset = ancestorUv(node, ancestor);
        const uv = patch.mesh.geometry.getAttribute('uv');
        for (let i = 0; i < uv.count; i++)
          uv.setXY(
            i,
            offset.x + patch.mesh.geometry.getAttribute('tileUv').getX(i) * offset.size,
            1 - offset.y - (1 - patch.mesh.geometry.getAttribute('tileUv').getY(i)) * offset.size,
          );
        uv.needsUpdate = true;
      }
    }
    this.stats = {
      tiles: loaded,
      pending: this.queue.length + this.pending.size,
      failed,
      zoom: Math.max(0, ...this.visible.map((node) => node.z)),
    };
    this.host.dataset.mapTiles = String(loaded);
    this.host.dataset.mapPending = String(this.stats.pending);
    this.host.dataset.mapFailed = String(failed);
    this.host.dataset.mapZoom = String(this.stats.zoom);
    this.host.dataset.mapReady = String(loaded === this.visible.length && loaded > 0);
    this.credit.title = failed
      ? '部分地图影像暂不可用，使用较低精度影像回退'
      : '地图按视野加载，支持浏览器缓存';
  }

  private pump(): void {
    while (!this.disposed && this.pending.size < CONCURRENCY && this.queue.length) {
      const node = this.queue.shift()!;
      const key = tileKey(node);
      if (node.texture || this.pending.has(key)) continue;
      this.pending.add(key);
      void this.load(node).finally(() => {
        this.pending.delete(key);
        if (!this.disposed) {
          this.paint();
          this.pump();
        }
      });
    }
  }

  private async load(node: Node): Promise<void> {
    for (const source of node.sources) {
      try {
        const image = await mapTileImage(tileUrl(node, source), this.abort.signal, source.cache, {
          source,
          access: this.resource?.access,
          request: {
            entity: this.resource?.entity ?? '',
            kind: 'map',
            source: this.config.sources.indexOf(source),
            url: tileUrl(node, source),
          },
        });
        if (this.disposed) {
          image.close();
          return;
        }
        const texture = new THREE.Texture(image);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.anisotropy = this.sampling.anisotropy;
        texture.needsUpdate = true;
        node.texture = texture;
        node.failedAt = undefined;
        return;
      } catch {
        if (this.disposed) return;
      }
    }
    node.failedAt = performance.now();
  }

  private release(node: Node): void {
    if (!node.texture) return;
    node.texture.image.close();
    node.texture.dispose();
    node.texture = undefined;
  }

  private prune(): void {
    const active = new Set(this.active.map(tileKey));
    const textures = [...this.nodes.values()].filter((node) => node.texture);
    let remaining = textures.length;
    for (const node of textures.sort((a, b) => a.lastUsed - b.lastUsed)) {
      if (remaining <= MAX_TEXTURES) break;
      if (active.has(tileKey(node))) continue;
      this.release(node);
      remaining--;
    }
    if (this.nodes.size > 2000)
      for (const [key, node] of this.nodes)
        if (!node.texture && !active.has(key) && !this.pending.has(key)) this.nodes.delete(key);
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    this.credit.remove();
    this.detail?.dispose();
    this.offshore?.dispose();
    this.air.marinePath?.value?.dispose();
    this.vegetationMask.value?.dispose();
    this.turfMask.value?.dispose();
    this.turfScan.value?.dispose();
    this.turfSkyMask.value?.dispose();
    for (const patch of this.patches.values()) {
      disposeGrass(patch.grass);
      patch.mesh.geometry.dispose();
      patch.mesh.material.dispose();
    }
    for (const node of this.nodes.values()) this.release(node);
    for (const mesh of this.group.children.slice(0, 2) as THREE.Mesh[]) {
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
    }
    this.group.removeFromParent();
    this.group.clear();
    for (const key of ['mapTiles', 'mapPending', 'mapFailed', 'mapZoom', 'mapReady'])
      delete this.host.dataset[key];
  }
}

function disposeGrass(grass: Patch['grass']) {
  if (grass)
    for (const mesh of grass) {
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
}
