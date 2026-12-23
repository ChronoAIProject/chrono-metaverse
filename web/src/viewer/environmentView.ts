import { reliefForMap, type ExternalAccess, type ReliefGrid } from '../core/externalSource';
import * as THREE from 'three';
import { decodeSkyRadiance, skyRadiance, waterSkyRadiance } from './skyRadiance';
import { CloudDrift } from './cloudDrift';
import { CloudLight } from './cloudLight';
import { twilightSky } from './hologram';
import {
  cloudLayerForSky,
  environmentOf,
  type CloudLayer,
  type Environment,
} from '../core/environment';
import { GRID_UNIT } from '../core/chunk';
import { placePoint, type Placement, type SceneContent } from '../core/scene';
import { EARTH_RADIUS } from './geography';
import type { OffshoreWater } from './offshoreWater';
import type { GeographicMap as MapConfig, TurfColorSurvey } from '../core/environment';
import { GeographicMap } from './geographicMap';
import type { GroundAir } from './geographicAir';

let areaLightingReady: Promise<void> | undefined;
function roomAreaLighting(): Promise<void> {
  return (areaLightingReady ??= import('three/examples/jsm/lights/RectAreaLightUniformsLib.js')
    .then(({ RectAreaLightUniformsLib }) => RectAreaLightUniformsLib.init())
    .catch((error: unknown) => {
      areaLightingReady = undefined;
      throw error;
    }));
}

// Asset textures are shared with surface materials. Build an owned cube only after
// all six equally-sized images have loaded and the environment is still current.
async function loadCubeFaces(
  faces: readonly string[],
  load: (hash: string) => Promise<THREE.Texture>,
): Promise<HTMLImageElement[]> {
  const sources = await Promise.all(faces.map((hash) => load(hash)));
  const images = sources.map((source) => source.image as HTMLImageElement);
  const side = images[0]?.width;
  if (!side || images.some((image) => image?.width !== side || image.height !== side)) {
    throw new Error('Cubemap faces must have matching square dimensions');
  }
  return images;
}

export interface MemberSurfaces {
  readonly spaceId: string;
  readonly cloud?: CloudLight;
  readonly relief?: ReliefGrid;
  readonly groundAir?: GroundAir;
  readonly water?: OffshoreWater;
  readonly turf?: TurfColorSurvey;
  readonly paverFaceDampness?: number;
  readonly groundSkyOcclusion?: MapConfig['groundSkyOcclusion'];
  readonly waterBodyColor?: MapConfig['waterBodyColor'];
  readonly waterReflectanceStation?: MapConfig['waterReflectanceStation'];
  readonly rippleShelter?: MapConfig['rippleShelter'];
  /** 城市外景共享立面材质版本。仅对显式启用的日间城市环境生效。 */
  readonly cityFinishes?: 1;
  readonly streetDetail?: 1;
}

