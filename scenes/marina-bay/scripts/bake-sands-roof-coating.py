"""Separate the exposed leaves of the two OneMap canopy roofs from the facade atlas."""
import argparse
import copy
import hashlib
from importlib import import_module
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree
from embreex.mesh_construction import TriangleMesh
from embreex.rtcore_scene import EmbreeScene

from facade_atlas import glb_blocks, pack_glb

SOURCES = {
    'd9baf5c7974f9813bfc9d25581e713d736178cf3ab100605ec7fd684720aa21f': 'Expo',
    'c0b10e61049c95ee822fbd5074528ab3080410887a17f112c25b94666d3d7c4a': 'Theatre',
}


def bake(raw):
    label = SOURCES[hashlib.sha256(raw).hexdigest()]
    doc, blocks = glb_blocks(raw)
    part = doc['meshes'][0]['primitives'][0]
    skylight = import_module('bake-district-skylight')
    positions = skylight.accessor(doc, blocks, part['attributes']['POSITION'])
    normals = skylight.accessor(doc, blocks, part['attributes']['NORMAL'])
    triangles = skylight.accessor(doc, blocks, part['indices']).reshape(-1,3)
    vertices = positions[triangles]
    areas = np.cross(vertices[:,1]-vertices[:,0], vertices[:,2]-vertices[:,0])
    facing = areas[:,1]/np.maximum(1e-8, np.linalg.norm(areas,axis=1))
    high = vertices[:,:,1].mean(axis=1) > (29.0 if label=='Expo' else 21.0)
    roof = high & (facing > .35)
    coating = copy.deepcopy(doc['materials'][part['material']])
    coating['name'] = label+' folded roof coating'
    coating['pbrMetallicRoughness'].update(baseColorFactor=[.70,.72,.73,1.],roughnessFactor=.59,metallicFactor=.035)
    roof_part = copy.deepcopy(part)
    roof_part['material'] = len(doc['materials'])
    doc['materials'].append(coating)
    doc['meshes'][0]['primitives'].append(roof_part)

    def replace_indices(primitive, indices):
        index = len(blocks)
        array = np.ascontiguousarray(indices, dtype='<u4').ravel()
        blocks.append(array.tobytes())
        doc['bufferViews'].append(dict(buffer=0,byteLength=array.nbytes,target=34963))
        primitive['indices'] = len(doc['accessors'])
        doc['accessors'].append(dict(bufferView=index,type='SCALAR',componentType=5125,count=array.size,
                                     min=[int(array.min())],max=[int(array.max())]))

    # Wind and runoff expose high crests and shelter the lower returns of each
    # long roof bay. Estimate the local fall from the neighbouring survey points.
    vertex_ids = np.unique(triangles[roof])
    panel = positions[vertex_ids]
    tree = cKDTree(panel[:,[0,2]])
    relief = np.zeros(len(panel))
    for i, nearby in enumerate(tree.query_ball_point(panel[:,[0,2]], 19.0)):
        heights = panel[nearby,1]
        bottom, top = np.percentile(heights,[12,90])
        relief[i] = np.clip((panel[i,1]-bottom)/max(2.6,top-bottom),0,1)
    x, _, z = panel.T
    shelter = 1.0 - relief**1.25
    broad = .5 + .25*np.sin(.16*x+.055*z) + .25*np.sin(.098*z-.084*x)
    patina = shelter * (.20+.23*broad) + .07*broad
    transmission = np.ones((len(positions),4), dtype='uint8')*255
    transmission[vertex_ids,:3] = np.rint(255*(1-patina[:,None]*np.array([1,.96,.87]))).astype('uint8')
    view = len(blocks)
    blocks.append(transmission.tobytes())
    doc['bufferViews'].append(dict(buffer=0,byteLength=transmission.nbytes,target=34962))
    roof_part['attributes']['COLOR_0'] = len(doc['accessors'])
    doc['accessors'].append(dict(bufferView=view,type='VEC4',componentType=5121,normalized=True,count=len(transmission)))

    replace_indices(part, triangles[~roof])
    replace_indices(roof_part, triangles[roof])
    scene = EmbreeScene()
    # The Embree scene borrows the geometry storage for the duration of the ray queries.
    geometry = TriangleMesh(scene, np.ascontiguousarray(positions), np.ascontiguousarray(triangles,dtype='i4'))
    sky = skylight.diffuse_sky_visibility(scene, positions, normals, triangles)
    del geometry
    # Limit the diffuse attenuation on the pale outer leaves. The folds and
    # sheltering roof plates still determine which side receives less sky.
    lookup = np.rint(65535*.25 + .75*sky.astype(float)).astype('<u2')
    raw = pack_glb(doc, blocks)
    survey = dict(source=hashlib.sha256(raw).hexdigest(),label=label,primitives={'0/1':'roof'})
    return skylight.bake(raw,survey,{'roof':lookup})


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path)
    parser.add_argument('output',type=Path)
    args=parser.parse_args()
    args.output.write_bytes(bake(args.source.read_bytes()))
