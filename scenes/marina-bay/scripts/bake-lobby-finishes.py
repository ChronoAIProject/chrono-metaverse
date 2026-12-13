"""Build a merge bundle from the staging lobby snapshot and its texture cache."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, gaussian_filter
from shapely import Polygon, constrained_delaunay_triangles
import trimesh


def jpeg(rgb):
    buf = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(rgb, 0, 255))).save(buf, "JPEG", quality=94)
    return buf.getvalue()


def ceiling(outline):
    # Bake the soffit, reveals and diffuser strips in room coordinates.
    polygon = Polygon(outline)
    x0, z0, x1, z1 = polygon.bounds
    z, x = np.mgrid[z1:z0:1536j, x0:x1:1152j]
    from shapely import contains_xy
    inside = contains_xy(polygon, x, z)
    wall = distance_transform_edt(np.pad(inside, 1))[1:-1, 1:-1] * (z1-z0)/1536
    rng = np.random.default_rng(2388)
    level = 173 + 18 * (1 - np.exp(-wall/0.60)) + 11 * np.exp(-((z-14.5)/3)**2)
    level += rng.normal(0, 0.85, level.shape)
    level -= 15*np.exp(-((wall-.18)/.019)**2)
    # Join the long boards in the direction of travel.
    for joint in (2.9, 5.35, 7.8):
        level -= 11*np.exp(-((x-joint)/.012)**2)
    rgb = level[:,:,None] * np.array([1.024,1,.956])
    for cx, za, zb in [(3.75,1.4,8.6),(6.87,2.5,8.25),(3.75,9.1,14.3),(7.45,9.4,14.3)]:
        dist = np.hypot(x-cx, np.maximum(0,np.maximum(za-z,z-zb)))
        rgb += np.exp(-(dist/.22)**2)[:,:,None] * [9,7,4]
        rgb -= np.exp(-(dist/.049)**6)[:,:,None] * [64,62,57]
        rgb += np.exp(-(dist/.025)**6)[:,:,None] * [141,136,124]
    triangles = constrained_delaunay_triangles(polygon).geoms
    vertices, uv, faces = [], [], []
    for triangle in triangles:
        p = np.array(triangle.exterior.coords[:3])
        a,b = p[1]-p[0],p[2]-p[0]
        if a[0]*b[1]-a[1]*b[0]<0: p=p[::-1]
        faces.append(np.arange(len(vertices),len(vertices)+3))
        for px,pz in p:
            vertices.append([px-(x1+x0)/2,0,pz-(z1+z0)/2])
            uv.append([(px-x0)/(x1-x0),(pz-z0)/(z1-z0)])
    texture = trimesh.visual.texture.TextureVisuals(uv=uv, material=trimesh.visual.material.PBRMaterial(
        name="Warm plaster and recessed diffusers", baseColorTexture=Image.open(io.BytesIO(jpeg(rgb))),
        metallicFactor=0, roughnessFactor=.9, doubleSided=False))
    mesh=trimesh.Trimesh(vertices,faces,visual=texture,process=False)
    return mesh.export(file_type="glb"), {"min":[x0,2.742,z0],"max":[x1,2.743,z1]}


def build(snapshot, assets, output):
    rows={row["id"]:row["body"] for row in snapshot["entities"]}
    if "rb.lobby-soffit" in rows:
        raise ValueError("Use the snapshot before the lobby finishes were applied.")
    floor, counter=rows["rb.floor"], rows["rb.counter-01"]
    files=[]
    def add(raw,purpose,suffix):
        digest=hashlib.sha256(raw).hexdigest()
        name=("textures" if purpose=="texture" else "models")+"/"+digest+suffix
        target=output/name
        target.parent.mkdir(exist_ok=True,parents=True)
        target.write_bytes(raw)
        files.append(dict(path=name,purpose=purpose,sha256=digest,size=len(raw)))
        return digest
    shape=floor["shape"]
    offset=shape["transform"]["position"]
    outline=np.asarray(shape["outline"]["points"])+[offset[0],offset[2]]
    model,bounds=ceiling(outline)
    soffit=dict(entityId="rb.lobby-soffit",layer="rebuilt",kind="structure",label="前厅吊顶",
                bounds=bounds,assetHash=add(model,"model",".glb"),
                props={"structure":"ceiling","source":"Floor outline from the lobby reconstruction. Ceiling finish and recessed lighting are authored."})
    mat=shape["material"]
    source=np.asarray(Image.open(assets/mat["texture"]).convert("RGB")).astype(float)
    z,x=np.mgrid[outline[:,1].max():outline[:,1].min():complex(0,source.shape[0]),
                 outline[:,0].min():outline[:,0].max():complex(0,source.shape[1])]
    light=np.ones_like(z)
    for key,body in rows.items():
        if key.startswith(("rb.counter","rb.cabinet","rb.sofa","rb.table","rb.chair")):
            lo,hi=(np.asarray(body["bounds"][side]) for side in ("min","max"))
            if lo[1]>.12: continue
            cx,cz=(hi[[0,2]]+lo[[0,2]])/2
            half=np.maximum(.12,(hi-lo)[[0,2]]*.43)
            dist=np.hypot(np.maximum(0,abs(x-cx)-half[0]),np.maximum(0,abs(z-cz)-half[1]))
            light*=1-(.13 if "chair" in key else .19)*np.exp(-(dist/.24)**2)
    mat["texture"]=add(jpeg(source*light[:,:,None]),"texture",".jpg")
    floor["textures"]=[mat["texture"]]
    rng=np.random.default_rng(209)
    noise=rng.normal(0,1,(512,512))
    tint=gaussian_filter(noise,16,mode="wrap")*130 + gaussian_filter(noise,2,mode="wrap")*18 + noise*3
    stone=add(jpeg(tint[:,:,None]+[200,195,183]),"texture",".jpg")
    for face in counter["shape"]["children"][0]["children"]:
        if face.get("material",{}).get("color")==[226,226,222]:
            face["material"]=dict(texture=stone,uv="box",tile=[.73,.73],shading="albedo",roughness=.47)
    for original in counter["textures"]:
        raw=(assets/original).read_bytes()
        add(raw,"texture",".png" if raw.startswith(b"\x89PNG") else ".jpg")
    counter["textures"].append(stone)
    manifest=dict(format="chrono-metaverse-rebuild-bundle",version=1,tool=dict(name="lobby-finishes",version="1"),
                  note="沿前厅楼板补单面吊顶，改善前台石材和家具落地阴影",createdAt=snapshot["at"],
                  base=dict(spaceId=snapshot["spaceId"],seq=snapshot["seq"]),
                  rebuilt=dict(mode="merge",entities=[floor,counter,soffit]),files=files)
    (output/"manifest.json").write_text(json.dumps(manifest,ensure_ascii=False))

if __name__=="__main__":
    parser=argparse.ArgumentParser(__doc__)
    for name in ("snapshot","assets","output"): parser.add_argument(name,type=Path)
    args=parser.parse_args()
    build(json.loads(args.snapshot.read_text()),args.assets,args.output)