/** 环境独立于内容网格，天空没有有限半径，也不参与主体剖切、取景和点选。 */
export class EnvironmentView {
  private key = '';
  surfaces?: MemberSurfaces;
  private map: GeographicMap | null = null;
  private sky: THREE.Texture | null = null;
  private metalSky: THREE.Texture | null = null;
  private readonly clouds = new CloudLight();
  private readonly metals = new Set<THREE.MeshStandardMaterial>();
  private daylightCity = false;
  private generation = 0;
  private readonly radiancePending = new Map<typeof skyRadiance, Promise<THREE.Texture | null>>();
  private skyPending: Promise<THREE.Texture | HTMLImageElement[]> | null = null;
  private backgroundColor?: string;
  private isCurrent: () => boolean = () => true;
  private yaw = 0;
  private readonly roomLights: (THREE.PointLight | THREE.RectAreaLight)[] = [];
  private roomProbe?: THREE.Texture;
  private roomPending?: Promise<THREE.Texture | null>;
  get showsGrid(): boolean {
    return !this.map && !this.roomPending;
  }
  private drift?: CloudDrift;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly host: HTMLElement,
    private readonly loadTexture?: (hash: string) => Promise<THREE.Texture>,
    private readonly providerCreditsHost = host,
    private readonly sampling?: { pixelRatio: number; anisotropy: number },
  ) {}

  get hasMap(): boolean {
    return this.map !== null;
  }

  addOutdoorMetal(material: THREE.MeshStandardMaterial): void {
    this.metals.add(material);
    this.lightMetal(material);
  }

  addModelSkyReflection(material: THREE.Material): void {
    if (
      !(material instanceof THREE.MeshStandardMaterial) ||
      material.transparent ||
      material.alphaTest > 0 ||
      material.metalness <= 0 ||
      material.envMap ||
      material.userData.reflectSky ||
      material.userData.prefilteredReflection ||
      material.userData.reflectionLevels ||
      material.userData.waterSurface ||
      (material instanceof THREE.MeshPhysicalMaterial && material.transmission > 0)
    )
      return;

    // 场景已有漫射天光，保留光照贴图，只取按粗糙度过滤的环境镜面分量。
    const previous = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    material.customProgramCacheKey = () => key + '|outdoor-sky-specular';
    material.onBeforeCompile = function (shader, renderer) {
      previous.call(this, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <lights_fragment_maps>',
        'vec3 previousIrradiance = iblIrradiance;\n#include <lights_fragment_maps>\niblIrradiance = previousIrradiance;',
      );
    };
    this.addOutdoorMetal(material);
  }

  private lightMetal(material: THREE.MeshStandardMaterial): void {
    const sky = this.daylightCity && !this.backgroundColor ? this.sky : null;
    const radiance = sky && skyRadiance.get(sky);
    const image = sky?.image;
    if (
      sky &&
      !radiance &&
      image instanceof HTMLImageElement &&
      image.naturalWidth > 0 &&
      !this.metalSky
    ) {
      // 银灰钢管需要随粗糙度预过滤的天空。512 像素全景对应 PMREM 的 128 像素材质面。
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(512, image.naturalWidth);
      canvas.height = Math.max(1, Math.round(canvas.width / 2));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        this.metalSky = new THREE.CanvasTexture(canvas, THREE.EquirectangularReflectionMapping);
        this.metalSky.colorSpace = sky.colorSpace;
        this.metalSky.flipY = sky.flipY;
      }
    }
    const map = radiance ?? (sky ? this.metalSky : null);
    if (material.envMap !== map) {
      material.envMap = map;
      material.needsUpdate = true;
    }
    material.envMapRotation.set(0, this.yaw, 0);
    material.envMapIntensity = radiance ? 1 : 0.48;
  }

  setContent(
    content: SceneContent,
    backgroundColor?: string,
    isCurrent: () => boolean = () => true,
    daylightCity = false,
  ): void {
    this.daylightCity = daylightCity;
    this.backgroundColor = backgroundColor;
    this.isCurrent = isCurrent;
    let selected: {
      environment: Environment;
      cityFinishes?: 1;
      streetDetail?: 1;
      terrain?: ReturnType<typeof reliefForMap>;
      layer?: CloudLayer;
      spaceId: string;
      placement: Placement;
      entity: string;
      access?: ExternalAccess;
    } | null = null;
    for (const member of content.members) {
      for (const entity of member.view.entities) {
        const environment = environmentOf(entity);
        if (environment) {
          let terrain: ReturnType<typeof reliefForMap>;
          let layer: CloudLayer | undefined;
          if (environment.map) {
            for (const candidate of member.view.entities) {
              terrain ??= reliefForMap(candidate, entity.entityId);
              if (daylightCity && environment.sky?.daylight)
                layer ??= cloudLayerForSky(candidate, entity.entityId, environment.sky.texture);
              if (terrain && (layer || !daylightCity || !environment.sky?.daylight)) break;
            }
          }
          selected = {
            environment,
            streetDetail:
              daylightCity && entity.props?.cityFinishes === 1 && entity.props.streetDetail === 1
                ? 1
                : undefined,
            cityFinishes: daylightCity && entity.props?.cityFinishes === 1 ? 1 : undefined,
            terrain,
            layer,
            spaceId: member.spaceId,
            placement: member.placement,
            entity: entity.entityId,
            access: member.external,
          };
          break;
        }
      }
      if (selected) break;
    }
    const hologram = !!content.members[0]?.view.styleLook?.hologram;
    const key = JSON.stringify([
      selected && { ...selected, access: selected.access?.key },
      hologram,
      selected?.environment.sky?.cloudDriftRate ? daylightCity : undefined,
    ]);
    if (key !== this.key) {
      this.clear();
      this.key = key;
      if (hologram) {
        this.sky = twilightSky();
        this.host.dataset.sky = 'ready';
      }
      if (selected) {
        const { environment, placement } = selected;
        this.host.dataset.environment = 'true';
        this.yaw = THREE.MathUtils.degToRad((environment.sky?.yaw ?? 0) + placement.rotation);
        const sky = environment.sky;
        if (daylightCity && !hologram && sky?.daylight && sky.cloudDriftRate) {
          this.drift = new CloudDrift(this.scene, sky.daylight, this.yaw, sky.cloudDriftRate);
        }
        let cloud: CloudLight | undefined;
        if (selected.layer && sky?.daylight && this.loadTexture) {
          cloud = this.clouds;
          cloud.set(
            selected.layer,
            sky.daylight,
            sky.yaw,
            placement,
            this.loadTexture,
            environment.cameraArea?.floor ?? environment.map?.origin[1],
          );
        }
        if (environment.map) {
          this.map = new GeographicMap(
            selected.terrain
              ? { ...environment.map, relief: selected.terrain.grid }
              : environment.map,
            this.host,
            {
              entity: selected.entity,
              reliefCredit: selected.terrain?.credit,
              cloud,
              access: selected.access,
              hologram,
            },
            this.providerCreditsHost,
            this.sampling,
            this.loadTexture,
          );
          if (
            !hologram &&
            (selected.cityFinishes ||
              selected.terrain ||
              this.map.groundAtmosphere ||
              this.map.offshore ||
              environment.map.turfColorSurvey ||
              environment.map.paverFaceDampness !== undefined ||
              environment.map.groundSkyOcclusion ||
              environment.map.rippleShelter ||
              environment.map.waterBodyColor ||
              environment.map.waterReflectanceStation)
          ) {
            this.surfaces = {
              spaceId: selected.spaceId,
              cloud,
              relief: selected.terrain?.grid,
              groundAir: this.map.groundAtmosphere,
              water: this.map.offshore,
              waterBodyColor: environment.map.waterBodyColor,
              waterReflectanceStation: environment.map.waterReflectanceStation,
              turf: environment.map.turfColorSurvey,
              paverFaceDampness: environment.map.paverFaceDampness,
              groundSkyOcclusion: environment.map.groundSkyOcclusion,
              rippleShelter: environment.map.rippleShelter,
              cityFinishes: selected.cityFinishes,
              streetDetail: selected.streetDetail,
            };
          }
          this.map.group.rotation.y = THREE.MathUtils.degToRad(placement.rotation);
          this.map.group.position.fromArray(placement.offset).multiplyScalar(GRID_UNIT);
          this.scene.add(this.map.group);
        }
        if (!hologram && environment.roomProbe?.lamps) {
          for (const lamp of environment.roomProbe.lamps) {
            const color = new THREE.Color(...lamp.color);
            const light =
              lamp.kind === 'rectangle'
                ? new THREE.RectAreaLight(color, lamp.intensity, lamp.width, lamp.height)
                : new THREE.PointLight(color, lamp.intensity, lamp.range);
            light.name = 'Room luminaire';
            light.position.fromArray(placePoint(placement, lamp.position));
            this.roomLights.push(light);
            if (lamp.kind === 'rectangle') {
              light.lookAt(...placePoint(placement, lamp.target));
              void roomAreaLighting()
                .then(() => {
                  if (this.roomLights.includes(light)) this.scene.add(light);
                })
                .catch(() => {
                  /* Keep the probe and the other fixtures if the optional chunk fails. */
                });
            } else {
              this.scene.add(light);
            }
          }
        }
        if (!hologram && environment.roomProbe && this.loadTexture) {
          this.roomPending = this.loadTexture(environment.roomProbe.texture).catch(() => null);
        }
        if (!hologram && environment.sky && this.loadTexture) {
          this.host.dataset.sky = 'loading';
          const { cubeFaces, texture } = environment.sky;
          const load = this.loadTexture;
          this.skyPending =
            cubeFaces && environment.roomProbe && !environment.map && !this.drift
              ? loadCubeFaces(cubeFaces, load).catch(() => load(texture))
              : load(texture);
          const radiance = environment.sky.radiance;
          if (radiance) {
            this.radiancePending.set(
              skyRadiance,
              this.loadTexture(radiance.texture).catch(() => null),
            );
            if (radiance.waterTexture) {
              this.radiancePending.set(
                waterSkyRadiance,
                this.loadTexture(radiance.waterTexture).catch(() => null),
              );
            }
          }
        }
      }
    }
    const generation = ++this.generation;
    this.applyBackground();
    const probeConfig = selected?.environment.roomProbe;
    if (probeConfig && this.roomPending && !this.roomProbe) {
      void this.roomPending.then((source) => {
        if (!source || generation !== this.generation || !this.isCurrent()) return;
        this.roomProbe = source.clone();
        this.roomProbe.mapping = THREE.EquirectangularReflectionMapping;
        this.roomProbe.colorSpace = THREE.SRGBColorSpace;
        this.roomProbe.needsUpdate = true;
        this.scene.environment = this.roomProbe;
        this.scene.environmentIntensity = probeConfig.intensity;
        this.scene.environmentRotation.y = this.yaw;
      });
    }
    if (this.skyPending && !this.sky) {
      void this.skyPending
        .then((texture) => {
          if (generation !== this.generation || !this.isCurrent()) return;
          // 贴图缓存还服务普通材质，这里只拥有副本，不修改缓存的采样方式。
          if (Array.isArray(texture)) {
            this.sky = new THREE.CubeTexture(texture);
          } else {
            this.sky = texture.clone();
            this.sky.mapping = THREE.EquirectangularReflectionMapping;
          }
          this.sky.userData.airHalfDistance = selected?.environment.sky?.airHalfDistance;
          if (this.drift) this.sky.wrapS = THREE.RepeatWrapping;
          this.sky.colorSpace = THREE.SRGBColorSpace;
          this.sky.needsUpdate = true;
          this.host.dataset.sky = 'ready';
          this.applyBackground();
        })
        .catch(() => {
          if (generation === this.generation && this.isCurrent()) this.host.dataset.sky = 'failed';
        });
    }
    const radiance = selected?.environment.sky?.radiance;
    if (!radiance || !this.skyPending) return;
    for (const [destination, pending] of this.radiancePending) {
      void Promise.all([this.skyPending, pending])
        .then(([, source]) => {
          if (generation !== this.generation || !this.isCurrent() || !this.sky) return;
          this.radiancePending.delete(destination);
          if (!source) return;
          const texture = decodeSkyRadiance(source, radiance.scale);
          if (texture) {
            texture.userData.airHalfDistance = this.sky.userData.airHalfDistance;
            destination.set(this.sky, texture);
            this.applyBackground();
            if (destination === skyRadiance) {
              this.metalSky?.dispose();
              this.metalSky = null;
            }
          }
        })
        .catch(() => {
          /* The display panorama also serves as the reflection fallback. */
        });
    }
  }

  /** 背景的唯一写入点：显式样式色优先，其次为当前环境天空。 */
  private applyBackground(): void {
    if (!this.isCurrent()) return;
    this.scene.background = this.backgroundColor
      ? new THREE.Color(this.backgroundColor)
      : (this.sky ?? (this.host.dataset.environment ? new THREE.Color(0xbad4e5) : null));
    this.scene.backgroundRotation.set(0, this.backgroundColor ? 0 : this.yaw, 0);
    this.map?.setSky(
      this.scene.background,
      this.scene.backgroundRotation.y,
      this.scene.getObjectByName('light:key')?.userData.groundShadow,
    );
    for (const metal of this.metals) this.lightMetal(metal);
  }

  update(
    camera: THREE.PerspectiveCamera,
    orbitalGlobe = false,
    extraMapDetail = false,
    animationTime?: number,
  ): number | undefined {
    if (this.drift) {
      const offset = this.drift.update(
        !!this.sky && !this.backgroundColor && !orbitalGlobe,
        animationTime,
      );
      this.clouds.drift(offset.x, offset.y);
    }
    if (!this.map) return;
    this.map.group.updateWorldMatrix(true, false);
    const center = this.map.reference.center.clone().applyMatrix4(this.map.group.matrixWorld);
    const origin = this.map.reference.origin.clone().applyMatrix4(this.map.group.matrixWorld);
    this.host.dataset.mapDistance = String(Math.round(camera.position.distanceTo(origin)));
    const far = camera.position.distanceTo(center) + EARTH_RADIUS * 1.01;
    if (Math.abs(camera.far - far) > 1) {
      camera.far = far;
      camera.updateProjectionMatrix();
    }
    this.map.group.visible = !orbitalGlobe;
    if (!orbitalGlobe) this.map.update(camera, false, extraMapDetail);
    return origin.y;
  }

  private clear(): void {
    for (const light of this.roomLights) {
      light.removeFromParent();
      light.dispose();
    }
    this.roomLights.length = 0;
    this.generation++;
    this.map?.dispose();
    this.map = null;
    this.surfaces = undefined;
    this.clouds.clear();
    this.drift?.dispose();
    this.drift = undefined;
    if (this.sky) {
      for (const maps of [skyRadiance, waterSkyRadiance]) {
        maps.get(this.sky)?.dispose();
        maps.delete(this.sky);
      }
      this.sky.dispose();
    }
    this.radiancePending.clear();
    this.sky = null;
    this.metalSky?.dispose();
    this.metalSky = null;
    this.roomPending = undefined;
    if (this.roomProbe) {
      this.scene.environment = null;
      this.scene.environmentIntensity = 1;
      this.scene.environmentRotation.set(0, 0, 0);
      this.roomProbe.dispose();
      this.roomProbe = undefined;
    }
    this.skyPending = null;
    this.yaw = 0;
    delete this.host.dataset.environment;
    delete this.host.dataset.sky;
    delete this.host.dataset.mapDistance;
  }

  dispose(): void {
    this.clear();
    this.key = '';
    this.backgroundColor = undefined;
    this.isCurrent = () => true;
    this.applyBackground();
    this.metals.clear();
  }
}
