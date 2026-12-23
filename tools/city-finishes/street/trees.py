# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""单独烘焙浮尔顿路金蒲桃。uv run --script tools/city-finishes/street/trees.py"""

import json
import subprocess
import sys
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from vegetation import ROOT, checked, digest, pack, require, unpack, write_json

ID = "bay.fullerton-street-trees"
BASE = ROOT / ".scene-audit/upgrade"
OUT = ROOT / ".scene-audit/street/trees"
CONFIG = Path(__file__).with_name("trees.v1.json")
# 源模型中每株的 6 个主干环和 9 个分枝组，各分枝有两个末级分叉。
RINGS, WIDTH, WOOD, LEAVES = 6, 21, 1008, 2268


def source(cfg):
    snapshot = json.loads(checked(BASE / "candidate.json", cfg["candidate"]))
    require(
        snapshot["spaceId"] == "chronoai-lobby" and snapshot["seq"] == 349,
        "快照版本变化",
    )
    entity = next(x["body"] for x in snapshot["entities"] if x["id"] == ID)
    key = entity["assetHash"]
    require(key == cfg["source"] and entity["entityId"] == ID, "街树版本变化")
    files = json.loads(checked(BASE / "files.json", cfg["files"]))
    path = (ROOT / files[key]).resolve()
    require(path.is_relative_to(BASE) and path.suffix == ".glb", "源文件路径越界")
    return entity, checked(path, key), path


def validate(cfg):
    require(cfg["version"] == 1, "配方版本不符")
    root, sprays, sky = (cfg[k] for k in ("root", "sprays", "sky"))
    require(
        0 <= root["ridgeMeters"] <= 0.06
        and 0 <= root["buryMeters"] <= 0.04
        and 0 <= root["grooveShade"] <= 0.5,
        "根颈参数越界",
    )
    require(sprays["perFork"] in (0, 1, 2) and 0 < sprays["scale"] <= 1, "叶簇参数越界")
    bend = cfg["blender"]
    require(
        0 <= bend["archDegrees"] <= 8
        and 0 < bend["tipDegrees"] <= 18
        and 0 <= bend["twistDegrees"] <= 12,
        "Blender 叶弯曲参数越界",
    )
    require(
        0.15 <= sky["cellMeters"] <= 0.6
        and 1 <= sky["directions"] <= 96
        and 0 <= sky["absorption"] <= 1
        and 0.6 <= sky["rangeMeters"] <= 12,
        "天光参数越界",
    )
    for group in ("leaf", "wood"):
        require(
            0.5 <= cfg[group]["inner"] <= cfg[group]["outer"] <= 1.25, "受光参数越界"
        )
    require(0 <= cfg["leaf"]["warmTips"] <= 0.2, "叶尖参数越界")


def read(doc, parts, index):
    a = doc["accessors"][index]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[a["type"]]
    dtype = {5125: "<u4", 5126: "<f4", 5121: "u1"}[a["componentType"]]
    view = a["bufferView"]
    require(
        not a.get("byteOffset") and "byteStride" not in doc["bufferViews"][view],
        "源模型不再使用紧密排列的访问器",
    )
    return np.frombuffer(parts[view], dtype).reshape(a["count"], n).copy()


def replace(doc, parts, index, data):
    a = doc["accessors"][index]
    a.update(count=len(data), min=data.min(0).tolist(), max=data.max(0).tolist())
    parts[a["bufferView"]] = data.tobytes()


def unit(a):
    return a / np.maximum(1e-10, np.linalg.norm(a, axis=-1, keepdims=True))


