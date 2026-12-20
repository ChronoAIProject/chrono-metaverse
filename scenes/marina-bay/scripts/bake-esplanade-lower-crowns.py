"""Place the photographed lower and middle crown clusters and open the matching space in each old stand."""
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import shapely
import trimesh
from PIL import Image
from scipy.ndimage import map_coordinates

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"


def save_model(raw):
    digest = hashlib.sha256(raw).hexdigest()
    (ASSETS / f"{digest}.glb").write_bytes(raw)
    return digest


def upper_crown_model(digest, top_slice_y):
    raw = (ASSETS / f"{digest}.glb").read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("Stand model does not match the survey")
    document, blocks = glb_blocks(raw)
    material = next(m for m in document["materials"] if "layered" in m["name"])
    texture = material["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    view = document["images"][document["textures"][texture]["source"]]["bufferView"]
    atlas = Image.open(io.BytesIO(blocks[view])).convert("RGBA")
    if atlas.size != (2000, 2040):
        raise ValueError("Expected the two calibrated crown atlases stacked vertically")

    y, x = np.mgrid[:340, :400]
    u, v = (x + .5) / 400, 1 - (y + .5) / 340
    for row, column in np.ndindex(3, 5):
        height = v if row < 2 else map_coordinates(
            top_slice_y[column], [3 * u, 3 * v], order=1, mode="nearest"
        )
        box = (400 * column, 340 * (3 + row), 400 * (column + 1), 340 * (4 + row))
        tile = np.array(atlas.crop(box))
        tile[:, :, 3] = np.rint(tile[:, :, 3] * np.clip((height - .785) / .04, 0, 1))
        atlas.paste(Image.fromarray(tile), box)

    encoded = io.BytesIO()
    atlas.save(encoded, format="PNG")
    blocks[view] = encoded.getvalue()
    return save_model(pack_glb(document, blocks))


def crown_model(template, survey, material_name):
    canopy_points = template["points"]
    atlas_uv = template["uv"]
    normals = canopy_points - [.5, .32, .5]
    normals[:, 1] = np.maximum(normals[:, 1], .12)
    path = shapely.Polygon(survey["path"])
    trees, shading = [], []
    for tree in survey["trees"]:
        transform = np.asarray(tree["world"])
        world = canopy_points @ transform[:3] + transform[3]
        if tree["group"] == "park-stand":
            distance = shapely.distance(shapely.points(world[:, [0, 2]]), path)
            # Apply the two path clearances already present in the mature park stand.
            for width, start, span, lift, ground in [
                (2, 0, 7, 2.6, tree["foot"][1]), (4.4, 3, 7.8, 2.65, -60.387817)
            ]:
                t = np.clip(distance / width, 0, 1)
                h = np.clip((world[:, 1] - ground - start) / span, 0, 1)
                world[:, 1] += lift * (1 - h*h*(3 - 2*h)) * (1 - t*t*(3 - 2*t))
        trees.append(world)
        n = normals @ np.linalg.inv(transform[:3]).T
        shading.append(n / np.maximum(1e-8, np.linalg.norm(n, axis=1, keepdims=True)))

    positions = np.asarray(trees, dtype="<f4")
    shading = np.asarray(shading, dtype="<f4")
    lo = positions.min(axis=(0, 1))
    hi = positions.max(axis=(0, 1))
    pivot = (lo + hi) / 2
    pivot[1] = lo[1]
    uv = atlas_uv.astype("<f4")
    uv[:, 1] = 1 - uv[:, 1]
    material = trimesh.visual.material.PBRMaterial(
        name=material_name,
        baseColorTexture=Image.open(io.BytesIO(template["atlas_png"].tobytes())),
        baseColorFactor=[225, 236, 216, 255], metallicFactor=0, roughnessFactor=.94,
        doubleSided=True, alphaMode="MASK", alphaCutoff=.4,
    )
    scene = trimesh.Scene()
    sections = np.floor(positions.mean(axis=1)[:, 2] / 55).astype(int)
    for section in np.unique(sections):
        keep = sections == section
        points = positions[keep].reshape(-1, 3)
        faces = (np.arange(0, len(points), 4)[:, None] + [0, 1, 2, 2, 1, 3]).reshape(-1, 3)
        mesh = trimesh.Trimesh(
            vertices=points - pivot, faces=faces, vertex_normals=shading[keep].reshape(-1, 3),
            visual=trimesh.visual.TextureVisuals(uv=np.tile(uv, (sum(keep), 1)), material=material),
            process=False,
        )
        scene.add_geometry(mesh, geom_name=f"Esplanade leaf clusters {section}")
    return save_model(trimesh.exchange.gltf.export_glb(scene, include_normals=True)), lo, hi


def bake():
    survey = json.loads((ROOT / "references/esplanade-lower-crowns.json").read_bytes())
    catalog_path = ROOT / "build/streetscape.json"
    catalog = json.loads(catalog_path.read_bytes())
    placement_path = ROOT / "build/esplanade-lower-crowns.json"
    placement = json.loads(placement_path.read_bytes())
    bark = json.loads((ROOT / "references/esplanade-bark.json").read_bytes())["models"]
    with np.load(ROOT / "references/esplanade-lower-crown-scan.npz") as template:
        for entity in catalog:
            digest = survey["sourceModels"].get(entity["entityId"])
            if digest:
                upper = upper_crown_model(digest, template["top_slice_y"])
                finish = bark.get(entity["entityId"], {})
                entity["assetHash"] = finish["output"] if upper == finish.get("source") else upper
        placement["assetHash"], lo, hi = crown_model(template, survey, "Esplanade lower leafy sprays")
    placement["bounds"] = {"min": lo.tolist(), "max": hi.tolist()}
    middle_path = ROOT / "build/esplanade-middle-crowns.json"
    middle = json.loads(middle_path.read_bytes())
    with np.load(ROOT / "references/esplanade-middle-crown-scan.npz") as template:
        middle["assetHash"], lo, hi = crown_model(template, survey, "Esplanade middle leafy sprays")
        middle["bounds"] = {"min": lo.tolist(), "max": hi.tolist()}
    for file, value in [(catalog_path, catalog), (placement_path, placement), (middle_path, middle)]:
        file.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    bake()
