"""Grade the stonework from dry promenade level to the reservoir splash zone."""
import argparse
import hashlib
from pathlib import Path

import numpy as np
from facade_atlas import glb_blocks, pack_glb

STEPS = '11e15b3cb142a85c192bb69a1182dd2304a1ea1fa6bf57b6de6e06b96504d9d9'
LOOKOUT = '95997921c1d31fe86b500c6741bbad441ef484bfa79d88145e9b18bbfd0965ac'


def waterline(source):
    identity = hashlib.sha256(source).hexdigest()
    if identity not in (STEPS, LOOKOUT):
        raise ValueError('Expected the surveyed Merlion Park steps or lookout')
    doc, blocks = glb_blocks(source)
    positions = {}

    def values(index):
        entry = doc['accessors'][index]
        dtype = np.dtype({5121: 'u1', 5126: '<f4'}[entry['componentType']])
        width = {'VEC3': 3, 'VEC4': 4}[entry['type']]
        return np.frombuffer(blocks[entry['bufferView']], dtype=dtype,
                             count=entry['count']*width, offset=entry.get('byteOffset', 0)).reshape(-1, width)

    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            attrs = part['attributes']
            material = doc['materials'][part['material']]
            name = material['name']
            if name in ('Waterfront handrails', 'Merlion Park landing'):
                continue
            pbr = material['pbrMetallicRoughness']
            if name == 'Merlion Park dressed granite risers':
                pbr['baseColorFactor'] = [.72, .72, .72, 1.]
            pos = attrs['POSITION']
            if pos in positions:
                attrs['COLOR_0'] = positions[pos]
                continue
            x, height, z = values(pos).T
            # The water is 0.60 m above the local origin. The wet edge varies
            # along the stones as it passes projecting corners and sheltered bays.
            wet_height = .83 + .14*np.sin(x*.30 + z*.23) + .09*np.sin(z*.64 - x*.24)
            dryness = np.clip((height-wet_height)/1.18, 0, 1)
            dryness = dryness**2 * (3-2*dryness)
            variation = .97 + .035*np.sin(x*.37+z*.24) + .018*np.sin(z*.44-x*.27)
            wet = np.array([.25, .30, .29])
            dry = np.array([.77, .74, .70])
            if name == 'Deck soffit and piles':
                dry *= .74
            if name == 'Exposed deck edge':
                dry *= .89
            tint = variation[:,None] * (wet + dryness[:,None]*(dry-wet))
            colors = np.full((len(x),4),255,dtype='uint8')
            if 'COLOR_0' in attrs:
                colors[:] = values(attrs['COLOR_0'])
            colors[:,:3] = np.rint(np.clip(colors[:,:3] * tint, 0, 255)).astype('uint8')
            vi = len(blocks)
            blocks.append(colors.tobytes())
            doc['bufferViews'].append(dict(buffer=0, byteLength=colors.nbytes, target=34962))
            ci = len(doc['accessors'])
            doc['accessors'].append(dict(bufferView=vi, componentType=5121, normalized=True,
                                         count=len(colors), type='VEC4'))
            attrs['COLOR_0'] = positions[pos] = ci
    return pack_glb(doc, blocks)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    args.output.write_bytes(waterline(args.source.read_bytes()))
