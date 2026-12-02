"""Unwrap the upright glass around both conservatories in metres."""
import hashlib
import io
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image

from facade_atlas import accessor, glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "b66de5534256dc9d9d64157011e507441af6c745b3026310357b3eb2689b1dbf"


def pane_tile():
    # Six bays by four courses. The dark gasket and the lighter metal cap
    # share a periodic edge so filtering can cross texture boundaries.
    v, u = (np.indices((512, 768)) + .5) / 128
    ix, iy = np.floor(u).astype(int), np.floor(v).astype(int)
    x, y = u % 1, v % 1
    distance = np.minimum(np.minimum(x, 1-x) * 2.55, np.minimum(y, 1-y) * 2.20)
    variation = np.random.default_rng(801).normal(0, 3.0, (4, 6))[iy, ix]
    interior = .5 + .5 * np.cos(2*np.pi*(u/6 + .12*np.sin(2*np.pi*v/4)))
    glass = np.array([60., 81., 83.]) + (variation + 10*interior + 2.5*y)[..., None]
    # Framing seen through the glass has lower contrast than the outer mullions.
    diagonal = np.abs((x + np.where(ix%2, y, 1-y) + .5) % 1 - .5)
    glass -= 7 * np.maximum(0, 1-diagonal/.065)[..., None]
    glass[distance < .052] = [46, 54, 55]
    glass[distance < .029] = [139, 150, 147]
    encoded = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(np.rint(glass), 0, 255))).save(encoded, 'PNG', optimize=True)
    return encoded.getvalue()


def glazing_normals(positions, indices):
    # The source shares vertex normals across the gutter, walls and adjacent roof planes.
    # Weld the UV seams for lighting, retaining the crease where two planes turn sharply.
    vertices = positions[indices].astype(float)
    edges = np.roll(vertices, -1, axis=1)-vertices
    edges /= np.maximum(np.linalg.norm(edges, axis=2)[..., None], 1e-12)
    planes = np.cross(edges[:,0],-edges[:,2])
    planes /= np.maximum(np.linalg.norm(planes,axis=1)[:,None],1e-12)
    corner_angle = np.arccos(np.clip((-np.roll(edges,1,axis=1)*edges).sum(2),-1,1))
    _, welded = np.unique(np.round(positions,3),axis=0,return_inverse=True)
    groups = {}
    for f, ids in enumerate(welded[indices]):
        for k, key in enumerate(ids):
            groups.setdefault(key,[]).append((f,corner_angle[f,k]))
    out = np.empty_like(vertices)
    for f, ids in enumerate(welded[indices]):
        for k, key in enumerate(ids):
            weighted = sum((weight*planes[other] for other,weight in groups[key]
                            if planes[other]@planes[f]>.83),start=np.zeros(3))
            out[f,k] = weighted/max(np.linalg.norm(weighted),1e-12)
    return out


def shell_atlas(positions, indices, source_uv, source_image):
    import xatlas
    from scipy.ndimage import distance_transform_edt, map_coordinates

    # Pack the existing surface without changing its silhouette. Every upright face
    # gets actual image area even where the original plan projection collapsed.
    atlas = xatlas.Atlas()
    atlas.add_mesh(positions.copy(), indices.astype(np.uint32))
    packing = xatlas.PackOptions()
    packing.resolution = 2048
    packing.padding = 4
    atlas.generate(pack_options=packing)
    mapping, triangles, uv = atlas[0]
    scale = min(1.0, 2048 / max(atlas.width, atlas.height))
    width, height = round(atlas.width * scale), round(atlas.height * scale)
    pixels = np.zeros((height, width, 3), dtype=np.uint8)
    covered = np.zeros((height, width), bool)
    corners = uv[triangles] * [width, height]
    model = positions[mapping]
    original_uv = source_uv[mapping]
    points = positions[np.unique(indices), :][:, [0,2]]
    _, axes = np.linalg.eigh(np.cov(points.T))
    plan = points @ axes
    centre = (plan.min(0)+plan.max(0))*.5
    radii = np.ptp(plan, axis=0)*.5
    floor = positions[:,1].min()
    scan = np.array(source_image.convert('RGB'),dtype=float)
    pane_image = Image.open(io.BytesIO(pane_tile()))
    tile = np.array(pane_image,dtype=float)
    curve_angles = np.linspace(0,2*np.pi,1025)
    arc = np.column_stack([np.cos(curve_angles),np.sin(curve_angles)])*radii
    arc = np.r_[0,np.cumsum(np.linalg.norm(np.diff(arc,axis=0),axis=1))]
    # Smooth the slope field over coincident survey vertices, including UV seams.
    face = positions[indices]
    cross = np.cross(face[:,1]-face[:,0],face[:,2]-face[:,0])
    lengths = np.linalg.norm(cross,axis=1)
    _, weld = np.unique(np.round(positions,3),axis=0,return_inverse=True)
    width_sum = np.zeros(weld.max()+1)
    up_sum = np.zeros_like(width_sum)
    for corner in indices.T:
        np.add.at(up_sum,weld[corner],np.abs(cross[:,1]))
        np.add.at(width_sum,weld[corner],lengths)
    slope = (up_sum/np.maximum(width_sum,1e-8))[weld[mapping]]
    def sample(image, coordinates, mode):
        h,w = image.shape[:2]
        xy = np.array([coordinates[:,1]*h-.5,coordinates[:,0]*w-.5])
        return np.column_stack([map_coordinates(channel,xy,order=1,mode=mode) for channel in image.transpose(2,0,1)])
    for face_ids, chart in zip(triangles,corners):
        low = np.maximum(0,np.floor(chart.min(0)).astype(int))
        high = np.minimum([width-1,height-1],np.ceil(chart.max(0)).astype(int))
        x,y = np.meshgrid(np.arange(low[0],high[0]+1),np.arange(low[1],high[1]+1))
        matrix = np.column_stack([chart[1]-chart[0],chart[2]-chart[0]])
        if abs(np.linalg.det(matrix)) < 1e-8:
            continue
        bary = (np.column_stack((x.ravel()+.5,y.ravel()+.5))-chart[0]) @ np.linalg.inv(matrix).T
        weights = np.column_stack((1-bary.sum(1),bary))
        inside = (weights>=0).all(1)
        weights=weights[inside]
        if not len(weights):
            continue
        xyz=weights @ model[face_ids]
        planar = (xyz[:,[0,2]] @ axes-centre)
        angle = np.arctan2(planar[:,1]/radii[1],planar[:,0]/radii[0])%(2*np.pi)
        wall_uv = np.column_stack([np.interp(angle,curve_angles,arc)/arc[-1]*round(arc[-1]/15.3),-(xyz[:,1]-floor)/8.8])
        wall = sample(tile,wall_uv,'grid-wrap')
        roof_uv = np.column_stack([planar[:,1]/15.3,planar[:,0]/8.8])
        roof_grid = sample(tile,roof_uv,'grid-wrap')
        old = sample(scan,weights@original_uv[face_ids],'nearest')
        up = np.clip(((weights@slope[face_ids])-.16)/.62,0,1)
        mix = (up*up*(3-2*up))[:,None]
        # Keep the broad colour of the roof, with the pane rhythm legible on the slopes.
        roof = .58*old + .42*roof_grid
        paint = wall*(1-mix)+roof*mix
        yy,xx=y.ravel()[inside],x.ravel()[inside]
        pixels[yy,xx]=np.uint8(np.rint(np.clip(paint,0,255)))
        covered[yy,xx]=True
    distance, near = distance_transform_edt(~covered,return_indices=True)
    gutter=(~covered)&(distance<8)
    pixels[gutter]=pixels[near[0][gutter],near[1][gutter]]
    stream=io.BytesIO()
    Image.fromarray(pixels).save(stream,'JPEG',quality=91,subsampling=0)
    return mapping,triangles,uv,stream.getvalue()


