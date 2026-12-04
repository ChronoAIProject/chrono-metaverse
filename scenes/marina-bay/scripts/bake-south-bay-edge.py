"""Build the south bay promenade edge from the reservoir's water polygon."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer
import shapely
from shapely.geometry import Point, shape
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

ROOT = Path(__file__).resolve().parents[1]
# Keep the irregular floating landing between the two runs open.
RUNS = [
    ((103.856925, 1.281866), (103.856120, 1.280670)),
    ((103.856045, 1.280493), (103.852950, 1.282026)),
]


def world_frame(coords, reference):
    lon, lat, heading = np.deg2rad([reference['longitude'], reference['latitude'], reference['heading']])
    east = np.array([-np.sin(lon), np.cos(lon), 0])
    north = np.array([-np.sin(lat)*np.cos(lon), -np.sin(lat)*np.sin(lon), np.cos(lat)])
    basis = np.array([-np.cos(heading)*east + np.sin(heading)*north,
                      np.cross(east, north), np.sin(heading)*east + np.cos(heading)*north])
    to_ecef = Transformer.from_crs(4979, 4978, always_xy=True)
    origin = np.array(to_ecef.transform(reference['longitude'], reference['latitude'], 0))
    ecef = np.column_stack(to_ecef.transform(*coords.T, np.zeros(len(coords))))
    return (ecef-origin) @ basis.T + reference['origin']


def basin_edge(runs=RUNS):
    survey = json.loads((ROOT/'references/reservoir-wind/shoreline.geojson').read_bytes())
    water = shapely.union_all([shape(f['geometry']).buffer(0) for f in survey['features']
                              if f['properties']['class'] == 'lake'])
    basin = next(poly for poly in shapely.get_parts(water) if poly.contains(Point(103.8555, 1.2848)))
    ring = np.array(shapely.orient_polygons(basin, exterior_cw=True).exterior.coords)[:-1]
    for start, end in runs:
        first, last = [(np.square(ring - endpoint).sum(axis=1)).argmin() for endpoint in (start, end)]
        sequence = ring[(first + np.arange((last-first) % len(ring)+1)) % len(ring)]
        if np.ptp(sequence[:, 0]) > .005 or np.max(np.abs(sequence[[0,-1]]-[start,end])) > .000002:
            raise ValueError('The mapped south bank has moved')
        yield sequence


def build(output, bank='south'):
    esplanade = bank == 'esplanade'
    runs = [((103.8546127, 1.2888697), (103.8563132, 1.2888376))] if esplanade else RUNS
    reference = json.loads((ROOT/'build/environment.json').read_bytes())['props']['environment']['map']
    stone = Image.open(ROOT/'references/coastal-finishes/dressed-granite-colour.jpg').convert('RGB')
    stone.thumbnail((512,512))
    # Reuse a single scan for coping, wet stone and apron. Height controls the damp band.
    gray = np.asarray(stone.convert('L'), dtype=float)
    variation = np.clip(gray/max(1, gray.mean()), .48, 1.45)
    texture = Image.fromarray(np.uint8(np.clip(variation[:,:,None]*[112,109,101],0,255)))
    material = PBRMaterial(name='South bay granite', baseColorTexture=texture,
                           metallicFactor=0, roughnessFactor=.85)
    vertices, faces, uvs, colors = [], [], [], []
    length = 0.0
    for run in basin_edge(runs):
        positions = world_frame(run, reference)
        # Break long spans for a gradual wet line and infrequent darker repairs.
        lengths = np.r_[0,np.cumsum(np.linalg.norm(np.diff(positions[:,[0,2]],axis=0),axis=1))]
        if esplanade:
            # Start beyond the Jubilee Bridge landing and stop at the existing quay.
            start, end = 26.0, lengths[-1] - 3.5
            knots = np.r_[start, lengths[(lengths > start) & (lengths < end)], end]
            positions = np.column_stack([np.interp(knots, lengths, axis) for axis in positions.T])
            lengths = knots - start
        distances = np.unique(np.r_[lengths,np.arange(0,lengths[-1],2.6)])
        xyz = np.column_stack([np.interp(distances,lengths,col) for col in positions.T])
        plan = xyz[:,[0,2]]
        direction = np.diff(plan,axis=0)
        direction /= np.linalg.norm(direction,axis=1)[:,None]
        normals = np.column_stack((-direction[:,1],direction[:,0]))
        # At bends the adjacent strips share a miter, including on concave corners.
        outward = np.vstack((normals[0],normals[:-1]+normals[1:],normals[-1]))
        outward /= np.linalg.norm(outward,axis=1)[:,None]
        outward /= np.maximum(.55,np.einsum('ij,ij->i',outward,np.vstack((normals,normals[-1]))))[:,None]
        for i,distance in enumerate(distances):
            end_weight = min(1., distance/7, (lengths[-1]-distance)/7)
            apron_width = 1.4+.28*np.sin(distance*.023)+.19*np.sin(distance*.061)
            wet = .51+.13*np.sin(distance*.081)+.05*np.sin(distance*.32)
            # offset toward water, height over local map datum, linear-light multiplier
            section = [(.34,-.28,.29),(.34,wet,.35),(.34,wet+.20,.63),
                       (.34,1.46,.80),(.48,1.48,.65),(.48,1.61,.84),
                       (.39,1.68,.97),(-.45,1.68,.99),(-.52,1.58,.85),
                       (-apron_width,1.47,.80),(-apron_width-.85,.34,.70)]
            for j in range(len(section)-1):
                for offset,height,light in section[j:j+2]:
                    # Ease the top and shoulder back into existing paving at each endpoint.
                    if height > .34:
                        height = .34 + (height-.34)*end_weight
                    x,z = plan[i]+offset*outward[i]
                    vertices.append([x,xyz[i,1]+height,z])
                    uvs.append([distance/3.2,(height-offset)/3.2])
                    stain = .95+.04*np.sin(distance*.039)+.025*np.sin(distance*.147)
                    colors.append([int(255*np.clip(light*stain,0,1))]*3+[255])
                if i:
                    current = len(vertices) - 2
                    previous = current - 2 * (len(section) - 1)
                    faces.extend([[previous, current, previous + 1],
                                  [current, current + 1, previous + 1]])
        length += lengths[-1]
    mesh=trimesh.Trimesh(vertices=vertices,faces=faces,process=False)
    # The positive-y face of the coping must remain visible from the walking route.
    if np.median(mesh.face_normals[12::20,1]) < 0:
        mesh.invert()
    mesh.visual=TextureVisuals(uv=uvs,material=material)
    mesh.visual.vertex_attributes['color']=np.asarray(colors,dtype=np.uint8)
    low, high = mesh.bounds
    anchor = (low + high) / 2
    anchor[1] = low[1]
    mesh.apply_translation(-anchor)
    scene = trimesh.Scene()
    scene.add_geometry(mesh, geom_name='Esplanade promenade' if esplanade else 'Promontory and waterfront granite edge')
    blob=scene.export(file_type='glb',include_normals=True)
    digest=hashlib.sha256(blob).hexdigest()
    output.mkdir(exist_ok=True, parents=True)
    (output / (digest + '.glb')).write_bytes(blob)
    body={'entityId':'bay.south-bay-promenade-edge','kind':'structure','layer':'ext',
          'regionId':'marina-bay-exterior','label':'滨海湾南岸 · 草坪与步道石岸',
          'assetHash':digest,'bounds':{'min':low.tolist(),'max':high.tolist()},
          'props':{'background':True,'依据':'水边取自场景水库轮廓，岸高、压顶和湿石色带为场景估值。',
                   'attribution':'© OpenStreetMap contributors (ODbL). Stone scan from the scene coastal finishes.'}}
    if esplanade:
        body.update(entityId='bay.esplanade-west-promenade-edge', label='滨海艺术中心 · 西侧临水步道石岸')
    (output/'entity.json').write_text(json.dumps(body,ensure_ascii=False,indent=2)+'\n')
    print(round(length),len(faces),len(blob),digest)


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output',type=Path)
    parser.add_argument('--bank', choices=('south', 'esplanade'), default='south')
    args = parser.parse_args()
    build(args.output, args.bank)
