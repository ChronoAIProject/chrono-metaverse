"""Bake the twin carriageways of the Benjamin Sheares Bridge into the bay scene."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString

from bridge_geometry import SurfaceBatch
from facade_atlas import glb_blocks, pack_glb
from marina_centre_flyovers import Ramp, strip

ROOT = Path(__file__).resolve().parents[1]


def pier(batch, ramp, station):
    bottom = ramp.position(station, above=-.18, on_ground=True)
    deck = ramp.position(station, above=-2.12)
    if deck[1] - bottom[1] < 2:
        return
    across = ramp.position(station, 1) - ramp.position(station)
    across[1] = 0
    along = np.array([-across[2], 0, across[0]])
    for sign in (-1, 1):
        ends = [bottom + across * sign * 1.6, deck + across * sign * 4.1]
        rings = [center + x * along * 1.3 + z * across * .86 for center in ends
                 for x, z in [(-1, -1), (1, -1), (1, 1), (-1, 1)]]
        for i in range(4):
            j = (i + 1) % 4
            points = np.array([rings[i], rings[j], rings[j + 4], rings[i + 4]])
            faces = np.array([[0, 1, 2], [0, 2, 3]])
            outward = (points[:2].mean(axis=0) - ends[0])
            if np.dot(np.cross(points[1]-points[0], points[2]-points[0]), outward) < 0:
                faces = faces[:, ::-1]
            batch.add(points, faces)


def carriageway(record, project, ground, datum, batches):
    segments = [dict(coordinates=row['lonLat'], lanes=row['lanes']) for row in record['segments']]
    length = sum(LineString([project(p) for p in row['coordinates']]).length for row in segments)
    ramp = Ramp(dict(segments=segments, start=0, end=length, profile=record['heightProfile'],
                     groundTones=[]), project, ground, datum)
    stations = np.unique(np.r_[np.arange(0, length, 6), ramp.chain, length])
    stations = stations[np.r_[np.diff(stations) > .001, True]]
    deck, concrete, paint = batches
    lanes = ramp.lane_count(stations)
    half = lanes * 3.28 / 2 + .83
    uv = np.stack([np.c_[sign * half / 3.2, stations / 3.2] for sign in [-1, 1]], axis=1)
    strip(deck, ramp.position(stations, -half), ramp.position(stations, half), uv=uv.reshape(-1, 2))
    height = ramp.height(stations)
    depth = np.minimum(2.16, height + .04)
    wall = np.minimum(.84, height)
    section = [(-half, 0), (-half, wall), (-half-.28, wall), (-half-.28, -.38*depth),
               (-half+1.4, -depth), (half-1.4, -depth), (half+.28, -.38*depth),
               (half+.28, wall), (half, wall), (half, 0)]
    for (left, h0), (right, h1) in zip(section, section[1:]):
        strip(concrete, ramp.position(stations, left, h0), ramp.position(stations, right, h1),
              reverse=True)
    for side in (-1, 1):
        edge = side * (half - .35)
        strip(paint, ramp.position(stations, edge-.07, .018), ramp.position(stations, edge+.07, .018))
    for start in np.arange(1, length-3, 9):
        dash = np.array([start, start+3])
        count = ramp.lane_count(dash)
        for lane in range(1, int(np.floor(count.min()))):
            offset = (lane - count/2) * 3.28
            strip(paint, ramp.position(dash, offset-.07, .018), ramp.position(dash, offset+.07, .018))
    for support in record['supports']:
        pier(concrete, ramp, support['station'])


def bake():
    survey = json.loads((ROOT/'references/sheares-bridge.json').read_text())
    donor = (ROOT/'assets'/(survey['sourceAsset']+'.glb')).read_bytes()
    if hashlib.sha256(donor).hexdigest() != survey['sourceAsset']:
        raise ValueError('Unexpected Bayfront bridge material source')
    source, buffers = glb_blocks(donor)
    names = ['Bayfront asphalt', 'Deck and pier concrete', 'Lane markings']
    materials = [deepcopy(next(m for m in source['materials'] if m['name'] == name)) for name in names]
    blocks, images, textures = [], [], []
    for material in materials:
        pbr = material['pbrMetallicRoughness']
        for slot in [pbr.get('baseColorTexture'), pbr.get('metallicRoughnessTexture'), material.get('normalTexture')]:
            if slot is None:
                continue
            image = source['images'][source['textures'][slot['index']]['source']]
            slot.pop('extensions', None)  # The donor uses quantized UVs. Ours are already in scan repeats.
            slot['index'] = len(textures)
            textures.append(dict(source=len(images)))
            images.append(dict(mimeType=image['mimeType'], bufferView=len(blocks)))
            blocks.append(buffers[image['bufferView']])
    angle = np.deg2rad(survey['heading'])
    basis = np.array([[-np.cos(angle), np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    crs = f"+proj=aeqd +lat_0={survey['latitude']} +lon_0={survey['longitude']} +datum=WGS84 +units=m"
    transformer = Transformer.from_crs(4326, crs, always_xy=True)
    origin = np.array(survey['originXZ'])

    def project(ll):
        return np.array(transformer.transform(*ll)) @ basis + origin

    batches = [SurfaceBatch(name, [255]*4, 0, 1) for name in names]
    for record in survey['carriageways']:
        carriageway(record, project, survey['groundOriginY'], origin, batches)
    # Use the existing finish projection for sides, soffits and angled supports.
    batches[1].finish, batches[1].repeat = 'concrete', 2.6
    meshes = [batch.mesh() for batch in batches]
    points = np.concatenate([m.vertices for m in meshes])
    low, high = points.min(axis=0), points.max(axis=0)
    pivot = (low+high)/2
    pivot[1] = low[1]
    accessors, primitives = [], []

    def add(array, kind, *, position=False):
        data = np.ascontiguousarray(array)
        field = dict(bufferView=len(blocks), componentType=5126 if data.dtype.kind == 'f' else 5123,
                     type=kind, count=len(data))
        if position:
            field.update(min=data.min(axis=0).tolist(), max=data.max(axis=0).tolist())
        accessors.append(field)
        blocks.append(data.tobytes())
        return len(accessors)-1

    for idx, mesh in enumerate(meshes):
        if len(mesh.vertices) > 65535:
            raise ValueError('Carriageway surface exceeds uint16 index range')
        uv = mesh.visual.uv.copy()
        uv[:, 1] = 1-uv[:, 1]
        attrs = dict(POSITION=add((mesh.vertices-pivot).astype('<f4'), 'VEC3', position=True),
                     NORMAL=add(mesh.vertex_normals.astype('<f4'), 'VEC3'),
                     TEXCOORD_0=add(uv.astype('<f4'), 'VEC2'))
        faces = add(mesh.faces.ravel().astype('<u2'), 'SCALAR')
        primitives.append(dict(attributes=attrs, indices=faces, material=idx))
    doc = dict(asset=dict(version='2.0'), scene=0, scenes=[dict(nodes=[0])], nodes=[dict(mesh=0)],
               meshes=[dict(name='Benjamin Sheares Bridge', primitives=primitives)], materials=materials,
               textures=textures, images=images, accessors=accessors, bufferViews=[dict(buffer=0) for _ in blocks],
               buffers=[{}])
    content = pack_glb(doc, blocks)
    digest = hashlib.sha256(content).hexdigest()
    (ROOT/'assets'/(digest+'.glb')).write_bytes(content)
    entity = dict(entityId='bay.benjamin-sheares-bridge', kind='structure', layer='ext',
                  regionId='marina-bay-exterior', label='滨海湾 · 薛尔思桥', assetHash=digest,
                  bounds=dict(min=low.tolist(), max=high.tolist()), material=dict(shading='albedo'),
                  props=dict(background=True, attribution=survey['attribution'], survey=survey['method']))
    (ROOT/'build/sheares-bridge.json').write_text(json.dumps(entity, ensure_ascii=False, indent=2)+'\n')
    return digest


if __name__ == '__main__':
    print(bake())
