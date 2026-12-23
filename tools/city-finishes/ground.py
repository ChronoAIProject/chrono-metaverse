# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "scipy==1.18.1"]
# ///
"""只读场景快照，按材质槽更新城市道路、桥面和滨水铺装。"""

import argparse
import copy
import hashlib
import io
import json
import re
import struct
from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter, zoom

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / ".scene-audit"
OUT = AUDIT / "upgrade/ground"
REF = ROOT / "scenes/marina-bay/references"
MARGIN = json.loads(Path(__file__).with_name("edition.json").read_bytes())["margin"]
ROAD = MARGIN["road"]
VEGETATION = re.compile(
    r"bark|leaves|foliage|frond|trunk|shrub|bush|bough|bougainvillea|"
    r"hedge|broadleaf|sapling|branch|(?<![a-z])tree(?! beds| verges)|树皮|树叶|灌木|树干|树冠|树枝",
    re.IGNORECASE,
)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def sha(raw):
    return hashlib.sha256(raw).hexdigest()


def rgb(image, size=None):
    im = image.convert("RGB")
    return np.asarray(im.resize((size, size)) if size else im, dtype=np.float32)


class Model:
    """保留共享 bufferView、采样器与量化格式。仅改图像内容和材质，附加新流。"""

    def __init__(self, raw):
        magic, version, total, length, tag = struct.unpack_from("<4sIII4s", raw)
        check(
            (magic, version, total, tag) == (b"glTF", 2, len(raw), b"JSON"),
            "无效 GLB 头",
        )
        self.doc = doc = json.loads(raw[20 : 20 + length])
        size, binary_tag = struct.unpack_from("<I4s", raw, 20 + length)
        buf = raw[28 + length :]
        check(
            binary_tag == b"BIN\0" and len(buf) == size and len(doc["buffers"]) == 1,
            "无效 BIN",
        )
        self.views = []
        for info in doc["bufferViews"]:
            start = info.get("byteOffset", 0)
            stop = start + info["byteLength"]
            check(info["buffer"] == 0 and 0 <= start < stop <= size, "bufferView 越界")
            self.views.append(buf[start:stop])
        self.materials = doc["materials"]
        self.parts = [p for mesh in doc["meshes"] for p in mesh["primitives"]]

    def append(self, raw, **metadata):
        self.doc["bufferViews"].append({"buffer": 0, **metadata})
        self.views.append(raw)
        return len(self.views) - 1

    def read(self, index):
        acc = self.doc["accessors"][index]
        view = acc["bufferView"]
        dtype = np.dtype(
            {
                5126: "<f4",
                5125: "<u4",
                5123: "<u2",
                5122: "<i2",
                5120: "i1",
                5121: "u1",
            }[acc["componentType"]]
        )
        dim = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
        stride = self.doc["bufferViews"][view].get("byteStride", dim * dtype.itemsize)
        return np.ndarray(
            (acc["count"], dim),
            dtype=dtype,
            buffer=self.views[view],
            offset=acc.get("byteOffset", 0),
            strides=(stride, dtype.itemsize),
        )

    def uv(self, part, key, uv):
        check(key not in part["attributes"], f"拒绝覆盖 {key}")
        data = np.ascontiguousarray(uv, dtype="<f4")
        check(
            data.shape
            == (self.doc["accessors"][part["attributes"]["POSITION"]]["count"], 2)
            and np.isfinite(data).all(),
            "纹理坐标无效",
        )
        part["attributes"][key] = len(self.doc["accessors"])
        self.doc["accessors"].append(
            {
                "componentType": 5126,
                "type": "VEC2",
                "count": len(data),
                "bufferView": self.append(data.tobytes(), target=34962),
                "min": data.min(axis=0).tolist(),
                "max": data.max(axis=0).tolist(),
            }
        )

    def image(self, binding):
        texture = self.doc["textures"][binding["index"]]
        return self.doc["images"][texture["source"]]

    def photo(self, values, name, *, quality=93, replace=None):
        output = io.BytesIO()
        Image.fromarray(np.clip(values, 0, 255).astype("uint8")).save(
            output, "JPEG", quality=quality, subsampling=0
        )
        if replace is not None:
            image = self.image(replace)
            self.views[image["bufferView"]] = output.getvalue()
            image.update(name=name, mimeType="image/jpeg")
            return replace
        images = self.doc.setdefault("images", [])
        textures = self.doc.setdefault("textures", [])
        images.append(
            {
                "bufferView": self.append(output.getvalue()),
                "mimeType": "image/jpeg",
                "name": name,
            }
        )
        textures.append({"source": len(images) - 1})
        return {"index": len(textures) - 1}

    def encode(self):
        buf = bytearray()
        for view, data in zip(self.doc["bufferViews"], self.views, strict=True):
            buf.extend(b"\0" * (-len(buf) % 4))
            view.update(byteOffset=len(buf), byteLength=len(data))
            buf.extend(data)
        self.doc["buffers"][0]["byteLength"] = len(buf)
        buf.extend(b"\0" * (-len(buf) % 4))
        metadata = json.dumps(self.doc, separators=(",", ":"), allow_nan=False).encode()
        metadata += b" " * (-len(metadata) % 4)
        return (
            struct.pack(
                "<4sIII4s",
                b"glTF",
                2,
                28 + len(buf) + len(metadata),
                len(metadata),
                b"JSON",
            )
            + metadata
            + struct.pack("<I4s", len(buf), b"BIN\0")
            + buf
        )


