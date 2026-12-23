# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["bpy==4.5.17", "numpy<2"]
# ///
"""构建独立可编辑工程和材质资产库，保留原始 glTF 数据流与授权说明。"""

import hashlib
import json
import math
import struct
import sys
from pathlib import Path

import bpy
from mathutils import Quaternion, Vector

ROOT = Path(__file__).resolve().parents[2]
STREET = "--street" in sys.argv
OUT = ROOT / ".scene-audit" / ("street" if STREET else "upgrade")


def checked(path, expected):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(path)
    return data


def apply(op):
    if "FINISHED" not in op:
        raise RuntimeError(str(op))


def pivot(box):
    a, b = box["min"], box["max"]
    return Vector(((a[0] + b[0]) / 2, -(a[2] + b[2]) / 2, a[1]))


def unique_faces(data):
    # Blender 网格清理会合并索引相同、绕向可能相反的重复三角面。
    n = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20 : 20 + n])
    total = 0
    for mesh in doc["meshes"]:
        for p in mesh["primitives"]:
            if "indices" not in p:
                total += doc["accessors"][p["attributes"]["POSITION"]]["count"] // 3
                continue
            a = doc["accessors"][p["indices"]]
            buf = doc["bufferViews"][a["bufferView"]]
            start = 28 + n + buf.get("byteOffset", 0) + a.get("byteOffset", 0)
            fmt = "<3" + {5121: "B", 5123: "H", 5125: "I"}[a["componentType"]]
            faces = struct.iter_unpack(
                fmt,
                memoryview(data)[
                    start : start + a["count"] // 3 * struct.calcsize(fmt)
                ],
            )
            total += len({tuple(sorted(f)) for f in faces if len(set(f)) == 3})
    return total


def add(name, body, record, path):
    if body["assetHash"] != record["hash"] or not path.is_relative_to(OUT):
        raise ValueError(name)
    data = checked(path, record["hash"])
    group = bpy.data.collections.new(name)
    bpy.context.scene.collection.children.link(group)
    old = set(bpy.data.objects)
    old_materials = set(bpy.data.materials)
    apply(
        bpy.ops.import_scene.gltf(
            filepath=str(path), merge_vertices=False, import_pack_images=True
        )
    )
    imported = set(bpy.data.objects) - old
    root = bpy.data.objects.new(name, None)
    group.objects.link(root)
    root["实体"] = name
    root["来源模型"] = record["hash"]
    if set(body.get("transform", {})) - {"yaw"}:
        raise ValueError(name)
    # 与网站保持相同的底面中心。导入器已把 Y 向上转换为 Z 向上。
    yaw = math.radians(body.get("transform", {}).get("yaw", 0))
    root.rotation_euler.z = yaw
    root.location = pivot(body["bounds"])
    if yaw:
        root.location -= Quaternion((0, 0, 1), yaw) @ pivot(record["box"])
    for obj in imported:
        if not obj.parent:
            obj.parent = root
        for current in list(obj.users_collection):
            current.objects.unlink(obj)
        group.objects.link(obj)
    count = sum(len(o.data.loop_triangles) for o in imported if o.type == "MESH")
    if count != record["triangles"] and count != unique_faces(data):
        raise ValueError((name, count, record["triangles"]))
    record["editable"] = count
    for mat in set(bpy.data.materials) - old_materials:
        if count != record["triangles"]:
            mat.use_backface_culling = False
        mat.asset_mark()
        mat.asset_data.description = body.get("label", name)
        tag = "树木与绿化" if "foliageMaterials" in body["props"] else "地面与街具"
        if "街侧开间" in body["props"]:
            tag = "沿街立面"
        mat.asset_data.tags.new(tag)
        mat["实体"] = name
        mat["模型"] = record["hash"]
        if not mat.use_nodes:
            raise ValueError(mat.name)
    return {"名称": body.get("label"), "摘要": record["hash"], "属性": body["props"]}


