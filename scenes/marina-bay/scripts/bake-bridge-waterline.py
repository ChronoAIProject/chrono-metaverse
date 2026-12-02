"""Give the two reservoir crossings a diffuse wetting gradient on immersed concrete."""
import hashlib
import json
from pathlib import Path

import numpy as np

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
DTYPES = {5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def attribute(doc, blocks, index):
    field = doc["accessors"][index]
    view = doc["bufferViews"][field["bufferView"]]
    dtype = np.dtype(DTYPES[field["componentType"]])
    width = WIDTH[field["type"]]
    return np.ndarray((field["count"], width), dtype, blocks[field["bufferView"]],
                      offset=field.get("byteOffset", 0),
                      strides=(view.get("byteStride", dtype.itemsize * width), dtype.itemsize))


def append_attribute(doc, blocks, values, component, kind, normalized=False, extrema=False):
    array = np.ascontiguousarray(values, dtype=DTYPES[component])
    field = dict(bufferView=len(blocks), componentType=component, type=kind, count=len(array))
    if normalized:
        field["normalized"] = True
    if extrema:
        field.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
    doc["bufferViews"].append({"buffer": 0, "target": 34963 if kind == "SCALAR" else 34962})
    blocks.append(array.tobytes())
    doc["accessors"].append(field)
    return len(doc["accessors"]) - 1


def cut_polygon(polygon, heights, level):
    """Return both polygons in barycentric coordinates, with shared cut vertices."""
    low, high = [], []
    for start, end in zip(polygon, polygon[1:] + polygon[:1]):
        a, b = start @ heights, end @ heights
        if a <= level:
            low.append(start)
        if a >= level:
            high.append(start)
        if min(a, b) < level < max(a, b):
            hit = start + (end - start) * ((level - a) / (b - a))
            low.append(hit)
            high.append(hit)
    return low, high


def finish(doc, blocks, primitive, survey):
    attrs = primitive["attributes"]
    original = {k: attribute(doc, blocks, i) for k, i in attrs.items()}
    pos = original["POSITION"].astype(float)
    plane = survey["surfaceHeightCoefficients"]
    height = pos @ plane[:3] + plane[3]
    along = pos @ survey["channelAxis"] + survey["offset"]
    lo, hi = survey["channelSpan"]
    # Feather into the abutments over the last metre at either limit.
    channel = np.clip(np.minimum(along - lo, hi - along), 0, 1)
    # Some pier quads extend from the streambed to the girder in a single face.
    # Insert rows in those faces so only the capillary fringe climbs out of the water.
    triangles = attribute(doc, blocks, primitive["indices"]).reshape(-1, 3)
    sources, weights, indices = [], [], []
    for tri in triangles:
        h = height[tri]
        if h.min() >= 1.1 or channel[tri].max() == 0:
            indices.extend(tri)
            continue
        parts = [list(np.eye(3))]
        for level in (-.08, .19, .42, .72, 1.1):
            if not h.min() < level < h.max():
                continue
            remaining = parts.pop()
            low, high = cut_polygon(remaining, h, level)
            parts.extend(part for part in (low, high) if len(part) >= 3)
        for part in parts:
            rows = []
            for bary in part:
                corner = np.flatnonzero(bary == 1)
                if len(corner):
                    rows.append(tri[corner[0]])
                else:
                    rows.append(len(pos) + len(sources))
                    sources.append(tri)
                    weights.append(bary)
            for j in range(1, len(rows) - 1):
                indices.extend((rows[0], rows[j], rows[j + 1]))
    if not sources:
        return
    source, weight = np.array(sources), np.array(weights)
    for name, values in original.items():
        field = doc["accessors"][attrs[name]]
        extra = np.einsum("ni,nij->nj", weight, values[source])
        if values.dtype.kind != "f":
            extra = extra.round()
        merged = np.concatenate((values, extra.astype(values.dtype)))
        attrs[name] = append_attribute(doc, blocks, merged, field["componentType"], field["type"],
                                       field.get("normalized", False), name == "POSITION")
    extended = np.vstack((pos, np.einsum("ni,nij->nj", weight, pos[source])))
    h = extended @ plane[:3] + plane[3]
    station = extended @ survey["channelAxis"] + survey["offset"]
    fade = np.clip(np.minimum(station - lo, hi - station), 0, 1)
    uneven = .085 * np.sin(station * 1.27) + .046 * np.sin(station * 3.8 + .4)
    wet = np.interp(h - uneven, [-.08,.19,.42,.72,1.1], [1,.93,.70,.23,0]) * fade
    rgb = 1 - wet[:, None] * np.array([.57,.54,.52])
    attrs["COLOR_0"] = append_attribute(doc, blocks, np.rint(rgb * 255), 5121, "VEC3", True)
    primitive["indices"] = append_attribute(doc, blocks, indices, 5123 if len(extended) < 65536 else 5125, "SCALAR")


def bake():
    survey = json.loads((ROOT / "references/bridge-waterline.json").read_text())
    catalog = ROOT / "build/streetscape.json"
    entities = json.loads(catalog.read_text())
    for row in survey["bridges"]:
        raw = (ROOT / "assets" / (row["source"] + ".glb")).read_bytes()
        assert hashlib.sha256(raw).hexdigest() == row["source"]
        doc, blocks = glb_blocks(raw)
        for mesh in doc["meshes"]:
            for primitive in mesh["primitives"]:
                if doc["materials"][primitive["material"]]["name"] in row["concrete"]:
                    finish(doc, blocks, primitive, row)
        blob = pack_glb(doc, blocks)
        digest = hashlib.sha256(blob).hexdigest()
        (ROOT / "assets" / (digest + ".glb")).write_bytes(blob)
        entity = next(e for e in entities if e["entityId"] == row["id"])
        # Retain the installed plinth or shaft finish when regenerating its input.
        installed = row["finish"]
        target = installed["assetHash"] if digest == installed["waterlineAsset"] else digest
        assert entity["assetHash"] in (row["source"], digest, target)
        entity["assetHash"] = target
        print(row["id"], digest, len(blob))
    catalog.write_text(json.dumps(entities, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    bake()
