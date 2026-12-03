import { geographicReference, reliefForMap } from './externalSource';
import { describe, expect, it } from 'vitest';
import { externalContentOf, validWaterSample } from './externalSource';
import { environmentOf } from './environment';
import type { EntityBody } from './api/types';

const source = {
  url: 'https://city.example.org/tileset.json',
  attribution: '示例提供方',
  page: 'https://city.example.org/',
  logo: 'https://city.example.org/logo.png',
  license: { label: '数据许可', url: 'https://city.example.org/license' },
};
const config = { version: 1, format: '3d-tiles', sources: [source] };
const entity: EntityBody = {
  entityId: 'external',
  layer: 'ext',
  kind: 'object',
  props: { background: true, externalContent: config },
};

describe('外部数据源协议', () => {
  it('长波传播方位使用地理角度，旧水样可以省略方位', () => {
    const sample = {
      source: source.url,
      featureIds: [12],
      center: [103.8, 1.28],
      radius: 500,
      reflectance: [0.02, 0.05, 0.03],
    };
    expect(validWaterSample(sample)).toBe(true);
    for (const gravityWaveFrom of [0, 198.45, 360])
      expect(validWaterSample({ ...sample, gravityWaveFrom })).toBe(true);
    for (const gravityWaveFrom of [-1, 361, NaN, 'north'])
      expect(validWaterSample({ ...sample, gravityWaveFrom })).toBe(false);
  });
  it('矢量源通过相同的普通物件声明，字段、参考和保护范围必须有效', () => {
    const vector = {
      ...config,
      format: 'mvt',
      reference: { latitude: 35, longitude: 139, origin: [0, -60, 0] },
      extrusion: {
        layer: 'shapes',
        heightProperty: 'elevation',
        defaultHeight: 8,
        maxHeight: 1000,
        color: '#aabbcc',
        maxDistance: 20000,
        excludeBounds: [[-10, -10, 10, 10]],
        excludeBuildingParts: [
          { featureId: 1, minHeight: 8, height: 25, bounds: [-10, -10, 10, 10] },
        ],
      },
    };
    expect(
      externalContentOf({ ...entity, props: { background: true, externalContent: vector } })
        ?.format,
    ).toBe('mvt');
    const water = { ...vector, waterLayer: 'water', rippleWindFrom: 0 };
    expect(
      externalContentOf({ ...entity, props: { background: true, externalContent: water } }),
    ).toMatchObject({ waterLayer: 'water', rippleWindFrom: 0 });
    const local = {
      tile: [14, 8, 10],
      featureId: 1,
      extent: 4096,
      from: [
        [1, 2],
        [3, 4],
      ],
      interior: [],
    };
    const alternate = { ...source, url: 'https://other.example.org/tiles.json' };
    const parse = (sources: unknown[], changes = {}) =>
      externalContentOf({
        ...entity,
        props: { background: true, externalContent: { ...water, sources, ...changes } },
      });
    const prior = { ...local, featureId: 4, source: alternate.url };
    const surveyed = {
      ...source,
      excludeWaterFeatureIds: [0, 3935976072],
      waterlineEdits: [local],
    };
    expect(parse([surveyed, alternate], { waterlineEdits: [prior] })).toMatchObject({
      sources: [surveyed, alternate],
      waterlineEdits: [prior, { ...local, source: source.url }],
    });
    for (const excludeWaterFeatureIds of [true, [-1], [1.5], [Number.MAX_SAFE_INTEGER + 1], ['3']])
      expect(parse([{ ...source, excludeWaterFeatureIds }])).toBeNull();
    expect(parse([surveyed], { waterLayer: undefined })).toBeNull();
    expect(parse([{ ...source, waterlineEdits: [prior] }])).toBeNull();
    expect(parse([surveyed], { waterlineEdits: Array(16).fill(prior) })).toBeNull();
    expect(parse([source], { paverWeatheringStops: 1.3 })).toMatchObject({
      paverWeatheringStops: 1.3,
    });
    for (const invalid of [-0.1, 2.1, '1', NaN])
      expect(parse([source], { paverWeatheringStops: invalid })).toBeNull();
    for (const change of [
      { rippleWindFrom: 0 },
      { waterLayer: 'water', rippleWindFrom: 361 },
      { reference: undefined },
      { extrusion: { ...vector.extrusion, maxHeight: Infinity } },
      { extrusion: { ...vector.extrusion, excludeBuildingParts: [{ featureId: 1 }] } },
      { extrusion: { ...vector.extrusion, excludeBounds: [[1, 1, 0, 0]] } },
    ]) {
      expect(
        externalContentOf({
          ...entity,
          props: { background: true, externalContent: { ...vector, ...change } },
        }),
      ).toBeNull();
    }
  });
  it('不同提供方与本地、地理坐标共用普通物件配置', () => {
    expect(externalContentOf(entity)).toMatchObject(config);
    const reference = { latitude: -33.8, longitude: 151.2, origin: [6, -10, 3] };
    expect(
      externalContentOf({
        ...entity,
        props: {
          background: true,
          externalContent: {
            ...config,
            reference,
            sources: [source, { ...source, url: 'https://other.example.org/city.json' }],
          },
        },
      }),
    ).toMatchObject({
      reference: { ...reference, heading: 0 },
      sources: [source, expect.anything()],
    });
    expect(externalContentOf({ ...entity, props: { externalContent: config } })).toBeNull();
  });

  it.each([
    { url: 'http://city.example.org/tileset.json' },
    { url: 'https://user:secret@city.example.org/tileset.json' },
    { logo: 'javascript:alert(1)' },
    { license: { label: '许可', url: 'data:text/html,hello' } },
    { cache: { maxAgeSeconds: Infinity } },
    { cache: { persist: 'yes' } },
    { attribution: '' },
  ])('拒绝无效或有凭据的数据源 %j', (change) => {
    expect(
      externalContentOf({
        ...entity,
        props: {
          background: true,
          externalContent: {
            ...config,
            sources: [{ ...source, ...change }],
          },
        },
      }),
    ).toBeNull();
  });

  it('影像源共用署名、缓存规则，并支持标准 TMS 行号', () => {
    const tile = {
      ...source,
      urlTemplate: 'https://raster.example.org/{z}/{x}/{y}',
      scheme: 'tms',
      minZoom: 0,
      maxZoom: 14,
      cache: { persist: false },
    };
    expect(
      environmentOf({
        ...entity,
        props: {
          background: true,
          environment: {
            version: 1,
            map: { latitude: 35, longitude: 139, origin: [0, 0, 0], sources: [tile] },
          },
        },
      }),
    ).toMatchObject({ map: { sources: [tile] } });
  });
});

