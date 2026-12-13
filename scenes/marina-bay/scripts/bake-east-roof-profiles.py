"""Build the surveyed eastern roof profiles and their aerial colour maps."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SURVEY = ROOT / "references/east-roof-profiles"
PARTS = {"park": "East planted roof", "terraces": "East terrace roofs"}


def bake():
    data = np.load(SURVEY / "survey.npz")
    positions = np.vstack([data[name + "_vertices"] for name in PARTS])
    low, high = positions.min(axis=0), positions.max(axis=0)
    origin = (low + high) / 2
    origin[1] = low[1]
    model = trimesh.Scene()
    wall_material = trimesh.visual.material.PBRMaterial(
        name="East weathered wall finish", baseColorTexture=Image.open(
            ROOT / "references/kampong-glam-lanes/concrete-colour.jpg"
        ), baseColorFactor=[196, 202, 201, 255], metallicFactor=0, roughnessFactor=.88,
        doubleSided=True,
    )
    # Two metres of ventilated cladding per opening, estimated from the local
    # industrial finishes. Keep the curved park wall in the scanned concrete.
    atlas = Image.open(ROOT.parents[1] / "web/src/assets/geography/facades.webp").convert("RGB")
    tile = atlas.width // 4
    cladding = atlas.crop((tile * 2, tile * 2, tile * 3, tile * 3))
    service_material = trimesh.visual.material.PBRMaterial(
        name="East terrace cladding", baseColorTexture=cladding, metallicFactor=.08,
        roughnessFactor=.77, doubleSided=True,
    )
    daylight = json.loads((SURVEY / "daylight.json").read_text())

    for key, name in PARTS.items():
        points = data[key + "_vertices"].astype(float) - origin
        faces = data[key + "_faces"]
        mesh = trimesh.Trimesh(points, faces, process=False)
        upward = mesh.face_normals[:, 1] > .38
        photo = Image.open(SURVEY / (key + ".jpg")).convert("RGB")
        if key == "park":
            colour = np.asarray(photo, float) / 255
            green = np.clip(np.minimum(colour[:, :, 1] - colour[:, :, 0],
                                       colour[:, :, 1] - colour[:, :, 2]) * 36, 0, 1)
            gain = .78 + green[:, :, None] * (np.array(daylight["grassLinearGain"]) - .78)
            linear = np.where(colour <= .04045, colour / 12.92, ((colour + .055) / 1.055) ** 2.4)
            corrected = linear * gain
            srgb = np.where(corrected <= .0031308, 12.92 * corrected,
                            1.055 * corrected ** (1 / 2.4) - .055)
            photo = Image.fromarray(np.rint(np.clip(srgb, 0, 1) * 255).astype("u1"))
        roof = trimesh.Trimesh(points, faces[upward], process=False)
        roof.visual = trimesh.visual.TextureVisuals(
            uv=data[key + "_uv"], material=trimesh.visual.material.PBRMaterial(
                name=name, baseColorTexture=photo,
                roughnessFactor=.89, metallicFactor=0, doubleSided=True,
            ),
        )
        roof.remove_unreferenced_vertices()
        model.add_geometry(roof, geom_name=name, node_name=name)
        # Use metric planar texture coordinates on the exposed vertical faces.
        # The aerial survey supplies the colour on sloping and level roofs.
        triangles = points[faces[~upward]]
        normals = mesh.face_normals[~upward]
        tangent = np.column_stack([normals[:, 2], -normals[:, 0]])
        tangent /= np.maximum(np.linalg.norm(tangent, axis=1, keepdims=True), 1e-7)
        span = 8.2 if key == "terraces" else 3.2
        u = np.einsum("fki,fi->fk", triangles[:, :, [0, 2]], tangent) / span
        vertices = triangles.reshape(-1, 3)
        v = triangles[:, :, 1] / (5.9 if key == "terraces" else 3.2)
        walls = trimesh.Trimesh(vertices, np.arange(len(vertices)).reshape(-1, 3), process=False)
        material = service_material if key == "terraces" else wall_material
        walls.visual = trimesh.visual.TextureVisuals(uv=np.stack([u, v], axis=2).reshape(-1, 2), material=material)
        model.add_geometry(walls, geom_name=material.name, node_name=material.name)
    encoded = trimesh.exchange.gltf.export_glb(model, include_normals=True)
    digest = hashlib.sha256(encoded).hexdigest()
    (ROOT / "assets").mkdir(exist_ok=True)
    (ROOT / "assets" / (digest + ".glb")).write_bytes(encoded)
    entity = {
        "entityId": "bay.east-surveyed-roofs", "label": "滨海东岸 · 覆草屋顶与分层平台",
        "kind": "structure", "layer": "ext", "regionId": "marina-bay-exterior",
        "bounds": {"min": low.tolist(), "max": high.tolist()},
        "assetHash": digest, "material": {"shading": "albedo"},
        "props": {
            "background": True,
            "attribution": "Map Data © Singapore Land Authority, OneMap 3D and OrthoJPG.",
            "survey": "Two measured OneMap buildings with georeferenced aerial roof colours. The roof turf is calibrated against the adjacent lawn. Cladding and concrete finishes are visual estimates.",
        },
    }
    (ROOT / "build/east-surveyed-roofs.json").write_text(json.dumps(entity, ensure_ascii=False, indent=2) + "\n")
    print(digest, len(encoded), sum(len(g.faces) for g in model.geometry.values()))


if __name__ == "__main__":
    bake()
