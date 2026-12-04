"""Build the stone apron between Fullerton Pavilion and the existing waterfront wall."""
import argparse
import hashlib
import itertools
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter
from shapely import constrained_delaunay_triangles
from shapely.geometry import LineString, Point, Polygon
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals


def paving_material(scan_path):
    # Sample individual granite flags from the scene's CC0 stone atlas. Vary
    # their ordering and tint across a 12 metre repeat aligned with the quay.
    scan = np.asarray(Image.open(scan_path).convert("RGB"), dtype=float)
    rng = np.random.default_rng(70311)
    size = 1024
    y, x = np.indices((size, size))
    along, across = 12 * y / size, 12 * x / size
    course = np.floor(across / .60).astype(int)
    flag = np.floor(along / 1.20 + (course % 2) * .5).astype(int) % 10
    u = (along / 1.20 + (course % 2) * .5) % 1
    v = (across / .60) % 1
    sample = rng.uniform(0, 1, (20, 10, 3))[course % 20, flag]
    row = np.minimum(scan.shape[0]-1, ((.065 + .11*v + .60*sample[:,:,0])*scan.shape[0]).astype(int))
    col = np.minimum(scan.shape[1]-1, ((.055 + .12*u + .60*sample[:,:,1])*scan.shape[1]).astype(int))
    grain = scan[row, col] @ [.2126, .7152, .0722]
    grain -= np.median(grain)
    pigment = (sample[:,:,2]-.5)*16
    # Stone stock varies across a run of flags. Longitudinal runoff on the
    # light granite also breaks up its tone as the camera moves across the bay.
    coarse = Image.fromarray(rng.integers(20,235,(9,9),dtype=np.uint8))
    coarse = np.asarray(coarse.resize((size,size),Image.Resampling.BICUBIC).filter(ImageFilter.GaussianBlur(20)),dtype=float)
    pigment += (coarse-coarse.mean())*.078
    joints = np.minimum(np.minimum(u,1-u)*1.20, np.minimum(v,1-v)*.60)
    # Transverse bands help the eye read the breadth of the waterfront steps.
    band = ((along+.18) % 6 < .36)
    rgb = np.array([115,110,100]) + (.60*grain+pigment-13*band-23*np.clip(1-joints/.013,0,1))[:,:,None]
    image = Image.fromarray(np.uint8(rgb.clip(0,255)))
    image.format = 'JPEG'
    return PBRMaterial(name="Pavilion quay dressed granite",baseColorTexture=image,metallicFactor=0,roughnessFactor=.85)


def extension(survey, old_wall, stone):
    shore = np.array(survey["edge"])
    perimeter = np.vstack((shore[:1], survey["inland"], shore[:0:-1]))
    polygon = Polygon(perimeter)
    if not polygon.is_valid:
        raise ValueError("Self-intersecting quay outline")
    end = np.linalg.norm(shore[-1]-shore[0])
    direction = (shore[-1]-shore[0])/end
    inward = np.array([direction[1],-direction[0]])
    edge = LineString(shore)
    y = survey["deckY"]
    def elevation(xz):
        # The pavement falls towards the road. The rim rises to the adjacent
        # coping at the north end, with the gangway kept above the new top.
        run = edge.project(Point(xz))/edge.length
        away = min(edge.distance(Point(xz))/13,1)
        return y+.15*run-.18*away
    triangles = constrained_delaunay_triangles(polygon).geoms
    coords, uv, faces = [], [], []
    for triangle in triangles:
        start = len(coords)
        for xz in np.array(triangle.exterior.coords)[:3]:
            coords.append([xz[0], elevation(xz), xz[1]])
            delta = xz-shore[0]
            uv.append([delta@inward/12, delta@direction/12])
        faces.append([start,start+1,start+2])
    top = trimesh.Trimesh(vertices=coords, faces=faces, visual=TextureVisuals(uv=uv,material=stone),process=False)
    if top.face_normals[0,1]<0:
        top.invert()
    if np.any(top.face_normals[:,1]<.95):
        raise ValueError("Inverted deck winding")
    coords, uv, faces = [], [], []
    run = 0.0
    for a,b in itertools.pairwise(shore):
        length = np.linalg.norm(b-a)
        start = len(coords)
        for xz,s in [(a,run),(b,run+length)]:
            for high in [False,True]:
                coords.append([xz[0],elevation(xz) if high else survey["footY"],xz[1]])
                uv.append([s/6,1 if high else 0])
        faces.extend([[start,start+1,start+2],[start+2,start+1,start+3]])
        run += length
    face = trimesh.Trimesh(vertices=coords,faces=faces,visual=TextureVisuals(uv=uv,material=old_wall),process=False)
    if face.face_normals[0,[0,2]]@inward>0:
        face.invert()
    return top,face


def build(survey, source, scan, output):
    if hashlib.sha256(source.read_bytes()).hexdigest()!=survey["source"]:
        raise ValueError("Unexpected original quay model")
    scene=trimesh.load_scene(source,file_type='glb',process=False)
    wall,=scene.geometry.values()
    bounds=survey['originalBounds']
    center=(np.array(bounds['min'])+bounds['max'])/2
    center[1]=bounds['min'][1]
    wall.apply_translation(center)
    top,face=extension(survey,wall.visual.material,paving_material(scan))
    scene.add_geometry(top,geom_name='Pavilion_quay_apron',node_name='Pavilion_quay_apron')
    scene.add_geometry(face,geom_name='Pavilion_quay_masonry',node_name='Pavilion_quay_masonry')
    low,high=scene.bounds.copy()
    center=(low+high)/2
    center[1]=low[1]
    for mesh in scene.geometry.values():
        mesh.apply_translation(-center)
    raw=trimesh.exchange.gltf.export_glb(scene,include_normals=True)
    digest=hashlib.sha256(raw).hexdigest()
    (output/(digest+'.glb')).write_bytes(raw)
    return digest,dict(min=low.tolist(),max=high.tolist())


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--assets", type=Path, default=root / "assets")
    parser.add_argument("--survey", type=Path, default=root / "references/pavilion-quay-apron.json")
    parser.add_argument("--scan", type=Path, default=root.parents[1] / "web/src/assets/geography/pavers-color.webp")
    args = parser.parse_args()
    survey = json.loads(args.survey.read_bytes())
    digest, bounds = build(survey, args.assets / (survey["source"] + ".glb"), args.scan, args.assets)
    if digest != survey["output"] or bounds != survey["bounds"]:
        raise ValueError("Rebuilt quay does not match the published layout and asset")
    print(digest)