def wheel_wear(model, lanes):
    # 在原模型的米制 XZ 平面栅格化路面与标线，保留标线两边不同的接地磨损。
    span, origin, scale = np.array([80, 320]), np.array([-40, -160]), 12

    def xz(part):
        return model.read(part["attributes"]["POSITION"])[:, [0, 2]]

    def mask(parts):
        image = Image.new("L", tuple(span * scale))
        draw = ImageDraw.Draw(image)
        for part in parts:
            pixels = ((xz(part) - origin) * scale).round().astype("int32")
            for triangle in pixels[model.read(part["indices"]).reshape(-1, 3)]:
                draw.polygon([tuple(p) for p in triangle], fill=1)
        return np.asarray(image, dtype=bool)

    road_distance = distance_transform_edt(mask(lanes)) / scale
    paint_distance = distance_transform_edt(~mask(lanes[1:])) / scale
    rng = np.random.default_rng(349)

    def field(width, height):
        coarse = rng.random((height, width)).astype("f")
        return zoom(coarse, np.divide(road_distance.shape, coarse.shape), order=3)

    patches = field(14, 36)
    d = gaussian_filter(np.minimum(road_distance, paint_distance), 1.7)
    contact = np.exp(-0.5 * ((d - 0.83 + 0.08 * field(20, 30)) / 0.225) ** 2)
    tracks = gaussian_filter(contact, 1.5) * (0.72 + 0.38 * patches)
    edge = np.exp(-0.5 * (road_distance / 0.32) ** 2)
    wear = (
        242
        - 60 * tracks
        - 57 * edge
        + 30 * (patches - 0.5)
        + 12 * (field(100, 320) - 0.5)
    )
    attenuation = Image.fromarray(np.clip(wear, 120, 255).astype("uint8"))
    uv = (xz(lanes[0]) - origin) / span
    check(uv.min() >= 0 and uv.max() <= 1, "浮尔顿车道超出磨损图范围")
    model.uv(lanes[0], "TEXCOORD_1", uv)
    return model.photo(
        np.asarray(attenuation.resize((512, 2048), Image.Resampling.LANCZOS)),
        "Edge and wheel track attenuation",
    ) | {"texCoord": 1}


def fullerton(model):
    slots = {model.materials[p["material"]]["name"]: p for p in model.parts}
    names = MARGIN["lanes"] + MARGIN["islands"]
    check(
        set(slots) == set(names) and len(model.parts) == len(names), "车道材质绑定变化"
    )
    lanes = [slots[name] for name in names[:3]]
    asphalt = model.materials[lanes[0]["material"]]
    check("occlusionTexture" not in asphalt, "保留既有车道遮蔽")
    asphalt["occlusionTexture"] = wheel_wear(model, lanes)
    directory = REF / "marina-centre-roads"
    color, normal, rough = [
        rgb(Image.open(directory / f"asphalt-{role}.jpg"))
        for role in ("color", "normal", "roughness")
    ]
    grain = color - gaussian_filter(color, (6, 6, 0))
    stone = (color - color.mean((0, 1))) * 1.55 + grain * 0.8
    rough[:, :, 1] = (
        206
        + np.clip(rough[:, :, 1] - 226, -50, 40) * 1.2
        - np.clip(grain[:, :, 0], -24, 24) * 1.6
    )
    normals = model.photo(normal, "2.08 m asphalt · tangent normal", quality=97)
    surface = model.photo(rough, "2.08 m asphalt · roughness")
    for i, part in enumerate(lanes):
        mat = model.materials[part["material"]]
        pbr = mat["pbrMetallicRoughness"]
        pigment = stone * 1.6 + [214, 214, 210] if i else stone + [104, 102, 99]
        model.photo(
            pigment,
            "Road marking" if i else "Worn aggregate",
            replace=pbr["baseColorTexture"],
        )
        pbr.update(
            metallicRoughnessTexture=surface.copy(), roughnessFactor=0.83 if i else 1
        )
        mat["normalTexture"] = normals | {"scale": 1.35 if i else 1.95}

    turf = ROOT / "web/src/assets/geography"
    packed = rgb(Image.open(turf / "turf-surface.webp"), 512)
    xy = packed[:, :, :2] / 127.5 - 1
    z = np.sqrt(np.maximum(0, 1 - (xy**2).sum(2)))
    grass = model.materials[slots[names[3]]["material"]]
    grass["normalTexture"] = model.photo(
        np.dstack((packed[:, :, :2], 127.5 * (1 + z))), "Grass 004 · normal"
    ) | {"scale": 0.7}
    pbr = grass["pbrMetallicRoughness"]
    model.photo(
        rgb(Image.open(turf / "turf-color.webp"), 512),
        "Grass 004 · green strip",
        replace=pbr["baseColorTexture"],
    )
    mr = np.zeros_like(packed)
    mr[:, :, 0], mr[:, :, 1] = 255, packed[:, :, 2]
    pbr.update(
        metallicRoughnessTexture=model.photo(mr, "Grass 004 · roughness"),
        baseColorFactor=[0.81, 0.88, 0.62, 1],
    )
    model.doc["asset"]["copyright"] = (
        "© OpenStreetMap contributors · ODbL / Map Data © SLA, OneMap / "
        "Asphalt 01, Poly Haven CC0 / Grass 004, ambientCG CC0"
    )


