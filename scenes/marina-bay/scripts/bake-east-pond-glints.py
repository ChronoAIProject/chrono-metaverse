"""Give the mapped pond beds a partial sky reflection across the existing bank model."""

import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
import shapely
from shapely.geometry import box, Point, Polygon

from facade_atlas import glb_blocks, pack_glb


def pond_mesh(ponds):
    positions, color = [], []
    for pond in ponds:
        outer = np.asarray(pond["outer"])
        holes = [np.asarray(r)[:, [0, 2]] for r in pond["holes"]]
        polygon = Polygon(outer[:, [0, 2]], holes)
        plane = np.linalg.lstsq(
            np.c_[outer[:, 0], outer[:, 2], np.ones(len(outer))],
            outer[:, 1],
            rcond=None,
        )[0]
        # Subdivide the silhouette so wetness can fade into the existing painted bank.
        left, bottom, right, top = polygon.bounds
        for x in np.arange(np.floor(left / 10) * 10, right, 10):
            for z in np.arange(np.floor(bottom / 10) * 10, top, 10):
                patch = polygon.intersection(box(x, z, x + 10, z + 10))
                for face in shapely.constrained_delaunay_triangles(patch).geoms:
                    xz = np.array(face.exterior.coords[:3])
                    points = np.c_[xz[:, 0], xz @ plane[:2] + plane[2] + 0.12, xz[:, 1]]
                    if np.cross(points[1] - points[0], points[2] - points[0])[1] < 0:
                        points = points[::-1]
                    for p in points:
                        depth = polygon.boundary.distance(Point(p[0], p[2]))
                        weight = np.clip((depth - 0.65) / 6.0, 0, 1)
                        weight *= weight * (3 - 2 * weight)
                        positions.append(p)
                        color.append([255, 255, 255, round(255 * 0.37 * weight)])
    return np.asarray(positions), np.asarray(color, dtype="u1")


def pivot(bounds):
    low, high = np.asarray(bounds["min"]), np.asarray(bounds["max"])
    center = (low + high) / 2
    center[1] = low[1]
    return center


def bake(raw, survey):
    if hashlib.sha256(raw).hexdigest() != survey["source"]:
        raise ValueError("Expected the registered east reservoir bank")
    doc, blocks = glb_blocks(raw)
    world, colors = pond_mesh(survey["ponds"])
    old_bounds = survey["baseBounds"]
    bounds = {
        key: op(np.asarray(old_bounds[key]), axis(world, axis=0)).tolist()
        for key, op, axis in [("min", np.minimum, np.min), ("max", np.maximum, np.max)]
    }
    center = pivot(bounds)
    bank = doc["meshes"][0]["primitives"][0]
    position = doc["accessors"][bank["attributes"]["POSITION"]]
    view = position["bufferView"]
    original = np.frombuffer(blocks[view], dtype="<f4").reshape(-1, 3)
    shifted = (original + pivot(old_bounds) - center).astype("<f4")
    blocks[view] = shifted.tobytes()
    position.update(min=shifted.min(0).tolist(), max=shifted.max(0).tolist())

    def buffer(data, target=None):
        view = len(blocks)
        blocks.append(data)
        spec = {"buffer": 0, "byteLength": len(data)}
        if target:
            spec["target"] = target
        doc["bufferViews"].append(spec)
        return view

    def attribute(data, kind, component=5126, normalized=False, bounds=False):
        arr = np.ascontiguousarray(data, dtype="u1" if normalized else "<f4")
        acc = dict(
            bufferView=buffer(arr.tobytes(), 34962),
            componentType=component,
            count=len(arr),
            type=kind,
        )
        if normalized:
            acc["normalized"] = True
        if bounds:
            acc.update(min=arr.min(0).tolist(), max=arr.max(0).tolist())
        i = len(doc["accessors"])
        doc["accessors"].append(acc)
        return i

    def texture(pixel):
        stream = io.BytesIO()
        Image.new("RGB", (1, 1), pixel).save(stream, format="PNG")
        index = len(doc["images"])
        doc["images"].append(
            {"mimeType": "image/png", "bufferView": buffer(stream.getvalue())}
        )
        i = len(doc["textures"])
        doc["textures"].append({"source": index})
        return {"index": i}

    # The viewer combines the live sky and the normal field with the visible bed.
    material = dict(
        name="Marina East sheltered pond film",
        alphaMode="BLEND",
        extras={"waterSurface": "pool"},
        pbrMetallicRoughness={
            "metallicFactor": 0.0,
            "roughnessFactor": 0.48,
            "baseColorTexture": texture((50, 66, 46)),
        },
        normalTexture=texture((128, 128, 255)),
    )
    index = len(doc["materials"])
    doc["materials"].append(material)
    pos = attribute(world - center, "VEC3", bounds=True)
    normal = attribute(np.tile([0.0, 1.0, 0.0], (len(world), 1)), "VEC3")
    uv = attribute((world[:, [0, 2]] - center[[0, 2]]) / 2, "VEC2")
    color = attribute(colors, "VEC4", 5121, normalized=True)
    doc["meshes"][0]["primitives"].append(
        dict(
            material=index,
            mode=4,
            attributes={
                "POSITION": pos,
                "NORMAL": normal,
                "TEXCOORD_0": uv,
                "COLOR_0": color,
            },
        )
    )
    return pack_glb(doc, blocks), bounds


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ["bank", "survey", "output"]:
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    data, bounds = bake(args.bank.read_bytes(), json.loads(args.survey.read_bytes()))
    args.output.write_bytes(data)
    print(json.dumps(bounds))
