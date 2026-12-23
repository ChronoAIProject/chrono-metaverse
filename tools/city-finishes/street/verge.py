# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "shapely==2.2.0", "scipy==1.18.1"]
# ///
"""为浮尔顿车道和人行道生成可回退的绿带接缝版本。"""

from __future__ import annotations

import argparse
import io
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
import shapely as sh
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter, zoom

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ground import Model, bounds, check, sha

AUDIT = ROOT / ".scene-audit"
UPGRADE = AUDIT / "upgrade"
OUT = AUDIT / "street/verge"
CONFIG_PATH = Path(__file__).with_name("verge.v1.json")


ROAD = "bay.fullerton-carriageways"
WALK = "bay.fullerton-road-sidewalk"
GRASS = "Fullerton verge grass"
KERB = "Weathered kerb"


def source_path(files: dict[str, str], source_hash: str) -> tuple[Path, bytes]:
    check(source_hash in files, f"files.json 缺少来源摘要 {source_hash}")
    path = (ROOT / files[source_hash]).resolve()
    check(path.is_relative_to(UPGRADE.resolve()), f"来源越过 upgrade 目录 {path}")
    check(path.is_file() and path.suffix == ".glb", f"来源资产不存在 {path}")
    raw = path.read_bytes()
    check(sha(raw) == source_hash, f"来源摘要不符 {source_hash}")
    return path, raw


def texture_array(model: Model, binding: dict) -> np.ndarray:
    image = model.image(binding)
    with Image.open(io.BytesIO(model.views[image["bufferView"]])) as source:
        return np.asarray(source.convert("RGB"), dtype=np.float32)


def replace_texture(model: Model, binding: dict, values: np.ndarray, name: str) -> None:
    check(values.ndim == 3 and values.shape[2] == 3, f"纹理通道异常 {name}")
    check(np.isfinite(values).all(), f"纹理含非有限值 {name}")
    model.photo(np.clip(values, 0, 255), name, quality=94, replace=binding)


def material(model: Model, name: str) -> dict:
    for item in model.materials:
        if item.get("name") == name:
            return item
    raise ValueError(f"找不到材质槽 {name}")


def tune_material(model: Model, spec: dict) -> dict:
    """以 sRGB 贴图的小幅增益和 PBR 因子修正大面积地面色调。"""
    mat = material(model, spec["name"])
    pbr = mat.setdefault("pbrMetallicRoughness", {})
    binding = pbr.get("baseColorTexture")
    before = None
    after = None
    if "gain" in spec or "offset" in spec:
        image = texture_array(model, binding)
        before = image.mean(axis=(0, 1), dtype=float).round(3).tolist()
        gain = np.asarray(spec.get("gain", [1, 1, 1]), dtype=np.float32)
        offset = np.asarray(spec.get("offset", [0, 0, 0]), dtype=np.float32)
        check(
            gain.shape == (3,) and offset.shape == (3,), f"{mat['name']} 色彩参数异常"
        )
        image = image * gain[None, None, :] + offset[None, None, :]
        replace_texture(model, binding, image, spec.get("textureName", mat["name"]))
        after = (
            texture_array(model, binding)
            .mean(axis=(0, 1), dtype=float)
            .round(3)
            .tolist()
        )
    if "factor" in spec:
        factor = list(spec["factor"])
        check(
            len(factor) == 4 and all(0 < x <= 1 for x in factor),
            f"{mat['name']} 因子异常",
        )
        pbr["baseColorFactor"] = factor
    if "roughness" in spec:
        pbr["roughnessFactor"] = float(spec["roughness"])
        check(0 < pbr["roughnessFactor"] <= 1, f"{mat['name']} 粗糙度异常")
    if "normalScale" in spec and "normalTexture" in mat:
        mat["normalTexture"]["scale"] = float(spec["normalScale"])
    if "aoStrength" in spec:
        check(0 < spec["aoStrength"] <= 1, "遮蔽强度无效")
        mat["occlusionTexture"]["strength"] = spec["aoStrength"]
    return {
        "name": mat["name"],
        "textureMeanBefore": before,
        "textureMeanAfter": after,
        "factor": pbr.get("baseColorFactor"),
        "roughness": pbr.get("roughnessFactor"),
    }


