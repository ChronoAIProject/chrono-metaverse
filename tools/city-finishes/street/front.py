# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["pillow==13.0.0", "numpy==1.26.4", "bpy==4.5.17"]
# ///
"""沿街侧测绘三角形下沿布置遮阳、窗格和基座，复用网页的沿墙反射采样器。"""

import json
import sys
from pathlib import Path

import numpy as np
from edges import EdgeFinish
from PIL import Image, ImageDraw, ImageFilter

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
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

OLD = AUDIT / "upgrade"
OUT = AUDIT / "street"
CONFIG = Path(__file__).with_name("front.v1.json")


def reflect(config, gain):
    # 六十度间隔的方形镜头。按玻璃切线（-Z）展开半球，极区沿用最边缘的颜色。
    metadata = json.loads((OUT / "base-probes.json").read_bytes())
    require(
        metadata["source"] == digest((OLD / "candidate.json").read_bytes()),
        "反射采集版本不符",
    )
    require(len(config["stations"]) == config["count"] == 8, "反射采样点数量变化")
    atlas = Image.new("RGB", (2048, 256))
    v, u = np.mgrid[0:512, 0:512]
    pitch = (0.5 - (v + 0.5) / 512) * np.pi
    yaw = ((u + 0.5) / 512 - 0.5) * np.pi
    scale = np.tan(np.deg2rad(48))
    for i in range(config["count"]):
        values = np.zeros((512, 512, 3))
        total = np.zeros((512, 512))
        for angle in (-60, 0, 60):
            name = f"probe{i}_{angle}"
            path = OUT / f"base-{name}.png"
            checked(path, metadata["frames"][name]["sha256"])
            with Image.open(path) as img:
                require(img.size == (512, 512), "采集视场尺寸不符")
                rgb = np.asarray(img.convert("RGB"))
            diff = yaw - np.deg2rad(angle)
            weight = np.clip((np.deg2rad(39) - np.abs(diff)) / np.deg2rad(18), 0, 1)
            x = 256 * (1 - np.tan(diff) / scale)
            y = 256 * (1 - np.tan(pitch) / (scale * np.maximum(0.05, np.cos(diff))))
            values += (
                weight[:, :, None]
                * rgb[y.clip(0, 511).astype(int), x.clip(0, 511).astype(int)]
            )
            total += weight
        require(total.min() > 0.49, "反射经度缺失")
        strip = Image.fromarray((values / total[:, :, None]).round().astype("uint8"))
        atlas.paste(strip.resize((256, 256), Image.Resampling.LANCZOS), (256 * i, 0))
    # SDR 回放用于估算日照环境辐亮度，恢复一部分色调映射压缩的亮度。
    x = np.arange(256) / 255
    return atlas.point(
        np.round((x * (1 + (gain - 1) * (1 - x))) * 255).astype(int).tolist() * 3
    )


def transmission():
    # 为窗后有限的透射层制作不同宽度的遮阳帘、顶梁和室内灯带，避免在反射中出现空洞。
    image = Image.new("RGB", (1024, 512), (62, 75, 76))
    rng = np.random.default_rng(76)
    draw = ImageDraw.Draw(image)
    for j in range(8):
        x = 128 * j
        warm = j % 3 == 1
        draw.rectangle(
            (x, 0, x + 127, 495), fill=(111, 94, 69) if warm else (61, 81, 87)
        )
        for i in range(0, 128, 4):
            g = int(rng.integers(36, 89))
            draw.rectangle(
                (x + i, 118, x + i + 2, 488),
                fill=(g + 26, g + 11, g) if warm else (g, g + 9, g + 13),
            )
        draw.rectangle((x, 0, x + 127, 101), fill=(48, 54, 57))
        draw.rectangle((x, 90, x + 127, 138), fill=(34, 39, 41))
        draw.rectangle((x, 385, x + 127, 510), fill=(43, 49, 49))
        if j % 3:
            draw.rectangle((x + 9, 156, x + 119, 162), fill=(255, 205, 138))
            draw.rectangle((x + 27, 181, x + 95, 184), fill=(229, 202, 147))
        draw.rectangle((x + 94, 0, x + 105, 512), fill=(31, 33, 33))
        # 立柱后方有深浅不同的室内隔断和低矮的窗台。
        draw.rectangle((x + 1, 383, x + 125, 395), (74, 64, 53))
        if j in (0, 3, 5, 6):
            for t in [36, 78]:
                draw.line((x + t, 90, x + t, 210), fill=(39, 38, 36), width=2)
                draw.ellipse((x + t - 8, 204, x + t + 8, 222), fill=(255, 201, 128))
        if j in (2, 4, 7):
            draw.rectangle((x + 18, 205, x + 76, 335), fill=(27, 36, 44))
            draw.rectangle((x + 24, 210, x + 70, 327), fill=(95, 83, 69))
    return image.filter(ImageFilter.GaussianBlur(1.1))


