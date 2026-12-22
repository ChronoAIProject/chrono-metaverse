import { expect, it, vi } from 'vitest';
import { IDENTITY_PLACEMENT } from '../core/scene';
import { vectorTileFixture } from '../test/vectorTile';
import { GeoReference, tileCoordinates } from './geography';
import { attachCityLayout } from './cityLayout';
import { VectorContentItem } from './vectorContentView';
import { vectorGeometry } from './vectorGeometry';

vi.mock('./externalResource', () => ({
  sourceResponse: vi.fn(() => new Promise<Response>(() => undefined)),
}));

const tile = { z: 14, x: 14517, y: 6460 };
const [longitude, latitude] = tileCoordinates(tile.x + 0.5, tile.y + 0.5, tile.z);
const reference = { longitude, latitude, origin: [4, -60, 8] as const, heading: 37 };
const extrusion = {
  layer: 'shapes',
  heightProperty: 'elevation',
  defaultHeight: 8,
  maxHeight: 1000,
  maxDistance: 20000,
  color: '#aabbcc',
  facade: 'urban' as const,
};

it('共享屋面、内庭和另一栋楼分别分区，楼高不截断，顶点只增加四字节', () => {
  const bytes = vectorTileFixture(324.125, true, undefined, [
    [
      [120, 640],
      [192, 640],
      [192, 696],
      [120, 696],
    ],
  ]);
  const { geometry, features } = vectorGeometry(
    bytes,
    tile,
    new GeoReference(reference),
    extrusion,
  );
  expect(features).toBe(2);
  const vertexCount = geometry.getAttribute('position').count;
  const original = { ...geometry.attributes };
  const index = geometry.index;
  expect(geometry.hasAttribute('sectorLayout')).toBe(false);
  attachCityLayout(geometry);
  for (const [key, attribute] of Object.entries(original))
    expect(geometry.getAttribute(key)).toBe(attribute);
  expect(geometry.index).toBe(index);
  const layout = geometry.getAttribute('sectorLayout');
  expect(layout.array).toBeInstanceOf(Uint8Array);
  expect(layout.normalized).toBe(false);
  expect(layout.array.byteLength).toBe(4 * vertexCount);
  expect(vertexCount).toBe(60);
  for (const [first, count] of [
    [0, 8],
    [40, 4],
  ] as const) {
    for (let i = first; i < first + count; i++) {
      expect(layout.getW(i)).toBeGreaterThan(0);
      expect(layout.getZ(i)).toBeGreaterThan(0);
    }
    for (let i = first + count; i < first + count * 5; i++) {
      expect(layout.getW(i)).toBe(0);
      expect(layout.getX(i) >> 7).toBe(i % 2);
      expect(((layout.getX(i) & 127) + 128 * layout.getZ(i)) / 16).toBe(324.125);
    }
  }
  expect(layout.getZ(0)).toBeGreaterThan(layout.getZ(40));
  geometry.dispose();
});

it.each([
  [undefined, false, false],
  [1, false, true],
  [1, true, false],
] as const)('环境版本 %s，全息 %s 时检查近远材质和原有分支', (cityFinishes, hologram, enabled) => {
  const item = new VectorContentItem(
    {
      format: 'mvt',
      version: 1,
      sources: [
        {
          url: 'https://tiles.example.org/index.json',
          attribution: '地图',
          page: 'https://tiles.example.org/',
        },
      ],
      reference,
      extrusion,
    },
    { entityId: 'district', layer: 'ext', kind: 'structure' },
    IDENTITY_PLACEMENT,
    document.createElement('div'),
    undefined,
    hologram,
    undefined,
    { spaceId: 'sample', cityFinishes },
  );
  try {
    expect(item['material'].defines?.CITY_FINISHES === 1).toBe(enabled);
    expect(item['exteriorMaterial']?.defines?.CITY_FINISHES === 1).toBe(enabled);
    expect(!!item['exteriorMaterial']).toBe(!hologram);
  } finally {
    item.dispose();
  }
});
