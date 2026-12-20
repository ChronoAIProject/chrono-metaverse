"""Vary the scan coordinates continuously across the surveyed waterfront platform."""

import argparse
import hashlib
import json
import struct
from pathlib import Path

import numpy as np


def bake(source, scale):
    data = bytearray(source)
    json_size = struct.unpack_from('<I', data, 12)[0]
    document = json.loads(data[20:20 + json_size])
    primitive = next(
        primitive for mesh in document['meshes'] for primitive in mesh['primitives']
        if document['materials'][primitive['material']]['name'] == 'Surveyed NS Square worksite ground'
    )
    accessor = document['accessors'][primitive['attributes']['TEXCOORD_0']]
    view = document['bufferViews'][accessor['bufferView']]
    offset = 28 + json_size + view.get('byteOffset', 0) + accessor.get('byteOffset', 0)
    coordinates = np.ndarray((accessor['count'], 2), '<f4', data, offset,
                             strides=(view.get('byteStride', 8), 4))
    u, v = coordinates.astype(float).T
    coordinates[:, 0] = u + scale * (np.sin(1.81*u + 1.36*v) + .64*np.sin(2.76*v - .91*u + .7))
    coordinates[:, 1] = v + scale * (np.sin(1.48*v - 1.92*u + .9) + .61*np.sin(2.58*u + .75*v))
    return data


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    scene = Path(__file__).resolve().parents[1]
    survey = json.loads((scene / 'references/ns-square-waterfront.json').read_bytes())['surfaceGrain']
    source = (scene / 'assets' / (survey['sourceSha256'] + '.glb')).read_bytes()
    if hashlib.sha256(source).hexdigest() != survey['sourceSha256']:
        raise ValueError('Unexpected source platform')
    result = bake(source, survey['uvDisplacementScale'])
    if hashlib.sha256(result).hexdigest() != survey['assetSha256']:
        raise ValueError('Generated grain differs from the selected candidate')
    args.output.write_bytes(result)
