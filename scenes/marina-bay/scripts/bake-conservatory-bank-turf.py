"""Bake the surveyed low waterfront planting into a scanned turf surface."""
from copy import deepcopy
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
NAME = "Conservatory bank turf"


def bake(survey):
    donor = (ROOT / "assets" / (survey["sourceAsset"] + ".glb")).read_bytes()
    if hashlib.sha256(donor).hexdigest() != survey["sourceAsset"]:
        raise ValueError("Unexpected source turf")
    model, source_blocks = glb_blocks(donor)
    material = deepcopy(next(m for m in model["materials"] if m["name"] == "Promontory lawn"))
    material["name"] = NAME
    pbr = material["pbrMetallicRoughness"]
    slots = [pbr["baseColorTexture"], material["normalTexture"], pbr["metallicRoughnessTexture"]]
    blocks, images, textures = [], [], []
    for index, slot in enumerate(slots):
        image = model["images"][model["textures"][slot["index"]]["source"]]
        blocks.append(source_blocks[image["bufferView"]])
        images.append({"mimeType": image["mimeType"], "bufferView": index})
        textures.append({"source": index})
        # These vertices carry physical scan UVs. The transform on the source decodes
        # its quantized UV accessor and would repeat the scan hundreds of times.
        slot.pop("extensions", None)
        slot["index"] = index

    with Image.open(ROOT / "references" / survey["raster"]) as image:
        pixels = np.array(image.convert("RGBA"))
    rows, cols = np.where(pixels[:, :, 3] > 0)
    if len(rows) * survey["metresPerPixel"] ** 2 != survey["surfaceAreaM2"]:
        raise ValueError("Raster extent disagrees with the surveyed area")
    corners = np.array([[0, 0], [1, 0], [1, 1], [0, 1]])
    cells = np.column_stack((cols, rows))[:, None, :] + corners
    grid, inverse = np.unique(cells.reshape(-1, 2), axis=0, return_inverse=True)
    faces = inverse.reshape(-1, 4)[:, [0, 1, 2, 0, 2, 3]].reshape(-1, 3)
    east_north = survey["cornerEastNorth"] + grid * [1, -1] * survey["metresPerPixel"]
    angle = np.deg2rad(survey["heading"])
    basis = np.array([[-np.cos(angle), np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    xz = east_north @ basis + survey["originXZ"]
    y = np.column_stack((xz, np.ones(len(xz)))) @ survey["groundPlane"] + survey["surfaceOffset"]
    world = np.column_stack((xz[:, 0], y, xz[:, 1]))
    a, b, c = world[faces[0]]
    if np.cross(b - a, c - a)[1] < 0:
        faces = faces[:, ::-1]
    low, high = world.min(axis=0), world.max(axis=0)
    pivot = (low + high) / 2
    pivot[1] = low[1]
    uv = xz @ np.array([[.8, -.6], [.6, .8]]) / 1.8
    uv[:, 1] = 1 - uv[:, 1]
    col, row = grid.T
    neighbours = np.stack([pixels[row - dy, col - dx] for dx, dy in corners])
    rgba = np.rint(neighbours.mean(axis=0)).astype("u1")
    # The mesh stops at the outer cell edge. Its last vertices blend fully into the terrain.
    rgba[np.any(neighbours[:, :, 3] == 0, axis=0), 3] = 0
    solid = (rgba[faces, 3] == 255).all(axis=1)

    accessors = []

    def add(array, kind, component, normalized=False):
        field = {"bufferView": len(blocks), "componentType": component,
                 "type": kind, "count": len(array)}
        if kind == "VEC3" and not accessors:
            field.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
        if normalized:
            field["normalized"] = True
        accessors.append(field)
        blocks.append(array.tobytes())
        return len(accessors) - 1

    attrs = {
        "POSITION": add((world - pivot).astype("<f4"), "VEC3", 5126),
        "TEXCOORD_0": add(uv.astype("<f4"), "VEC2", 5126),
        "NORMAL": add(np.broadcast_to([0, 1, 0], world.shape).astype("<f4"), "VEC3", 5126),
        "COLOR_0": add(rgba, "VEC4", 5121, True),
    }
    edge = {**material, "name": NAME + " edge", "alphaMode": "BLEND"}
    primitives = []
    for index, group in enumerate([faces[solid], faces[~solid]]):
        if len(group):
            indices = add(group.astype("<u2").ravel(), "SCALAR", 5123)
            primitives.append({"attributes": attrs, "indices": indices, "material": index})
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
           "nodes": [{"mesh": 0}], "meshes": [{"name": NAME, "primitives": primitives}],
           "materials": [material, edge], "textures": textures, "images": images,
           "accessors": accessors, "bufferViews": [{"buffer": 0} for _ in blocks], "buffers": [{}]}
    data = pack_glb(doc, blocks)
    digest = hashlib.sha256(data).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(data)
    entity = {"entityId": "bay.conservatory-waterfront-groundcover", "kind": "structure",
              "layer": "ext", "regionId": "marina-bay-exterior", "label": "滨海湾花园 · 滨水绿地",
              "bounds": {"min": low.tolist(), "max": high.tolist()},
              "assetHash": digest, "material": {"shading": "albedo"},
              "props": {"background": True, "surfaceRole": "landscape",
                        "groundScanMaterials": [NAME], "attribution": " · ".join(survey["sources"])}}
    (ROOT / "build/conservatory-bank-turf.json").write_text(
        json.dumps(entity, indent=2, ensure_ascii=False) + "\n")
    return digest


if __name__ == "__main__":
    print(bake(json.loads((ROOT / "references/conservatory-bank-turf.json").read_text())))