class Extension:
    def __init__(self, doc, parts, bevel):
        self.finish_edges = EdgeFinish(bevel)
        self.doc, self.parts = doc, parts
        self.groups = {}

    def view(self, data):
        self.parts.append(data)
        self.doc["bufferViews"].append({"buffer": 0})
        return len(self.parts) - 1

    def attr(self, values):
        a = np.array(values, dtype="<f4")
        require(np.isfinite(a).all(), "顶点异常")
        self.doc["accessors"].append(
            {
                "bufferView": self.view(a.tobytes()),
                "count": len(a),
                "type": "VEC" + str(a.shape[1]),
                "componentType": 5126,
                "min": a.min(axis=0).tolist(),
                "max": a.max(axis=0).tolist(),
            }
        )
        return len(self.doc["accessors"]) - 1

    def texture(self, image):
        self.doc["images"].append(
            {
                "bufferView": self.view(encode(image, jpeg=True)),
                "mimeType": "image/jpeg",
            }
        )
        self.doc["textures"].append({"source": len(self.doc["images"]) - 1})
        return {"index": len(self.doc["textures"]) - 1}

    def material(self, name, rgb, rough, metal=0, image=None, **extra):
        surface = {
            "baseColorFactor": [*rgb, 1],
            "roughnessFactor": rough,
            "metallicFactor": metal,
        }
        if image is not None:
            surface["baseColorTexture"] = self.texture(image)
        idx = len(self.doc["materials"])
        self.doc["materials"].append(
            {"name": name, "pbrMetallicRoughness": surface, **extra}
        )
        self.groups[idx] = ([], [], [], [])
        return idx

    def face(self, m, points, normal, uvs, tone=1):
        pos, norm, tex, col = self.groups[m]
        for i in (0, 1, 2, 0, 2, 3):
            pos.append(points[i])
            norm.append(normal)
            tex.append(uvs[i])
            col.append([tone] * 3)

    def finish(self):
        primitives = []
        for m, (pos, norm, uv, col) in self.groups.items():
            require(len(pos) > 0, "无效的空材质")
            attrs = {
                "POSITION": self.attr(pos),
                "NORMAL": self.attr(norm),
                "TEXCOORD_0": self.attr(uv),
                "COLOR_0": self.attr(col),
            }
            primitives.append({"attributes": attrs, "material": m, "mode": 4})
        name = "Street frontage"
        mesh = len(self.doc["meshes"])
        self.doc["meshes"].append({"name": name, "primitives": primitives})
        self.doc["nodes"].append({"name": name, "mesh": mesh})
        self.doc["scenes"][self.doc.get("scene", 0)]["nodes"].append(
            len(self.doc["nodes"]) - 1
        )
        return sum(len(v[0]) // 3 for v in self.groups.values())


def wall_edges(doc, parts, config):
    p = doc["meshes"][0]["primitives"][0]

    def attr(i, fmt):
        a = doc["accessors"][i]
        require(
            not doc["bufferViews"][a["bufferView"]].get("byteStride"),
            "需要连续的测绘顶点",
        )
        return np.frombuffer(
            parts[a["bufferView"]], fmt, offset=a.get("byteOffset", 0)
        ).reshape(-1, 3)

    indices = attr(p["indices"], "<u4")
    vertices = attr(p["attributes"]["POSITION"], "<f4")
    segments = config["segments"]
    require(
        len(set(segments)) == len(segments)
        and all(0 <= k < len(indices) for k in segments),
        "三角面索引错误",
    )
    for k in segments:
        triangle = vertices[indices[k]].astype(float)
        base = triangle[triangle[:, 1] < 0.04]
        require(
            len(base) == 2 and triangle[:, 1].max() > config["upper"],
            "该三角形没有足够的垂直墙面",
        )
        a, b = base[np.argsort(base[:, 2])]
        a[1] = b[1] = 0
        tangent = b - a
        width = np.linalg.norm(tangent)
        tangent /= width
        n = np.cross([0.0, 1.0, 0.0], tangent)
        require(width > 1 and n[0] > 0.9 and a[0] > 0, "街侧墙面方向变化")
        yield a, tangent, n, width, k


def add_panels(ext, edge, materials, config):
    a, t, n, w, k = edge
    stone, trim, bronze, shade, inside, glass, light, foliage = materials
    y = np.array([0.0, 1.0, 0.0])
    sill, head, upper = config["sill"], config["head"], config["upper"]
    probe = config["probes"]

    def rect(m, start, end, bottom, top, d, tone=1, uv=None):
        p = a + start * t + bottom * y + d * n
        up = (top - bottom) * y
        right = (end - start) * t
        if uv is None:
            uv = [(start, bottom), (start, top), (end, top), (end, bottom)]
        ext.face(m, [p, p + up, p + up + right, p + right], n, uv, tone)

    def bar(m, start, end, bottom, top, d, tone=1, back=0.016):
        origin = a + start * t + bottom * y + back * n
        right = (end - start) * t
        up = (top - bottom) * y
        front = (d - back) * n
        if m in (stone, trim, bronze) or (m == shade and d > 0.45):
            ext.finish_edges.bar(
                ext.groups[m], origin, right, up, front, tone, m == stone
            )
            return
        rect(m, start, end, bottom, top, d, tone)
        # 每件保留前脸、上下檐和左右收口，背面靠墙。
        for p, l, r, normal, gain in [
            (origin, front, right, -y, 0.45),
            (origin + up, right, front, y, 1),
            (origin, up, front, -t, 0.71),
            (origin + right, front, up, t, 0.8),
        ]:
            u = np.linalg.norm(l)
            v = np.linalg.norm(r)
            ext.face(
                m,
                [p, p + l, p + l + r, p + r],
                normal,
                [(0, 0), (u, 0), (u, v), (0, v)],
                tone * gain,
            )

    def planter(center, seed):
        # 在门侧基座上支起种植槽。高低叶片按生长方向分布，叶尖微垂。
        spec = config["planter"]
        length = spec["length"]
        require(
            0.4 < length < 1.4 and 0 < center - length / 2 < center + length / 2 < w,
            "花槽越界",
        )
        rng = np.random.default_rng(seed)
        left, right = center - length / 2, center + length / 2
        bar(shade, left, right, 0.23, 0.583, 0.63, back=0.14)
        bar(bronze, left - 0.014, right + 0.014, 0.565, 0.608, 0.65, back=0.11)
        bar(shade, left + 0.033, right - 0.033, 0.605, 0.611, 0.595, back=0.20)
        for side in (left + 0.11, right - 0.11):
            bar(trim, side, side + 0.079, 0.168, 0.23, 0.56, back=0.115)
        sz = spec["clumps"]
        pos, norm, tex, col = ext.groups[foliage]
        for i in range(sz):
            anchor = (
                a
                + t * (left + 0.12 + (length - 0.24) * i / (sz - 1))
                + n * rng.uniform(0.30, 0.51)
                + y * 0.608
            )
            for _ in range(spec["leaves"]):
                theta = rng.uniform(-np.pi, np.pi)
                horizontal = t * np.cos(theta) + n * np.sin(theta)
                side = n * np.cos(theta) - t * np.sin(theta)
                stretch = rng.uniform(0.38, 1.0)
                reach = spec["reach"] * stretch
                height = (
                    spec["tall"] * (1.26 - stretch * 0.67) * rng.uniform(0.64, 1.22)
                )
                side *= rng.uniform(0.027, 0.06)
                mid = anchor + horizontal * reach * 0.45 + y * height * 0.81
                end = anchor + horizontal * reach + y * height * (1.24 - stretch * 0.52)
                tone = rng.uniform(0.52, 0.98)
                for pts in (
                    [anchor, mid - side, mid + side],
                    [mid - side, mid + side, end],
                ):
                    normal = np.cross(pts[1] - pts[0], pts[2] - pts[0])
                    if normal[1] < 0:
                        pts.reverse()
                        normal = -normal
                    normal /= np.linalg.norm(normal)
                    for point in pts:
                        brightness = (
                            0.22 if point is anchor else 1.0 if point is end else 0.75
                        )
                        pos.append(point)
                        norm.append(normal)
                        tex.append([0.0, 0.0])
                        col.append(
                            [brightness * tone, brightness * tone, brightness * tone]
                        )

    module = config["module"]
    count = max(1, round(w / module))
    step = w / count
    doors = config["entries"].get(str(k), [])
    require(all(0 < slot < count - 1 for slot in doors), "门廊超出开间")
    for j in range(count):
        s = j * step
        e = s + step
        variant = int(abs(a[2]) * 17 + j) % 8
        # 窗后帘幕与上部深灰背板同处玻璃以内。
        u0, u1 = variant / 8, (variant + 1) / 8
        rect(inside, s, e, sill, head, 0.04, 0.85, [(u0, 1), (u0, 0), (u1, 0), (u1, 1)])
        rect(shade, s, e, head, upper, 0.044, 0.7 + 0.04 * (variant % 4))
        if j in doors:
            # 入口遮阳篷与窄包边共享截面，玻璃和入口把手各自保留深度。
            for side_index, center in enumerate([s - 0.86, e + 0.86]):
                planter(
                    center, config["planter"]["seed"] + k * 100 + j * 2 + side_index
                )
            h = config["canopyHeight"]
            depth = config["canopyDepth"]
            bar(shade, s - 0.47, e + 0.47, h, h + 0.17, depth)
            bar(bronze, s - 0.51, e + 0.51, h + 0.11, h + 0.20, depth + 0.06)
            bar(
                light,
                s - 0.4,
                e + 0.4,
                h - 0.026,
                h - 0.004,
                depth - 0.11,
                back=depth - 0.16,
            )
            bar(shade, s, e, 0.017, sill, 0.092)
            bar(trim, s + 0.01, e - 0.01, 0.02, 0.10, 0.189)
            bar(trim, s + step * 0.5 - 0.021, s + step * 0.5 + 0.021, 0.03, 2.94, 0.15)
            for side in (s + 0.02, e - 0.12):
                bar(bronze, side, side + 0.089, 0.02, h, 0.257)
            for side in [s + 0.5 * step - 0.12, s + 0.5 * step + 0.09]:
                bar(bronze, side, side + 0.033, 0.9, 1.72, 0.247, back=0.205)
                for height in [0.94, 1.66]:
                    bar(
                        bronze,
                        side,
                        side + 0.033,
                        height,
                        height + 0.025,
                        0.22,
                        back=0.078,
                    )
            # 遮阳篷以两对短肋连接到上方过梁。
            for side in [s - 0.22, e + 0.22]:
                bar(trim, side - 0.024, side + 0.024, h + 0.2, h + 0.29, depth - 0.16)
        else:
            bar(
                stone,
                s + 0.008,
                e - 0.008,
                0.017,
                sill,
                0.182,
                0.86 + 0.045 * (variant % 4),
            )
        if j % 4 == 0 and j not in doors:
            bar(stone, s + 0.004, s + 0.235, sill, head, 0.294, 0.96)
        else:
            bar(trim, s - 0.018, s + 0.026, sill, head, 0.142)
        bar(trim, s - 0.019, s + 0.023, head, upper, 0.13, 0.78)
    bar(trim, w - 0.065, w, sill, upper, 0.14)
    for h in [2.94, 3.56, head, upper]:
        bar(trim, 0, w, h - 0.03, h + 0.03, 0.15)
    bar(shade, 0, w, head + 0.03, head + 0.37, 0.184)
    bar(bronze, 0, w, head + 0.04, head + 0.15, config["shade"])
    bar(trim, 0, w, head + 0.15, head + 0.194, config["shade"] + 0.014)
    # 较宽街段留出素色铝板和窄缝，避免一条贯穿整街的百叶带。
    if count >= 4:
        for j in range(count):
            if j % 5 in (0, 1):
                start = j * step + 0.012
                bar(
                    trim,
                    start,
                    start + step - 0.024,
                    head + 0.28,
                    upper - 0.046,
                    0.196,
                    0.33 + 0.04 * (j % 2),
                )
    for h in np.linspace(head + 0.45, upper - 0.095, 7):
        bar(bronze, 0, w, h, h + 0.044, 0.189, 0.9)
    # 一整片玻璃共用一套沿墙距离，只随三维视向与位置变化。
    left = (probe["end"] - a[2]) / config["span"]
    right = (probe["end"] - (a[2] + t[2] * w)) / config["span"]
    rect(
        glass,
        0,
        w,
        sill,
        head,
        0.079,
        uv=[(left, 1), (left, 0), (right, 0), (right, 1)],
    )
    return count


def validate(config):
    require(
        config["version"] == 1
        and 0.9 < config["module"] < 3
        and 0.2 <= config["shade"] < 0.7
        and 0.1 <= config["sill"] <= 0.6
        and 3 < config["canopyHeight"] < 3.5
        and 3.9 < config["head"] < config["upper"] - 0.75
        and 0.3 < config["canopyDepth"] < 2
        and 1 <= config["ambientGain"] <= 2
        and config["segments"]
        and all(type(k) is int for k in config["segments"]),
        "立面配置无效",
    )
    bevel = config["bevel"]
    require(
        0 < bevel["metal"] <= 0.015
        and 0 < bevel["stone"] <= 0.025
        and bevel["segments"] in (1, 2)
        and 0 < bevel["reach"] <= 2
        and 0 < bevel["strength"] <= 1
        and type(bevel["rays"]) is int
        and 4 <= bevel["rays"] <= 64,
        "Blender 参数无效",
    )
    entries = config["entries"]
    require(
        entries
        and set(entries) <= {str(k) for k in config["segments"]}
        and all(
            slots
            and all(type(j) is int for j in slots)
            and len(set(slots)) == len(slots)
            and all(b - a >= 3 for a, b in zip(sorted(slots), sorted(slots)[1:]))
            for slots in entries.values()
        ),
        "入口配置无效",
    )
    pots = config["planter"]
    require(
        type(pots["clumps"]) is int
        and 2 <= pots["clumps"] <= 12
        and type(pots["leaves"]) is int
        and 1 <= pots["leaves"] <= 24
        and 0.4 < pots["length"] < 1.4
        and 0.1 <= pots["reach"] <= 0.4
        and 0.15 < pots["tall"] < 1,
        "花槽配置无效",
    )
    probe = config["probes"]
    require(
        len(probe["stations"]) == probe["count"] == 8
        and probe["depth"] > 0
        and probe["eyeHeight"] > config["sill"]
        and 0 < probe["spacing"] * (probe["count"] - 1) <= config["span"]
        and all(
            z == probe["end"] - i * probe["spacing"]
            for i, (_, z) in enumerate(probe["stations"])
        ),
        "反射采样范围错误",
    )


def build(config, out=None):
    validate(config)
    source = config["source"]
    file = json.loads((OLD / "files.json").read_bytes())[source]
    data = checked(ROOT / file, source)
    doc, parts = unpack(data)
    ext = Extension(doc, parts, config["bevel"])
    atlas = reflect(config["probes"], config["ambientGain"])
    curtain = transmission()
    glow = curtain.point(lambda v: min(255, v * 0.46 + max(0, v - 84) * 0.87))
    scan = ROOT / "web/src/assets/geography/pavers-color.webp"
    with Image.open(scan) as image:
        stone = image.convert("RGB").resize((256, 256))
    materials = [
        ext.material("Stone plinth", [0.97, 0.96, 0.9], 0.72, image=stone),
        ext.material("Aluminium caps", [0.201, 0.227, 0.23], 0.42, 0.29),
        ext.material("Sunshade bronze", [0.31, 0.199, 0.1], 0.48, 0.54),
        ext.material("Ventilation backing", [0.034, 0.056, 0.069], 0.71),
        ext.material(
            "Screen behind glazing",
            [0.62, 0.56, 0.49],
            0.78,
            image=curtain,
            emissiveTexture=ext.texture(glow),
            emissiveFactor=[0.76, 0.67, 0.48],
        ),
        ext.material(
            "Street glazing",
            [0.11, 0.18, 0.22],
            0.21,
            alphaMode="BLEND",
            emissiveTexture=ext.texture(atlas),
            emissiveFactor=[0, 0, 0],
            extras={
                "surfaceRole": "facade",
                "reflectSky": True,
                "facadeProbes": {
                    "span": config["span"],
                    "height": config["head"] - config["sill"],
                    "eyeHeight": config["probes"]["eyeHeight"] - config["sill"],
                    "first": 0,
                    "spacing": config["probes"]["spacing"],
                    "count": config["probes"]["count"],
                    "depth": config["probes"]["depth"],
                },
            },
        ),
    ]
    doc["materials"][materials[-1]]["pbrMetallicRoughness"]["baseColorFactor"][3] = 0.13
    materials.append(
        ext.material(
            "Recessed canopy lamp",
            [0.9, 0.72, 0.46],
            0.44,
            emissiveFactor=[1, 0.68, 0.26],
        )
    )
    materials.append(
        ext.material("Planter leaves", [0.18, 0.36, 0.076], 0.68, doubleSided=True)
    )
    edges = list(wall_edges(doc, parts, config))
    bays = sum(add_panels(ext, edge, materials, config) for edge in edges)
    ext.finish_edges.shade(
        {doc["materials"][m]["name"]: group for m, group in ext.groups.items()}
    )
    added = ext.finish()
    pixels(doc, parts)
    blob = pack(doc, parts)
    old, old_parts = unpack(data)
    new, new_parts = unpack(blob)
    for field in ("materials", "accessors", "meshes", "nodes", "textures", "images"):
        require(old[field] == new[field][: len(old[field])], f"原始 {field} 有改动")
    require(new_parts[: len(old_parts)] == old_parts, "原始缓冲数据有改动")
    out = out or OUT / "front"
    out.mkdir(exist_ok=True)
    path = out / "street-front.glb"
    path.write_bytes(blob)
    atlas.save(out / "probes.jpg", quality=90)
    write_json(out / "assets.json", {config["entity"]: str(path.relative_to(ROOT))})
    report = {
        "source": source,
        "hash": digest(blob),
        "added": added,
        "blender": ext.finish_edges.stats,
        "segments": len(edges),
        "bays": bays,
        "entries": sum(map(len, config["entries"].values())),
        "width": sum(e[3] for e in edges),
        "metals": ["Aluminium caps", "Sunshade bronze"],
    }
    write_json(out / "report.json", report)
    return report


if __name__ == "__main__":
    print(build(json.loads(CONFIG.read_bytes())))
