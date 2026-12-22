import { expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { IDENTITY_PLACEMENT } from '../core/scene';
import { vectorTileFixture } from '../test/vectorTile';
import { GeoReference, tileCoordinates } from './geography';
import { attachCityLayout } from './cityLayout';
import { urbanFacade } from './mapFacade';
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
  [undefined, undefined, false, false, false],
  [undefined, 1, false, false, false],
  [1, undefined, false, true, false],
  [1, 1, false, true, true],
  [1, 1, true, false, false],
] as const)(
  '城市 %s，街景 %s，全息 %s 的近远材质',
  (cityFinishes, streetDetail, hologram, enabled, street) => {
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
      { spaceId: 'sample', cityFinishes, streetDetail },
    );
    try {
      expect(item['material'].defines?.CITY_FINISHES === 1).toBe(enabled);
      expect(item['exteriorMaterial']?.defines?.CITY_FINISHES === 1).toBe(enabled);
      expect(item['material'].defines?.STREET_DETAIL === 1).toBe(street);
      expect(item['exteriorMaterial']?.defines?.STREET_DETAIL === 1).toBe(street);
      expect(!!item['exteriorMaterial']).toBe(!hologram);
    } finally {
      item.dispose();
    }
  },
);

function compileFacade(city: boolean, street?: boolean) {
  const material = new THREE.MeshLambertMaterial();
  urbanFacade(material, undefined, undefined, city, street);
  const shader = { ...THREE.ShaderLib.lambert, uniforms: {} };
  material.onBeforeCompile(
    shader as Parameters<typeof material.onBeforeCompile>[0],
    {} as THREE.WebGLRenderer,
  );
  material.dispose();
  return {
    vertex: shader.vertexShader,
    fragment: shader.fragmentShader,
    defines: material.defines,
  };
}

it('街景依赖城市材质，未启用时保留两代原着色器', () => {
  expect(compileFacade(false, true)).toEqual(compileFacade(false));
  expect(compileFacade(true, false)).toEqual(compileFacade(true));
  for (const city of [false, true]) {
    const { fragment } = compileFacade(city);
    expect(fragment).not.toContain('buildingVariation');
    expect(fragment).toContain('airRay *= 1.65;');
    expect(fragment).toContain(
      'buildingFinish(vec3(cityPosition.x,cityFacade.x,cityPosition.z),tangent,style)',
    );
  }
});

it('窗墙变化按楼体种子与实际层高计算，复用现有着色器采样和顶点布局', () => {
  const original = compileFacade(true);
  const street = compileFacade(true, true);
  expect(street.vertex).toBe(original.vertex);
  expect(street.fragment).toContain('uint buildingKey = suiteHash(');
  expect(street.fragment).toContain('finishSpan[layer].y*facadeScale.y');
  expect(street.fragment).toContain('roomGrid[layer-12].y');
  expect(street.fragment).toContain('shade*tower*broad*trimWeight');
  expect(street.fragment).toContain('smoothstep(420.,1900.,eyeRange)');
  const samples = /\b(?:texture\w*|buildingFinish|buildingRoof|surfaceField)\s*\(/g;
  expect(street.fragment.match(samples)).toEqual(original.fragment.match(samples));
});