def part(model, name):
    return next(
        p for p in model.parts if model.materials[p["material"]]["name"] == name
    )


def faces(model, name):
    p = part(model, name)
    return model.read(p["attributes"]["POSITION"])[
        model.read(p["indices"]).reshape(-1, 3)
    ].astype(float)


def footprint(t):
    polys = sh.polygons(t[:, :, [0, 2]])
    return sh.union_all(polys[sh.area(polys) > 1e-7], grid_size=0.001)


def reserve(walk, entities):
    # 用两个模型相同 yaw 的逆旋转将树穴带回车道局部空间。
    check(entities[ROAD]["transform"] == entities[WALK]["transform"], "地面朝向不一致")
    yaw = np.deg2rad(entities[ROAD]["transform"]["yaw"])
    c, s = np.cos(yaw), np.sin(yaw)

    def center(key):
        b = entities[key]["bounds"]
        return np.mean([b["min"], b["max"]], axis=0)[[0, 2]]

    holes = faces(walk, "Tree beds")
    holes[:, :, [0, 2]] += np.array([[c, -s], [s, c]]) @ (center(WALK) - center(ROAD))
    return footprint(holes)


def contact_map(model, shape, beds, cfg):
    # 根据非共享顶点三角形的并集算边距。独立 UV1 不随草坪近景扫描贴图平铺。
    size = np.array(cfg["atlas"])
    check(
        all(64 <= n <= 2048 for n in size) and np.prod(size) <= 1048576,
        "遮蔽图尺寸过大",
    )
    lo, hi = np.array(shape.bounds).reshape(2, 2)
    origin, span = lo - cfg["padding"], hi - lo + 2 * cfg["padding"]
    scale = size / span

    def distance(area):
        mask = Image.new("L", tuple(size))
        draw = ImageDraw.Draw(mask)
        for poly in sh.get_parts(area):
            for ring in (poly.exterior, *poly.interiors):
                pts = (
                    ((np.asarray(ring.coords) - origin) * scale - 0.5)
                    .round()
                    .astype(int)
                )
                draw.polygon(
                    [tuple(row) for row in pts], fill=int(ring == poly.exterior)
                )
        filled = np.asarray(mask, dtype=bool)
        return distance_transform_edt(filled, sampling=1 / scale[::-1])

    rng = np.random.default_rng(cfg["seed"])
    d = distance(shape)
    root = distance(shape.difference(beds))

    def field(meters):
        a = rng.random(np.ceil(span[::-1] / meters).astype(int)).astype("f")
        return zoom(a, np.divide(d.shape, a.shape)).clip(0, 1)

    variation = 0.64 * field(3.7) + 0.36 * field(1.1)
    edge = np.exp(-d / (cfg["softness"] * (0.46 + 1.1 * field(0.81))))
    shade = 1 - cfg["variation"] * variation - cfg["edgeDarkening"] * edge
    shade -= 0.34 * np.exp(-root / 0.31) * (root < d)
    shade = gaussian_filter(np.clip(shade, 0.26, 1), 0.8)
    turf = part(model, GRASS)
    uv = (model.read(turf["attributes"]["POSITION"])[:, [0, 2]] - origin) / span
    check(uv.min() > 0 and uv.max() < 1, "草带遮蔽超出范围")
    model.uv(turf, "TEXCOORD_1", uv)
    material(model, GRASS)["occlusionTexture"] = model.photo(
        np.round(shade * 255), "Verge soil and kerb contact", quality=91
    ) | {"texCoord": 1}
    return {
        "edgeAO": float(shade[(d > 0) & (d < 0.2)].mean()),
        "interiorAO": float(shade[d > 0.9].mean()),
        "atlas": size.tolist(),
    }


