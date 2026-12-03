"""Rebuild the georeferenced lower canopy on Marina East from the height survey."""
import csv
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from canopy_geometry import build_crowns

ROOT = Path(__file__).resolve().parents[1]
SURVEY = ROOT / 'references/east-peninsula-low-canopy'


def daylight_atlas():
    atlas = ROOT / 'references/inland-public-trees/crowns.png'
    with Image.open(atlas) as image:
        pixels = np.array(image.convert('RGBA'), copy=True)
    rgb = pixels[:, :, :3].astype(float) / 255
    linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    # Match the brighter olive foliage already visible on the same shore.
    linear = linear * [1.47, 1.29, 1.11] + [.008, .009, .004]
    encoded = np.where(linear <= .0031308, linear * 12.92, 1.055 * linear ** (1 / 2.4) - .055)
    pixels[:, :, :3] = np.rint(np.clip(encoded, 0, 1) * 255).astype('u1')
    return Image.fromarray(pixels)


def bake():
    source = json.loads((SURVEY / 'source.json').read_text())
    with gzip.open(SURVEY / 'stems.csv.gz', 'rt', newline='') as stream:
        records = list(csv.DictReader(stream))
    positions = np.array([[float(row[key]) for key in ('x', 'y', 'z')] for row in records])
    heights = np.array([float(row['height']) for row in records])
    shapes = np.array([row['shape'] for row in records])
    rng = np.random.default_rng()
    rng.bit_generator.state = source['randomState']
    mesh, bounds = build_crowns(positions, heights, shapes, source['bayCenterXZ'], rng, daylight_atlas())
    data = mesh.export(file_type='glb')
    digest = hashlib.sha256(data).hexdigest()
    (ROOT / 'assets' / (digest + '.glb')).write_bytes(data)
    path = ROOT / 'build/east-peninsula-low-canopy.json'
    entity = json.loads(path.read_bytes())
    entity.update(assetHash=digest, bounds=bounds)
    path.write_text(json.dumps(entity, ensure_ascii=False, indent=2) + '\n')
    print(f'{len(records)} estimated crowns, {len(mesh.faces)} triangles, {digest}')


if __name__ == '__main__':
    bake()
