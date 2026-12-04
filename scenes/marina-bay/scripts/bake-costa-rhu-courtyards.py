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


def accessor(doc, blocks, index):
    entry = doc['accessors'][index]
    view = doc['bufferViews'][entry['bufferView']]
    dtype = np.dtype({5123: '<u2', 5125: '<u4', 5126: '<f4'}[entry['componentType']])
    width = {'SCALAR': 1, 'VEC3': 3}[entry['type']]
    return np.ndarray((entry['count'], width), dtype, blocks[entry['bufferView']],
                      entry.get('byteOffset', 0), (view.get('byteStride', width*dtype.itemsize), dtype.itemsize))


def courtyard_visibility(scene, vertices, normals, triangles):
    # Move the origins slightly inside their incident triangles to resolve shared roof/wall edges.
    centers = vertices[triangles].mean(axis=1)
    incident = np.zeros_like(vertices)
    degree = np.bincount(triangles.ravel(), minlength=len(vertices))
    for corner in triangles.T:
        np.add.at(incident, corner, centers)
    offset = incident / np.maximum(1, degree[:, None]) - vertices
    offset *= np.minimum(.2, .35 / np.maximum(.001, np.linalg.norm(offset, axis=1)))[:, None]
    normal = normals / np.maximum(.001, np.linalg.norm(normals, axis=1, keepdims=True))
    start = np.ascontiguousarray(vertices + offset + .09*normal, dtype='f4')
    up = np.tile([0., 1., 0.], (len(start), 1))
    up[abs(normal[:, 1]) > .95] = [1., 0., 0.]
    tangent = np.cross(up, normal)
    tangent /= np.maximum(.001, np.linalg.norm(tangent, axis=1, keepdims=True))
    bitangent = np.cross(normal, tangent)
    blocked = np.zeros(len(start))
    total = np.zeros(len(start))
    for i in range(96):
        radius = np.sqrt((i + .5)/96)
        angle = i * np.pi * (3 - np.sqrt(5))
        direction = normal*np.sqrt(1-radius**2) + radius*(np.cos(angle)*tangent + np.sin(angle)*bitangent)
        distance = scene.run(start, np.ascontiguousarray(direction, dtype='f4'), query='DISTANCE')
        # Open sky contributes more than ground bounce. Neighbouring wings occlude light across the courts.
        weight = .28 + .72*np.clip(direction[:, 1], 0, 1)
        blocked += weight * (1 - np.minimum(distance / 70, 1)**2)
        total += weight
    return np.rint(65535 * (1 - .85*blocked / total)).astype('<u2')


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
        vertices = accessor(doc, blocks, position)
        triangles = np.ascontiguousarray(accessor(doc, blocks, part['indices']).reshape(-1, 3), dtype='i4')
        geometry.append(TriangleMesh(scene, np.ascontiguousarray(vertices), triangles))
        receivers.setdefault((position, attrs['NORMAL']), []).append(triangles)
    fields = {}
    for (pos, norm), triangles in receivers.items():
        fields[str(pos)] = courtyard_visibility(scene, accessor(doc, blocks, pos),
                                               accessor(doc, blocks, norm), np.concatenate(triangles))
    survey = {'source': SOURCE, 'label': 'Costa Rhu', 'primitives': {
        f'0/{i}': str(p['attributes']['POSITION']) for i, p in enumerate(pieces)}}
    shaded = import_module('bake-district-skylight').bake(raw, survey, fields)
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