def accessor(model, a, index=False):
    data = np.ascontiguousarray(a, dtype="<u2" if index else "<f4")
    check(np.isfinite(data).all(), "几何含非有限值")
    model.doc["accessors"].append(
        {
            "bufferView": model.append(
                data.tobytes(), target=34963 if index else 34962
            ),
            "componentType": 5123 if index else 5126,
            "type": "SCALAR" if index else f"VEC{data.shape[1]}",
            "count": len(data),
            "min": data.min(axis=0).tolist(),
            "max": data.max(axis=0).tolist(),
        }
    )
    return len(model.doc["accessors"]) - 1


def blender(leaves, params):
    command = [
        "uv",
        "run",
        "--offline",
        "--script",
        str(Path(__file__).with_name("verge_blender.py")),
    ]
    result = subprocess.run(
        command,
        cwd=ROOT,
        text=True,
        check=False,
        capture_output=True,
        input=json.dumps({"leaves": leaves, "params": params}, allow_nan=False),
    )
    check(result.returncode == 0, result.stderr)
    return json.loads(result.stdout)


def kerb_joint(model, name, section, params):
    # 沿 V 轴按米重采样 Blender 石材倒角。子像素积分后合入原有切线法线与接缝底色。
    mat = material(model, name)
    base = mat["pbrMetallicRoughness"]["baseColorTexture"]
    normal = mat["normalTexture"]
    albedo = texture_array(model, base)
    vec = texture_array(model, normal) / 127.5 - 1
    check(albedo.shape == vec.shape, "路缘图分辨率不一致")
    span = params["kerbScanMeters"][name]
    pitch = span / params["tilesPerScan"]
    v = (np.arange(len(vec))[:, None] + (np.arange(8) + 0.5) / 8) * span / len(vec)
    offset = (v + pitch / 2) % pitch - pitch / 2
    distance, elevation, slope = np.asarray(section).T
    z = np.interp(abs(offset), distance, elevation).mean(1)
    dy = (np.interp(abs(offset), distance, slope) * np.sign(offset)).mean(1)
    albedo *= 1 + params["seamShade"] * z[:, None, None] / params["seamDepth"]
    vec[:, :, 1] += dy[:, None]
    vec /= np.linalg.norm(vec, axis=2, keepdims=True)
    replace_texture(model, base, albedo, name + " · joint")
    model.photo((vec + 1) * 127.5, name + " · bevel", replace=normal, quality=97)
    return {"pitchMeters": pitch, "affectedRows": int(np.count_nonzero(z))}


