"""Rebuild the measured waterfront path and its two groups of scanned trees."""

import argparse
import hashlib
import importlib
import json
from pathlib import Path

import numpy as np
from pyproj import Transformer
from shapely.geometry import LineString, Polygon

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
    stations, bayward_offsets = np.array(survey["baywardEdgeMetres"]).T
    mark_stations, mark_offsets = np.array(survey["dividerMetres"]).T
    positions, uv, colors, faces = [], [], [], []
    left_edge, right_edge = [], []
    asphalt = np.array([230, 230, 230])
    paint = np.array([255, 228, 130])
    for i, metres in enumerate(np.r_[np.arange(0, line.length, 3), line.length]):
        center_en = np.array(line.interpolate(metres).coords[0])
        center = center_en @ basis + origin
        tangent = (np.array(line.interpolate(min(line.length, metres + 1)).coords[0]) -
                   line.interpolate(max(0, metres - 1)).coords[0])
        tangent /= np.linalg.norm(tangent)
        normal = np.array([-tangent[1], tangent[0]]) @ basis
        bayward = np.interp(metres, stations, bayward_offsets)
        inland = -survey["width"] / 2
        divider = np.interp(metres, mark_stations, mark_offsets)
        # The stripe is about one aerial pixel wide. Fade it into the source asphalt at the junctions.
        fade = np.interp(metres, [30, 42, 250, line.length], [0, 1, 1, 0])
        stripe = np.rint(asphalt + (paint - asphalt) * fade)
        gutter = np.rint(asphalt * (1 - 0.30 * fade))
        section = [(inland, asphalt), (divider - 0.10, asphalt), (divider - 0.055, stripe),
                   (divider + 0.055, stripe), (divider + 0.10, asphalt),
                   (bayward - 0.16, asphalt), (bayward - 0.09, gutter), (bayward, gutter)]
        for cross, color in section:
            x, z = center + cross * normal
            y = float(np.array([x, z, 1]) @ survey["groundPlane"]) + survey["surfaceOffset"]
            positions.append([x, y, z])
            uv.append([cross / 3, metres / 3])
            colors.append(color)
        normal_en = normal @ basis
        left_edge.append(center_en + inland * normal_en)
        right_edge.append(center_en + bayward * normal_en)
        if i:
            stride = len(section)
            for col in range(stride - 1):
                left = (i - 1) * stride + col
                faces.extend([(left, left + stride, left + stride + 1),
                              (left, left + stride + 1, left + 1)])
    positions = np.array(positions)
    faces = np.array(faces)
    a, b, c = positions[faces[0]]
    if np.cross(b - a, c - a)[1] < 0:
        faces = faces[:, ::-1]
    # Give the grass mask room for blade overhang and round its coordinates within the map props budget.
    pavement = Polygon(left_edge + right_edge[::-1])
    polygon = pavement.buffer(0.34, join_style="mitre").simplify(0.30)
    if not polygon.is_valid:
        raise ValueError("Invalid waterfront pavement footprint")
    unproject = Transformer.from_crs(projection, 4326, always_xy=True)
    ring = [[round(v, 6) for v in unproject.transform(e, n)]
            for e, n in list(polygon.exterior.coords)[:-1]]
    return positions, np.array(uv), np.array(colors), faces, [ring]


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

    world, uv, colors, faces, footprint = paving_vertices(survey, reference)
    low, high = world.min(axis=0), world.max(axis=0)
    pivot = (low + high) / 2
    pivot[1] = low[1]
    normals = np.broadcast_to([0, 1, 0], world.shape)
    accessors = []
    for array, shape, component in [((world - pivot).astype("<f4"), "VEC3", 5126),
                                    (uv.astype("<f4"), "VEC2", 5126),
                                    (normals.astype("<f4"), "VEC3", 5126),
                                    (faces.reshape(-1, 1).astype("<u2"), "SCALAR", 5123),
                                    (np.column_stack((colors, np.full(len(colors), 255))).astype("u1"), "VEC4", 5121)]:
        accessors.append({"bufferView": len(blocks), "componentType": component, "type": shape,
                          "count": len(array), "min": array.min(0).tolist(), "max": array.max(0).tolist()})
        blocks.append(array.tobytes())
    accessors[4]["normalized"] = True
    primitive = {"attributes": {"POSITION": 0, "TEXCOORD_0": 1, "NORMAL": 2, "COLOR_0": 4}, "indices": 3, "material": 0}
    doc = {"asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
           "meshes": [{"name": TITLE, "primitives": [primitive]}], "materials": [material],
           "textures": textures, "images": images, "accessors": accessors,
           "bufferViews": [{"buffer": 0} for _ in blocks], "buffers": [{}]}
    data = pack_glb(doc, blocks)
    digest = hashlib.sha256(data).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(data)
    footprint_path = ROOT / "build/conservatory-path-footprint.json"
    footprint_path.write_text(json.dumps(footprint, separators=(",", ":")) + "\n")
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