def save(name, records):
    notes = bpy.data.texts.get("来源与许可.json") or bpy.data.texts.new(
        "来源与许可.json"
    )
    notes.clear()
    notes.write(
        json.dumps(
            {
                "说明": "来自外景第349版。已调整底色、法线与粗糙度，补铺局部路缘。王棕改编自 0 A.D. / Wildfire Games，遵循 CC BY-SA 3.0。作者与各项许可见下。",
                "资产": records,
            },
            ensure_ascii=False,
            indent=2,
        )
    )
    for screen in bpy.data.screens:
        for area in screen.areas:
            if area.type == "VIEW_3D":
                view = area.spaces.active
                view.clip_end = 20000
                view.overlay.show_extras = False
                view.shading.color_type = "TEXTURE"
                view.region_3d.view_location = (258, -515, -57)
                view.region_3d.view_distance = 49 if name == "Street" else 265
                view.region_3d.view_rotation = Quaternion((0, 0, 1), 3.25) @ Quaternion(
                    (1, 0, 0), 1.06
                )
    bpy.ops.object.select_all(action="DESELECT")
    bpy.context.view_layer.objects.active = None
    apply(bpy.ops.file.pack_all())
    apply(
        bpy.ops.wm.save_as_mainfile(
            filepath=str(OUT / (name + ".blend")), compress=True
        )
    )


def audit(name, expected):
    path = OUT / (name + ".blend")
    apply(bpy.ops.wm.open_mainfile(filepath=str(path), load_ui=False))
    images = [i for i in bpy.data.images if i.type == "IMAGE"]
    materials = list(bpy.data.materials)
    if not images or any(not i.packed_file or min(i.size) < 1 for i in images):
        raise ValueError("贴图缺失 " + name)
    if not materials or any(not m.asset_data or not m.use_nodes for m in materials):
        raise ValueError("节点或资产标记缺失 " + name)
    if not any(n.type == "NORMAL_MAP" for m in materials for n in m.node_tree.nodes):
        raise ValueError("法线节点缺失")
    triangles = sum(
        len(o.data.loop_triangles) for o in bpy.data.objects if o.type == "MESH"
    )
    if triangles != expected or not bpy.data.texts.get("来源与许可.json"):
        raise ValueError((name, triangles, expected))
    return {
        "triangles": triangles,
        "materials": len(materials),
        "images": len(images),
        "meshes": len(bpy.data.meshes),
        "bytes": path.stat().st_size,
    }


def main():
    summary = json.loads((OUT / "summary.json").read_bytes())
    snapshot = json.loads(checked(OUT / "candidate.json", summary["candidate"]))
    entities = {e["id"]: e["body"] for e in snapshot["entities"]}
    paths = json.loads((OUT / "files.json").read_bytes())
    records = summary["results"]
    edition = json.loads(Path(__file__).with_name("edition.json").read_bytes())
    street = [
        edition["margin"]["road"],
        edition["margin"]["sidewalk"],
        edition["streetTrees"],
    ]
    apply(bpy.ops.wm.read_factory_settings(use_empty=True))
    bpy.context.preferences.filepaths.save_version = 0
    notes = {}
    totals = {}
    batches = [("Street", street), ("City", sorted(set(records) - set(street)))]
    if STREET:
        batches = [("Street", sorted(records))]
    for title, batch in batches:
        for key in batch:
            record = records[key]
            notes[key] = add(
                key, entities[key], record, (ROOT / paths[record["hash"]]).resolve()
            )
        save(title, notes)
        totals[title] = sum(records[k]["editable"] for k in notes)
    bpy.data.libraries.write(
        str(OUT / "Materials.blend"),
        set(bpy.data.materials) | {bpy.data.texts["来源与许可.json"]},
        fake_user=True,
        compress=True,
    )
    totals["Materials"] = 0
    results = {name: audit(name, count) for name, count in totals.items()}
    if (
        results["Materials"]["materials"]
        != results["Street" if STREET else "City"]["materials"]
    ):
        raise ValueError("材质库未收全")
    output = {
        "version": bpy.app.version_string,
        "candidate": summary["candidate"],
        "files": results,
    }
    (OUT / "blender.json").write_text(json.dumps(output, indent=2))
    print(output)


if __name__ == "__main__":
    main()