def litter(model, ground, grass, beds, cfg, params):
    # 只在草面边沿散落微卷的枯叶。避让树穴、路沿和所有不在原草地内的区域。
    rng = np.random.default_rng(cfg["seed"])
    count = cfg["leafCount"]
    line = grass.boundary
    usable = grass.buffer(-0.005).difference(beds.buffer(cfg["bedBuffer"]))
    sh.prepare(usable)
    triangles = sh.polygons(ground[:, :, [0, 2]])
    tree = sh.STRtree(triangles)
    vertices, colors = [], []
    taken = []
    for _ in range(count * 12):
        if len(taken) == count:
            break
        p = rng.uniform(0, line.length)
        a = np.asarray(line.interpolate(p).coords[0])
        t = np.asarray(line.interpolate(p + 0.01).coords[0]) - a
        if np.linalg.norm(t) < 0.001:
            continue
        inward = np.array([-t[1], t[0]]) / np.linalg.norm(t)
        if not grass.contains(sh.Point(a + 0.02 * inward)):
            inward *= -1
        center = a + inward * rng.uniform(*cfg["inset"])
        angle = rng.uniform(0, np.pi * 2)
        axis = (
            np.array([np.cos(angle), np.sin(angle)]) * rng.uniform(*cfg["length"]) / 2
        )
        wing = (
            np.array([-np.sin(angle), np.cos(angle)]) * rng.uniform(*cfg["width"]) / 2
        )
        points = center + np.array([-axis, wing - 0.16 * axis, axis, -wing])
        poly = sh.Polygon(points)
        hits = tree.query(poly, predicate="within")
        if not len(hits) or not usable.contains(poly):
            continue
        if (
            taken
            and np.min(np.linalg.norm(np.asarray(taken) - center, axis=1))
            < cfg["length"][1]
        ):
            continue
        # 严格在同一个实测三角形上插值，叶片的两个翼面向上折起。
        face = ground[hits[0]]
        plane = np.linalg.solve(np.c_[face[:, [0, 2]], np.ones(3)], face[:, 1])
        h = np.c_[points, np.ones(4)] @ plane + rng.uniform(*cfg["rise"]) * np.array(
            [0.19, 0.9, 0.31, 1]
        )
        vertices.append(np.c_[points[:, 0], h, points[:, 1]].tolist())
        tint = np.asarray(cfg["palette"][rng.integers(len(cfg["palette"]))])
        colors.extend(
            tint * np.array([0.67, 1, 0.84, 0.57, 0.67, 0.91, 0.84, 0.57])[:, None]
        )
        taken.append(center)
    check(len(taken) == count, "可用草面不足")
    detail = blender(vertices, params)
    leaves = detail.pop("leaves")
    pos, normal, idx = (
        np.asarray(leaves[k]) for k in ("position", "normal", "indices")
    )
    check(
        pos.shape == normal.shape == (len(colors), 3)
        and idx.shape == (count * 4, 3)
        and idx.min() == 0
        and idx.max() == len(pos) - 1,
        "BMesh 折叶拓扑异常",
    )
    check(np.allclose(np.linalg.norm(normal, axis=1), 1, atol=1e-5), "折叶法线异常")
    # 只采样一块路缘石中央的细粒纹理，避开新增石缝。
    uv = (pos[:, [0, 2]].reshape(-1, 8, 2) - pos[3::8, [0, 2]][:, None, :]) / params[
        "kerbScanMeters"
    ][KERB]
    uv += 0.5 / params["tilesPerScan"]
    attributes = {
        "POSITION": accessor(model, pos),
        "NORMAL": accessor(model, normal),
        "TEXCOORD_0": accessor(model, uv.reshape(-1, 2)),
        "COLOR_0": accessor(model, colors),
    }
    primitive = {
        "attributes": attributes,
        "indices": accessor(model, idx.reshape(-1, 1), True),
        "material": part(model, KERB)["material"],
        "mode": 4,
    }
    doc = model.doc
    doc["meshes"].append({"name": "Verge litter", "primitives": [primitive]})
    doc["nodes"].append({"name": "Verge litter", "mesh": len(doc["meshes"]) - 1})
    doc["scenes"][doc.get("scene", 0)]["nodes"].append(len(doc["nodes"]) - 1)
    return detail, {
        "leaves": count,
        "addedTriangles": len(idx),
        "islands": len(sh.get_parts(grass)),
        "grassArea": grass.area,
        "perimeter": grass.length,
    }


def sources(config):
    check(
        config["version"] == 1 and set(config["targets"]) == {ROAD, WALK},
        "配置版本或目标错误",
    )
    snapshot = (UPGRADE / "candidate.json").read_bytes()
    check(sha(snapshot) == config["baseline"], "上轮基线摘要变化")
    bodies = {row["id"]: row["body"] for row in json.loads(snapshot)["entities"]}
    files = json.loads((UPGRADE / "files.json").read_bytes())
    inputs = {}
    for key, spec in config["targets"].items():
        check(bodies[key]["assetHash"] == spec["source"], "实体资产摘要变化")
        inputs[key] = source_path(files, spec["source"])[1]
    return inputs, bodies