def bake():
    original = (ROOT/'assets'/f'{SOURCE}.glb').read_bytes()
    doc, blocks = glb_blocks(original)
    data = original[28 + struct.unpack_from('<I', original, 12)[0]:]

    def append_view(raw, target=None):
        view = dict(buffer=0, byteLength=len(raw))
        if target:
            view['target'] = target
        doc['bufferViews'].append(view)
        blocks.append(raw)
        return len(doc['bufferViews'])-1

    def attribute(values, kind):
        indices = kind == 'SCALAR'
        values = np.ascontiguousarray(values, dtype='<u2' if indices else '<f4')
        info = dict(bufferView=append_view(values.tobytes(), 34963 if indices else 34962),
                    componentType=5123 if indices else 5126, count=len(values), type=kind)
        info.update(min=values.reshape(len(values), -1).min(0).tolist(),
                    max=values.reshape(len(values), -1).max(0).tolist())
        doc['accessors'].append(info)
        return len(doc['accessors'])-1

    for mesh in doc['meshes']:
        glass = mesh['primitives'][0]
        attrs = glass['attributes']
        positions = accessor(doc, data, attrs['POSITION'])
        source_uv = accessor(doc, data, attrs['TEXCOORD_0'])
        indices = accessor(doc, data, glass['indices']).reshape(-1,3)
        material = doc['materials'][glass['material']]['pbrMetallicRoughness']
        texture = doc['textures'][material['baseColorTexture']['index']]
        image = doc['images'][texture['source']]
        original_image = Image.open(io.BytesIO(blocks[image['bufferView']]))
        mapping, triangles, uv, glazing = shell_atlas(positions,indices,source_uv,original_image)
        blocks[image['bufferView']] = glazing
        # xatlas preserves triangle order. Verify that order before expanding the
        # chart corners so each side of a sharp fold can carry its own normal.
        assert np.array_equal(positions[mapping[triangles]], positions[indices])
        corner_normals = glazing_normals(positions, indices)
        corners = np.column_stack([positions[indices].reshape(-1,3),
                                   corner_normals.reshape(-1,3), uv[triangles].reshape(-1,2)])
        unique, back = np.unique(corners.astype('<f4'),axis=0,return_inverse=True)
        glass['attributes'] = dict(POSITION=attribute(unique[:,:3],'VEC3'),
                                   NORMAL=attribute(unique[:,3:6],'VEC3'),
                                   TEXCOORD_0=attribute(unique[:,6:],'VEC2'))
        glass['indices'] = attribute(back.ravel(),'SCALAR')
        material.update(roughnessFactor=.41,metallicFactor=.04)
    raw = pack_glb(doc, blocks)
    digest = hashlib.sha256(raw).hexdigest()
    (ROOT/'assets'/f'{digest}.glb').write_bytes(raw)
    return digest


if __name__ == '__main__':
    print(bake())
