"""Rebuild the west waterfront's three-height reflection atlases under the published sunny sky."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
CUBE = [
    ([1, 0, 0], [0, 1, 0]), ([-1, 0, 0], [0, 1, 0]),
    ([0, 1, 0], [0, 0, -1]), ([0, -1, 0], [0, 0, 1]),
    ([0, 0, 1], [0, 1, 0]), ([0, 0, -1], [0, 1, 0]),
]


def directions(width, height):
    elevation = ((np.arange(height) + .5) / height - .5) * np.pi
    azimuth = ((np.arange(width) + .5) / width - .5) * 2 * np.pi
    x = np.cos(elevation)[:, None] * np.cos(azimuth)
    y = np.sin(elevation)[:, None]
    z = np.cos(elevation)[:, None] * np.sin(azimuth)
    return np.stack(np.broadcast_arrays(x, y, z), axis=-1)


def panorama(faces, width, height):
    rays = directions(256, 128)
    result = np.empty(rays.shape, dtype=np.float32)
    dominant = np.argmax([rays @ forward for forward, _ in CUBE], axis=0)
    for i, (forward, up) in enumerate(CUBE):
        selected = dominant == i
        ray = rays[selected]
        uv = np.stack([ray @ up, ray @ np.cross(forward, up)]) / (ray @ forward)
        pixel = (uv + 1) * faces.shape[1] / 2 - .5
        samples = [map_coordinates(c, pixel, order=1, mode='nearest')
                   for c in faces[i].astype(np.float32).transpose(2, 0, 1)]
        result[selected] = np.stack(samples, axis=-1)
    result = gaussian_filter(result, (.9, .9, 0), mode=('nearest', 'wrap', 'nearest'))
    return np.stack([np.asarray(Image.fromarray(channel).resize((width, height), Image.Resampling.BOX))
                     for channel in result.transpose(2, 0, 1)], axis=-1)


def attribute(doc, blocks, index):
    acc = doc['accessors'][index]
    view = doc['bufferViews'][acc['bufferView']]
    dtype = np.dtype({5121: 'u1', 5123: '<u2', 5125: '<u4', 5126: '<f4'}[acc['componentType']])
    width = {'SCALAR': 1, 'VEC3': 3}[acc['type']]
    stride = view.get('byteStride', width * dtype.itemsize)
    return np.ndarray((acc['count'], width), dtype, buffer=blocks[acc['bufferView']],
                      offset=acc.get('byteOffset', 0), strides=(stride, dtype.itemsize))


def coating_response(doc, blocks, material, coating, width, height):
    # Several faces share one atlas. Weight the normal-incidence colour of the
    # glass by the projected area of each facade, approaching neutral at grazing angles.
    normal_sums = np.zeros((72, 3))
    weights = np.zeros(72)
    for mesh in doc['meshes']:
        for part in mesh['primitives']:
            if part.get('material') != material:
                continue
            pos = attribute(doc, blocks, part['attributes']['POSITION']).astype(float)
            triangles = pos[attribute(doc, blocks, part['indices']).reshape(-1, 3)]
            cross = np.cross(triangles[:, 1] - triangles[:, 0], triangles[:, 2] - triangles[:, 0])
            area = np.linalg.norm(cross, axis=1)
            normal = cross / np.maximum(area[:, None], 1e-12)
            wall = (area > .01) & (abs(normal[:, 1]) < .55)
            area, normal = area[wall], normal[wall]
            heading = np.rint(np.arctan2(normal[:, 2], normal[:, 0]) * (72 / (2*np.pi))).astype(int) % 72
            np.add.at(normal_sums, heading, normal * area[:, None])
            weights += np.bincount(heading, weights=area, minlength=72)
    rays = directions(width, height)
    numerator = np.zeros((height, width))
    denominator = np.zeros_like(numerator)
    for normal, weight in zip(normal_sums, weights, strict=True):
        if weight == 0:
            continue
        cosine = np.clip(rays @ (normal / np.linalg.norm(normal)), 0, 1)
        fresnel = (1 - cosine)**5
        projected = weight * cosine
        numerator += projected * .04 * (1 - fresnel)
        denominator += projected * (.04 * (1 - fresnel) + fresnel)
    factor = np.divide(numerator, denominator, out=np.zeros_like(numerator), where=denominator > 1e-9)
    ior = coating['ior']
    gain = ((ior - 1) / (ior + 1))**2 * np.asarray(coating['spec']) / .04
    return 1 + (gain - 1) * factor[:, :, None]


def bake(scene, assets, output):
    survey = scene / 'references/west-waterfront-reflections'
    register = json.loads((survey / 'capture.json').read_bytes())
    output.mkdir(parents=True, exist_ok=True)
    for row in register['buildings']:
        raw = (assets / (row['source'] + '.glb')).read_bytes()
        if hashlib.sha256(raw).hexdigest() != row['source']:
            raise ValueError('Unexpected source for ' + row['entityId'])
        doc, blocks = glb_blocks(raw)
        idx, mat = next((i, m) for i, m in enumerate(doc['materials'])
                        if m.get('name') == row['material'] and 'reflectionLevels' in m.get('extras', {}))
        levels = mat['extras']['reflectionLevels']
        image = doc['images'][doc['textures'][mat['emissiveTexture']['index']]['source']]
        view = image['bufferView']
        with Image.open(io.BytesIO(blocks[view])) as original:
            width, height = original.size
        with np.load(survey / (row['entityId'] + '.npz'), allow_pickle=False) as capture:
            cubes = capture['faces']
        if cubes.shape != (levels['count'], 6, 96, 96, 3) or not np.isfinite(cubes).all():
            raise ValueError('Invalid radiance capture for ' + row['entityId'])
        light = np.concatenate([panorama(cube, width, height // len(cubes)) for cube in cubes])
        if 'coating' in row:
            response = coating_response(doc, blocks, idx, row['coating'], width, height // len(cubes))
            light *= np.tile(response, (len(cubes), 1, 1))
        linear = np.clip(light / levels['scale'], 0, 1)
        encoded = np.rint(255 * np.where(linear < .0031308, 12.92 * linear,
                                         1.055 * linear**(1/2.4) - .055)).astype(np.uint8)
        png = io.BytesIO()
        Image.fromarray(encoded).save(png, 'PNG', optimize=True)
        blocks[view] = png.getvalue()
        image['mimeType'] = 'image/png'
        result = pack_glb(doc, blocks)
        if hashlib.sha256(result).hexdigest() != row['output']:
            raise ValueError('Reflection atlas differs for ' + row['entityId'])
        (output / (row['output'] + '.glb')).write_bytes(result)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scene', type=Path, default=ROOT)
    parser.add_argument('--assets', type=Path, default=ROOT / 'assets')
    parser.add_argument('--output', type=Path, default=ROOT / 'assets')
    args = parser.parse_args()
    bake(args.scene, args.assets, args.output)
