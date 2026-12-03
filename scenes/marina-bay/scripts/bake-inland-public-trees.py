"""Bake the far public tree inventory into alpha-tested exterior tiles."""
import csv
import gzip
import hashlib
import json
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import trimesh
from PIL import Image
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / 'references/inland-public-trees'
CREDIT = ('Tree positions: NParks via sgtreesdata. Crown scans: Tree Small 02, '
          'Island Tree 01 and Jacaranda Tree by Poly Haven, CC0.')


def build_crowns(positions, heights, genera, bay_center, rng):
    count = len(heights)
    broad = np.isin(genera, ['Samanea', 'Pterocarpus', 'Ficus', 'Terminalia',
                             'Albizia', 'Peltophorum', 'Delonix'])
    narrow = np.isin(genera, ['Sindora', 'Khaya', 'Millettia', 'Dalbergia'])
    atlas_row = np.where(broad, 2, np.where(narrow, 0, 1))
    width_ratio = np.where(broad, rng.uniform(.86, 1.16, count), rng.uniform(.5, .86, count))
    widths = np.minimum(26, heights * width_ratio)
    angle = rng.integers(0, 4, size=count)

    # All sampled trees lie outside the playable bay. Orient their atlas planes
    # towards the bay, with curved normals to retain a crown's sunlight gradient.
    radial = positions[:, [0, 2]] - np.array(bay_center)
    radial /= np.linalg.norm(radial, axis=1)[:, None]
    side = np.column_stack((radial[:, 1], np.zeros(count), -radial[:, 0]))
    facing = np.column_stack((-radial[:, 0], np.zeros(count), -radial[:, 1]))
    up = np.array([0, 1, 0])
    half_span = side * widths[:, None] / 2
    top = heights[:, None] * up
    corners = np.stack([positions-half_span, positions+half_span,
                        positions+half_span+top, positions-half_span+top], axis=1)
    faces = (np.arange(count)[:, None, None] * 4 + [[0, 2, 1], [0, 3, 2]]).reshape(-1, 3)
    u = angle[:, None] + [.01, .99, .99, .01]
    v = 4 - atlas_row[:, None] - [.99, .99, .01, .01]
    uv = np.stack((u, v), axis=-1).reshape(-1, 2) / 4
    normals = []
    for across, vertical in [(-.57, .16), (.57, .16), (.4, .88), (-.4, .88)]:
        normal = facing * (1 - vertical*.51) + side*across + vertical*up
        normals.append(normal / np.linalg.norm(normal, axis=1)[:, None])

    material = PBRMaterial(name='Regional broadleaf crowns', baseColorTexture=Image.open(REFERENCE/'crowns.png'),
                           metallicFactor=0, roughnessFactor=1, alphaMode='MASK', alphaCutoff=.30, doubleSided=True)
    lower = corners.min(axis=(0, 1))
    upper = corners.max(axis=(0, 1))
    origin = (lower + upper) / 2
    origin[1] = lower[1]
    mesh = trimesh.Trimesh(vertices=corners.reshape(-1, 3)-origin, faces=faces,
                            vertex_normals=np.stack(normals, axis=1).reshape(-1, 3),
                            visual=TextureVisuals(uv=uv, material=material), process=False)
    gain = rng.uniform(.70, 1, count)
    tint = np.column_stack([gain*rng.uniform(.94, 1, count), gain,
                            gain*rng.uniform(.96, 1.08, count), np.ones(count)])
    mesh.visual.vertex_attributes['color'] = np.repeat(np.rint(255*np.clip(tint, 0, 1)).astype('uint8'), 4, axis=0)
    return mesh, {'min': lower.tolist(), 'max': upper.tolist()}


def packed_glb(mesh):
    with TemporaryDirectory() as temp:
        source = Path(temp) / 'unpacked.glb'
        packed = Path(temp) / 'packed.glb'
        source.write_bytes(mesh.export(file_type='glb'))
        subprocess.run(['node', ROOT/'node_modules/gltfpack/cli.js', '-i', source, '-o', packed,
                        '-kn', '-km', '-vp', '16', '-vt', '14', '-vn', '10'], check=True)
        data = packed.read_bytes()
    length = struct.unpack_from('<I', data, 12)[0]
    document = json.loads(data[20:20+length])
    if 'EXT_meshopt_compression' in document.get('extensionsRequired', []):
        raise ValueError('The entity loader requires an uncompressed vertex buffer')
    document['asset']['copyright'] = CREDIT
    header = json.dumps(document, separators=(',', ':')).encode()
    header += b' ' * (-len(header) % 4)
    chunks = data[20+length:]
    return struct.pack('<4sIII4s', b'glTF', 2, 20+len(header)+len(chunks), len(header), b'JSON') + header + chunks


def main():
    with gzip.open(REFERENCE/'stems.csv.gz', 'rt', newline='') as file:
        stems = list(csv.DictReader(file))
    positions = np.array([[float(s[k]) for k in ('x', 'y', 'z')] for s in stems])
    heights = np.array([float(s['height']) for s in stems])
    inventory = json.loads((REFERENCE/'source.json').read_text())
    # A 1.7-km tile plus the widest crown stays inside the model ingest
    # limit of ±1 km around each tile's own origin.
    tile_indices = np.floor(positions[:, [0, 2]] / 1700).astype(int)
    genera = np.array([s['genus'] for s in stems])
    entities = []
    (ROOT/'assets').mkdir(exist_ok=True)
    for tile_x, tile_z in np.unique(tile_indices, axis=0):
        within = np.all(tile_indices == [tile_x, tile_z], axis=1)
        rng = np.random.default_rng([451797612, int(tile_x)+2, int(tile_z)+2])
        mesh, bounds = build_crowns(positions[within], heights[within], genera[within], inventory['bayCenterXZ'], rng)
        if np.abs(mesh.vertices).max() > 1000:
            raise ValueError('An inland tree tile exceeds the supported local model extent')
        data = packed_glb(mesh)
        digest = hashlib.sha256(data).hexdigest()
        (ROOT/'assets'/f'{digest}.glb').write_bytes(data)
        entity = dict(entityId=f'bay.inland-public-trees.{tile_x}.{tile_z}', kind='object',
                      label='滨海湾 · 远城区公共树冠', layer='ext', assetHash=digest,
                      bounds=bounds, regionId='marina-bay-exterior', material={'shading': 'albedo'},
                      props={'background': True, 'surfaceRole': 'landscape', '树位数': int(within.sum())})
        entities.append(entity)
    (ROOT/'build/inland-public-trees.json').write_text(json.dumps(entities, ensure_ascii=False, indent=2)+'\n')
    print(f'{len(stems)} surveyed trees in {len(entities)} exterior tiles')


if __name__ == '__main__':
    main()
