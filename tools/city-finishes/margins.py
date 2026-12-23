# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "shapely==2.1.2"]
# ///
"""沿已有道路铺设独立石面，减去绿岛、原人行道与树穴。只处理版本化配方中选定的平面车道。"""

import json
from pathlib import Path

import numpy as np
import shapely as sh
from PIL import Image
from vegetation import (
    AUDIT,
    ROOT,
    checked,
    digest,
    encode,
    pack,
    pixels,
    require,
    unpack,
    write_json,
)

OUT = AUDIT / "upgrade"


def array(doc, data, i):
    a = doc["accessors"][i]
    size = {"SCALAR": 1, "VEC3": 3}[a["type"]]
    dtype = {5125: "<u4", 5123: "<u2", 5126: "<f4"}[a["componentType"]]
    require(
        "byteStride" not in doc["bufferViews"][a["bufferView"]], "铺面源应为非交错属性"
    )
    return np.frombuffer(
        data[a["bufferView"]],
        dtype,
        count=a["count"] * size,
        offset=a.get("byteOffset", 0),
    ).reshape(-1, size)


def planes(doc, data, names=None):
    require(
        all(set(n) <= {"name", "mesh"} for n in doc["nodes"]), "只接受无节点变换的地面"
    )
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            name = doc["materials"][p["material"]]["name"]
            if names and name not in names:
                continue
            pos = array(doc, data, p["attributes"]["POSITION"])
            yield pos[array(doc, data, p["indices"]).reshape(-1, 3)]


def footprint(triangles):
    polys = sh.polygons(triangles[:, :, [0, 2]].astype(float))
    return sh.union_all(polys[sh.area(polys) > 1e-7], grid_size=0.001)


