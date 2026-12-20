"""Bake the distant public walkway across the Marina Reservoir outlet."""
import hashlib
import json
from pathlib import Path

import numpy as np
from pyproj import Transformer

from facade_atlas import pack_glb


ROOT = Path(__file__).resolve().parents[1]


def path_frame(survey):
    ref = survey['reference']
    local = f"+proj=aeqd +lon_0={ref['longitude']} +lat_0={ref['latitude']} +datum=WGS84 +units=m"
    projection = Transformer.from_crs(4326, local, always_xy=True)
    angle = np.deg2rad(ref['heading'])
    rotation = np.array([[-np.cos(angle), np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    path = np.column_stack(projection.transform(*np.asarray(survey['lonLat']).T))
    path = path @ rotation + np.array(ref['origin'])[[0, 2]]
    distance = np.r_[0, np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]
    stations = np.unique(np.r_[distance, 14, distance[-1] - 22])
    center = np.column_stack([np.interp(stations, distance, axis) for axis in path.T])
    tangent = np.diff(center, axis=0)
    tangent /= np.linalg.norm(tangent, axis=1)[:, None]
    normals = np.column_stack((tangent[:, 1], -tangent[:, 0]))
    bisectors = np.vstack((normals[0], normals[:-1] + normals[1:], normals[-1]))
    bisectors /= np.sum(bisectors * np.vstack((normals, normals[-1])), axis=1)[:, None]
    height = np.interp(stations, [0, 14, distance[-1]-22, distance[-1]], [.85, 4.9, 4.9, .85])
    return center, bisectors, height


def bake():
    survey = json.loads((ROOT/'references/reservoir-crossing.json').read_text())
    center, normals, height = path_frame(survey)
    half = survey['widthM'] / 2
    # Clockwise around the visible cross-section. The narrow lip catches the sky
    # and the recessed darker face meets the water between existing map piers.
    section = [(-half, 1, 0), (half, 1, 0), (half, 1, -.45),
               (half-.45, 1, -.55), (half-.45, 0, -.4),
               (-half+.4, 0, -.4), (-half+.4, 1, -.9), (-half, 1, -.75)]
    finishes = [(155,154,147), (181,178,167), (118,117,110), (75,80,79),
                (68,72,70), (75,80,79), (111,114,111), (167,166,158)]
    rings = []
    for offset, scale, above in section:
        xz = center + offset * normals
        rings.append(np.column_stack([xz[:, 0], survey['waterY'] + scale*height + above, xz[:, 1]]))
    vertices, colors, face_normals = [], [], []
    def triangle(a, b, c, color):
        normal = np.cross(b-a, c-a)
        normal /= np.linalg.norm(normal)
        vertices.extend([a,b,c])
        face_normals.extend([normal]*3)
        colors.extend([color]*3)

    for i, (left, color) in enumerate(zip(rings, finishes)):
        right = rings[(i+1) % len(rings)]
        for a, b, c, d in zip(left[:-1], left[1:], right[1:], right[:-1]):
            triangle(a, b, c, color)
            triangle(a, c, d, color)

    for end in (0, -1):
        anchor = (rings[0][end] + rings[1][end]) / 2
        anchor[1] -= .25
        for i, ring in enumerate(rings):
            a, b = ring[end], rings[(i+1) % len(rings)][end]
            if end == -1:
                a, b = b, a
            triangle(anchor, a, b, finishes[0])

    positions = np.array(vertices)
    low, high = positions.min(axis=0), positions.max(axis=0)
    pivot = (low+high)/2
    pivot[1] = low[1]
    pos = (positions-pivot).astype('<f4')
    # glTF vertex colours are linear. All authored swatches are in sRGB.
    srgb = np.array(colors) / 255
    linear = np.where(srgb <= .04045, srgb/12.92, ((srgb+.055)/1.055)**2.4).astype('<f4')
    buffers = [pos.tobytes(), np.array(face_normals, dtype='<f4').tobytes(), linear.tobytes()]
    accessors = [dict(bufferView=i, componentType=5126, type='VEC3', count=len(pos)) for i in range(3)]
    accessors[0].update(min=pos.min(axis=0).tolist(), max=pos.max(axis=0).tolist())
    doc = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0)],
               meshes=[dict(name='Marina Barrage public walkway', primitives=[
                   dict(attributes=dict(POSITION=0, NORMAL=1, COLOR_0=2), material=0)])],
               materials=[dict(name='Reservoir walkway', pbrMetallicRoughness=dict(
                   metallicFactor=0, roughnessFactor=.89))], accessors=accessors,
               bufferViews=[dict(buffer=0) for _ in buffers], buffers=[{}])
    raw = pack_glb(doc, buffers)
    digest = hashlib.sha256(raw).hexdigest()
    assets = ROOT/'assets'
    assets.mkdir(exist_ok=True)
    (assets/(digest+'.glb')).write_bytes(raw)
    entity = dict(entityId='bay.reservoir-outlet-walk', kind='structure', layer='ext',
                  regionId='marina-bay-exterior', label='滨海堤坝 · 跨水步道', assetHash=digest,
                  bounds=dict(min=low.tolist(), max=high.tolist()), material=dict(shading='albedo'),
                  props=dict(background=True, attribution=survey['attribution'], survey=survey['method']))
    (ROOT/'build/reservoir-crossing.json').write_text(json.dumps(entity, ensure_ascii=False, indent=2)+'\n')
    return digest


if __name__ == '__main__':
    print(bake())
