"""Bake the diffuse visibility of Costa Rhu's wings and its recessed balcony glazing."""
import argparse
import hashlib
import io
import json
from importlib import import_module
from pathlib import Path

import numpy as np
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene
from PIL import Image

from facade_atlas import glb_blocks, pack_glb

SOURCE = 'ec92570d8585012b1af3bc4334f7f1ee111ab97c81378e8b475ba9b4adb785ae'


skylight = import_module('bake-district-skylight')


def bake(raw):
    if hashlib.sha256(raw).hexdigest() != SOURCE:
        raise ValueError('Expected the textured OneMap Costa Rhu model')
    doc, blocks = glb_blocks(raw)
    assert doc['nodes'] == [{'mesh': 0}]
    scene = EmbreeScene()
    pieces = doc['meshes'][0]['primitives']
    geometry = []
    receivers = {}
    for part in pieces:
        attrs = part['attributes']
        position = attrs['POSITION']
        vertices = skylight.accessor(doc, blocks, position)
        triangles = np.ascontiguousarray(skylight.accessor(doc, blocks, part['indices']).reshape(-1, 3), dtype='i4')
        geometry.append(TriangleMesh(scene, np.ascontiguousarray(vertices), triangles))
        receivers.setdefault((position, attrs['NORMAL']), []).append(triangles)
    fields = {}
    for (pos, norm), triangles in receivers.items():
        fields[str(pos)] = skylight.diffuse_sky_visibility(scene, skylight.accessor(doc, blocks, pos),
                                               skylight.accessor(doc, blocks, norm), np.concatenate(triangles))
    survey = {'source': SOURCE, 'label': 'Costa Rhu', 'primitives': {
        f'0/{i}': str(p['attributes']['POSITION']) for i, p in enumerate(pieces)}}
    shaded = skylight.bake(raw, survey, fields)
    doc, blocks = glb_blocks(shaded)
    mat = doc['materials'][0]['pbrMetallicRoughness']
    def image_view(slot):
        tex = doc['textures'][mat[slot]['index']]
        return doc['images'][tex['source']]['bufferView']
    color_view = image_view('baseColorTexture')
    with Image.open(io.BytesIO(blocks[color_view])) as image:
        rgb = np.asarray(image.convert('RGB')) / 255.
    with Image.open(io.BytesIO(blocks[image_view('metallicRoughnessTexture')])) as image:
        roughness = np.asarray(image.convert('RGB').resize((rgb.shape[1], rgb.shape[0]), Image.Resampling.BILINEAR))[:, :, 1] / 255.
    # Smooth, glazed portions of the archived photograph share one panel with pale masonry.
    # Reduce the light baked into the window recesses while preserving the painted piers.
    glazing = np.clip((.70 - roughness)/.40, 0, 1)
    glazing *= glazing*(3 - 2*glazing)
    linear = np.where(rgb <= .04045, rgb/12.92, ((rgb+.055)/1.055)**2.4)
    linear *= 1 - glazing[:, :, None]*np.array([.51,.47,.42])
    encoded = np.where(linear <= .0031308, 12.92*linear, 1.055*linear**(1/2.4)-.055)
    output = io.BytesIO()
    Image.fromarray(np.rint(255*np.clip(encoded, 0, 1)).astype('uint8')).save(output, format='JPEG', quality=95, subsampling=0)
    blocks[color_view] = output.getvalue()
    doc['images'][doc['textures'][mat['baseColorTexture']['index']]['source']]['mimeType'] = 'image/jpeg'
    return pack_glb(doc, blocks), fields


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    result, fields = bake(args.source.read_bytes())
    args.output.write_bytes(result)
    print(hashlib.sha256(result).hexdigest(), {k: np.percentile(x/65535, [10, 50, 90]).round(3).tolist() for k,x in fields.items()})
