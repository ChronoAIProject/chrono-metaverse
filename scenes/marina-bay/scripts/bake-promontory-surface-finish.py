"""Rebuild the registered grass and granite finishes on the west waterfront."""
import io
import argparse
import hashlib
import json
from pathlib import Path
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates
from facade_atlas import glb_blocks, pack_glb

def bake_grass(raw, bounds, survey, wear):
    doc, data = glb_blocks(raw)
    part = doc['meshes'][0]['primitives'][0]
    mat = doc['materials'][part['material']]['pbrMetallicRoughness']
    def attribute(name, dtype, width):
        acc = doc['accessors'][part['attributes'][name]]
        idx = acc['bufferView']
        data[idx] = bytearray(data[idx])
        stride = doc['bufferViews'][idx]['byteStride']
        return np.ndarray((acc['count'], width), dtype, buffer=data[idx],
                          offset=acc.get('byteOffset', 0), strides=(stride, np.dtype(dtype).itemsize))
    pos = attribute('POSITION', '<u2', 3).astype(float)
    xz = np.asarray(bounds['min'])[[0, 2]] + pos[:, [0, 2]] * doc['nodes'][0]['scale'][0]
    colours = attribute('COLOR_0', np.uint8, 4)
    normals = attribute('NORMAL', '<i2', 3)
    texture = doc['textures'][mat['baseColorTexture']['index']]
    with Image.open(io.BytesIO(data[doc['images'][texture['source']]['bufferView']])) as image:
        rgb = np.asarray(image.convert('RGB'), dtype=float) / 255
    light = np.log2(np.maximum(((rgb + .055) / 1.055)**2.4 @ np.array([.2126, .7152, .0722]), .001))
    # The scan's mottling drives the larger changes in grass coverage; vary its
    # scale and direction so the footprint does not inherit the small tile's repeat.
    field = gaussian_filter(light, 4., mode='wrap') - gaussian_filter(light, 49., mode='wrap')
    field /= max(.01, field.std())
    def sample(points, metres, angle, shift):
        a = np.deg2rad(angle)
        uv = points @ np.array([[np.cos(a), np.sin(a)], [-np.sin(a), np.cos(a)]])
        coord = ((uv / metres + shift) * np.array(field.shape[::-1])).T[::-1]
        return map_coordinates(field, coord, order=1, mode='grid-wrap')
    def cover(points):
        warp = np.column_stack((sample(points, 105., 25., .33), sample(points, 147., -57., .11)))
        points = points + warp * 1.7
        return .66 * sample(points, 66., 32., .42) + .34 * sample(points, 31., -64., .15)
    blades = np.clip(cover(xz), -2.2, 2.2)
    mapped = map_coordinates(wear, ((xz - survey['originXZ']) / survey['metresPerPixel']).T[::-1],
                             order=1, mode='constant')
    # Denser grass is cooler. Exposed straw picks up the warmer existing wear colour.
    colour = colours[:, :3].astype(float) * np.exp2(blades[:, None] * np.array([.16, .24, .15]) +
                 np.maximum(-blades, 0)[:, None] * (.04 + .10 * mapped[:, None]) * np.array([1., -.3, -.7]))
    colours[:, :3] = np.uint8(np.clip(np.rint(colour), 0, 255))
    slope = np.column_stack([cover(xz + axis*.5) - cover(xz - axis*.5) for axis in np.eye(2)])
    new_normals = np.column_stack([-.13*slope[:, 0], np.ones(len(xz)), -.13*slope[:, 1]])
    new_normals /= np.linalg.norm(new_normals, axis=1)[:, None]
    normals[:] = np.rint(new_normals * 32767).astype('<i2')
    return pack_glb(doc, data)



def bake_quay(raw):
    doc, blocks = glb_blocks(raw)
    attrs = doc['meshes'][0]['primitives'][0]['attributes']
    pos_i, col_i, uv_i = [doc['accessors'][attrs[k]]['bufferView'] for k in ('POSITION','COLOR_0','TEXCOORD_0')]
    count = doc['accessors'][attrs['POSITION']]['count']
    positions = np.frombuffer(blocks[pos_i],'<f4').reshape(count,3)
    uv = np.frombuffer(blocks[uv_i],'<f4').reshape(count,2)
    colors = np.frombuffer(blocks[col_i],np.uint8).reshape(count,4).copy()
    s = uv[:,0] * 3.2
    # Each station has ten distinct strips, from the water up over the coping to the land.
    indices = np.arange(count) % 20
    strip = indices//2
    rng = np.random.default_rng(9982)
    def exposure(scale):
        knots = np.arange(-scale, s.max()+2*scale, scale)
        values = rng.uniform(-1,1,len(knots))
        return np.interp(s,knots,values)
    stone = exposure(13) + .45 * exposure(3.9)
    drainage = np.maximum(0, exposure(22) + .2 * exposure(6))
    section = np.array([.67,.64,.72,.82,.87,.96,1.03,.95,.89,.72])[strip]
    tone = section * np.exp2(.27*stone - .46*drainage*np.clip((2-positions[:,1])/1.7,0,1))
    # Darken splash marks low on the wall and the turf-side bed, keeping the dry cap lit.
    damp = np.maximum(np.clip((1.48-positions[:,1])/.9,0,1),np.where(strip==9,.6,0))*drainage
    colour = colors[:,:3]*tone[:,None]*np.exp2(damp[:,None]*np.array([-.25,-.06,-.16]))
    colors[:,:3] = np.rint(np.clip(colour,0,255)).astype(np.uint8)
    blocks[col_i] = colors.tobytes()
    for key,fn in [('min',np.min),('max',np.max)]:
        doc['accessors'][attrs['COLOR_0']][key]=fn(colors,axis=0).tolist()
    return pack_glb(doc,blocks)


def rebuild(scene, assets, output):
    surfaces = json.loads((scene / 'references/promontory-surface-finish.json').read_bytes())['surfaces']
    survey = json.loads((scene / 'references/promontory-turf.json').read_bytes())['wear']
    with Image.open(scene / 'references' / survey['image']) as image:
        wear = np.asarray(image.convert('L'), dtype=float) / 255
    lawn = json.loads((scene / 'build/promontory-turf.json').read_bytes())
    output.mkdir(parents=True, exist_ok=True)
    for surface in surfaces:
        source = (assets / (surface['source'] + '.glb')).read_bytes()
        if hashlib.sha256(source).hexdigest() != surface['source']:
            raise ValueError('Unexpected source asset for ' + surface['entityId'])
        if surface['entityId'] == lawn['entityId']:
            baked = bake_grass(source, lawn['bounds'], survey, wear)
        elif surface['entityId'] == 'bay.south-bay-promenade-edge':
            baked = bake_quay(source)
        else:
            raise ValueError('Unexpected waterfront surface ' + surface['entityId'])
        digest = hashlib.sha256(baked).hexdigest()
        if digest != surface['output']:
            raise ValueError('Baked surface differs for ' + surface['entityId'])
        (output / (digest + '.glb')).write_bytes(baked)


if __name__ == '__main__':
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--scene', type=Path, default=root)
    parser.add_argument('--assets', type=Path, default=root / 'assets')
    parser.add_argument('--output', type=Path, default=root / 'assets')
    args = parser.parse_args()
    rebuild(args.scene, args.assets, args.output)