def grit(role):
    """仅给没有底图的材料生成无缝微纹。底色由实体材质或顶点色提供。"""
    rng = np.random.default_rng(349)
    noise = rng.standard_normal((256, 256), dtype=np.float32)
    fine = gaussian_filter(noise, 0.62, mode="wrap")
    coarse = gaussian_filter(noise, 3.8, mode="wrap")
    rough = role == "soil"
    if role in ("metal", "marking"):
        value = 247 + fine * 7 + coarse * 23
    else:
        value = 234 + fine * (27 if rough else 13) + coarse * (95 if rough else 56)
    if rough:
        value -= 23 * (gaussian_filter(noise, 1.5, mode="wrap") < -0.20)
    return np.repeat(value[:, :, None], 3, axis=2)


def relief_maps(color, role, target):
    # 滤除原片中的大尺度亮度，避免把树荫、材质色带直接当高度。
    luminance = color @ np.array([0.2126, 0.7152, 0.0722], dtype="f")
    smooth = gaussian_filter(luminance, 0.62, mode="wrap")
    height = smooth - gaussian_filter(luminance, 4, mode="wrap")
    height /= max(4.0, float(height.std()))
    height = np.clip(height, -2.3, 2.3)
    # 像素行向下，OpenGL 切线空间绿通道向上。
    dx = np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)
    dy = np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)
    strength = {"metal": 0.027, "marking": 0.044, "wood": 0.075, "soil": 0.14}.get(
        role, 0.105
    )
    normal = np.dstack((-strength * dx, strength * dy, np.ones_like(dx)))
    normal /= np.linalg.norm(normal, axis=2, keepdims=True)
    packed = np.full_like(color, 255)
    packed[:, :, 1] = np.clip(
        target * 255 - 12 * height + 4 * np.hypot(dx, dy), 60, 255
    )
    # 蓝通道保持 1，让原有 metallicFactor 决定金属度。
    return 127.5 * (normal + 1), packed


def material_uv(model, index, role):
    # 共享同一材质的各图元必须读同一个通道。局部塌缩时复制其余图元的有效 UV。
    parts = [
        (i, p)
        for i, mesh in enumerate(model.doc["meshes"])
        for p in mesh["primitives"]
        if p.get("material") == index
    ]
    check(parts, "缺少材质对应的图元")
    coords = []
    for _, part in parts:
        uv0 = part["attributes"].get("TEXCOORD_0")
        uv = model.read(uv0) if uv0 is not None else None
        if uv is not None and np.ptp(uv.astype(float), axis=0).min() == 0:
            uv = None
        coords.append(uv)
    if all(uv is not None for uv in coords):
        return 0
    channel = int(any("TEXCOORD_0" in part["attributes"] for _, part in parts))
    for (mesh_index, part), uv in zip(parts, coords):
        if uv is None:
            acc = model.doc["accessors"][part["attributes"]["POSITION"]]
            xyz = model.read(part["attributes"]["POSITION"]).astype(float)
            nodes = [n for n in model.doc["nodes"] if n.get("mesh") == mesh_index]
            check(
                len(nodes) == 1
                and "matrix" not in nodes[0]
                and not acc.get("normalized"),
                "新增米制坐标需要唯一且独立的节点缩放",
            )
            x, y, z = (xyz * nodes[0].get("scale", [1, 1, 1])).T
            if role == "metal":
                # 小型街具的喷涂颗粒仅需弱起伏，斜向投影兼顾竖向表面。
                uv = np.column_stack((x + 0.37 * y, z + 0.79 * y)) / 0.36
            else:
                uv = np.column_stack((x, z)) / (2.08 if role == "marking" else 2)
        check(uv.dtype.kind == "f", "保留原量化坐标，禁止未经换算复制至浮点通道")
        model.uv(part, f"TEXCOORD_{channel}", uv)
    return channel


