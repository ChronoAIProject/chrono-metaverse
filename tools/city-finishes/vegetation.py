# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""第 349 版植物材质离线烘焙。uv run --script tools/city-finishes/vegetation.py"""

import json
import struct
from collections import Counter
from copy import deepcopy
from functools import lru_cache
from hashlib import sha256
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / ".scene-audit"
OUTPUT = AUDIT / "upgrade/vegetation"
MANIFEST = "d55988c6c0e10aa4c7d5f3f856b52db2861dee019b3f5ce1ce589e6e692a3e77"
# 只处理已核实的材质，素材名不作为树种依据。
RULES = json.loads(Path(__file__).with_name("vegetation.v1.json").read_bytes())
FOCUS = set(RULES["focus"])
SPECIES = RULES["species"]
GROUPS = RULES["groups"]
ROLE = {name: role for role, names in GROUPS.items() for name in names}
if (
    RULES["version"] != 1
    or set(GROUPS) != {"bark", "palm", "regional", "survey", "leaf", "shrub"}
    or len(ROLE) != sum(map(len, GROUPS.values()))
):
    raise ValueError("植物配方版本、类别或材质归属冲突")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def checked(path, expected):
    data = path.read_bytes()
    require(digest(data) == expected, f"来源摘要不符 {path.name}")
    return data


def unpack(raw):
    require(28 <= len(raw) <= 50 * 1024**2, "GLB 长度异常")
    magic, version, total, size, kind = struct.unpack_from("<4sIII4s", raw)
    require(
        (magic, version, total, kind) == (b"glTF", 2, len(raw), b"JSON")
        and size % 4 == 0
        and size + 28 <= total,
        "GLB 头异常",
    )
    length, kind = struct.unpack_from("<I4s", raw, 20 + size)
    require(
        kind == b"BIN\0" and length % 4 == 0 and length + size + 28 == total,
        "BIN 长度异常",
    )
    doc = json.loads(raw[20 : 20 + size])
    buffers = doc["buffers"]
    require(
        len(buffers) == 1
        and "uri" not in buffers[0]
        and 0 <= length - buffers[0]["byteLength"] < 4,
        "仅支持单一内嵌缓冲区",
    )
    binary = raw[28 + size :]
    parts = []
    for view in doc["bufferViews"]:
        start = view.get("byteOffset", 0)
        end = start + view["byteLength"]
        require(
            view["buffer"] == 0 and 0 <= start < end <= buffers[0]["byteLength"],
            "缓冲区越界",
        )
        parts.append(binary[start:end])
    return doc, parts


def pack(doc, parts):
    require(len(parts) == len(doc["bufferViews"]), "视图缺失")
    binary = bytearray()
    for view, data in zip(doc["bufferViews"], parts, strict=True):
        view.update(byteOffset=len(binary), byteLength=len(data))
        binary.extend(data)
        binary.extend(bytes(-len(binary) % 4))
    doc["buffers"][0]["byteLength"] = len(binary)
    header = json.dumps(
        doc, separators=(",", ":"), ensure_ascii=False, allow_nan=False
    ).encode()
    header += b" " * (-len(header) % 4)
    return (
        struct.pack(
            "<4sIII4s", b"glTF", 2, 28 + len(header) + len(binary), len(header), b"JSON"
        )
        + header
        + struct.pack("<I4s", len(binary), b"BIN\0")
        + binary
    )


def pixels(doc, parts):
    total = 0
    require(len(doc["images"]) <= 64 and len(doc["textures"]) <= 256, "贴图过多")
    for desc in doc["images"]:
        require(
            "uri" not in desc and 0 <= desc["bufferView"] < len(parts), "只支持内嵌贴图"
        )
        with Image.open(BytesIO(parts[desc["bufferView"]])) as image:
            require(
                image.format in ("PNG", "JPEG")
                and desc["mimeType"] == Image.MIME[image.format],
                "贴图格式不匹配",
            )
            require(max(image.size) <= 2048, "贴图边长超限")
            total += image.width * image.height
    require(total <= 4 * 2048**2, "贴图像素超限")
    return total


