import * as THREE from 'three';
import type { GeographicReference } from '../core/externalSource';
import type { Tile } from './geography';
import type { vectorGeometry } from './vectorGeometry';

export type VectorOptions =
  Parameters<typeof vectorGeometry> extends [Uint8Array, Tile, unknown, ...infer Options]
    ? Options
    : never;

export interface TileJob {
  id: number;
  bytes: Uint8Array;
  tile: Tile;
  reference: GeographicReference;
  options: VectorOptions;
}

type Attribute = Pick<THREE.BufferAttribute, 'array' | 'itemSize' | 'normalized'>;
interface Surface {
  attributes: Record<string, Attribute>;
  index?: THREE.TypedArray;
  box?: [THREE.Vector3Tuple, THREE.Vector3Tuple];
  sphere?: [THREE.Vector3Tuple, number];
}

type Result = ReturnType<typeof vectorGeometry>;
export interface PackedTile {
  geometry: Surface;
  features: number;
  roads?: Surface;
  water?: Surface;
  ground: { material: Result['ground'][number]['material']; geometry: Surface }[];
}
export type TileReply = { id: number; tile: PackedTile } | { id: number; error: string };

export function packTile(result: Result, buffers: Set<ArrayBuffer>): PackedTile {
  function surface(g: THREE.BufferGeometry): Surface {
    const attributes: Record<string, Attribute> = {};
    for (const [name, attribute] of Object.entries(g.attributes)) {
      const { array, itemSize, normalized } = attribute;
      attributes[name] = { array, itemSize, normalized };
      buffers.add(array.buffer as ArrayBuffer);
    }
    if (g.index) buffers.add(g.index.array.buffer as ArrayBuffer);
    return {
      attributes,
      index: g.index?.array,
      box: g.boundingBox ? [g.boundingBox.min.toArray(), g.boundingBox.max.toArray()] : undefined,
      sphere: g.boundingSphere
        ? [g.boundingSphere.center.toArray(), g.boundingSphere.radius]
        : undefined,
    };
  }
  return {
    geometry: surface(result.geometry),
    features: result.features,
    roads: result.roads && surface(result.roads),
    water: result.water && surface(result.water),
    ground: result.ground.map((s) => ({ material: s.material, geometry: surface(s.geometry) })),
  };
}

export function unpackTile(tile: PackedTile): Result {
  function geometry(surface: Surface) {
    const g = new THREE.BufferGeometry();
    for (const [name, a] of Object.entries(surface.attributes)) {
      g.setAttribute(name, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
    }
    if (surface.index) g.setIndex(new THREE.BufferAttribute(surface.index, 1));
    if (surface.box)
      g.boundingBox = new THREE.Box3(
        new THREE.Vector3(...surface.box[0]),
        new THREE.Vector3(...surface.box[1]),
      );
    if (surface.sphere)
      g.boundingSphere = new THREE.Sphere(
        new THREE.Vector3(...surface.sphere[0]),
        surface.sphere[1],
      );
    return g;
  }
  return {
    geometry: geometry(tile.geometry),
    features: tile.features,
    roads: tile.roads && geometry(tile.roads),
    water: tile.water && geometry(tile.water),
    ground: tile.ground.map((s) => ({ material: s.material, geometry: geometry(s.geometry) })),
  };
}