def tint_and_finish(model, index, role, profile):
    mat = model.materials[index]
    pbr = mat["pbrMetallicRoughness"]
    factor = pbr.get("baseColorFactor", [1, 1, 1, 1])
    pbr["baseColorFactor"] = [
        round(v * t, 7) for v, t in zip(factor[:3], profile["tint"], strict=True)
    ] + [factor[3]]
    roughness = profile["roughness"]
    channel = material_uv(model, index, role)
    if channel:
        for binding in (
            pbr.get("baseColorTexture"),
            pbr.get("metallicRoughnessTexture"),
            mat.get("normalTexture"),
        ):
            if binding:
                check(
                    not binding.get("texCoord") and not binding.get("extensions"),
                    "重映射会改变原贴图变换",
                )
                binding["texCoord"] = channel
    if "normalTexture" in mat:
        info = mat["normalTexture"]
        info["scale"] = round(min(1.8, info.get("scale", 1) * profile["relief"]), 5)
    if "metallicRoughnessTexture" in pbr:
        # 对已有扫描贴图只调整响应，保留粗糙度与金属度的原始空间分布。
        current = pbr.get("roughnessFactor", 1)
        scale = {
            "metal": 0.96,
            "wood": 0.93,
            "asphalt": 0.95,
            "marking": 0.9,
            "stone": 0.965,
            "grass": 0.98,
        }.get(role, 1.0)
        pbr["roughnessFactor"] = round(min(1, current * scale), 6)
        if "normalTexture" in mat:
            return

    pbr["roughnessFactor"] = roughness

    if "baseColorTexture" in pbr:
        binding = pbr["baseColorTexture"]
        source = model.image(binding)
        with Image.open(io.BytesIO(model.views[source["bufferView"]])) as image:
            image.thumbnail((512, 512), Image.Resampling.LANCZOS)
            color = rgb(image)
    else:
        color = grit(role)
        binding = pbr["baseColorTexture"] = model.photo(color, f"{mat['name']} · grain")
        if channel:
            binding["texCoord"] = channel

    def mapped(data, suffix):
        # 量化模型通过 KHR_texture_transform 恢复原有米制 UV，同步采样器与坐标通道。
        info = model.photo(data, f"{mat['name']} · {suffix}", quality=94)
        textures = model.doc["textures"]
        src = textures[binding["index"]]
        if "sampler" in src:
            textures[info["index"]]["sampler"] = src["sampler"]
        return copy.deepcopy(binding) | info

    normal, packed = relief_maps(color, role, roughness)
    if "normalTexture" not in mat:
        mat["normalTexture"] = mapped(normal, "normal") | {"scale": profile["relief"]}
    if "metallicRoughnessTexture" not in pbr:
        pbr.update(
            metallicRoughnessTexture=mapped(packed, "roughness"), roughnessFactor=1
        )


def verify(original, updated):
    for key in ("nodes", "scenes", "scene"):
        check(original.doc.get(key) == updated.doc.get(key), f"{key} 发生变化")
    check(len(original.parts) == len(updated.parts), "图元数量变化")
    for first, second in zip(original.parts, updated.parts):
        stripped = dict(
            second, attributes={k: second["attributes"][k] for k in first["attributes"]}
        )
        check(stripped == first, "原图元属性或材质槽变化")
    for i, acc in enumerate(original.doc["accessors"]):
        v = acc["bufferView"]
        check(
            updated.doc["accessors"][i] == acc
            and original.views[v] == updated.views[v],
            f"原始几何、UV 或顶点色变化 {i}",
        )
    for first, second in zip(original.materials, updated.materials, strict=True):
        check(first["name"] == second["name"], "材质名变化")
        if "occlusionTexture" in first:
            ao = first["occlusionTexture"]
            check(
                ao == second.get("occlusionTexture")
                and original.views[original.image(ao)["bufferView"]]
                == updated.views[updated.image(ao)["bufferView"]],
                "原始遮蔽变化",
            )


