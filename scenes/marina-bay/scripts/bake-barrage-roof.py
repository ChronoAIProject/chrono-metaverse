"""Bake the surveyed Marina Barrage and its four mapped entrance structures."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "references/marina-barrage"
survey = np.load(SOURCE / "surfaces.npz")
points = survey["positions"].astype(float)
faces = survey["faces"]
low, high = points.min(axis=0), points.max(axis=0)
origin = (low + high) / 2
origin[1] = low[1]
mesh = trimesh.Trimesh(points - origin, faces, process=False)
upward = mesh.face_normals[:, 1] > .32
scene = trimesh.Scene()

# Project the orthophoto onto the curved ramp, coping and exposed canopy.
# The soffits and vertical faces use a metric concrete projection.
photo = Image.open(SOURCE / "aerial.jpg").convert("RGB")
roof_finish = trimesh.visual.material.PBRMaterial(
    name="Marina Barrage green roof", baseColorTexture=photo,
    baseColorFactor=[188, 196, 174, 255], roughnessFactor=.88, metallicFactor=0,
)
concrete = trimesh.visual.material.PBRMaterial(
    name="Marina Barrage concrete edges",
    baseColorTexture=Image.open(ROOT / "references/kampong-glam-lanes/concrete-colour.jpg"),
    baseColorFactor=[168, 175, 176, 255], roughnessFactor=.86, metallicFactor=0,
)

for mask, material in [(upward, roof_finish), (~upward, concrete)]:
    triangles = mesh.triangles[mask]
    normals = mesh.face_normals[mask]
    if material is roof_finish:
        uv = survey["uv"][faces[mask]]
    else:
        tangent = np.column_stack([normals[:, 2], -normals[:, 0]])
        length = np.linalg.norm(tangent, axis=1)
        tangent /= np.maximum(length[:, None], 1e-6)
        u = np.einsum("fki,fi->fk", triangles[:, :, [0, 2]], tangent)
        uv = np.stack([u, triangles[:, :, 1]], axis=2)
        horizontal = length < .4
        uv[horizontal] = triangles[horizontal][:, :, [0, 2]]
        uv /= 3.2
    surface = trimesh.Trimesh(
        triangles.reshape(-1, 3), np.arange(triangles.size // 3).reshape(-1, 3),
        process=False, vertex_normals=np.repeat(normals, 3, axis=0),
    )
    surface.visual = trimesh.visual.TextureVisuals(uv=uv.reshape(-1, 2), material=material)
    surface.merge_vertices()
    scene.add_geometry(surface, geom_name=material.name, node_name=material.name)

raw = trimesh.exchange.gltf.export_glb(scene, include_normals=True)
digest = hashlib.sha256(raw).hexdigest()
(ROOT / "assets" / (digest + ".glb")).write_bytes(raw)
entity = {
    "entityId": "bay.marina-barrage-roof", "label": "滨海堤坝 · 环形草坡与庭院",
    "kind": "structure", "layer": "ext", "regionId": "marina-bay-exterior",
    "bounds": {"min": low.tolist(), "max": high.tolist()}, "assetHash": digest,
    "material": {"shading": "albedo"}, "props": {
        "background": True,
        "attribution": "Map Data © Singapore Land Authority, OneMap 3D and OrthoJPG. Entrance footprints © OpenStreetMap contributors, via OpenMapTiles / OpenFreeMap.",
        "survey": "Measured main building with registered aerial roof finish. Four entrance structures use map heights. Concrete finish and daylight reflectance are estimates.",
    },
}
(ROOT / "build/marina-barrage-roof.json").write_text(json.dumps(entity, indent=2, ensure_ascii=False) + "\n")
print(digest, len(raw), len(faces))
