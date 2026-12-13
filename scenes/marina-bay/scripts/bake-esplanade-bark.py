"""Transfer scanned bark onto the UV charts of the simplified park trunks."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, map_coordinates
from scipy.spatial import cKDTree
import trimesh
import xatlas
from facade_atlas import glb_blocks, pack_glb

DTYPES = {5120: 'i1', 5121: 'u1', 5122: '<i2', 5123: '<u2', 5125: '<u4', 5126: '<f4'}
WIDTH = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def attribute(doc, blocks, index):
    a = doc['accessors'][index]
    view = doc['bufferViews'][a['bufferView']]
    dtype = np.dtype(DTYPES[a['componentType']])
    width = WIDTH[a['type']]
    return np.ndarray((a['count'], width), dtype, blocks[a['bufferView']], a.get('byteOffset', 0),
                      (view.get('byteStride', width * dtype.itemsize), dtype.itemsize))


def read_scan(folder, name):
    doc = json.loads((folder / (name + '_1k.gltf')).read_bytes())
    binary = (folder / doc['buffers'][0]['uri']).read_bytes()
    blocks = [binary[v.get('byteOffset', 0):v.get('byteOffset', 0) + v['byteLength']] for v in doc['bufferViews']]
    q = next(q for q in doc['meshes'][0]['primitives'] if doc['materials'][q['material']]['name'] in (name, name + '_trunk'))
    info = doc['materials'][q['material']]['pbrMetallicRoughness']['baseColorTexture']
    t = info.get('extensions', {}).get('KHR_texture_transform', {})
    uv = attribute(doc, blocks, q['attributes']['TEXCOORD_0']) * t.get('scale', [1, 1]) + t.get('offset', [0, 0])
    uv, vertices, inverse = np.unique(uv, axis=0, return_index=True, return_inverse=True)
    pos = attribute(doc, blocks, q['attributes']['POSITION']).astype(float)
    if not np.array_equal(pos[vertices][inverse], pos):
        raise ValueError('Source UV reused at different positions')
    faces = inverse[attribute(doc, blocks, q['indices']).reshape(-1, 3)]
    _, keep = np.unique(np.sort(faces, axis=1), axis=0, return_index=True)
    texture = doc['images'][doc['textures'][info['index']]['source']]['uri']
    return pos[vertices], faces[keep], uv, np.asarray(Image.open(folder / texture).convert('RGB'))


def scan_indices(doc, blocks, prim, tree):
    material = doc['materials'][prim['material']]
    tex = material['pbrMetallicRoughness']['baseColorTexture']
    transform = tex['extensions']['KHR_texture_transform']
    uv = attribute(doc, blocks, prim['attributes']['TEXCOORD_0']) / 65535
    error, index = tree.query(uv * transform['scale'] + transform['offset'])
    if error.max() > .00006:
        raise ValueError('A park trunk vertex does not match the scan')
    return index


def make_charts(pos, faces):
    source, compact = np.unique(faces, return_inverse=True)
    atlas = xatlas.Atlas()
    atlas.add_mesh(pos[source].astype('f4'), compact.reshape(-1, 3).astype('u4'))
    pack = xatlas.PackOptions()
    pack.resolution = 1280
    pack.padding = 6
    pack.blockAlign = True
    atlas.generate(pack_options=pack)
    remap, triangles, uv = atlas[0]
    if atlas.atlas_count != 1 or not np.array_equal(source[remap[triangles]], faces):
        raise ValueError('Expected one chart set in the source face order')
    return uv[triangles], (atlas.height, atlas.width)


def raster_samples(chart_uv, faces, pos, size):
    h, w = size
    for corners, ids in zip(chart_uv, faces):
        triangle = corners * [w, h] - .5
        x0, y0 = np.maximum(np.ceil(triangle.min(axis=0)).astype(int), 0)
        x1, y1 = np.minimum(np.floor(triangle.max(axis=0)).astype(int) + 1, [w, h])
        yy, xx = np.mgrid[y0:y1, x0:x1]
        axes = triangle[1:] - triangle[0]
        if abs(np.linalg.det(axes)) < 1e-9:
            continue
        weights = (np.stack((xx, yy), axis=-1) - triangle[0]) @ np.linalg.inv(axes)
        weights = np.dstack((1 - weights.sum(axis=2), weights))
        inside = weights.min(axis=2) >= -1e-7
        yield yy[inside], xx[inside], weights[inside] @ pos[ids]


def scan_colour(points, high_faces, pos, source_uv, texture, tree):
    # Find the nearest surface in source space, then sample only inside its
    # photographic UV triangle. Atlas gutters no longer project over the roots.
    _, candidates = tree.query(points, k=8)
    candidates = high_faces[candidates]
    hit = trimesh.triangles.closest_point(pos[candidates].reshape(-1, 3, 3), np.repeat(points, 8, axis=0))
    hit = hit.reshape(len(points), 8, 3)
    best = np.argmin(np.sum((hit - points[:, None])**2, axis=2), axis=1)
    ii = np.arange(len(points))
    ids = candidates[ii, best]
    bary = trimesh.triangles.points_to_barycentric(pos[ids], hit[ii, best])
    uv = np.einsum('ij,ijk->ik', bary, source_uv[ids])
    yx = (uv * texture.shape[1::-1] - .5)[:, ::-1].T
    return np.column_stack([map_coordinates(ch, yx, order=1, mode='nearest') for ch in texture.transpose(2, 0, 1)])


def transfer(doc, blocks, material, scan):
    pos, source_faces, source_uv, texture = scan
    uv_tree = cKDTree(source_uv)
    prims = [p for mesh in doc['meshes'] for p in mesh['primitives'] if p['material'] == material]
    indices = [scan_indices(doc, blocks, p, uv_tree) for p in prims]
    occurrences = [index[attribute(doc, blocks, p['indices']).reshape(-1, 3)] for p, index in zip(prims, indices)]
    ordered = np.vstack(occurrences)
    _, keep = np.unique(np.sort(ordered, axis=1), axis=0, return_index=True)
    faces = ordered[keep]
    chart_uv, size = make_charts(pos, faces)
    yy, xx, points = [np.concatenate(v) for v in zip(*raster_samples(chart_uv, faces, pos, size))]
    fine = pos[source_faces]
    valid = np.linalg.norm(np.cross(fine[:, 1] - fine[:, 0], fine[:, 2] - fine[:, 0]), axis=1) > 1e-10
    fine_tree = cKDTree(fine[valid].mean(axis=1))
    source_faces = source_faces[valid]
    pixels = np.zeros((*size, 3), dtype='u1')
    for i in range(0, len(points), 8192):
        section = slice(i, i + 8192)
        pixels[yy[section], xx[section]] = scan_colour(points[section], source_faces, pos, source_uv, texture, fine_tree)
    gutter = np.ones(size, bool)
    gutter[yy, xx] = False
    neighbours = distance_transform_edt(gutter, return_distances=False, return_indices=True)
    encoded = io.BytesIO()
    Image.fromarray(pixels[tuple(neighbours)]).save(encoded, 'JPEG', quality=90, subsampling=0)
    lookup = {tuple(sorted(face)): dict(zip(face, np.uint16(np.rint(65535*corners)))) for face, corners in zip(faces, chart_uv)}
    return encoded.getvalue(), lookup, uv_tree


def unit_vectors(vectors):
    lengths = np.linalg.norm(vectors, axis=-1, keepdims=True)
    return vectors / np.maximum(lengths, 1e-14)


def branch_normals(positions, indices, original):
    # UV chart boundaries can split a vertex several times at a fork.
    _, welded = np.unique(positions, axis=0, return_inverse=True)
    faces = indices.reshape(-1, 3)
    corners = positions[faces].astype(float)
    face_normals = unit_vectors(np.cross(corners[:, 1] - corners[:, 0],
                                         corners[:, 2] - corners[:, 0]))
    total = np.zeros((welded.max() + 1, 3))
    for i in range(3):
        edge_a = unit_vectors(corners[:, (i + 1) % 3] - corners[:, i])
        edge_b = unit_vectors(corners[:, (i + 2) % 3] - corners[:, i])
        angle = np.arccos(np.clip((edge_a * edge_b).sum(axis=1), -1, 1))
        np.add.at(total, welded[faces[:, i]], angle[:, None] * face_normals)
    normals = unit_vectors(total[welded])
    usable = np.linalg.norm(normals, axis=1) > 0.5
    result = original.copy()
    result[usable] = np.rint(normals[usable] * np.iinfo(original.dtype).max)
    return result


def write_model(raw, maps):
    doc, blocks = glb_blocks(raw)
    arrays = {}
    for i, material in enumerate(doc['materials']):
        if 'bark' not in material['name']:
            continue
        name = material['name'].split()[0]
        atlas, lookup, tree = maps[name]
        tex = material['pbrMetallicRoughness']['baseColorTexture']
        image = doc['images'][doc['textures'][tex['index']]['source']]
        image['mimeType'] = 'image/jpeg'
        blocks[image['bufferView']] = atlas
        for prim in [p for m in doc['meshes'] for p in m['primitives'] if p['material'] == i]:
            indices = scan_indices(doc, blocks, prim, tree)
            old = attribute(doc, blocks, prim['indices']).reshape(-1, 3)
            corners = np.asarray([[lookup[tuple(sorted(f))][k] for k in f] for f in indices[old]]).reshape(-1, 2)
            unique, inverse = np.unique(np.column_stack((old.ravel(), corners)), axis=0, return_inverse=True)
            if len(unique) > 65535:
                raise ValueError('Section exceeds 16-bit vertex range')
            for attr, index in prim['attributes'].items():
                arrays[index] = unique[:, 1:].astype('<u2') if attr == 'TEXCOORD_0' else attribute(doc, blocks, index)[unique[:, 0]]
            arrays[prim['indices']] = inverse.reshape(-1, 1).astype(attribute(doc, blocks, prim['indices']).dtype)
            if name == 'jacaranda_tree':
                attrs = prim['attributes']
                arrays[attrs['NORMAL']] = branch_normals(
                    arrays[attrs['POSITION']], arrays[prim['indices']], arrays[attrs['NORMAL']]
                )
        tex.pop('extensions')
    # The quantised stand shares interleaved views across its primitives.
    # Repack each accessor once and discard the superseded vertex rows.
    views, packed = [], []
    for image in doc['images']:
        packed.append(blocks[image['bufferView']])
        image['bufferView'] = len(views)
        views.append({'buffer': 0})
    for i, a in enumerate(doc['accessors']):
        data = arrays[i] if i in arrays else attribute(doc, blocks, i)
        target = doc['bufferViews'][a['bufferView']]['target']
        view = {'buffer': 0, 'target': target}
        raw_bytes = np.ascontiguousarray(data).view('u1').reshape(len(data), -1)
        if target == 34962 and raw_bytes.shape[1] % 4:
            raw_bytes = np.pad(raw_bytes, ((0, 0), (0, -raw_bytes.shape[1] % 4)))
            view['byteStride'] = raw_bytes.shape[1]
        packed.append(raw_bytes.tobytes())
        a.update(count=len(data), bufferView=len(views), byteOffset=0)
        for key, values in [('min', np.min), ('max', np.max)]:
            if key in a:
                a[key] = values(data, axis=0).tolist()
        views.append(view)
    doc['bufferViews'] = views
    return pack_glb(doc, packed)

def bake(folders):
    root = Path(__file__).resolve().parents[1]
    source = json.loads((root / 'references/esplanade-bark.json').read_bytes())
    assets = root / 'assets'
    catalog_path = root / 'build/streetscape.json'
    catalog = json.loads(catalog_path.read_bytes())
    maps = {}
    for name, scan in source['scans'].items():
        for filename, expected in scan['files'].items():
            if hashlib.sha256((folders[name] / filename).read_bytes()).hexdigest() != expected:
                raise ValueError(f'Unexpected source file {filename}')
    for entity_id, model in source['models'].items():
        entity = next(row for row in catalog if row['entityId'] == entity_id)
        if entity['assetHash'] not in model.values():
            raise ValueError(f'{entity_id} no longer uses the surveyed model')
        raw = (assets / (model['source'] + '.glb')).read_bytes()
        if hashlib.sha256(raw).hexdigest() != model['source']:
            raise ValueError(f'Unexpected tree geometry for {entity_id}')
        doc, blocks = glb_blocks(raw)
        for i, material in enumerate(doc['materials']):
            name = material['name'].split()[0]
            if name in folders and name not in maps:
                maps[name] = transfer(doc, blocks, i, read_scan(folders[name], name))
        out = write_model(raw, maps)
        digest = hashlib.sha256(out).hexdigest()
        (assets / (digest + '.glb')).write_bytes(out)
        model['output'] = entity['assetHash'] = digest
    catalog_path.write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + '\n')
    (root / 'references/esplanade-bark.json').write_text(json.dumps(source, indent=2) + '\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--jacaranda', type=Path, required=True, help='Extracted Poly Haven Jacaranda Tree 1k glTF')
    parser.add_argument('--island', type=Path, required=True, help='Extracted Poly Haven Island Tree 01 1k glTF')
    args = parser.parse_args()
    bake({'jacaranda_tree': args.jacaranda, 'island_tree_01': args.island})
