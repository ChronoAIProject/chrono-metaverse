"""Rebuild the measured waterfront path and its two groups of scanned trees."""

import argparse
import hashlib
import importlib
import json
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
TITLE = "Conservatory waterfront asphalt"


def paving_vertices(survey, reference):
    projection = (f"+proj=aeqd +lon_0={reference['longitude']} +lat_0={reference['latitude']} "
                  "+datum=WGS84 +units=m")
    project = Transformer.from_crs(4326, projection, always_xy=True)
    points = []
    for way in survey["ways"]:
        section = [project.transform(*coord) for coord in way["lonLat"]]
        if points:
            if points[-1] == section[-1]:
                section.reverse()
            if points[-1] != section[0]:
                raise ValueError(f"Disconnected path at way {way['id']}")
        points.extend(section[1:] if points else section)
    line = LineString(points)
    angle = np.deg2rad(reference["heading"])
    basis = np.array([[-np.cos(angle), np.sin(angle)], [np.sin(angle), np.cos(angle)]])
    origin = np.array(reference["origin"])[[0, 2]]
    positions, uv, faces = [], [], []
    for i, metres in enumerate(np.r_[np.arange(0, line.length, 3), line.length]):
        center = np.array(line.interpolate(metres).coords[0]) @ basis + origin
        tangent = (np.array(line.interpolate(min(line.length, metres + 1)).coords[0]) -
                   line.interpolate(max(0, metres - 1)).coords[0])
        tangent /= np.linalg.norm(tangent)
        normal = np.array([-tangent[1], tangent[0]]) @ basis
        for side in (-0.5, 0.5):
            cross = side * survey["width"]
            x, z = center + cross * normal
            y = float(np.array([x, z, 1]) @ survey["groundPlane"]) + survey["surfaceOffset"]
            positions.append([x, y, z])
            uv.append([cross / 3, metres / 3])
        if i:
            left = 2 * i - 2
            faces.extend([(left, left + 2, left + 3), (left, left + 3, left + 1)])
    positions = np.array(positions)
    faces = np.array(faces)
    a, b, c = positions[faces[0]]
    if np.cross(b - a, c - a)[1] < 0:
        faces = faces[:, ::-1]
    return positions, np.array(uv), faces


def bake_paving(survey, reference):
    source = (ROOT / "assets" / (survey["sourceAsset"] + ".glb")).read_bytes()
    if hashlib.sha256(source).hexdigest() != survey["sourceAsset"]:
        raise ValueError("Unexpected source asphalt asset")
    model, source_blocks = glb_blocks(source)
    material = next(m for m in model["materials"] if m["name"] == survey["sourceMaterial"])
    material["name"] = TITLE
    pbr = material["pbrMetallicRoughness"]
    images, textures, blocks = [], [], []
    for index, slot in enumerate((pbr["baseColorTexture"], material["normalTexture"],
                                  pbr["metallicRoughnessTexture"])):
        image = model["images"][model["textures"][slot["index"]]["source"]]
        blocks.append(source_blocks[image["bufferView"]])
        images.append({"mimeType": image["mimeType"], "bufferView": index})
        textures.append({"source": index})
        slot["index"] = index

    world, uv, faces = paving_vertices(survey, reference)
    low, high = world.min(axis=0), world.max(axis=0)
    pivot = (low + high) / 2
    pivot[1] = low[1]
    normals = np.broadcast_to([0, 1, 0], world.shape)
    accessors = []
    for array, shape, component in [((world - pivot).astype("<f4"), "VEC3", 5126),
                                    (uv.astype("<f4"), "VEC2", 5126),
                                    (normals.astype("<f4"), "VEC3", 5126),
                                    (faces.reshape(-1, 1).astype("<u2"), "SCALAR", 5123)]:
        accessors.append({"bufferView": len(blocks), "componentType": component, "type": shape,
                          "count": len(array), "min": array.min(0).tolist(), "max": array.max(0).tolist()})
        blocks.append(array.tobytes())
    primitive = {"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "NORMAL": 2}, "indices": 3, "material": 0}
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
           "meshes": [{"name": TITLE, "primitives": [primitive]}], "materials": [material],
           "textures": textures, "images": images, "accessors": accessors,
           "bufferViews": [{"buffer": 0} for _ in blocks], "buffers": [{}]}
    data = pack_glb(doc, blocks)
    digest = hashlib.sha256(data).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(data)
    return digest, {"min": low.tolist(), "max": high.tolist()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("small_tree", type=Path, help="Poly Haven Tree Small 02 1k glTF directory")
    parser.add_argument("island_tree", type=Path, help="Poly Haven Island Tree 01 1k glTF directory")
    args = parser.parse_args()
    survey = json.loads((ROOT / "references/conservatory-waterfront-path.json").read_text())
    reference = json.loads((ROOT / "references/garden-conservatories.json").read_text())["reference"]
    path = ROOT / "build/conservatory-waterfront-path.json"
    entities = json.loads(path.read_text())
    by_id = {entity["entityId"]: entity for entity in entities}
    road = by_id["bay.conservatory-waterfront-path"]
    road["assetHash"], road["bounds"] = bake_paving(survey["paving"], reference)

    canopy = survey["canopy"]
    median = np.median([tree["rgb"] for tree in canopy["trees"]], axis=0)
    bake_species = importlib.import_module("bake-garden-lake-canopy").bake_species
    scans = [(args.small_tree, "tree_small_02"), (args.island_tree, "island_tree_01")]
    for index, (folder, species) in enumerate(scans):
        result = bake_species(folder, species, index, canopy, median)
        target = by_id[f"bay.conservatory-coastal-stand-{index + 1}"]
        target.update(assetHash=result["assetHash"], bounds=result["bounds"])
    path.write_text(json.dumps(entities, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
