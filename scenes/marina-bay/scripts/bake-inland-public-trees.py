"""Bake the far public tree inventory into alpha-tested exterior tiles."""
import argparse
import csv
import gzip
import hashlib
import json
import struct
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image
from canopy_geometry import build_crowns

ROOT = Path(__file__).resolve().parents[1]
LABELS = {
    'inland-public-trees': '滨海湾 · 远城区公共树冠',
    'marina-south-public-trees': '滨海南 · 沿路树冠',
}
CREDIT = ('Tree positions: NParks via sgtreesdata. Crown scans: Tree Small 02, '
          'Island Tree 01 and Jacaranda Tree by Poly Haven, CC0.')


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


def main(inventory_name):
    reference = ROOT / 'references' / inventory_name
    with gzip.open(reference/'stems.csv.gz', 'rt', newline='') as file:
        stems = list(csv.DictReader(file))
    positions = np.array([[float(s[k]) for k in ('x', 'y', 'z')] for s in stems])
    heights = np.array([float(s['height']) for s in stems])
    inventory = json.loads((reference/'source.json').read_text())
    # A 1.7-km tile plus the widest crown stays inside the model ingest
    # limit of ±1 km around each tile's own origin.
    offsets = positions[:, [0, 2]] - inventory.get('tileOriginXZ', [0, 0])
    tile_indices = np.floor(offsets / 1700).astype(int)
    genera = np.array([s['genus'] for s in stems])
    entities = []
    (ROOT/'assets').mkdir(exist_ok=True)
    atlas = Image.open(ROOT / 'references/inland-public-trees/crowns.png')
    for tile_x, tile_z in np.unique(tile_indices, axis=0):
        within = np.all(tile_indices == [tile_x, tile_z], axis=1)
        rng = np.random.default_rng([451797612, int(tile_x)+2, int(tile_z)+2])
        mesh, bounds = build_crowns(positions[within], heights[within], genera[within], inventory['bayCenterXZ'], rng, atlas)
        if np.abs(mesh.vertices).max() > 1000:
            raise ValueError('An inland tree tile exceeds the supported local model extent')
        data = packed_glb(mesh)
        digest = hashlib.sha256(data).hexdigest()
        (ROOT/'assets'/f'{digest}.glb').write_bytes(data)
        entity = dict(entityId=f'bay.{inventory_name}.{tile_x}.{tile_z}', kind='object',
                      label=LABELS[inventory_name], layer='ext', assetHash=digest,
                      bounds=bounds, regionId='marina-bay-exterior', material={'shading': 'albedo'},
                      props={'background': True, 'surfaceRole': 'landscape', '树位数': int(within.sum())})
        entities.append(entity)
    (ROOT / 'build' / f'{inventory_name}.json').write_text(json.dumps(entities, ensure_ascii=False, indent=2)+'\n')
    print(f'{len(stems)} surveyed trees in {len(entities)} exterior tiles')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inventory', nargs='?', choices=LABELS, default='inland-public-trees')
    main(parser.parse_args().inventory)
