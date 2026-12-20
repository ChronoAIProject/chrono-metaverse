"""Extend the existing photographic UVs across connected, coplanar wing-wall triangles."""
import argparse
from collections import defaultdict
import hashlib
import json
from pathlib import Path
import struct

import numpy as np
import trimesh

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "f2acdf4737c7ecfff108f48f7cbbd8bdbcd86a580b124e0f47eb38f36a686769"


def edges(points):
    corners = [tuple(p.round(3)) for p in points]
    return [tuple(sorted((corners[i], corners[(i + 1) % 3]))) for i in range(3)]


def repair(source):
    raw = source.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == SOURCE
    length = struct.unpack_from("<I", raw, 12)[0]
    original_asset = json.loads(raw[20:20+length])["asset"]
    scene = trimesh.load_scene(source, file_type="glb", process=False)
    wall = scene.geometry["Recreation Club two-storey window bays"]
    porch = scene.geometry["Recreation Club porch and masonry"]
    neighbours = defaultdict(list)
    for i, triangle in enumerate(wall.triangles):
        if wall.area_faces[i] > .01:
            for edge in edges(triangle):
                neighbours[edge].append(i)

    patches, coordinates, normals = [], [], []
    keep = np.ones(len(porch.faces), dtype=bool)
    for i, face in enumerate(porch.faces):
        triangle = porch.vertices[face]
        # This UV is the centre of the flat cream swatch in the original atlas.
        if not np.allclose(porch.visual.uv[face], [.09375, .56640625]):
            continue
        normal = porch.face_normals[i]
        if porch.area_faces[i] < .003 or abs(normal[1]) > .1:
            continue
        adjacent = [j for edge in edges(triangle) for j in neighbours[edge]
                    if normal @ wall.face_normals[j] > .997
                    and np.max(np.abs((wall.triangles[j] - triangle[0]) @ normal)) < .035]
        if not adjacent:
            continue
        j = max(adjacent, key=lambda index: wall.area_faces[index])
        reference = wall.triangles[j]
        uv = wall.visual.uv[wall.faces[j]]
        basis = (reference[1:] - reference[0]).T
        weights = np.linalg.lstsq(basis, (triangle - reference[0]).T, rcond=None)[0].T
        coordinates.extend(uv[0] + weights @ (uv[1:] - uv[0]))
        patches.extend(triangle)
        normals.extend(porch.vertex_normals[face])
        keep[i] = False

    assert len(patches) == 55 * 3
    added = trimesh.Trimesh(vertices=patches, faces=np.arange(len(patches)).reshape(-1, 3),
                            vertex_normals=normals, process=False)
    added.visual = trimesh.visual.TextureVisuals(uv=coordinates, material=wall.visual.material)
    extended_wall = trimesh.util.concatenate([wall, added])
    porch.update_faces(keep)
    porch.remove_unreferenced_vertices()
    scene.geometry["Recreation Club two-storey window bays"] = extended_wall
    assert sum(len(mesh.faces) for mesh in scene.geometry.values()) == 2821

    def credit(document):
        document["asset"].update(original_asset)
        document["asset"]["extras"]["edits"] += " Extended photographic window bays across adjoining coplanar triangles."

    return trimesh.exchange.gltf.export_glb(scene, include_normals=True, tree_postprocessor=credit)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", default=ROOT / "assets" / (SOURCE + ".glb"))
    data = repair(parser.parse_args().source)
    output = hashlib.sha256(data).hexdigest()
    assets = ROOT / "assets"
    assets.mkdir(exist_ok=True)
    (assets / (output + ".glb")).write_bytes(data)
    print(output, len(data))