it('accepts bounded metre grids and rejects invalid dimensions, extents and truncated payloads', () => {
  const reference = { latitude: 1, longitude: 103, heading: 0, origin: [0, 0, 0] };
  const grid = { width: 2, height: 2, bounds: [103, 1, 104, 2], metres: btoa('abcd') };
  expect(geographicReference({ ...reference, relief: grid })?.relief).toEqual(grid);
  for (const relief of [
    { ...grid, width: 1 },
    { ...grid, width: 257 },
    { ...grid, width: 2.5 },
    { ...grid, bounds: [104, 1, 103, 2] },
    { ...grid, metres: 'invalid!' },
    { ...grid, metres: btoa('abcde') },
  ]) {
    expect(geographicReference({ ...reference, relief })).toBeNull();
  }
});

it('attaches a credited relief field only to its own map', () => {
  const grid = { width: 2, height: 2, bounds: [103, 1, 104, 2], metres: btoa('abcd') };
  const regionalRelief = {
    mapEntity: 'main-map',
    grid,
    credit: { attribution: 'DEM provider', page: 'https://example.org/dem' },
  };
  const terrain = { ...entity, props: { background: true, regionalRelief } };
  expect(reliefForMap(terrain, 'main-map')).toEqual({ grid, credit: regionalRelief.credit });
  expect(reliefForMap(terrain, 'other-map')).toBeUndefined();
  expect(reliefForMap({ ...terrain, props: { regionalRelief } }, 'main-map')).toBeUndefined();
});
