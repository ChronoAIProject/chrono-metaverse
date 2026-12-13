"""Dress the surveyed reservoir edge with a low, weathered stone and grass bank."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "references/east-reservoir-bank.json"


def texture():
    # Cross section from the water to the planted crest. The sampled images
    # retain their own scale and the overlap wanders along the bank.
    width, height = 1024, 256
    stone = Image.open(ROOT / "references/coastal-finishes/cut-stone-colour.jpg").convert("RGB")
    turf = Image.open(ROOT.parents[1] / "web/src/assets/geography/turf-quilt-color.webp").convert("RGB")
    y, x = np.mgrid[:height, :width]
    def sample(im):
        pixels = np.asarray(im, dtype=float)
        return pixels[y % im.height, x % im.width]
    rock, grass = sample(stone), sample(turf)
    rock *= np.array([.93, .96, .98]) * 140 / np.median(rock)
    grass *= np.array([.93, 1.03, .87]) * 137 / np.median(grass)
    rng = np.random.default_rng(62411)
    knots = rng.uniform(-.13,.13,17)
    knots[-1] = knots[0]
    offset = np.interp(x[0], np.linspace(0,width-1,len(knots)),knots)
    blend = np.clip((y / (height-1) - .55 + offset + (grass.mean(2)-137)/620)*6,0,1)[...,None]
    return Image.fromarray(np.uint8(np.clip(rock*(1-blend)+grass*blend,0,255)))


def bake():
    rows = json.loads(REFERENCE.read_text())["samples"]
    points, uv, colors, faces = [], [], [], []
    random = np.random.default_rng(61874)
    stations = np.array([r[0] for r in rows])
    knots = np.arange(stations.min()-26,stations.max()+26,26)
    exposure = np.interp(stations,knots,random.uniform(.15,1,len(knots)))
    # Cut across survey gaps and drop both ends back beneath the existing ground.
    gaps = np.r_[0, np.flatnonzero(np.diff(stations)>7)+1, len(rows)]
    for first,last in zip(gaps[:-1],gaps[1:]):
        if last-first < 3:
            continue
        for i in range(first,last):
            d,x,z,nx,nz,water,ground,*aerial = rows[i]
            growth = exposure[i]
            fade = min(1,(d-stations[first])/9,(stations[last-1]-d)/9)
            crest = water + .27 + .27 * growth
            profile = [(-1.4,water-.29,0.,.51),(-.25,water+.06,.22,.62),
                       (.72,crest,.47,.86),(1.7+.9*growth,crest+.08,.70,.99),
                       (3.9+.8*growth,ground-.04,1.,.94)]
            start=len(points)
            gain = np.sqrt(np.clip(np.asarray(aerial) / [100,112,100],.52,1.4))
            for w,h,v,shade in profile:
                points.append((x+w*nx,ground-.06+fade*(h-ground+.06),z+w*nz))
                uv.append((d / 5.1,1-v))
                colors.append([*np.clip(gain*shade*(.88+.13*growth),0,1),1.])
            if i>first:
                for j in range(len(profile)-1):
                    a=start-len(profile)+j;b=start+j
                    faces.extend(((a,b,b+1),(a,b+1,a+1)))
    points=np.asarray(points);low=points.min(0);high=points.max(0)
    origin=(low+high)/2;origin[1]=low[1]
    model=trimesh.Trimesh(points-origin, faces, process=False)
    if np.median(model.face_normals[:,1])<0:model.invert()
    material=trimesh.visual.material.PBRMaterial(name="Bay East reservoir stone and grass",
        metallicFactor=0,roughnessFactor=.89,baseColorTexture=texture(),doubleSided=True)
    model.visual=trimesh.visual.TextureVisuals(uv=uv,material=material)
    model.visual.vertex_attributes["color"]=np.uint8(np.array(colors)*255)
    data=trimesh.exchange.gltf.export_glb(trimesh.Scene(model),include_normals=True)
    sha=hashlib.sha256(data).hexdigest();assets=ROOT/"assets";assets.mkdir(exist_ok=True)
    (assets/(sha+".glb")).write_bytes(data)
    entity=dict(entityId="bay.east-reservoir-bank",kind="structure",layer="ext",
        regionId="marina-bay-exterior",label="滨海东岸 · 水库草石护岸",
        bounds={"min":low.tolist(),"max":high.tolist()},assetHash=sha,material={"shading":"albedo"},
        props={"background":True,"surfaceRole":"landscape",
               "survey":"OpenStreetMap contributors via OpenFreeMap. Shoreline, rendered water and terrain heights registered. Estimated bank profile, wet stone and planted crest.",
               "attribution":"Poly Haven granite_tile_04 and existing CC0 turf scan. Contains modified OneMap aerial colour samples (Singapore Land Authority)."})
    (ROOT/'build/east-reservoir-bank.json').write_text(json.dumps(entity,indent=2,ensure_ascii=False)+'\n')
    print(sha,len(data),len(faces))


if __name__ == "__main__":
    bake()
