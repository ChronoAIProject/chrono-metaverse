"""Raise low foliage over the mapped pedestrian plaza while retaining the crown outline outside it."""
import hashlib
import json
from pathlib import Path

import numpy as np
import shapely

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
MATERIAL = "Esplanade Park layered broadleaf canopy"


def mesh_attribute(doc, blocks, index, dtype):
    field = doc["accessors"][index]
    view_index = field["bufferView"]
    view = doc["bufferViews"][view_index]
    assert field["type"] == "VEC3"
    if not isinstance(blocks[view_index], bytearray):
        blocks[view_index] = bytearray(blocks[view_index])
    item_size = np.dtype(dtype).itemsize
    return np.ndarray((field["count"], 3), dtype, blocks[view_index],
                      offset=field.get("byteOffset", 0),
                      strides=(view.get("byteStride", 3 * item_size), item_size))


def bake():
    survey = json.loads((ROOT / "references/connaught-canopy-clearance.json").read_text())
    source = survey["sourceModel"]
    raw = (ROOT / "assets" / (source + ".glb")).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == source
    doc, blocks = glb_blocks(raw)
    world = np.array(survey["worldMatrix"]).reshape(4, 4)
    rotation = world[:3, :3] / world[1, 1]
    path = shapely.Polygon(survey["walkXZ"])

    def path_weight(xz):
        distance = shapely.distance(shapely.points(xz), path)
        t = np.clip(distance / 4.4, 0, 1)
        return 1 - t * t * (3 - 2 * t)

    for mesh in doc["meshes"]:
        for primitive in mesh["primitives"]:
            if doc["materials"][primitive["material"]]["name"] != MATERIAL:
                continue
            attrs = primitive["attributes"]
            assert doc["accessors"][attrs["POSITION"]]["componentType"] == 5123
            assert doc["accessors"][attrs["NORMAL"]]["componentType"] == 5122
            positions = mesh_attribute(doc, blocks, attrs["POSITION"], "<u2")
            normals = mesh_attribute(doc, blocks, attrs["NORMAL"], "<i2")
            xyz = positions @ world[:3, :3] + world[3, :3]
            height = xyz[:, 1] - survey["groundY"]
            t = np.clip((height - 3) / 7.8, 0, 1)
            lift = 2.65 * (1 - t * t * (3 - 2 * t))
            xz = xyz[:, [0, 2]]
            weight = path_weight(xz)
            displacement = lift * weight
            positions[:, 1] = np.round(positions[:, 1] + displacement / world[1, 1])
            doc["accessors"][attrs["POSITION"]].update(min=positions.min(0).tolist(),
                                                        max=positions.max(0).tolist())
            # Apply the inverse transpose of the vertical displacement to the crown shading normals.
            normal = (normals.astype(float) / 32767) @ rotation
            ny = normal[:, 1] / (1 - 2.65 * 6 * t * (1 - t) * weight / 7.8)
            for axis, offset in [(0, [.03, 0]), (2, [0, .03])]:
                gradient = (path_weight(xz + offset) - path_weight(xz - offset)) / .06
                normal[:, axis] -= ny * lift * gradient
            normal[:, 1] = ny
            normal = normal @ rotation.T
            normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-10)
            changed = displacement > 0
            normals[changed] = np.rint(normal[changed] * 32767)

    data = pack_glb(doc, blocks)
    digest = hashlib.sha256(data).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(data)
    catalog = ROOT / "build/streetscape.json"
    entities = json.loads(catalog.read_text())
    park = next(e for e in entities if e["entityId"] == "bay.esplanade-park-stand")
    assert park["assetHash"] in (source, digest)
    park["assetHash"] = digest
    catalog.write_text(json.dumps(entities, indent=2, ensure_ascii=False) + "\n")
    print(digest)


if __name__ == "__main__":
    bake()