def encode(image, jpeg=False):
    out = BytesIO()
    if jpeg:
        image.save(out, "JPEG", quality=94, subsampling=0, optimize=True)
    else:
        image.save(out, "PNG", compress_level=6)
    return out.getvalue()


def tint(rgb, role, name):
    # 只调 sRGB 底色，保留亮度次序。较暗叶团偏冷，亮处露出暖黄的新叶。
    r, g, b = np.moveaxis(rgb.astype(np.float32), -1, 0)
    y = 0.23 * r + 0.68 * g + 0.09 * b
    if role == "bark":
        # 低反差桉树皮有明显的浅色剥落条，保留树皮本身的纵向纹理。
        gain = RULES["barkContrast"].get(name, RULES["barkContrast"]["default"])
        detail = gain * np.clip(y - y.mean(), -55, 65)
        channels = r + detail + 11, g + detail + 10, b + detail + 9
    elif role == "survey":
        # 此层按实测顶点色着色，底图仅微调叶团反差。
        detail = 0.10 * (y - 184)
        channels = r + detail, g + detail, b + detail
    else:
        light = np.clip((y - 89) / 40, -1, 1)
        # 混合图集内的红叶、枝干和棕榈树皮保留暖色，避免整体染成绿色。
        green = np.clip((g - r + 16) / 19, 0, 1)
        strength = RULES["leafStrength"][role]
        cool = RULES["cool"].get(name, RULES["cool"]["default"])
        lift = strength * green
        channels = (
            r + lift * (1 - 6 * cool + 12 * light) + (1 - green) * 6,
            g + lift * (14 + 9 * light) + (1 - green) * 3,
            b + lift * (9 + 6 * cool - 4 * light) + (1 - green) * 3,
        )
    return np.rint(np.clip(np.stack(channels, axis=-1), 0, 255)).astype("uint8")


def albedo(src, role, name):
    if src.mode == "P":
        # 直接调色板，不重算量化和 tRNS。透明像素仍保留邻近叶缘 RGB。
        out = src.copy()
        palette = np.array(src.getpalette(), dtype="uint8").reshape(-1, 3)
        out.putpalette(tint(palette, role, name).ravel().tolist())
        return out
    require(src.mode in ("RGB", "RGBA"), "底图通道异常")
    out = Image.fromarray(tint(np.asarray(src)[:, :, :3], role, name))
    if src.mode == "RGBA":
        out.putalpha(src.getchannel("A"))
    return out


def blurred(field, radius):
    return np.asarray(
        Image.fromarray(np.rint(field).astype("uint8")).filter(
            ImageFilter.GaussianBlur(radius)
        ),
        dtype=np.float32,
    )


