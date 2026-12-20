"""Rebuild the Fort Canning crown layer on the published park relief."""
import csv
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from canopy_geometry import build_crowns

SCENE = Path(__file__).resolve().parents[1]
SURVEY = SCENE / 'references/fort-canning-hillside-canopy'


def bake():
    survey = json.loads((SURVEY / 'source.json').read_text())
    with gzip.open(SURVEY / 'stems.csv.gz', 'rt', newline='') as stream:
        rows = list(csv.DictReader(stream))
    positions = np.array([[float(row[key]) for key in ('x', 'y', 'z')] for row in rows])
    heights = np.array([float(row['height']) for row in rows])
    shapes = np.array([row['shape'] for row in rows])
    rng = np.random.default_rng()
    rng.bit_generator.state = survey['state']
    with Image.open(SCENE / 'references/inland-public-trees/crowns.png') as atlas:
        mesh, bounds = build_crowns(positions, heights, shapes, survey['basinCenter'], rng, atlas.convert('RGBA'))
    data = mesh.export(file_type='glb')
    digest = hashlib.sha256(data).hexdigest()
    (SCENE / 'assets' / (digest + '.glb')).write_bytes(data)
    path = SCENE / 'build/fort-canning-hillside-canopy.json'
    entity = json.loads(path.read_bytes())
    entity.update(assetHash=digest, bounds=bounds)
    path.write_text(json.dumps(entity, ensure_ascii=False, indent=2) + '\n')


if __name__ == '__main__':
    bake()
