"""Give the mapped viewing terraces a dry inland approach and stepped river edge."""

import argparse
import copy
import hashlib
import json
from pathlib import Path

import numpy as np
import shapely
from shapely.geometry import LineString, MultiLineString, Point, Polygon, box
from shapely.ops import unary_union

from facade_atlas import glb_blocks, pack_glb


def bake(raw, survey):
    if hashlib.sha256(raw).hexdigest() != survey["source"]:
        raise ValueError(
            "Expected the adjoining river court with its granite paving scan"
        )
    doc, blocks = glb_blocks(raw)
    ring = survey["ring"]
    edges = [LineString([p, ring[(i + 1) % len(ring)]]) for i, p in enumerate(ring)]
    waterside = unary_union([edges[i] for i in survey["waterEdges"]])
    land = MultiLineString(
        [e for i, e in enumerate(edges) if i not in survey["waterEdges"]]
    )
    area = Polygon(ring)
    grade_x, grade_z, intercept = survey["grade"]

    def level(x, z, lift):
        distance = land.distance(Point(x, z))
        ramp = min(1.0, distance / 3.5)
        return grade_x * x + grade_z * z + intercept + 0.07 + lift * ramp

    def tint(x, z, light):
        drift = (
            0.965
            + 0.036 * np.sin(0.43 * x + 0.1 * z)
            + 0.022 * np.cos(0.34 * z - 0.14 * x)
        )
        return np.rint(np.clip(255 * drift * np.array(light), 0, 255)).astype(
            "u1"
        ).tolist() + [255]

    pos, norms, uv, colors = [], [], [], []

    def triangle(points, coords, shades, direction):
        v = np.asarray(points)
        normal = np.cross(v[1] - v[0], v[2] - v[0])
        size = np.linalg.norm(normal)
        if size < 1e-6:
            return
        normal /= size
        order = [0, 1, 2] if normal @ direction >= 0 else [0, 2, 1]
        if order[1] == 2:
            normal = -normal
        for k in order:
            pos.append(v[k])
            norms.append(normal)
            uv.append(coords[k])
            colors.append(shades[k])

    def top(poly, lift, shade):
        # Clip to small tiles so the accessible inland approach can follow the grade.
        minx, minz, maxx, maxz = poly.bounds
        for x in np.arange(np.floor(minx / 4) * 4, maxx, 4):
            for z in np.arange(np.floor(minz / 4) * 4, maxz, 4):
                tile = poly.intersection(box(x, z, x + 4, z + 4))
                for face in shapely.constrained_delaunay_triangles(tile).geoms:
                    coords = np.array(face.exterior.coords[:3])
                    pts = [[i, level(i, j, lift), j] for i, j in coords]
                    triangle(
                        pts,
                        coords @ np.array([[0.28, -0.46], [0.46, 0.28]]),
                        [tint(i, j, shade) for i, j in coords],
                        [0, 1, 0],
                    )

    def face_edges(boundary, low, high):
        for line in shapely.get_parts(boundary):
            if line.geom_type != "LineString":
                continue
            coords = np.asarray(line.coords)
            for start, end in zip(coords, coords[1:]):
                delta = end - start
                length = np.linalg.norm(delta)
                if length < 0.001:
                    continue
                n = max(1, int(np.ceil(length / 1.25)))
                normal = np.array([delta[1], 0, -delta[0]]) / length
                # Face towards the river or the lower tread.
                test = (start + end) * 0.5
                probe = Point(test + 0.05 * normal[[0, 2]])
                toward_inland = (
                    area.contains(probe)
                    if boundary is waterside
                    else (
                        waterside.distance(probe)
                        > waterside.distance(Point(test - 0.05 * normal[[0, 2]]))
                    )
                )
                if toward_inland:
                    normal = -normal
                for k in range(n):
                    a = start + delta * k / n
                    b = start + delta * (k + 1) / n
                    xz = np.array([a, b, b, a])
                    lifts = [low, low, high, high]
                    verts = [[x, level(x, z, h), z] for (x, z), h in zip(xz, lifts)]
                    tx = [
                        [k * length / n / 1.6, verts[0][1] / 1.6],
                        [(k + 1) * length / n / 1.6, verts[1][1] / 1.6],
                        [(k + 1) * length / n / 1.6, verts[2][1] / 1.6],
                        [k * length / n / 1.6, verts[3][1] / 1.6],
                    ]
                    t = [
                        tint(
                            x,
                            z,
                            ([0.11, 0.15, 0.14] if h <= 0.05 else [0.25, 0.28, 0.26]),
                        )
                        for (x, z), h in zip(xz, lifts)
                    ]
                    for ix in ([0, 1, 2], [0, 2, 3]):
                        triangle(
                            [verts[i] for i in ix],
                            [tx[i] for i in ix],
                            [t[i] for i in ix],
                            normal,
                        )

    lower = waterside.buffer(0.88, join_style="mitre", cap_style="flat")
    middle = waterside.buffer(1.8, join_style="mitre", cap_style="flat")
    top(area.intersection(lower), 0.19, [0.22, 0.29, 0.27])
    top(area.intersection(middle).difference(lower), 0.53, [0.40, 0.43, 0.39])
    top(area.difference(middle), 0.85, [0.64, 0.61, 0.54])
    face_edges(waterside, -0.44, 0.19)
    face_edges(lower.boundary.intersection(area), 0.19, 0.53)
    face_edges(middle.boundary.intersection(area), 0.53, 0.85)

    bounds = survey["baseBounds"]
    old_low, old_high = np.array(bounds["min"]), np.array(bounds["max"])

    def pivot(low, high):
        center = (low + high) / 2
        center[1] = low[1]
        return center

    old_center = pivot(old_low, old_high)
    world = np.asarray(pos)
    low = np.minimum(world.min(0), old_low)
    high = np.maximum(world.max(0), old_high)
    center = pivot(low, high)
    old_pos = doc["accessors"][
        doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]
    ]
    view = old_pos["bufferView"]
    original = np.frombuffer(blocks[view], dtype="<f4").reshape(-1, 3)
    shifted = (original + old_center - center).astype("<f4")
    blocks[view] = shifted.tobytes()
    old_pos.update(min=shifted.min(0).tolist(), max=shifted.max(0).tolist())

    def attribute(values, kind, dtype, component, normalized=False):
        data = np.asarray(values, dtype=dtype)
        view = len(blocks)
        blocks.append(data.tobytes())
        doc["bufferViews"].append(dict(buffer=0, byteLength=data.nbytes, target=34962))
        index = len(doc["accessors"])
        acc = dict(componentType=component, type=kind, count=len(data), bufferView=view)
        if normalized:
            acc["normalized"] = True
        if values is relative:
            acc.update(min=data.min(0).tolist(), max=data.max(0).tolist())
        doc["accessors"].append(acc)
        return index

    relative = world - center
    mat = copy.deepcopy(doc["materials"][0])
    mat["name"] = "Queen Elizabeth river terrace granite"
    mat["doubleSided"] = True
    terrain_material = len(doc["materials"])
    doc["materials"].append(mat)
    attrs = {
        "POSITION": attribute(relative, "VEC3", "<f4", 5126),
        "NORMAL": attribute(norms, "VEC3", "<f4", 5126),
        "TEXCOORD_0": attribute(uv, "VEC2", "<f4", 5126),
        "COLOR_0": attribute(colors, "VEC4", "u1", 5121, True),
    }
    doc["meshes"][0]["primitives"].append(
        dict(material=terrain_material, attributes=attrs, mode=4)
    )
    return pack_glb(doc, blocks), dict(min=low.tolist(), max=high.tolist())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("survey", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    model, bounds = bake(args.source.read_bytes(), json.loads(args.survey.read_text()))
    args.output.write_bytes(model)
    print(json.dumps(bounds))