def build(config):
    road, walk = config["road"], config["sidewalk"]
    bodies = {
        r["id"]: r["body"]
        for r in json.loads((AUDIT / "base.json").read_bytes())["entities"]
    }
    report = json.loads((OUT / "ground/report.json").read_bytes())
    assets = json.loads((OUT / "ground/assets.json").read_bytes())

    def source(key):
        require(report[key]["source"] == bodies[key]["assetHash"], "地表源版本不符")
        return unpack(checked(ROOT / assets[key], report[key]["result"]))

    doc, data = source(road)
    other, buf = source(walk)
    require(
        bodies[road]["transform"] == bodies[walk]["transform"], "道路和步道朝向不一致"
    )
    yaw = np.deg2rad(bodies[road]["transform"]["yaw"])
    c, s = np.cos(yaw), np.sin(yaw)

    def center(key):
        b = bodies[key]["bounds"]
        return np.array([b["min"], b["max"]]).mean(axis=0)[[0, 2]]

    offset = np.array([[c, -s], [s, c]]) @ (center(walk) - center(road))
    paved = np.concatenate(list(planes(other, buf))).astype(float)
    paved[:, :, [0, 2]] += offset
    lanes = np.concatenate(list(planes(doc, data, config["lanes"])))
    street = footprint(lanes)
    reserve = sh.union_all(
        [
            footprint(paved),
            footprint(np.concatenate(list(planes(doc, data, config["islands"])))),
        ]
    )
    original = np.concatenate(list(planes(doc, data))).reshape(-1, 3)
    lo, hi = original.min(axis=0), original.max(axis=0)
    rect = sh.box(lo[0] + 0.01, lo[2] + 0.01, hi[0] - 0.01, hi[2] - 0.01)
    rim = street.buffer(config["width"], quad_segs=3).intersection(rect)
    surface = rim.difference(street.union(reserve).buffer(0.004, quad_segs=2))
    polygons = [p for p in sh.get_parts(surface) if p.area > 0.07]
    slab = sh.union_all(polygons)
    require(
        slab.area > 0 and slab.intersection(reserve.union(street)).area < 1e-6,
        "铺装覆盖已有物件",
    )
    mesh = sh.constrained_delaunay_triangles(slab)
    verts = np.array([list(t.exterior.coords)[:3] for t in mesh.geoms]).reshape(-1, 2)

    # 由原车道的切平面还原地球曲率与毫米级高程差。
    def basis(xz):
        return np.column_stack((np.ones(len(xz)), xz, (xz * xz).sum(axis=1)))

    roadpts = lanes.reshape(-1, 3).astype(float)
    height = np.linalg.lstsq(basis(roadpts[:, [0, 2]]), roadpts[:, 1], rcond=None)[0]
    y = basis(verts) @ height + config["height"]
    require(y.min() > lo[1] and y.max() < hi[1], "高程超出原道路")
    pos = np.column_stack((verts[:, 0], y, verts[:, 1])).astype("<f4")
    idx = np.arange(len(pos), dtype="<u4").reshape(-1, 3)
    n = np.cross(pos[idx[:, 1]] - pos[idx[:, 0]], pos[idx[:, 2]] - pos[idx[:, 0]])
    idx[n[:, 1] < 0] = idx[n[:, 1] < 0, ::-1]

    def view(raw):
        data.append(raw)
        doc["bufferViews"].append({"buffer": 0})
        return len(data) - 1

    def attr(a, kind):
        doc["accessors"].append(
            {
                "bufferView": view(a.tobytes()),
                "componentType": 5125 if kind == "SCALAR" else 5126,
                "count": len(a),
                "type": kind,
                "min": a.min(axis=0).tolist(),
                "max": a.max(axis=0).tolist(),
            }
        )
        return len(doc["accessors"]) - 1

    def texture(rgb):
        doc["images"].append(
            {
                "bufferView": view(encode(Image.fromarray(rgb), jpeg=True)),
                "mimeType": "image/jpeg",
            }
        )
        doc["textures"].append({"source": len(doc["images"]) - 1})
        return {"index": len(doc["textures"]) - 1}

    def scan(suffix):
        with Image.open(
            ROOT / f"web/src/assets/geography/pavers-{suffix}.webp"
        ) as image:
            return np.asarray(
                image.convert("RGB").resize((512, 512), Image.Resampling.LANCZOS)
            )

    linear = scan("surface").astype(float)
    nz = np.sqrt(np.maximum(0, 1 - ((linear[:, :, :2] / 127.5 - 1) ** 2).sum(axis=2)))
    normal = np.dstack((linear[:, :, :2], 127.5 * (1 + nz))).astype("uint8")
    mr = np.zeros_like(normal)
    mr[:, :, 0], mr[:, :, 1] = 255, linear[:, :, 2]
    pbr = {
        "baseColorTexture": texture(scan("color")),
        "metallicRoughnessTexture": texture(mr),
        "metallicFactor": 0,
        "roughnessFactor": 1,
        "baseColorFactor": [0.92, 0.89, 0.83, 1],
    }
    doc["materials"].append(
        {
            "name": config["slab"],
            "normalTexture": texture(normal),
            "pbrMetallicRoughness": pbr,
        }
    )
    attrs = {
        "POSITION": attr(pos, "VEC3"),
        "NORMAL": attr(np.tile(np.float32([0, 1, 0]), (len(pos), 1)), "VEC3"),
        "TEXCOORD_0": attr((verts / 2).astype("<f4"), "VEC2"),
    }
    primitive = {
        "attributes": attrs,
        "indices": attr(idx.reshape(-1, 1), "SCALAR"),
        "material": len(doc["materials"]) - 1,
    }
    doc["meshes"].append({"name": config["slab"], "primitives": [primitive]})
    doc["nodes"].append({"name": config["slab"], "mesh": len(doc["meshes"]) - 1})
    doc["scenes"][doc.get("scene", 0)]["nodes"].append(len(doc["nodes"]) - 1)
    doc["asset"]["copyright"] = (
        doc["asset"].get("copyright", "") + " / Granite Tile 04 · Poly Haven CC0"
    )
    pixels(doc, data)
    payload = pack(doc, data)
    path = OUT / "street.glb"
    path.write_bytes(payload)
    meta = {
        "source": report[road]["result"],
        "sha256": digest(payload),
        "addedTriangles": len(idx),
        "area": slab.area,
        "asset": path.relative_to(ROOT).as_posix(),
    }
    write_json(OUT / "margin.json", meta)
    print(meta)


if __name__ == "__main__":
    build(json.loads(Path(__file__).with_name("edition.json").read_bytes())["margin"])
