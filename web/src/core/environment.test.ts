import { describe, expect, it } from 'vitest';
import { cloudLayerForSky, environmentOf } from './environment';
import type { EntityBody } from './api/types';

const hash = 'b'.repeat(64);
const source = {
  urlTemplate: 'https://maps.example.org/{z}/{x}/{y}.jpg',
  attribution: '示例地图',
  page: 'https://maps.example.org/',
  minZoom: 0,
  maxZoom: 18,
};
const entity: EntityBody = {
  entityId: 'environment',
  layer: 'ext',
  kind: 'object',
  textures: [hash],
  props: {
    background: true,
    environment: {
      version: 1,
      sky: { texture: hash },
      map: { latitude: 35, longitude: -120, origin: [4, -32, 7], sources: [source] },
    },
  },
};

describe('通用环境配置', () => {
  it('只把云影配给同一空间中的登记天空与已声明的贴图', () => {
    const sky = 'a'.repeat(64);
    const layer = {
      environment: 'outdoor',
      skyTexture: sky,
      texture: hash,
      center: [30, 1400, -50],
      width: 36000,
    };
    const marker = { ...entity, props: { background: true, cloudLayer: layer } };
    expect(cloudLayerForSky(marker, 'outdoor', sky)).toEqual({
      texture: hash,
      center: layer.center,
      width: layer.width,
    });
    expect(cloudLayerForSky(marker, 'another', sky)).toBeUndefined();
    expect(cloudLayerForSky(marker, 'outdoor', hash)).toBeUndefined();
    expect(cloudLayerForSky({ ...marker, textures: [] }, 'outdoor', sky)).toBeUndefined();
  });

  it('识别日间 AgX 配置，未知的色调映射保留默认值', () => {
    const sky = { texture: hash };
    const parse = (daylightToneMapping: string) =>
      environmentOf({
        ...entity,
        props: { background: true, environment: { version: 1, sky, daylightToneMapping } },
      });
    expect(parse('agx')?.daylightToneMapping).toBe('agx');
    expect(parse('other')?.sky?.texture).toBe(hash);
    expect(parse('other')?.daylightToneMapping).toBeUndefined();
  });

  it('解析带负系数的方向天光，残缺数据仍可使用日光', () => {
    const probe = Array.from({ length: 27 }, (_, i) => Math.sin(i));
    const parse = (diffuseProbe: unknown) =>
      environmentOf({
        ...entity,
        props: {
          background: true,
          environment: {
            version: 1,
            sky: {
              texture: hash,
              daylight: {
                azimuth: 0,
                elevation: 45,
                directFraction: 0.5,
                sunColor: [1, 1, 1],
                skyColor: [1, 1, 1],
                diffuseProbe,
              },
            },
          },
        },
      })?.sky?.daylight;
    expect(parse(probe)?.diffuseProbe).toEqual(probe);
    expect(parse(probe.slice(1))).toBeDefined();
    expect(parse(probe.slice(1))?.diffuseProbe).toBeUndefined();
  });
  it('可选日光参数无效时仍载入同一张天空', () => {
    const env = {
      version: 1,
      sky: {
        texture: hash,
        daylight: {
          azimuth: 30,
          elevation: 45,
          directFraction: 0.6,
          sunColor: [1, 1, 1],
          skyColor: [0, 0, 0],
        },
      },
    };
    const result = environmentOf({ ...entity, props: { background: true, environment: env } });
    expect(result?.sky?.texture).toBe(hash);
    expect(result?.sky?.daylight).toBeUndefined();
  });
  it('reads a source-scoped body colour and ignores malformed estimates', () => {
    const color = {
      source: 'https://maps.example.org/index',
      layer: 'water',
      featureId: 4,
      linearRGB: [0.02, 0.08, 0.04],
    };
    const parse = (waterBodyColor: unknown) =>
      environmentOf({
        ...entity,
        props: {
          background: true,
          environment: {
            version: 1,
            map: {
              latitude: 35,
              longitude: -120,
              origin: [4, -32, 7],
              sources: [source],
              waterBodyColor,
            },
          },
        },
      })?.map;
    expect(parse(color)?.waterBodyColor).toEqual(color);
    const ripples = { patchMeters: 4, rmsSlope: 0.03 };
    expect(parse({ ...color, ripples })?.waterBodyColor?.ripples).toEqual(ripples);
    expect(parse({ ...color, ripples: { ...ripples, patchMeters: 0 } })?.waterBodyColor).toEqual(
      color,
    );
    for (const bad of [
      { linearRGB: [1, 2, 0] },
      { featureId: -2 },
      { layer: '' },
      { source: 'bad' },
    ]) {
      const map = parse({ ...color, ...bad });
      expect(map?.waterBodyColor).toBeUndefined();
      expect(map?.sources).toHaveLength(1);
    }
  });
  it('keeps the base map when a regional reflectance observation is malformed', () => {
    const map = { latitude: 35, longitude: -120, origin: [4, -32, 7], sources: [source] };
    const station = {
      source: 'https://maps.example.org/index',
      layer: 'water',
      featureIds: [4],
      center: [-120, 35],
      radius: 420,
      reflectance: [0.02, 0.08, 0.04],
    };
    const parse = (waterReflectanceStation: unknown) =>
      environmentOf({
        ...entity,
        props: {
          background: true,
          environment: { version: 1, map: { ...map, waterReflectanceStation } },
        },
      })?.map;
    expect(parse(station)?.waterReflectanceStation).toEqual(station);
    const additional = { center: [-120, 35.01], radius: 600, reflectance: [0.04, 0.08, 0.05] };
    const cluster = { ...station, additionalSamples: [additional] };
    expect(parse(cluster)?.waterReflectanceStation).toEqual(cluster);
    for (const additionalSamples of [
      [],
      [{ ...additional, radius: -1 }],
      Array(8).fill(additional),
    ]) {
      expect(parse({ ...station, additionalSamples })?.waterReflectanceStation).toEqual(station);
    }
    for (const patch of [
      { layer: '' },
      { center: [190, 35] },
      { radius: 0 },
      { featureIds: [] },
      { reflectance: [-1, 0, 0] },
    ]) {
      const parsed = parse({ ...station, ...patch });
      expect(parsed?.sources).toHaveLength(1);
      expect(parsed?.waterReflectanceStation).toBeUndefined();
    }
  });

  it('读取天空的空气透视距离，无效距离沿用原有衰减', () => {
    const sky = (airHalfDistance: number) =>
      environmentOf({
        ...entity,
        props: {
          background: true,
          environment: { version: 1, sky: { texture: hash, airHalfDistance } },
        },
      })?.sky;
    expect(sky(14400)?.airHalfDistance).toBe(14400);
    expect(sky(0)).toMatchObject({ texture: hash });
    expect(sky(0)?.airHalfDistance).toBeUndefined();
  });
  it('从空间资源引用天空并保留任意地点的地图来源', () => {
    expect(environmentOf(entity)).toMatchObject({
      sky: { texture: hash, yaw: 0 },
      map: { latitude: 35, longitude: -120, heading: 0, sources: [source] },
    });
  });

  it('loads a turf survey with optional linear calibration', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const parse = (reflectanceScale?: unknown) =>
      environmentOf({
        ...entity,
        props: {
          ...entity.props,
          environment: {
            ...env,
            map: {
              ...map,
              turfColorSurvey: {
                texture: hash,
                corners: [
                  [0, 0],
                  [1, 0],
                  [0, 1],
                ],
                reflectanceScale,
              },
            },
          },
        },
      })?.map?.turfColorSurvey;
    expect(parse([0.8, 0.7, 2.6])?.reflectanceScale).toEqual([0.8, 0.7, 2.6]);
    for (const value of [undefined, [1, -1, 2], [1, Infinity, 1], [0.8, 2]]) {
      expect(parse(value)?.texture).toBe(hash);
      expect(parse(value)?.reflectanceScale).toBeUndefined();
    }
  });

  it('loads a declared marine path and keeps the base map when its field is invalid', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const field = { texture: hash, center: [-95, 530], radius: 850, range: 96000, density: 3 };
    const parse = (marineAir: unknown) =>
      environmentOf({
        ...entity,
        props: { ...entity.props, environment: { ...env, map: { ...map, marineAir } } },
      })?.map;
    expect(parse(field)?.marineAir).toEqual(field);
    for (const change of [
      { texture: 'c'.repeat(64) },
      { center: [0] },
      { radius: 0 },
      { range: NaN },
      { density: 0 },
    ]) {
      const result = parse({ ...field, ...change });
      expect(result?.marineAir).toBeUndefined();
      expect(result?.sources).toHaveLength(1);
    }
  });

  it('植被曝光只接受已声明的贴图和有效边界，缺图时基础地图仍可用', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const region = { texture: hash, rect: [0, 0.25, 0.5, 1], stops: -0.75 };
    const parse = (vegetationExposure: unknown) =>
      environmentOf({
        ...entity,
        props: { ...entity.props, environment: { ...env, map: { ...map, vegetationExposure } } },
      })?.map;
    expect(parse(region)?.vegetationExposure).toEqual(region);
    expect(parse({ ...region, exposureChannel: 'green' })?.vegetationExposure).toEqual({
      ...region,
      exposureChannel: 'green',
    });
    expect(parse({ ...region, exposureChannel: 'blue' })?.vegetationExposure).toEqual(region);
    const tint = { ...region, chromaScale: [0.707, 1, 1.169] };
    expect(parse(tint)?.vegetationExposure).toEqual(tint);
    const shade = { ...tint, shadeBlueGain: 0.47 };
    expect(parse(shade)?.vegetationExposure).toEqual(shade);
    expect(parse({ ...tint, shadeBlueGain: -1 })?.vegetationExposure).toEqual(tint);
    expect(parse({ ...region, chromaScale: [0, 1, 1] })?.vegetationExposure).toEqual(region);
    expect(parse({ ...region, saturation: 1.5 })?.vegetationExposure?.saturation).toBe(1.5);
    expect(parse({ ...region, saturation: -1 })?.vegetationExposure).toEqual(region);
    for (const change of [{ texture: 'c'.repeat(64) }, { rect: [0.5, 0, 0, 1] }, { stops: NaN }]) {
      const result = parse({ ...region, ...change });
      expect(result?.sources).toHaveLength(1);
      expect(result?.vegetationExposure).toBeUndefined();
    }
  });

  it('地表草皮仅使用实体声明的区域遮罩', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const region = { texture: hash, rect: [0.2, 0.3, 0.5, 0.6] };
    const parse = (texture: string, lawnChannel?: string, reflectanceScale?: unknown) =>
      environmentOf({
        ...entity,
        props: {
          ...entity.props,
          environment: {
            ...env,
            map: {
              ...map,
              turfDetailCoverage: { ...region, texture, lawnChannel, reflectanceScale },
            },
          },
        },
      })?.map;
    expect(parse(hash)?.turfDetailCoverage).toEqual(region);
    expect(parse(hash, 'green')?.turfDetailCoverage).toEqual({ ...region, lawnChannel: 'green' });
    expect(parse(hash, 'red')?.turfDetailCoverage).toEqual(region);
    expect(parse(hash, 'green', [1, 1.02, 0.5])?.turfDetailCoverage?.reflectanceScale).toEqual([
      1, 1.02, 0.5,
    ]);
    expect(parse(hash, 'green', [1, -1, 1])?.turfDetailCoverage?.reflectanceScale).toBeUndefined();
    expect(parse('c'.repeat(64))?.turfDetailCoverage).toBeUndefined();
  });

  it('accepts a registered ground sky raster and preserves the base map for invalid data', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const raster = {
      texture: hash,
      corners: [
        [1, 2],
        [2, 2],
        [1, 3],
      ],
      strength: 1,
    };
    const parse = (groundSkyOcclusion: unknown) =>
      environmentOf({
        ...entity,
        props: { ...entity.props, environment: { ...env, map: { ...map, groundSkyOcclusion } } },
      })?.map;
    expect(parse(raster)?.groundSkyOcclusion).toEqual(raster);
    expect(parse({ ...raster, strength: 0 })?.groundSkyOcclusion?.strength).toBe(0);
    for (const invalid of [
      { ...raster, strength: 1.2 },
      { ...raster, corners: [] },
      { ...raster, texture: 'e'.repeat(64) },
    ]) {
      expect(parse(invalid)?.groundSkyOcclusion).toBeUndefined();
      expect(parse(invalid)?.sources).toEqual(parse(raster)?.sources);
    }
  });

  it('水面风场只接受已声明的贴图、有效风向和配准角点', () => {
    const env = entity.props!.environment as Record<string, unknown>;
    const map = env.map as Record<string, unknown>;
    const raster = {
      texture: hash,
      windFrom: 106.6,
      corners: [
        [1, 2],
        [2, 2],
        [1, 3],
      ],
    };
    const parse = (rippleShelter: unknown) =>
      environmentOf({
        ...entity,
        props: { ...entity.props, environment: { ...env, map: { ...map, rippleShelter } } },
      })?.map;
    expect(parse(raster)?.rippleShelter).toEqual(raster);
    for (const invalid of [
      { ...raster, texture: 'e'.repeat(64) },
      { ...raster, windFrom: -1 },
      { ...raster, corners: [] },
    ]) {
      expect(parse(invalid)?.rippleShelter).toBeUndefined();
      expect(parse(invalid)?.sources).toEqual(parse(raster)?.sources);
    }
  });

  it('资源没有声明归属时不读取天空，普通物件不启用环境', () => {
    expect(environmentOf({ ...entity, textures: [] })).toBeNull();
    expect(environmentOf({ ...entity, props: { ...entity.props, background: false } })).toBeNull();
  });

  it.each([
    { latitude: NaN },
    { longitude: 181 },
    { origin: [0, Infinity, 0] },
    { sources: [{ ...source, urlTemplate: 'http://maps.example.org/{z}/{x}/{y}' }] },
    { sources: [{ ...source, urlTemplate: 'https://name:secret@maps.example.org/{z}/{x}/{y}' }] },
    { sources: [{ ...source, urlTemplate: 'https://maps.example.org/no-placeholder' }] },
    { sources: [{ ...source, bounds: [10, 10, 20, 20] }] },
    { sources: [{ ...source, minZoom: 5 }] },
    { sources: [{ ...source, maxZoom: 28 }] },
  ])('拒绝无效或没有全球回退的地图配置 %j', (change) => {
    const raw = entity.props!.environment as Record<string, unknown>;
    const map = raw.map as Record<string, unknown>;
    expect(
      environmentOf({
        ...entity,
        props: { background: true, environment: { ...raw, map: { ...map, ...change } } },
      }),
    ).toBeNull();
  });
});
