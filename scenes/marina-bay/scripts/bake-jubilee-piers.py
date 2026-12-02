"""Fit the Jubilee Bridge pier shafts and their waterline to COX's daylight photographs."""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from trimesh import Trimesh
from trimesh.ray.ray_pyembree import RayMeshIntersector

from facade_atlas import glb_blocks

ROOT = Path(__file__).resolve().parents[1]
SOURCE = '868a6d4982f3f2eb78d8b1ad11f4ea116c966f5c1472c5fd6ce5002e094725c4'
ENTITY = 'bay.jubilee-bridge'


def fit(raw):
    doc, _ = glb_blocks(raw)
    output = bytearray(raw)
    binary = 28 + struct.unpack_from('<I', raw, 12)[0]

    def attribute(index):
        field = doc['accessors'][index]
        view = doc['bufferViews'][field['bufferView']]
        dtype = np.dtype({5122: '<i2', 5123: '<u2', 5121: 'u1'}[field['componentType']])
        width = {'VEC3': 3, 'SCALAR': 1}[field['type']]
        return np.ndarray((field['count'], width), dtype, output,
                          binary + view.get('byteOffset', 0) + field.get('byteOffset', 0),
                          (view.get('byteStride', width * dtype.itemsize), dtype.itemsize))

    node, primitive = next((node, prim) for node in doc['nodes'] if 'mesh' in node
                           for prim in doc['meshes'][node['mesh']]['primitives']
                           if doc['materials'][prim['material']]['name'] == 'Jubilee variable-depth concrete girder')
    attrs = primitive['attributes']
    positions = attribute(attrs['POSITION'])
    normals = attribute(attrs['NORMAL'])
    colours = attribute(attrs['COLOR_0'])
    faces = attribute(primitive['indices']).reshape(-1, 3)
    xyz = positions * np.array(node['scale']) + node['translation']
    unique, inverse = np.unique(xyz, axis=0, return_inverse=True)
    welded = inverse[faces]
    edges = coo_matrix((np.ones(welded.size), (welded.ravel(), np.roll(welded, 1, axis=1).ravel())),
                       (len(unique), len(unique)))
    _, labels = connected_components(edges, directed=False)
    component = labels[inverse]
    face_component = component[faces[:, 0]]
    deck = component[np.argmax(xyz[:, 1])]
    soffit = RayMeshIntersector(Trimesh(xyz, faces[face_component == deck], process=False))
    piers = []
    for k in np.unique(component):
        members = faces[face_component == k]
        group = np.unique(members)
        points = xyz[group]
        if points[:, 1].min() > .05 or not 3.9 < np.ptp(points[:, 1]) < 4.5:
            continue
        piers.append(k)
        origin = (points.min(axis=0) + points.max(axis=0)) / 2
        near = xyz[(component == deck) & (np.linalg.norm((xyz - origin)[:, [0, 2]], axis=1) < 12)]
        _, _, axes = np.linalg.svd(near[:, [0, 2]] - near[:, [0, 2]].mean(axis=0), full_matrices=False)
        along = axes[0]
        frame = np.stack((along, [along[1], -along[0]]))
        # Ratios estimated from the two daylight approaches in the architect's project photographs.
        stretch = frame.T @ np.diag([1.95, 1.52]) @ frame
        coords = points.copy()
        coords[:, [0, 2]] = (coords[:, [0, 2]] - origin[[0, 2]]) @ stretch + origin[[0, 2]]
        rim = coords[:, 1] > 3.85
        xz = coords[rim][:, [0, 2]]
        starts = np.column_stack((xz[:, 0], np.full(len(xz), -1), xz[:, 1]))
        hits, rows, _ = soffit.intersects_location(starts, np.tile([0, 1, 0], (len(starts), 1)), multiple_hits=False)
        if len(rows) != len(starts):
            raise ValueError('Pier extends beyond the measured girder')
        coords[np.flatnonzero(rim)[rows], 1] = hits[:, 1] + .035
        positions[group] = np.rint((coords - node['translation']) / node['scale']).astype(positions.dtype)

        geometric = np.cross(xyz[members[:, 1]] - xyz[members[:, 0]], xyz[members[:, 2]] - xyz[members[:, 0]])
        vertical = geometric[:, 1] / np.maximum(np.linalg.norm(geometric, axis=1), 1e-10)
        caps = np.abs(vertical) > .95
        side = np.unique(members[~caps])
        if np.intersect1d(members[caps], side).size:
            raise ValueError('Expected the hard edge between shaft and cap')
        direction = normals[side].astype(float)
        direction[:, 1] = 0
        direction[:, [0, 2]] = direction[:, [0, 2]] @ np.linalg.inv(stretch)
        direction /= np.linalg.norm(direction, axis=1)[:, None]
        normals[side] = np.rint(511 * direction)
        normals[np.unique(members[vertical > .95])] = [0, 511, 0]
        normals[np.unique(members[vertical < -.95])] = [0, -511, 0]
        wet = np.clip((1.48 - coords[:, 1]) / .44, 0, 1)
        colours[group] = np.rint(colours[group] * (1 - wet[:, None] * [.24, .29, .37]))
    if len(piers) != 2:
        raise ValueError('Expected two supports below the deck')
    return output


def bake():
    assets = ROOT / 'assets'
    source = (assets / (SOURCE + '.glb')).read_bytes()
    if hashlib.sha256(source).hexdigest() != SOURCE:
        raise ValueError('Expected the bridge model with the registered wetting gradient')
    raw = fit(source)
    digest = hashlib.sha256(raw).hexdigest()
    catalog = ROOT / 'build/streetscape.json'
    entries = json.loads(catalog.read_bytes())
    pier = next(e for e in entries if e['entityId'] == ENTITY)
    if pier['assetHash'] not in (SOURCE, digest):
        raise ValueError('Bridge geometry has changed')
    (assets / (digest + '.glb')).write_bytes(raw)
    pier['assetHash'] = digest
    catalog.write_text(json.dumps(entries, ensure_ascii=False, indent=2) + '\n')
    print(digest)


if __name__ == '__main__':
    bake()