def relief(src, role, side, existing):
    # 从原始色阶和叶团覆盖率估计表面起伏。先按 alpha 加权缩小，抑制透明区伪边。
    scale = min(1, side / max(src.size))
    size = tuple(max(1, round(axis * scale)) for axis in src.size)
    small = src.convert("RGBA").resize(size, Image.Resampling.BOX)
    luma = np.asarray(small.convert("L"), dtype=np.float32)
    alpha = np.asarray(small.getchannel("A"), dtype=np.float32)
    bark = role == "bark"
    if bark:
        # 树皮用短波纹理凸显沟槽，去掉大面积固有色明暗。
        height = (luma - blurred(luma, 3)) / 46 + (luma - blurred(luma, 1)) / 85
        rough = 211 - np.clip(height * 39, -29, 29)
    else:
        # 叶片法线主要随枝簇起伏变化。表层蜡质叶比稀疏枝条更光滑。
        density = blurred(alpha, 1.1) / 255
        height = 0.69 * density + (luma - 90) * alpha / (255 * 225)
        gloss = np.clip((luma - 60) / 86, 0, 1) * alpha / 255
        rough = 205 - 34 * density - 31 * gloss
        if role in {"regional", "survey"}:
            rough += 16
            height *= 0.72
    # glTF 的 G 通道为线性粗糙度。单通道 PNG 解码时复制到 RGB，金属度系数固定为零。
    rough_size = tuple(max(1, axis // 2) for axis in size)
    mr = Image.fromarray(np.rint(rough).astype("uint8")).resize(
        rough_size, Image.Resampling.BOX
    )
    if existing:
        return None, encode(mr)
    dy, dx = np.gradient(height)
    # 切线空间法线。规则量化以适应大量重复嵌入的小图集，中心保留垂直法线。
    xy = np.stack((-dx, -dy), axis=-1)
    step = 0.095 if bark else 0.043
    index = np.clip(np.rint(xy / step), -7, 7).astype("int16") + 7
    normal = Image.fromarray((index[:, :, 0] + 15 * index[:, :, 1]).astype("uint8"))
    grid = np.arange(-7, 8) * step
    x, y = np.meshgrid(grid, grid)
    vectors = np.stack((x, y, np.ones_like(x)), axis=-1)
    vectors /= np.linalg.norm(vectors, axis=-1, keepdims=True)
    normal.putpalette(np.rint(127.5 * (1 + vectors)).astype("uint8").ravel().tolist())
    return encode(normal), encode(mr)


@lru_cache(maxsize=80)
def bake(data, name, side, existing):
    src = Image.open(BytesIO(data))
    role = ROLE[name]
    require(src.width > 1 and src.height > 1, "贴图尺寸异常")
    normal, mr = relief(src, role, side, existing)
    jpeg = role == "bark" and src.mode == "RGB" and "transparency" not in src.info
    return encode(albedo(src, role, name), jpeg), jpeg, normal, mr


def insert(doc, parts, ref, data):
    # 量化网格的 UV 通过 KHR_texture_transform 恢复，所有通道都需同步继承。
    slot = deepcopy(ref)
    texture = dict(doc["textures"][ref["index"]], source=len(doc["images"]))
    slot["index"] = len(doc["textures"])
    doc["textures"].append(texture)
    doc["images"].append({"bufferView": len(parts), "mimeType": "image/png"})
    doc["bufferViews"].append({"buffer": 0})
    parts.append(data)
    return slot


def base_image(doc, idx, ref):
    slot = ref["index"]
    require(0 <= slot < len(doc["textures"]), "底图纹理越界")
    source = doc["textures"][slot]["source"]
    require(0 <= source < len(doc["images"]), "底图图片越界")
    desc = doc["images"][source]
    # 防止同一底图被其它槽或非植物物件复用时连带改色。
    require(
        sum(t["source"] == source for t in doc["textures"]) == 1
        and sum(i["bufferView"] == desc["bufferView"] for i in doc["images"]) == 1
        and all(a.get("bufferView") != desc["bufferView"] for a in doc["accessors"]),
        "底图视图复用",
    )
    for j, material in enumerate(doc["materials"]):
        for obj in (material, material["pbrMetallicRoughness"]):
            for key, item in obj.items():
                if key.endswith("Texture") and item["index"] == slot:
                    require(idx == j and key == "baseColorTexture", "跨材质复用底图")
    return desc


def upgrade(entity, raw):
    doc, parts = unpack(raw)
    before = pixels(doc, parts)
    details = []
    for idx, material in enumerate(doc["materials"]):
        name = material.get("name")
        role = ROLE.get(name)
        if not role:
            continue
        pbr = material["pbrMetallicRoughness"]
        require(
            pbr.get("metallicFactor") == 0 and "metallicRoughnessTexture" not in pbr,
            f"现有金属度或粗糙度需单独处理 {name}",
        )
        ref = pbr["baseColorTexture"]
        desc = base_image(doc, idx, ref)
        view = desc["bufferView"]
        primitives = [
            p
            for mesh in doc["meshes"]
            for p in mesh["primitives"]
            if p.get("material") == idx
        ]
        transform = ref.get("extensions", {}).get("KHR_texture_transform", {})
        uv = "TEXCOORD_" + str(transform.get("texCoord", ref.get("texCoord", 0)))
        require(
            primitives
            and all(
                uv in p["attributes"] and "NORMAL" in p["attributes"]
                for p in primitives
            ),
            f"法线或 UV 缺失 {name}",
        )
        sizes = RULES["sizes"]
        side = sizes["normal"]
        if role in {"regional", "survey"} or entity.startswith(
            tuple(sizes["regionalPrefixes"])
        ):
            side = sizes["regional"]
        elif entity in FOCUS or entity.startswith(tuple(sizes["nearPrefixes"])):
            side = sizes["near"]
        require(2 <= side <= 512, "植物贴图尺寸不合法")
        existing = "normalTexture" in material
        base, jpeg, normal, mr = bake(parts[view], name, side, existing)
        parts[view] = base
        desc["mimeType"] = "image/jpeg" if jpeg else "image/png"
        if normal:
            material["normalTexture"] = insert(doc, parts, ref, normal)
        pbr["metallicRoughnessTexture"] = insert(doc, parts, ref, mr)
        pbr["roughnessFactor"] = 1

        def size(slot):
            image = doc["images"][doc["textures"][slot["index"]]["source"]]
            with Image.open(BytesIO(parts[image["bufferView"]])) as tex:
                return tex.size

        details.append(
            {
                "name": name,
                "role": role,
                "normalKept": existing,
                "albedo": size(ref),
                "normal": size(material["normalTexture"]),
                "roughness": size(pbr["metallicRoughnessTexture"]),
            }
        )
    result = pack(doc, parts)
    out_doc, out_parts = unpack(result)
    after = pixels(out_doc, out_parts)
    return result, {
        "materials": details,
        "inputPixels": before,
        "outputPixels": after,
        "inputBytes": len(raw),
        "outputBytes": len(result),
        "sha256": digest(result),
    }


def sources():
    manifest = json.loads(checked(AUDIT / "manifest.json", MANIFEST))
    snapshot = json.loads(checked(AUDIT / "base.json", manifest["snapshot"]["sha256"]))
    require(
        snapshot["spaceId"] == "chronoai-lobby" and snapshot["seq"] == 349,
        "快照版本不符",
    )
    models = {a["hash"]: a for a in manifest["assets"] if a["kind"] == "model"}
    for record in snapshot["entities"]:
        body = record["body"]
        key = body.get("assetHash")
        if key not in models:
            continue
        path = ROOT / models[key]["path"]
        with path.open("rb") as file:
            header = file.read(20)
            require(len(header) == 20 and header[:4] == b"glTF", "GLB 头异常")
            size = struct.unpack_from("<I", header, 12)[0]
            require(size <= models[key]["bytes"] - 28, "GLB 描述越界")
            doc = json.loads(file.read(size))
        if any(m.get("name") in ROLE for m in doc.get("materials", [])):
            yield record["id"], body, checked(path, key)


def write_json(path, data):
    temp = path.with_suffix(".tmp")
    temp.write_text(
        json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    temp.replace(path)


def main():
    OUTPUT.mkdir(parents=True, exist_ok=True)
    assets, records, counts = {}, {}, Counter()
    for entity, body, raw in sources():
        result, record = upgrade(entity, raw)
        counts.update(m["role"] for m in record["materials"])
        props = body.get("props", {})
        record.update(
            source=body["assetHash"],
            label=body.get("label"),
            species=props.get("树名", SPECIES.get(entity)),
            provenance={
                k: v
                for k, v in props.items()
                if k
                not in {
                    "background",
                    "surfaceRole",
                    "canopyWindHeading",
                    "crownNormalMoments",
                }
            },
        )
        records[entity] = record
        path = OUTPUT / (record["sha256"] + ".glb")
        if not path.exists() or digest(path.read_bytes()) != record["sha256"]:
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(result)
            tmp.replace(path)
        assets[entity] = path.relative_to(ROOT).as_posix()
    require(
        len(assets) == 72 and counts.total() == 204 and FOCUS <= assets.keys(),
        "第 349 版植物范围变化",
    )
    totals = {
        k: sum(r[k] for r in records.values())
        for k in ("inputBytes", "outputBytes", "inputPixels", "outputPixels")
    }
    totals.update(
        models=len(assets),
        roles=dict(counts),
        maxPixels=max(r["outputPixels"] for r in records.values()),
    )
    write_json(OUTPUT / "report.json", {"summary": totals, "records": records})
    write_json(OUTPUT / "assets.json", assets)
    print(json.dumps(totals))


if __name__ == "__main__":
    main()