def roots(wood, normals, litter, cfg):
    # 每株以现有落叶平面标定根脚，草带和树穴的接地高差约 10 cm。
    shade = np.ones(len(wood))
    metrics = []
    for j, trunk in enumerate(wood.reshape(-1, WOOD, 3)):
        rings = trunk[: RINGS * WIDTH].reshape(RINGS, WIDTH, 3)
        start = j * WOOD
        n = normals[start : start + RINGS * WIDTH].reshape(rings.shape)
        require(np.allclose(rings[:, 0], rings[:, -1]), "树干 UV 接缝异常")
        center = rings[:, :-1].mean(1, keepdims=True)
        delta = rings - center
        delta[:, :, 1] = 0
        radius = np.linalg.norm(delta[0], axis=1)
        ridge = (radius - radius.min()) / np.ptp(radius)
        near = litter[np.linalg.norm(litter - center[0], axis=1) < 1.3]
        require(len(near) > 0 and np.ptp(near[:, 1]) < 0.003, "无法确认原根颈标高")
        ground = float(near[:, 1].mean())
        # 保持原接地轮廓，沿已有根肋鼓起，林下低洼处收拢。
        rings[0, :, 1] = np.minimum(rings[0, :, 1], ground - cfg["buryMeters"])
        relief = np.array([0, 1, 0.74, 0.26, 0, 0])[:, None] * cfg["ridgeMeters"]
        rings += (unit(delta) * (relief * (ridge - 0.22))[..., None]).astype("<f4")
        # 重算调整后的环法线，两侧 UV 接缝共享法线。
        loop = rings[:, :-1]
        around = np.roll(loop, -1, axis=1) - np.roll(loop, 1, axis=1)
        n[:4, :-1] = unit(np.cross(around, np.gradient(loop, axis=0)))[:4]
        n[:4, -1] = n[:4, 0]
        above = np.maximum(0, rings[:, :, 1] - ground)
        cavities = (1 - ridge) * cfg["grooveShade"] * np.exp(-above / 0.35)
        damp = 0.32 * np.exp(-above / 0.13)
        shade[start : start + RINGS * WIDTH] = ((1 - damp) * (1 - cavities)).ravel()
        metrics.append(
            {"litterY": ground, "highestRootEdgeY": float(rings[0, :, 1].max())}
        )
    return shade, metrics