def build(config):
    inputs, bodies = sources(config)
    models = {k: Model(b) for k, b in inputs.items()}
    result, report = {}, {}
    cfg = config["contact"]
    check(
        0 < cfg["leafCount"] * 4 <= config["maxAddedTriangles"] <= 2048,
        "新增三角形过多",
    )
    params = config["blender"]
    check(
        0 < params["seamDepth"] < params["seamHalfWidth"] < 0.06
        and 1 <= params["tilesPerScan"] <= 4,
        "接缝截面异常",
    )
    check(
        0 < params["ribDip"] < 0.2 * cfg["rise"][0]
        and 0 < params["tipCurl"] < 0.01
        and 0 <= params["twist"] < 0.002,
        "落叶卷曲超限",
    )
    for key, kerb in [(ROAD, KERB), (WALK, "Kerbstone")]:
        spec = config["targets"][key]
        m = models[key]
        stats = {
            "source": spec["source"],
            "addedTriangles": 0,
            "materials": [tune_material(m, s) for s in spec["materials"]],
        }
        if key == ROAD:
            ground = faces(m, GRASS)
            grass, beds = footprint(ground), reserve(models[WALK], bodies)
            stats.update(contact_map(m, grass, beds, cfg))
            detail, geometry = litter(m, ground, grass, beds, cfg, params)
            stats.update(geometry)
        joint = kerb_joint(m, kerb, detail["section"], params)
        stats["blender"] = {
            "version": detail["version"],
            "kerb": joint,
            "leafTriangles": stats["addedTriangles"],
        }
        data = m.encode()
        new, old = Model(data), Model(inputs[key])
        check(bounds(new) == bounds(old), "包围盒变化")
        check(
            len(data) - len(inputs[key]) <= config["maxBytesIncrease"], "资源增量超限"
        )
        for i, acc in enumerate(old.doc["accessors"]):
            v = acc["bufferView"]
            check(
                acc == new.doc["accessors"][i] and old.views[v] == new.views[v],
                "原始流发生变化",
            )
        stats.update(
            result=sha(data),
            beforeBytes=len(inputs[key]),
            afterBytes=len(data),
            bounds=bounds(new),
        )
        result[key], report[key] = data, stats
    return result, report


def sdk(paths):
    script = """
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {validateAsset} from './tools/city-finishes/build.mjs';
const data=JSON.parse(readFileSync(0));
const snap=JSON.parse(readFileSync('.scene-audit/upgrade/candidate.json'));
const results={};
for (const [key,item] of Object.entries(data)) {
  const e=snap.entities.find(row=>row.id===key).body;
  results[key]=await validateAsset(item.path,item.hash,e,resolve('.scene-audit/street/verge'));
}
console.log(JSON.stringify(results));
"""
    args = {k: {"path": str(p), "hash": sha(p.read_bytes())} for k, p in paths.items()}
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", script],
        cwd=ROOT,
        input=json.dumps(args),
        text=True,
        check=False,
        capture_output=True,
    )
    check(proc.returncode == 0, proc.stderr)
    return json.loads(proc.stdout)


def publish_local(config, repeat=False):
    data, report = build(config)
    if repeat:
        check(build(config) == (data, report), "重复构建不一致")
    OUT.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=OUT) as tmp:
        paths = {}
        for key, raw in data.items():
            paths[key] = Path(tmp) / (
                key.removeprefix("bay.") + "-" + sha(raw)[:12] + ".glb"
            )
            paths[key].write_bytes(raw)
        checked = sdk(paths)
        assets = {}
        for key, path in paths.items():
            report[key]["sdk"] = checked[key]
            print(key, checked[key])
            target = OUT / path.name
            path.replace(target)
            assets[key] = target.relative_to(ROOT).as_posix()
        for name, obj in (("report.json", report), ("assets.json", assets)):
            path = Path(tmp) / name
            path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n")
            path.replace(OUT / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeat", action="store_true", help="重复构建比对全部字节")
    publish_local(json.loads(CONFIG_PATH.read_bytes()), parser.parse_args().repeat)