def bounds(model):
    """遍历实际场景节点，核对应用量化缩放及父节点平移后的局部包围盒。"""
    boxes = []

    def visit(index, scale, origin):
        node = model.doc["nodes"][index]
        check(
            "matrix" not in node and "rotation" not in node,
            "当前地面批次不含旋转或矩阵节点",
        )
        origin = origin + scale * node.get("translation", [0, 0, 0])
        scale = scale * node.get("scale", [1, 1, 1])
        if "mesh" in node:
            for part in model.doc["meshes"][node["mesh"]]["primitives"]:
                pos = part["attributes"]["POSITION"]
                check(
                    not model.doc["accessors"][pos].get("normalized"),
                    "位置归一化方式变化",
                )
                points = model.read(pos) * scale + origin
                boxes.extend([points.min(0), points.max(0)])
        for child in node.get("children", []):
            visit(child, scale, origin)

    for index in model.doc["scenes"][model.doc.get("scene", 0)]["nodes"]:
        visit(index, np.ones(3), np.zeros(3))
    check(boxes and np.isfinite(boxes).all(), "无有效模型包围盒")
    return [np.min(boxes, axis=0).tolist(), np.max(boxes, axis=0).tolist()]


def build_one(key, source, digest, config):
    check(sha(source) == digest, f"{key} 输入摘要不符")
    model = Model(source)
    names = [
        obj.get("name", "")
        for role in ("meshes", "materials", "nodes")
        for obj in model.doc[role]
    ]
    check(not VEGETATION.search(" ".join([key, *names])), f"{key} 含植被，拒绝处理")
    if key == ROAD:
        fullerton(model)
    slots = config["models"][key]
    check(
        set(slots) <= {mat["name"] for mat in model.materials},
        f"{key} 材质名与配方不一致",
    )
    for index, mat in enumerate(model.materials):
        role = slots.get(mat["name"])
        if role and role != "pilot":
            tint_and_finish(model, index, role, config["finishes"][role])
    output = model.encode()
    verify(Model(source), Model(output))
    return output


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--repeat", action="store_true", help="在内存中重建第二次并检查逐字节一致"
    )
    args = parser.parse_args()
    config = json.loads(Path(__file__).with_name("ground.v1.json").read_bytes())
    check(config["version"] == 1, "未知材质版本")
    snapshot = json.loads((AUDIT / "base.json").read_bytes())
    files = {
        row["hash"]: row["path"]
        for row in json.loads((AUDIT / "manifest.json").read_bytes())["assets"]
    }
    entities = {row["id"]: row["body"] for row in snapshot["entities"]}
    OUT.mkdir(parents=True, exist_ok=True)
    assets, report = {}, {}
    counts = Counter()
    with TemporaryDirectory(dir=OUT) as directory:
        stage = Path(directory)
        for key, slots in config["models"].items():
            check(re.fullmatch(r"bay\.[a-z0-9-]+", key), "无效实体编号")
            digest = entities[key]["assetHash"]
            source = (ROOT / files[digest]).read_bytes()
            output = build_one(key, source, digest, config)
            local = bounds(Model(output))
            check(local == bounds(Model(source)), f"{key} 包围盒变化")
            if args.repeat:
                check(
                    output == build_one(key, source, digest, config),
                    f"{key} 重建结果不同",
                )
            filename = key.removeprefix("bay.") + ".glb"
            (stage / filename).write_bytes(output)
            assets[key] = (OUT / filename).relative_to(ROOT).as_posix()
            report[key] = {
                "source": digest,
                "result": sha(output),
                "before": len(source),
                "after": len(output),
                "bounds": entities[key]["bounds"],
                "modelBounds": local,
                "slots": slots,
            }
            counts.update(slots.values())
        (stage / "report.json").write_text(
            json.dumps(report, indent=2, ensure_ascii=False) + "\n"
        )
        (stage / "assets.json").write_text(json.dumps(assets, indent=2) + "\n")
        for path in sorted(stage.glob("*.glb")):
            path.replace(OUT / path.name)
        for name in ("report.json", "assets.json"):
            (stage / name).replace(OUT / name)
    print(len(assets), "个模型", counts.total(), "个材质", counts)
    print(
        sum(r["before"] for r in report.values()),
        "→",
        sum(r["after"] for r in report.values()),
        "字节",
    )
    print(ROAD, report[ROAD]["result"])
    print(
        "原几何、UV、遮蔽、节点及包围盒验证通过"
        + ("，逐字节重复构建通过" if args.repeat else "")
    )


if __name__ == "__main__":
    main()