def sprays(wood, pos, uv, normals, faces, cfg):
    # 复用同株弯曲叶片与图集，沿实际枝杈根部补斜向短簇。第一行中点落在枝轴上。
    rng = np.random.default_rng(cfg["seed"])
    more = []
    boxes = []
    for j, tree in enumerate(wood.reshape(-1, WOOD, 3)):
        leaf = pos[j * LEAVES : (j + 1) * LEAVES]
        lo, hi = leaf.min(0), leaf.max(0)
        for branch in tree[RINGS * WIDTH :].reshape(9, 98, 3):
            for fork in (branch[14:56], branch[56:98]):
                anchor = fork[6:11].mean(0)
                tangent = anchor - fork[:5].mean(0)
                for k in range(cfg["perFork"]):
                    angle = np.arctan2(tangent[2], tangent[0]) + (
                        1 if k else -1
                    ) * rng.uniform(0.7, 1.88)
                    a = j * LEAVES + 6 * rng.integers(LEAVES // 6)
                    card = pos[a : a + 6]
                    length = card[-2:].mean(0) - card[:2].mean(0)
                    yaw = angle - np.arctan2(length[2], length[0])
                    c, s = np.cos(yaw), np.sin(yaw)
                    rot = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
                    shape = (card - card[:2].mean(0)) @ rot
                    size = cfg["scale"] * rng.uniform(0.86, 1.09)
                    added = anchor + size * shape
                    if np.all((added >= lo) & (added <= hi)):
                        more.append((added, uv[a : a + 6], normals[a : a + 6] @ rot))
                        boxes.append([lo.tolist(), hi.tolist()])
    if not more:
        return pos, uv, normals, faces, boxes
    result = [
        np.vstack([src, *extra]).astype("<f4")
        for src, extra in zip((pos, uv, normals), zip(*more), strict=True)
    ]
    indices = np.arange(len(more), dtype="<u4")[:, None] * 6 + len(pos) + faces[:12, 0]
    return *result, np.vstack((faces, indices.reshape(-1, 1))), boxes


def blender(pos, normal, faces, boxes, cfg):
    if not boxes:
        return {"sprays": 0}
    size = len(boxes) * 6
    src = pos[-size:].copy()
    tris = faces[-2 * size :].reshape(-1, 3) - (len(pos) - size)
    payload = {
        "positions": src.tolist(),
        "triangles": tris.tolist(),
        "parameters": cfg,
        "bounds": boxes,
    }
    script = CONFIG.with_name("trees_blender.py")
    response = json.loads(
        subprocess.check_output(
            ["uv", "run", "--offline", "--script", str(script)],
            input=json.dumps(payload).encode(),
            cwd=ROOT,
        )
    )
    points = np.asarray(response["positions"], dtype="<f4")
    normals = np.asarray(response["normals"], dtype="<f4")
    require(
        points.shape == normals.shape == src.shape
        and np.isfinite(points).all()
        and np.allclose(np.linalg.norm(normals, axis=1), 1, atol=1e-5),
        "Blender 顶点或法线异常",
    )
    require(
        np.array_equal(src.reshape(-1, 6, 3)[:, :2], points.reshape(-1, 6, 3)[:, :2]),
        "叶柄漂移",
    )
    lo, hi = np.asarray(boxes).transpose(1, 0, 2)
    cards = points.reshape(-1, 6, 3)
    require(
        np.all(cards >= lo[:, None]) and np.all(cards <= hi[:, None]),
        "叶片超出单株范围",
    )
    offset = np.linalg.norm(points - src, axis=1)
    changed = int((offset.reshape(-1, 6).max(1) > 1e-5).sum())
    require(changed == len(boxes), "Blender 未处理全部新增叶簇")
    pos[-size:] = points
    normal[-size:] = normals
    return {
        "version": response["version"],
        "sprays": changed,
        "limited": response["limited"],
        "maxMeters": float(offset.max()),
        "meanTipMeters": float(offset.reshape(-1, 6)[:, 4:].mean()),
        "input": digest(src.tobytes()),
        "output": digest(points.tobytes()),
        "normals": digest(normals.tobytes()),
    }


def sky(pos, uv, faces, alpha, queries, cfg):
    # 用等面积的三角形重心采样，按实际裁切后的叶面积累积叶密度。
    h = cfg["cellMeters"]
    tris = faces.reshape(-1, 3)
    geom = pos[tris]
    normal = np.cross(geom[:, 1] - geom[:, 0], geom[:, 2] - geom[:, 0])
    areas = np.linalg.norm(normal, axis=1) / 2
    n = 8
    u, v = (np.indices((n, n)).reshape(2, -1).T + 0.5).T / n
    weights = np.stack((1 - np.sqrt(u), np.sqrt(u) * (1 - v), np.sqrt(u) * v), axis=1)
    # 原有叶簇和新增叶簇共享有限种图集分区。
    charts, mapping = np.unique(uv[tris].reshape(-1, 6), axis=0, return_inverse=True)
    xy = (weights @ charts.reshape(-1, 3, 2) * alpha.shape[::-1]).astype(int)
    mask = alpha[xy[..., 1], xy[..., 0]][mapping]
    tri, sample = np.nonzero(mask)
    points = np.einsum("ij,ijk->ik", weights[sample], geom[tri])
    origin = pos.min(0) - 2 * h
    dims = np.ceil((pos.max(0) - origin) / h).astype(int) + 3
    coords = np.rint((points - origin) / h).astype(int)
    grid = np.zeros(dims, dtype=np.float32)
    np.add.at(grid, tuple(coords.T), areas[tri] / (n * n * h**3))
    for axis in range(3):
        grid = 0.5 * grid + 0.25 * (np.roll(grid, -1, axis) + np.roll(grid, 1, axis))
    # 余弦加权半球。射线随冠层穿过相邻树，密度积分估算漫射天光透过率。
    rays = cfg["directions"]
    start = (queries - origin) / h
    light = np.zeros(len(queries))
    for k in range(rays):
        angle = k * np.pi * (3 - np.sqrt(5))
        r = np.sqrt((k + 0.5) / rays)
        direction = np.array([np.cos(angle) * r, np.sqrt(1 - r * r), np.sin(angle) * r])
        depth = np.zeros(len(queries))
        for t in np.arange(1.0, cfg["rangeMeters"] / h, 1.0):
            ix = np.rint(start + t * direction).astype(np.int32)
            # 网格边缘两层为空，越界查表按零处理。
            x, y, z = np.clip(ix, 0, dims - 1).T
            depth += grid[x, y, z]
        light += np.exp(-cfg["absorption"] * h * depth) / rays
    return light, areas * mask.mean(1)


def colors(doc, parts, slot, gain):
    mat = doc["materials"][slot]["pbrMetallicRoughness"]
    factor = mat["baseColorFactor"]
    rgb = np.clip(gain * factor[:3], 0, 1)
    mat["baseColorFactor"] = [1, 1, 1, factor[3]]
    rgba = np.full((len(rgb), 4), 255, dtype=np.uint8)
    rgba[:, :3] = np.rint(255 * rgb)
    doc["meshes"][slot]["primitives"][0]["attributes"]["COLOR_0"] = len(
        doc["accessors"]
    )
    doc["accessors"].append(
        {
            "bufferView": len(parts),
            "count": len(rgb),
            "componentType": 5121,
            "type": "VEC4",
            "normalized": True,
        }
    )
    doc["bufferViews"].append({"buffer": 0, "target": 34962})
    parts.append(rgba.tobytes())


def bake(raw, cfg):
    validate(cfg)
    require(digest(raw) == cfg["source"], "街树 GLB 摘要不符")
    doc, parts = unpack(raw)
    require(
        [m["name"] for m in doc["materials"]]
        == ["Eucalyptus bark", "Elliptic foliage", "Leaf litter around tree roots"],
        "材质槽不匹配",
    )
    wood, bark_n, litter = (read(doc, parts, i) for i in (1, 3, 9))
    old_leaf = [read(doc, parts, i) for i in (5, 6, 7, 4)]
    shade, roots_info = roots(wood, bark_n, litter, cfg["root"])
    leaf, uv, normal, faces, boxes = sprays(wood, *old_leaf, cfg["sprays"])
    details = blender(leaf, normal, faces, boxes, cfg["blender"])
    mat = doc["materials"][1]
    tex = doc["textures"][mat["pbrMetallicRoughness"]["baseColorTexture"]["index"]]
    image = doc["images"][tex["source"]]
    alpha = Image.open(BytesIO(parts[image["bufferView"]])).getchannel("A")
    cutout = np.asarray(alpha) >= 255 * mat["alphaCutoff"]
    sky_light, area = sky(leaf, uv, faces, cutout, np.vstack((leaf, wood)), cfg["sky"])
    light = sky_light[: len(leaf)]
    # 每个叶簇以自身平均照度为主，保留迎光叶尖与内侧的渐变。
    mix = 0.56 * light + 0.44 * light.reshape(-1, 6).mean(1).repeat(6)
    tip = np.tile([0, 0, 0.5, 0.5, 1, 1], len(leaf) // 6)

    def level(values, group):
        low, high = cfg[group]["inner"], cfg[group]["outer"]
        return low + (high - low) * values

    warmth = cfg["leaf"]["warmTips"] * tip * mix
    gain = level(mix, "leaf")[:, None] * (1 + warmth[:, None] * [1, 0.25, -0.45])
    wood_gain = level(sky_light[len(leaf) :], "wood") * shade
    for idx, values in zip(
        (1, 3, 5, 6, 7, 4), (wood, bark_n, leaf, uv, normal, faces), strict=True
    ):
        replace(doc, parts, idx, values)
    colors(doc, parts, 0, wood_gain[:, None])
    colors(doc, parts, 1, gain)
    stats = {
        "blender": details,
        "roots": roots_info,
        "newSprays": (len(leaf) - len(old_leaf[0])) // 6,
        "leafAreaRatio": area.sum() / area[: len(old_leaf[3]) // 3].sum(),
        "skyP10P50P90": np.percentile(mix, [10, 50, 90]).tolist(),
        "leafGreenGainP10P50P90": np.percentile(gain[:, 1], [10, 50, 90]).tolist(),
    }
    result = pack(doc, parts)
    budget = cfg["budget"]
    require(
        len(result) - len(raw) <= budget["extraBytes"]
        and 4 * stats["newSprays"] <= budget["extraTriangles"]
        and stats["leafAreaRatio"] <= budget["maxLeafAreaRatio"],
        "街树增量超限",
    )
    return result, stats


def sdk(path, entity):
    js = """
import {fileSource, checkAsset, modelFitsEntity} from './sdk/typescript/dist/core/check/index.js';
import {DEFAULT_UPLOAD_LIMITS} from './sdk/typescript/dist/core/limits.js';
const src = await fileSource(process.argv[1]), e = JSON.parse(process.argv[2]);
try {
  const c = await checkAsset('model', src, DEFAULT_UPLOAD_LIMITS, 'glb');
  const error = modelFitsEntity(c.bounds, e.bounds, e.transform);
  if (error !== null) throw Error(error);
  console.log(JSON.stringify({triangles:c.triangles, images:c.images.length, bounds:c.bounds}));
} finally { await src.close() }
"""
    return json.loads(
        subprocess.check_output(
            ["node", "--input-type=module", "-e", js, str(path), json.dumps(entity)],
            cwd=ROOT,
        )
    )


def main():
    cfg = json.loads(CONFIG.read_bytes())
    entity, raw, src_path = source(cfg)
    result, stats = bake(raw, cfg)
    OUT.mkdir(parents=True, exist_ok=True)
    path = OUT / (digest(result) + ".glb")
    tmp = path.with_suffix(".tmp")
    try:
        tmp.write_bytes(result)
        before = sdk(src_path, entity)
        after = sdk(tmp, entity)
        require(
            before["bounds"] == after["bounds"]
            and before["images"] == after["images"]
            and after["triangles"] - before["triangles"] == 4 * stats["newSprays"],
            "街树范围、图片或面数不符",
        )
        stats.update(
            sdk=after,
            previous=before,
            source=entity["assetHash"],
            sha256=path.stem,
            windHeading=entity["props"]["canopyWindHeading"],
            recipe=digest(CONFIG.read_bytes()),
            inputBytes=len(raw),
            outputBytes=len(result),
        )
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)
    write_json(OUT / "report.json", stats)
    write_json(OUT / "assets.json", {ID: path.relative_to(ROOT).as_posix()})
    print(json.dumps({k: v for k, v in stats.items() if k != "roots"}))


if __name__ == "__main__":
    main()
