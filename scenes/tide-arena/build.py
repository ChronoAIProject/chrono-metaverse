# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "trimesh>=4.6,<5"]
# ///
"""从前厅快照生成悬浮玻璃看台、露天光场、LED 屏镜像和地块操作清单。"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import re
from collections import defaultdict
from itertools import pairwise
from math import cos, pi, sin, ulp
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

UP = np.array([0.0, 1.0, 0.0])
SIDES = ("east", "south", "west", "north")
DEFAULT_TEMPLATE_PATH = Path(__file__).with_name("defaults.v1.json")
DEFAULT_TEMPLATE = json.loads(DEFAULT_TEMPLATE_PATH.read_text())


def _number(value, key, low, high, integer=False):
    allowed = (int,) if integer else (int, float)
    if type(value) not in allowed or not low <= value <= high:
        unit = "整数" if integer else "数值"
        raise ValueError(f"{key} 必须为 {low} 到 {high} 之间的{unit}")


def _merge(target, overrides, prefix="template"):
    if not isinstance(overrides, dict):
        raise ValueError(f"{prefix} 必须是对象")
    for name, value in overrides.items():
        key = f"{prefix}.{name}"
        if name not in target:
            raise ValueError(f"未知参数 {key}")
        if isinstance(target[name], dict):
            _merge(target[name], value, key)
        else:
            target[name] = copy.deepcopy(value)


def _check_shape(value, default, path):
    """模板给出向量维数和元素类型，可变长度的重复图案另设数量上限。"""
    if isinstance(default, dict):
        for key, child in default.items():
            _check_shape(value[key], child, f"{path}.{key}")
    elif isinstance(default, list):
        key = path.rsplit(".", 1)[-1]
        repeated = {"arcs", "wingStrokeOffsets", "lightOffsets", "railBands", "accents",
                    "sections", "materials", "shellBands"}
        if not isinstance(value, list):
            raise ValueError(f"{path} 需要数组")
        if (key in repeated and len(value) > 16) or (key not in repeated and len(value) != len(default)):
            raise ValueError(f"{path} 数组长度无效")
        for i, item in enumerate(value):
            _check_shape(item, default[0 if key in repeated else i], f"{path}[{i}]")
    elif type(default) is bool:
        if type(value) is not bool:
            raise ValueError(f"{path} 需要布尔值")
    elif type(default) in (int, float):
        if path.lower().endswith("samples"):
            _number(value, path, 2, 256, integer=True)
        elif path.endswith(".count"):
            _number(value, path, 0, 256, integer=True)
        elif path.endswith(".opacity"):
            _number(value, path, 0, 1)
        elif path.startswith("screen.") and ".color" in path:
            _number(value, path, 0, 255, integer=True)
        elif path.startswith("projection.") and "Color" in path:
            _number(value, path, -255 if "pinkColor" in path else 0, 255)
        elif path.endswith(".seed"):
            _number(value, path, 0, 2**32 - 1, integer=True)
        else:
            _number(value, path, -1e6, 1e6)


def _check_details(data):
    for key in ("geometry", "projection", "screen", "pbr"):
        _check_shape(data[key], DEFAULT_TEMPLATE[key], key)
    geometry = data["geometry"]
    stand = geometry["stand"]
    dome = geometry["dome"]
    profile = geometry["seatProfile"]
    if len(profile["sections"]) < 2 or len(profile["materials"]) != len(profile["sections"]) - 1:
        raise ValueError("seatProfile 每对相邻断面需要一个材质")
    if any(width <= 0 for _, _, width in profile["sections"]):
        raise ValueError("seatProfile 断面半宽必须为正数")
    for lo, hi, _ in stand["shellBands"]:
        if not 0 <= lo < hi <= 1:
            raise ValueError("stand.shellBands 需要递增的分段边界")
    names = [*data["surfaces"].values(), *data["pbr"]["accents"], *profile["materials"],
             *stand["shellRims"], *(band[2] for band in stand["shellBands"])]
    for name in names:
        if not isinstance(name, str) or name == "pool" or name not in data["materials"]:
            raise ValueError(f"未定义的网格材质 {name!r}")
    for key, policy in data["sources"].items():
        if policy not in ("published", "bound"):
            raise ValueError(f"sources.{key} 需要 published 或 bound")
    for key in ("meridians", "lightStagger", "lightInterval"):
        _number(dome[key], f"dome.{key}", 1, 64, integer=True)
    if not 0 <= dome["meridianStart"] < dome["meridianEnd"] <= dome["elevationMax"] <= pi / 2:
        raise ValueError("dome 经线仰角区间无效")
    if any(not 0 <= v < pi / 2 or r <= 0 for v, r in dome["railBands"]):
        raise ValueError("dome.railBands 纬度或半径无效")
    _number(stand["bridgeSteps"], "stand.bridgeSteps", 1, 256, integer=True)
    _number(stand["halfArc"], "stand.halfArc", 0.01, pi / 4)
    _number(stand["wingArc"], "stand.wingArc", 0.01, pi / 4)
    for key in ("rowArcEndGap", "rowArcShrink", "rowCenterGap", "topEndGap"):
        _number(stand[key], f"stand.{key}", 0, stand["halfArc"])
    if (stand["rowArcEndGap"] + stand["rowArcShrink"] + stand["rowCenterGap"] >= stand["halfArc"]
            or stand["topEndGap"] >= stand["halfArc"]):
        raise ValueError("stand 的通道或边距超过可用弧长")
    for key in ("shellBaseRadius", "shellBaseWidth", "shellWaveWidth", "rowStartRadius",
                "topRadius", "wingRadius", "wingWaveRadius", "seatStart", "seatEndGap",
                "seatEndOffset", "seatRadiusOffset", "openingGap"):
        _number(stand[key], f"stand.{key}", 0, 50)
    for key in ("wavePower", "shellWaveExponent", "bridgeHalfWidth", "poolRadius", "ledgeDepth"):
        _number(stand[key], f"stand.{key}", 0.0001, 50)
    for key in ("shellRail", "ledgeRail", "topRail", "lowerRail", "wingRail",
                "wingStrokeRail", "poolThickness", "ringRadius"):
        if min(stand[key]) <= 0:
            raise ValueError(f"stand.{key} 需要正数")
    for key in ("geometry", "projection"):
        _number(data[key]["curvePower"], f"{key}.curvePower", 1, 10)
    for key in ("lightWidth", "pinkWidth", "glowWidth", "gridSpacing", "gridWidth",
                "gridFadeDistance", "arcWidth", "alphaOuterWidth", "alphaInnerWidth", "bankPower"):
        _number(data["projection"][key], f"projection.{key}", 1e-6, 1000)
    _number(data["projection"]["noise"], "projection.noise", 0, 255)
    _number(data["screen"]["thickness"], "screen.thickness", 1e-6, 1)
    for key, value in data["screen"]["padding"].items():
        _number(value, f"screen.padding.{key}", 0, 100)


def load_template(path=None, override=None):
    """按版本默认值、模板文件、实例参数顺序合并，每次构建独立校验。"""
    data = copy.deepcopy(DEFAULT_TEMPLATE)
    if path is not None:
        document = json.loads(Path(path).read_text())
        if not isinstance(document, dict) or "version" not in document:
            raise ValueError("看台模板文件须声明 version")
        _merge(data, document)
        _number(data["version"], "version", 1, 1, integer=True)
    if override is not None:
        _merge(data, override)
    _number(data["version"], "version", 1, 1, integer=True)
    _check_details(data)
    geometry = data["geometry"]
    _number(geometry["rows"], "geometry.rows", 2, 32, integer=True)
    _number(geometry["arenaScale"], "geometry.arenaScale", 0.5, 4)
    _number(geometry["seatPitch"], "geometry.seatPitch", 0.48, 3)
    for key in ("rowDepth", "rowRise"):
        _number(geometry[key], f"geometry.{key}", 0.05, 2)
    for key in ("rx", "rz", "domeRx", "domeRz", "domeRise", "domeBase"):
        _number(geometry[key], f"geometry.{key}", 1, 50)
    for key in ("distance", "shellDistance", "facadeDistance", "deckDistance"):
        _number(geometry[key], f"geometry.{key}", 0.01, 1e6)
    if max(geometry["facadeDistance"], geometry["deckDistance"]) >= geometry["shellDistance"]:
        raise ValueError("楼体与楼板过渡距离必须小于 geometry.shellDistance")
    projection = data["projection"]
    _number(projection["size"], "projection.size", 32, 1024, integer=True)
    _number(projection["seed"], "projection.seed", 0, 2**32 - 1, integer=True)
    for key in ("span", "rx", "rz"):
        _number(projection[key], f"projection.{key}", 0.1, 500)
    _number(projection["opacity"], "projection.opacity", 0, 1)
    screen = data["screen"]
    _number(screen["scale"], "screen.scale", 0.01, 100)
    _number(screen["yaw"], "screen.yaw", -360, 360)
    _number(screen["opacity"], "screen.opacity", 0, 1)
    if not isinstance(screen["offset"], list) or len(screen["offset"]) != 3:
        raise ValueError("screen.offset 需要三个坐标")
    for value in screen["offset"]:
        _number(value, "screen.offset", -1e6, 1e6)
    for name, surface in data["materials"].items():
        if not isinstance(surface["color"], str) or not re.fullmatch("[0-9a-fA-F]{6}", surface["color"]):
            raise ValueError(f"materials.{name}.color 需要六位 sRGB 十六进制颜色")
        _number(surface["opacity"], f"materials.{name}.opacity", 0, 1)
    for key in ("metallic", "roughness", "emissive", "accentEmissive"):
        _number(data["pbr"][key], f"pbr.{key}", 0, 1 if key in ("metallic", "roughness") else 4)
    if data["rendering"]["shading"] not in ("albedo", "baked"):
        raise ValueError("rendering.shading 必须为 albedo 或 baked")
    if type(data["rendering"]["poolUnlit"]) is not bool:
        raise ValueError("rendering.poolUnlit 需要布尔值")
    for key, value in data["shell"].items():
        if key in ("tint", "deckTint"):
            if not isinstance(value, list) or len(value) != 3:
                raise ValueError(f"shell.{key} 需要三个 RGB 通道")
            for channel in value:
                _number(channel, f"shell.{key}", 0, 255, integer=True)
        else:
            _number(value, f"shell.{key}", 0, 1)
    for part, side in data["sides"].items():
        for key in ("accent", "rail", "wing"):
            name = side[key]
            if key == "wing" and name is None:
                continue
            if not isinstance(name, str) or name == "pool" or name not in data["materials"]:
                raise ValueError(f"sides.{part}.{key} 需要已声明的材质")
    labels = [*data["labels"].values(), *(s["label"] for s in data["sides"].values())]
    if any(not isinstance(label, str) or not label.strip() for label in labels):
        raise ValueError("看台标签需要非空字符串")
    return data


class Mesh:
    def __init__(self):
        self.panels = defaultdict(list)
        self.uvs = defaultdict(list)
        self.seats = 0

    def quad(self, material, a, b, c, d, uv=None):
        self.panels[material].append((a, b, c, d))
        if uv is not None:
            self.uvs[material].append(uv)

    def strip(self, material, angles, first, second):
        for a, b in pairwise(angles):
            self.quad(material, first(a), first(b), second(b), second(a))

    def rail(self, material, angles, path, width, depth):
        # 扁椭圆剖面给倾斜檐线和切边留出高光面。
        def edge(t, n):
            p = path(t)
            tangent = path(t + 0.0001) - path(t - 0.0001)
            normal = np.array([tangent[2], 0, -tangent[0]])
            normal /= np.linalg.norm(normal)
            return (
                p + normal * (width * cos(n * pi / 3)) + UP * (depth * sin(n * pi / 3))
            )

        for n in range(6):
            self.strip(
                material,
                angles,
                lambda t, n=n: edge(t, n),
                lambda t, n=n: edge(t, n + 1),
            )


def curve(t, r, y, template=DEFAULT_TEMPLATE):
    # 微微方圆的轮廓让四片玻璃沿前厅四壁展开。
    c, s = cos(t), sin(t)
    geometry = template["geometry"]
    power = geometry["curvePower"]
    normalizer = (abs(c) ** power + abs(s) ** power) ** (-1 / power)
    return np.array(
        [
            geometry["arenaScale"] * (geometry["rx"] + r) * c * normalizer,
            y,
            geometry["arenaScale"] * (geometry["rz"] + r) * s * normalizer,
        ]
    )


def seat(mesh, t, r, y, accent, template=DEFAULT_TEMPLATE):
    seat_config = template["geometry"]["seatProfile"]
    origin = curve(t, r, y, template)
    front = curve(t + 0.001, r, y, template) - curve(t - 0.001, r, y, template)
    front /= np.linalg.norm(front)
    radial = np.cross(UP, front)

    def p(distance, lateral, height):
        return origin + distance * radial + lateral * front + height * UP

    # 每个座位是一片折弯壳；座面略亮，靠背有一条激光刻线。
    profile = seat_config["sections"]
    for (ra, ha, wa), (rb, hb, wb), color in zip(
        profile[:-1], profile[1:], seat_config["materials"], strict=True,
    ):
        mesh.quad(color, p(ra, -wa, ha), p(ra, wa, ha), p(rb, wb, hb), p(rb, -wb, hb))
    mesh.quad(accent, *(p(*point) for point in seat_config["accent"]))
    mesh.seats += 1


def glass_stand(mesh, axis, side, template=DEFAULT_TEMPLATE):
    geometry = template["geometry"]
    stand = geometry["stand"]
    style = template["sides"][SIDES[side]]
    surfaces = template["surfaces"]
    rows = geometry["rows"]
    arena_scale = geometry["arenaScale"]
    half = stand["halfArc"]
    a, b = axis - half, axis + half
    wave = lambda t: max(0.0, cos((t - axis) * pi / (2 * half))) ** stand["wavePower"]

    # 平台尖端收细，中央的玻璃托盘具有下凸的透镜形剖面。
    def shell(t, u):
        width = stand["shellBaseWidth"] + stand["shellWaveWidth"] * wave(t) ** stand["shellWaveExponent"]
        return curve(
            t,
            stand["shellBaseRadius"] + width * u,
            stand["shellBaseY"] + stand["shellWidthY"] * u + stand["shellWaveY"] * wave(t),
            template,
        )

    angles = np.linspace(a, b, stand["samples"])
    for u, v, mat in stand["shellBands"]:
        mesh.strip(mat, angles, lambda t, u=u: shell(t, u), lambda t, v=v: shell(t, v))
    for u, mat in enumerate(stand["shellRims"]):
        path = lambda t, u=u: shell(t, u)
        mesh.rail(mat, angles, path, *stand["shellRail"])
        mesh.strip(
            surfaces["edge"],
            angles,
            path,
            lambda t, path=path: path(t) - UP * (stand["shellDrop"][0] + stand["shellDrop"][1] * wave(t)),
        )
    def lens(band):
        radius, drop, amplitude = band
        return lambda t: shell(t, radius) - UP * (drop + amplitude * wave(t))

    for name, (lo, hi) in zip(("glass", "prism"), pairwise(stand["lens"]), strict=True):
        mesh.strip(surfaces[name], angles, lens(lo), lens(hi))
    left, right = stand["facetMargins"]
    for t in np.linspace(a + left, b - right, stand["facetSamples"]):
        mesh.quad(surfaces["facet"], *(shell(t + dt, u) for dt, u in stand["facetCorners"]))
    for row in range(rows):
        arc = half - stand["rowArcEndGap"] - stand["rowArcShrink"] * row / (rows - 1)
        intervals = [(axis - arc, axis - stand["rowCenterGap"]), (axis + stand["rowCenterGap"], axis + arc)]
        r = stand["rowStartRadius"] + geometry["rowDepth"] * row / arena_scale
        y = stand["rowStartY"] + geometry["rowRise"] * row
        for lo, hi in intervals:
            points = np.linspace(lo, hi, stand["rowSamples"])

            def ledge(t, offset=0, height=0, r=r, y=y):
                return curve(t, r + offset, y + height + stand["ledgeHeight"] * wave(t), template)

            mesh.strip(surfaces["glass"], points, ledge, lambda t: ledge(t, stand["ledgeDepth"] / arena_scale))
            mesh.strip(surfaces["edge"], points, ledge, lambda t: ledge(t, stand["ledgeEdge"], -stand["ledgeDrop"]))
            mesh.rail(
                surfaces["rowEnd" if row in (0, rows - 1) else "rim"],
                points,
                lambda t: ledge(t, 0, -stand["railDrop"]),
                *stand["ledgeRail"],
            )
            # 按实际弧长排座，给中央通道和两端退距。
            lengths = [np.linalg.norm(ledge(t1) - ledge(t0)) for t0, t1 in pairwise(points)]
            length = sum(lengths)
            count = int((length - stand["seatEndOffset"]) / geometry["seatPitch"])
            if count <= 0:
                continue
            arc_lengths = np.r_[0, np.cumsum(lengths)]
            for t in np.interp(
                np.linspace(stand["seatStart"], length - stand["seatEndGap"], count), arc_lengths, points
            ):
                seat(
                    mesh,
                    t,
                    r + stand["seatRadiusOffset"] / arena_scale,
                    y + stand["ledgeHeight"] * wave(t),
                    style["accent"],
                    template,
                )

    # 上缘的弯玻璃伸过末排，头部透光；两侧的灯带在角区前终止。
    def top(t):
        return curve(
            t,
            stand["topRadius"],
            stand["topY"] + stand["topWaveY"] * wave(t)
            + stand["topSineY"] * sin(stand["topSineFrequency"] * (t - axis)),
            template,
        )

    rail_angles = np.linspace(a + stand["topEndGap"], b - stand["topEndGap"], stand["topSamples"])
    mesh.strip(
        surfaces["balustrade"], rail_angles, top,
        lambda t: top(t) - UP * (stand["topLowerDrop"] + stand["topWaveDrop"] * wave(t)),
    )
    mesh.rail(style["rail"], rail_angles, top, *stand["topRail"])
    mesh.rail(
        surfaces["rim"],
        rail_angles,
        lambda t: top(t) - UP * (stand["topLowerDrop"] + stand["topWaveDrop"] * wave(t)),
        *stand["lowerRail"],
    )
    # 在两个外侧翼缘留一道悬浮光弧和扫线，端头逐渐收窄。
    if style["wing"]:

        def wing(t):
            u = (t - axis + stand["wingArc"]) / (2 * stand["wingArc"])
            return curve(
                t,
                stand["wingRadius"] + stand["wingWaveRadius"] * sin(u * pi),
                stand["wingBaseY"] + stand["wingWaveY"] * sin(pi * u)
                + stand["wingSlopeY"] * (u - 0.5),
                template,
            )

        span = np.linspace(axis - stand["wingArc"], axis + stand["wingArc"], stand["wingSamples"])
        mesh.strip(
            surfaces["prism"],
            span,
            wing,
            lambda t: wing(t) - UP * (
                stand["wingDrop"] + stand["wingWaveDrop"]
                * sin(pi * (t - axis + stand["wingArc"]) / (2 * stand["wingArc"]))
            ),
        )
        mesh.rail(style["wing"], span, wing, *stand["wingRail"])
        for lo, hi in stand["wingStrokeOffsets"]:
            micro = np.linspace(axis + lo, axis + hi, stand["wingStrokeSamples"])
            mesh.rail(surfaces["wingStroke"], micro, lambda t: wing(t) + UP * stand["wingStrokeHeight"], *stand["wingStrokeRail"])


def access_bridge(mesh, axis, opening, template=DEFAULT_TEMPLATE):
    stand = template["geometry"]["stand"]
    surfaces = template["surfaces"]
    normal = np.array([cos(axis), 0, sin(axis)])
    tangent = np.cross(normal, UP)
    inside = opening[0] if abs(cos(axis)) > 0.5 else opening[1]
    outer = np.linalg.norm(curve(axis, stand["bridgeRadius"], 0, template))

    def edge(t, grow, y):
        c, s = cos(t), sin(t)
        d = 1 / max(abs(c), abs(s))
        return np.array([d * c * (opening[0] + grow), y, d * s * (opening[1] + grow)])

    points = np.linspace(axis - pi / 4, axis + pi / 4, stand["bridgeSamples"])
    rim = stand["bridgeEdgeGrow"]
    y = stand["bridgePlinthY"]
    top, bottom = stand["bridgeStripY"]
    lip = lambda t: edge(t, stand["bridgePlinthGrow"], y)
    mesh.strip(surfaces["plinth"], points, lambda t: edge(t, 0, y), lip)
    mesh.strip(surfaces["edge"], points, lip, lambda t: edge(t, rim, stand["bridgeEdgeY"]))
    mesh.strip(surfaces["bridgeStrip"], points, lambda t: edge(t, rim, top), lambda t: edge(t, rim, bottom))
    steps = stand["bridgeSteps"]
    half = stand["bridgeHalfWidth"]
    start = stand["bridgeDeckStart"]
    for i in range(steps):
        u, v = i / steps, (i + 1) / steps

        def deck(k, w):
            return (
                normal * (inside + start + k * (outer - inside - start))
                + tangent * w
                + UP * (stand["bridgeBaseHeight"] + stand["bridgeHeight"] * k)
            )

        corners = [deck(u, -half), deck(u, half), deck(v, half), deck(v, -half)]
        mesh.quad(surfaces["glass"], *corners)
        mesh.quad(
            surfaces["edge"],
            corners[0],
            corners[1],
            corners[1] - stand["bridgeThickness"] * UP,
            corners[0] - stand["bridgeThickness"] * UP,
        )
        for lateral in (-half, half):
            mesh.quad(
                surfaces["bridgeRail"],
                deck(u, lateral),
                deck(v, lateral),
                deck(v, lateral) + UP * stand["bridgeRailHeight"],
                deck(u, lateral) + UP * stand["bridgeRailHeight"],
            )


def projection_image(template=DEFAULT_TEMPLATE):
    # 光线落到悬浮台下的雾面；在透明托盘和阴影之间留下可辨的高度差。
    projection = template["projection"]
    size, span = projection["size"], projection["span"]
    line = (np.arange(size) + 0.5) / size * span - span / 2
    x, z = np.meshgrid(line, -line)
    rx, rz = projection["rx"], projection["rz"]
    power = projection["curvePower"]
    radial = ((abs(x) / rx) ** power + (abs(z) / rz) ** power) ** (1 / power)
    a = np.arctan2(z / rz, x / rx)
    banks = projection["bankBase"] + projection["bankAmplitude"] * (0.5 + 0.5 * np.cos(projection["bankFrequency"] * a)) ** projection["bankPower"]
    light = np.exp(-(((radial - projection["lightRadius"]) / projection["lightWidth"]) ** 2)) * banks
    pink = np.exp(-((a - pi) ** 2) / projection["pinkWidth"]) + np.exp(-((a + pi) ** 2) / projection["pinkWidth"])
    dist = np.hypot(x, z)
    glow = np.exp(-(((radial - projection["glowRadius"]) / projection["glowWidth"]) ** 2))
    rgb = np.zeros((size, size, 3)) + projection["baseColor"]
    rgb += glow[:, :, None] * projection["glowColor"]
    rgb += light[:, :, None] * (projection["lightColor"] + pink[:, :, None] * projection["pinkColor"])
    # 坐标刻度逐渐淡出，避免地面变成另一个实体平台。
    step = projection["gridSpacing"]
    dx, dz = (np.abs((q + step / 2) % step - step / 2) for q in (x, z))
    grid = np.exp(-((dx / projection["gridWidth"]) ** 2)) + np.exp(-((dz / projection["gridWidth"]) ** 2))
    ticks = (dx < projection["tickWidth"]) & (dz < projection["tickWidth"])
    rgb += (
        (grid * projection["gridIntensity"] + ticks * projection["tickIntensity"])[:, :, None]
        * np.exp(-((dist / projection["gridFadeDistance"]) ** 2))[:, :, None]
        * projection["gridColor"]
    )
    for r, intensity in projection["arcs"]:
        arc = np.exp(-(((radial - r) / projection["arcWidth"]) ** 2)) * (np.sin(projection["arcFrequency"] * a + projection["arcPhase"]) > projection["arcThreshold"])
        rgb += arc[:, :, None] * [c * intensity for c in projection["arcColor"]]
    rng = np.random.default_rng(projection["seed"])
    rgb += rng.uniform(-projection["noise"], projection["noise"], (size, size, 1))
    alpha = (
        np.clip((projection["alphaOuter"] - radial) / projection["alphaOuterWidth"], 0, 1)
        * np.clip((radial - projection["alphaInner"]) / projection["alphaInnerWidth"], 0, 1)
        * projection["opacity"]
    )
    return Image.fromarray(np.uint8(np.clip(np.dstack((rgb, alpha * 255)), 0, 255)))


def material(color, image=None, template=DEFAULT_TEMPLATE):
    surface = template["materials"][color]
    pbr = template["pbr"]
    rgb, alpha = surface["color"], surface["opacity"]
    srgb = np.array([int(rgb[i : i + 2], 16) / 255 for i in (0, 2, 4)])
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    # 使用实体材质的自发光分量给透明切边留光，夜景背景采用原色贴图。
    return PBRMaterial(
        name=color,
        baseColorFactor=np.rint(np.r_[linear, alpha] * 255).astype("uint8"),
        baseColorTexture=image,
        metallicFactor=pbr["metallic"],
        roughnessFactor=pbr["roughness"],
        doubleSided=pbr["doubleSided"],
        alphaMode="BLEND" if alpha < 1 or image is not None else "OPAQUE",
        emissiveFactor=linear
        * (pbr["accentEmissive"] if color in pbr["accents"] else pbr["emissive"])
        if image is None
        else None,
    )


def write_mesh(mesh, directory, part, center, textures=None, template=DEFAULT_TEMPLATE):
    textures = textures or {}
    scene = trimesh.Scene()
    all_points = np.vstack([np.asarray(f).reshape(-1, 3) for f in mesh.panels.values()])
    low, high = all_points.min(0), all_points.max(0)
    origin = (low + high) / 2
    origin[1] = low[1]
    for surface, faces in mesh.panels.items():
        panels = np.asarray(faces) - origin
        vertices = panels.reshape(-1, 3)
        indices = (
            np.arange(len(vertices))
            .reshape(-1, 4)[:, [0, 1, 2, 0, 2, 3]]
            .reshape(-1, 3)
        )
        normals = np.cross(panels[:, 1] - panels[:, 0], panels[:, 3] - panels[:, 0])
        normals /= np.maximum(np.linalg.norm(normals, axis=1, keepdims=True), 1e-12)
        model = trimesh.Trimesh(
            vertices=vertices,
            faces=indices,
            vertex_normals=normals.repeat(4, axis=0),
            process=False,
        )
        uv = np.asarray(mesh.uvs[surface]).reshape(-1, 2) if mesh.uvs[surface] else None
        model.visual = TextureVisuals(
            uv=uv, material=material(surface, textures.get(surface), template)
        )
        scene.add_geometry(model, geom_name=surface)
    data = scene.export(file_type="glb", include_normals=True)
    (directory / f"{part}.glb").write_bytes(data)
    bounds = {
        "min": (low + center).round(5).tolist(),
        "max": (high + center).round(5).tolist(),
    }
    return {"assetHash": hashlib.sha256(data).hexdigest(), "bounds": bounds}


def hologram_dome(template=DEFAULT_TEMPLATE):
    # 整片穹顶的下缘高于实体区；仰视时能从同一层薄膜和光纹间看到真实天空。
    mesh = Mesh()
    geometry = template["geometry"]
    dome = geometry["dome"]
    surfaces = template["surfaces"]
    rx = geometry["domeRx"] * geometry["arenaScale"]
    rz = geometry["domeRz"] * geometry["arenaScale"]
    bottom, rise = geometry["domeBase"], geometry["domeRise"]

    def point(a, v):
        return np.array(
            [rx * cos(v) * cos(a), bottom + rise * sin(v), rz * cos(v) * sin(a)]
        )

    angles = np.linspace(0, 2 * pi, dome["angleSamples"])
    elevations = np.linspace(0, dome["elevationMax"], dome["elevationSamples"])
    for lo, hi in pairwise(elevations):
        mesh.strip(
            surfaces["dome"], angles, lambda a, lo=lo: point(a, lo), lambda a, hi=hi: point(a, hi)
        )
    # 纬线只保留底圈和极冠；旋转的菱格经线使曲面从上、下两个方向都可读。
    for v, r in dome["railBands"]:
        mesh.rail(surfaces["domeRail"], angles, lambda a, v=v: point(a, v), r, r * dome["railAspect"])
    for n in range(dome["meridians"]):
        meridian = 2 * pi * n / dome["meridians"]
        for direction in (-1, 1):

            def longitude(v, az=meridian, sign=direction):
                return az + sign * (dome["twist"] * v + dome["twistWave"] * sin(dome["twistFrequency"] * v))

            values = np.linspace(dome["meridianStart"], dome["meridianEnd"], dome["meridianSamples"])

            def stroke(v, sign, lon=longitude):
                spread = dome["strokeWidth"] / max(1.0, rx * cos(v))
                return point(lon(v) + sign * spread, v)

            mesh.strip(
                surfaces["weave" if direction == 1 else "weaveReverse"],
                values,
                lambda v, stroke=stroke: stroke(v, -1),
                lambda v, stroke=stroke: stroke(v, 1),
            )
            # 光纹每隔几格点亮一小截，提供在城市亮背景上的纵深线索。
            start = dome["lightStrokeStart"] + (n % dome["lightStagger"]) * dome["lightStrokeStep"]
            vals = np.linspace(start, start + dome["lightStrokeLength"], dome["lightStrokeSamples"])
            mesh.strip(
                surfaces["stroke" if n % dome["lightInterval"] else "strokeAccent"],
                vals,
                lambda v, lon=longitude: point(lon(v) - dome["lightStrokeWidth"], v),
                lambda v, lon=longitude: point(lon(v) + dome["lightStrokeWidth"], v),
            )
    return mesh


def shape_screen(source, center, region, face_path, mirror_id, template=DEFAULT_TEMPLATE):
    screen = template["screen"]
    face = source.get("shape", {})
    if not isinstance(face_path, list):
        raise ValueError("screen.facePath 需要子节点索引数组")
    chain = [face]
    for index in face_path:
        children = face.get("children", [])
        if type(index) is not int or not 0 <= index < len(children):
            raise ValueError("screen.facePath 超出来源模型的子节点范围")
        face = children[index]
        chain.append(face)
    if face.get("type") != "plate" or len(face.get("points", [])) != 4 or not face.get("material", {}).get("texture"):
        raise ValueError("镜像来源需要指向带贴图的四边形面板")
    points = np.array(face["points"], dtype=float)
    if points.shape != (4, 3) or not np.isfinite(points).all():
        raise ValueError("镜像来源需要四个有效三维坐标")
    for node in reversed(chain):
        transform = node.get("transform", {})
        points *= transform.get("scale", 1)
        for axis, key in (([0,0,1], "roll"), ([1,0,0], "pitch"), ([0,1,0], "yaw")):
            if key in transform:
                rotation = trimesh.transformations.rotation_matrix(np.deg2rad(transform[key]), axis)
                points = points @ rotation[:3,:3].T
        points += transform.get("position", [0,0,0])
    width = np.linalg.norm(points[1] - points[0]) * screen["scale"]
    height = np.linalg.norm(points[2] - points[1]) * screen["scale"]
    if not np.isfinite([width, height]).all() or min(width, height) <= 0:
        raise ValueError("镜像来源宽高必须是有限正数")
    # 屏幕浮在原屏上方、略朝向场内；板的原始 UV 在应用旋转前投影。
    midpoint = points.mean(0) + screen["offset"]
    shape = {
        "type": "group",
        "transform": {"position": midpoint.round(5).tolist(), "yaw": screen["yaw"]},
        "children": [],
    }
    children = shape["children"]

    def plate(x1, y1, x2, y2, z, mat):
        children.append(
            {
                "type": "plate",
                "points": [[x1, y1, z], [x2, y1, z], [x2, y2, z], [x1, y2, z]],
                "thickness": screen["thickness"],
                "material": mat,
            }
        )

    w, h = width / 2, height / 2
    tex = face["material"]["texture"]
    plate(-w, -h, w, h, 0, {**face["material"], "opacity": screen["opacity"]})
    scan, corner = screen["scan"], screen["corner"]
    beam, markers = screen["beam"], screen["markers"]
    unlit = screen["unlit"]
    for y in np.linspace(-h + scan["bottom"], h - scan["top"], scan["count"]):
        plate(
            -w, float(y), w, float(y + scan["height"]), scan["depth"],
            {"color": scan["color"], "opacity": scan["opacity"], "unlit": unlit},
        )
    dx, dy = corner["offset"]
    length, height = corner["size"]
    radius = corner["halfWidth"]
    for sx in (-1, 1):
        for sy in (-1, 1):
            x, y = sx * (w + dx), sy * (h + dy)
            mat = {"color": corner["colors"][0 if sx == sy else 1], "unlit": unlit}
            plate(
                min(x, x - sx * length), y - radius, max(x, x - sx * length), y + radius,
                corner["depth"][0], mat,
            )
            plate(
                x - radius, min(y, y - sy * height), x + radius, max(y, y - sy * height),
                corner["depth"][1], mat,
            )
    for sign in (-1, 1):
        children.append({
            "type": "plate",
            "thickness": screen["thickness"],
            "points": [[sign * w * x, -h - y, beam["depth"]] for x, y in beam["profile"]],
            "material": {"color": beam["color"], "opacity": beam["opacity"], "unlit": unlit},
        })
    for i in range(markers["count"]):
        x = -w + markers["step"] * i
        plate(
            x, -h - markers["bottom"], x + markers["width"], -h - markers["top"],
            markers["depth"], {"color": markers["color"], "unlit": unlit},
        )
    angle = np.deg2rad(screen["yaw"])
    pad = screen["padding"]
    ext = np.array([
        (w + pad["width"]) * abs(cos(angle)) + pad["x"],
        h + pad["y"],
        (w + pad["width"]) * abs(sin(angle)) + pad["z"],
    ])
    return {
        "entityId": mirror_id,
        "regionId": region,
        "layer": "ext",
        "kind": "object",
        "label": source.get("label", source["entityId"]) + template["labels"]["mirrorSuffix"],
        "shape": shape,
        "bounds": {
            "min": (midpoint - ext - [0, pad["bottom"], 0]).tolist(),
            "max": (midpoint + ext).tolist(),
        },
        "textures": [tex],
        "props": {
            "background": True,
            "backgroundView": {"focus": center.tolist(), "maxDistance": template["geometry"]["distance"]},
            "镜像来源": source["entityId"],
        },
    }


def _projected_model(existing, target, source, policy):
    """模型、边界和来源信息属于同一份资产，不能在两次修订间拼接。"""
    previous = existing.get(target, {})
    if policy == "published" and previous.get("assetHash"):
        model = previous
    else:
        model = existing[source]
    if not re.fullmatch("[0-9a-f]{64}", str(model.get("assetHash", ""))):
        raise ValueError(f"{target} 的投影模型 assetHash 无效")
    return model


def _mirror_texture(mirror, previous, screen, policy):
    if policy == "bound" or not previous:
        return
    props = previous.get("props", {})
    old_screen = props.get("arenaBindings", {}).get("screen")
    if old_screen and old_screen != screen:
        return
    if props.get("镜像来源", screen["entity"]) != screen["entity"]:
        return
    children = previous.get("shape", {}).get("children", [])
    if not children and "textures" not in previous:
        return
    texture = children[0].get("material", {}).get("texture") if children else None
    textures = previous.get("textures", [])
    if not isinstance(texture, str) or not texture or not isinstance(textures, list) or texture not in textures:
        raise ValueError("镜像面板贴图与已发布 textures 不一致")
    mirror["shape"]["children"][0]["material"]["texture"] = texture
    mirror["textures"] = list(textures)
    # 快照经 JSON 往返后，单个坐标可能相差一个浮点间隔。仅在同一拓扑上保留该位精度。
    rebuilt = mirror["shape"]["children"]
    if len(rebuilt) == len(children):
        for plate, old in zip(rebuilt, children):
            points = old.get("points", [])
            if len(points) != len(plate["points"]):
                continue
            for point, prior in zip(plate["points"], points):
                if not isinstance(prior, list) or len(prior) != len(point):
                    continue
                for i, (value, original) in enumerate(zip(point, prior)):
                    if isinstance(original, float) and abs(float(value) - original) <= ulp(value):
                        point[i] = original


def _write_result(root, entities, ops):
    for file, value in (("entities.json", entities), ("ops.json", ops)):
        (root / file).write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False))
    seats = sum(e.get("props", {}).get("座席数", 0) for e in entities)
    print(f"共 {len(entities)} 条记录，{seats} 席，{len(ops)} 项变更")


def build(snapshot, root, bindings=None, *, template_path=None, regenerate=False):
    if bindings is None:
        saved = [e["body"]["props"]["arenaBindings"] for e in snapshot["entities"]
                 if isinstance(e["body"].get("props", {}).get("arenaBindings"), dict)]
        if len(saved) != 1:
            raise ValueError("快照中需有一份 props.arenaBindings，或用 --bindings 指定该次生成的绑定")
        bindings = saved[0]
    if not isinstance(bindings, dict) or "infieldRegion" not in bindings or "outputRegion" not in bindings:
        raise ValueError("绑定需要 infieldRegion 和 outputRegion")
    if "template" in bindings and not isinstance(bindings["template"], dict):
        raise ValueError("bindings.template 必须是对象")
    template = load_template(template_path, bindings.get("template"))
    sources = template["sources"]
    geometry = template["geometry"]
    labels = template["labels"]
    shell = template["shell"]
    shell_distance = geometry["shellDistance"]
    facade_distance = geometry["facadeDistance"]
    deck_distance = geometry["deckDistance"]
    prefix = bindings.get("entityPrefix", "arena.")
    if not isinstance(prefix, str) or not prefix.strip():
        raise ValueError("entityPrefix 需要非空字符串")
    regions = {r["id"]: r for r in snapshot["regions"]}
    region = bindings["outputRegion"]
    if region not in regions:
        raise ValueError(f"快照缺少输出区域 {region}")
    if bindings["infieldRegion"] not in regions:
        raise ValueError("快照缺少内场区域 infieldRegion")
    boxes = np.asarray(regions[bindings["infieldRegion"]]["boxes"], dtype=float) * 0.05
    if boxes.ndim != 2 or boxes.shape[1] != 6 or not len(boxes) or not np.isfinite(boxes).all():
        raise ValueError("内场区域 boxes 需要非空的六坐标数组")
    if np.any(boxes[:, 3:] <= boxes[:, :3]):
        raise ValueError("内场区域 boxes 的各轴上界必须大于下界")
    box = np.concatenate((boxes[:, :3].min(0), boxes[:, 3:].max(0)))
    center = np.round((box[:3] + box[3:]) / 2, 5)
    if "floorY" in bindings:
        _number(bindings["floorY"], "floorY", -1e6, 1e6)
    center[1] = bindings.get("floorY", box[1])
    existing = {e["id"]: e["body"] for e in snapshot["entities"]}
    if len(existing) != len(snapshot["entities"]):
        raise ValueError("快照包含重复实体编号")
    if any(body.get("entityId", key) != key for key, body in existing.items()):
        raise ValueError("快照 id 与 body.entityId 不一致")
    screen = bindings.get("screen")
    if screen is not None and (not isinstance(screen, dict) or not isinstance(screen.get("entity"), str)):
        raise ValueError("screen 需要 entity")
    upper_id = bindings.get("upperBuilding")
    slab_id = bindings.get("floorSlab")
    for key in ("facades", "alwaysVisible"):
        ids = bindings.get(key, [])
        if not isinstance(ids, list) or any(not isinstance(item, str) or not item for item in ids):
            raise ValueError(f"{key} 需要实体编号数组")
    facades = set(bindings.get("facades", []))
    visible = set(bindings.get("alwaysVisible", []))
    if (facades & visible or slab_id in facades | visible or upper_id in facades | visible
            or (slab_id and upper_id == slab_id)):
        raise ValueError("楼体、楼板、立面和常显实体的可见距离绑定冲突")
    entry = bindings.get("entrance")
    references = facades | visible | {k for k in (upper_id, slab_id, entry) if k}
    if screen:
        references.add(screen["entity"])
    missing = references - existing.keys()
    if missing:
        raise ValueError(f"快照缺少绑定物件 {sorted(missing)}")
    parts = [name for side in SIDES for name in (side, "light-" + side)] + ["dome"]
    if screen:
        parts.append("mirror")
    if upper_id:
        parts.extend(("shell-outer", "shell-inner"))
    if slab_id:
        parts.append("deck")
    targets = [prefix + part for part in parts]
    if references.intersection(targets):
        raise ValueError("绑定来源与看台目标编号冲突")
    retained = [existing[key] for key in targets if key in existing]
    if retained and not regenerate:
        # 以整条记录为准。投影可能已脱离来源单独编辑，缺少的同组物件也可能由作者删除。
        root.mkdir(parents=True, exist_ok=True)
        print("沿用快照中的看台，生成新候选请使用 --regenerate")
        _write_result(root, retained, [])
        return
    if screen:
        mirror = shape_screen(
            existing[screen["entity"]], center, region, screen.get("facePath", []),
            prefix + "mirror", template,
        )
        _mirror_texture(mirror, existing.get(prefix + "mirror"), screen, sources["mirror"])
    prior_bindings = existing.get(prefix + "mirror", {}).get("props", {}).get("arenaBindings", {})
    moved = any(
        bindings.get(key) != prior_bindings.get(key)
        for key in ("infieldRegion", "floorY")
    ) if prior_bindings else False
    if upper_id:
        projections = {
            tag: _projected_model(existing, prefix + "shell-" + tag, upper_id, sources["shell"])
            for tag in ("outer", "inner")
        }
    if slab_id:
        deck_model = _projected_model(existing, prefix + "deck", slab_id, sources["deck"])
    stand = geometry["stand"]
    surfaces = template["surfaces"]
    opening = (box[[3, 5]] - box[[0, 2]]) / 2 + stand["openingGap"]
    root.mkdir(parents=True, exist_ok=True)
    entities = []

    def add(part, label, mesh, textures=None, unlit=False, props=None):
        entities.append(
            {
                "entityId": prefix + part,
                "label": label,
                "regionId": region,
                "layer": "ext",
                "kind": "structure",
                "material": {
                    "shading": template["rendering"]["shading"],
                    **({"unlit": True} if unlit else {}),
                },
                "props": {
                    "background": True,
                    "backgroundView": {
                        "focus": center.tolist(),
                        "maxDistance": geometry["distance"],
                    },
                    **(props or {}),
                },
                **write_mesh(mesh, root, part, center, textures, template),
            }
        )

    pool = projection_image(template)
    for side, part in enumerate(SIDES):
        bank = Mesh()
        glass_stand(bank, side * pi / 2, side, template)
        # 两枚小型投影环使托盘与地面的空隙在低角度也清晰可见。
        for offset in stand["lightOffsets"]:
            origin = curve(side * pi / 2 + offset, *stand["ringPosition"], template)

            def ring(t, r, h, origin=origin):
                return origin + np.array([r * cos(t), h, r * sin(t)])

            angles = np.linspace(0, 2 * pi, stand["ringSamples"])
            for r, mat in zip(stand["ringRadius"], (surfaces["ringInner"], surfaces["ringOuter"]), strict=True):
                bank.strip(
                    mat,
                    angles,
                    lambda t, r=r, ring=ring: ring(t, r, 0),
                    lambda t, r=r, ring=ring: ring(t, r + stand["ringWidth"], 0),
                )
            bank.strip(
                surfaces["beam"],
                angles,
                lambda t, ring=ring: ring(t, stand["beamInner"], stand["beamBase"]),
                lambda t, ring=ring: ring(t, stand["beamOuter"], stand["beamHeight"]),
            )
        access_bridge(bank, side * pi / 2, opening, template)
        props = {"座席数": bank.seats}
        add(part, template["sides"][part]["label"], bank, props=props)
        # 光池只投在看台的正下方，边缘自然消退，缝隙里仍能看到城市。
        glow = Mesh()
        a, b = side * pi / 2 - pi / 4, side * pi / 2 + pi / 4
        pool_y = stand["poolHeight"]
        for t, v in pairwise(np.linspace(a, b, stand["poolSamples"])):

            def corner(k):
                c, s = cos(k), sin(k)
                d = 1 / max(abs(c), abs(s))
                return np.array([d * c * opening[0], pool_y, d * s * opening[1]])

            quad = (corner(t), corner(v), curve(v, stand["poolRadius"], pool_y, template), curve(t, stand["poolRadius"], pool_y, template))
            span = template["projection"]["span"] * geometry["arenaScale"]
            uv = [(q[0] / span + 0.5, q[2] / span + 0.5) for q in quad]
            glow.quad("pool", *quad, uv=uv)
        # 非零的几何厚度用于地块范围核对；侧缘随同透明画面一起隐去。
        q = corner(a)
        dx, dy = stand["poolThickness"]
        glow.quad(
            "pool",
            q,
            q + [dx, 0, 0],
            q + [dx, -dy, 0],
            q + [0, -dy, 0],
            uv=[(0, 0)] * 4,
        )
        add("light-" + part, labels["light"], glow, {"pool": pool}, template["rendering"]["poolUnlit"])
    add(
        "dome",
        labels["dome"],
        hologram_dome(template),
        props={
            "backgroundView": {"focus": center.tolist(), "maxDistance": shell_distance}
        },
    )
    if screen:
        # 节目源和巡演由空间作者在 API 上维护。重建几何时沿用最新快照。
        mirror["props"]["arenaBindings"] = bindings
        mirror["props"]["liveScreen"] = {"plate": [0]}
        entities.append(mirror)
    focus = center.tolist()

    def view(lo, hi=None):
        return {
            "focus": focus,
            "minDistance": lo,
            **({"maxDistance": hi} if hi is not None else {}),
        }

    # 楼外与楼内之间沿用同一栋官方楼体。过渡距离内只绘制一份立面。
    if upper_id:
        for tag, lo, hi, alpha in (
            ("outer", facade_distance, shell_distance, shell["outerOpacity"]),
            ("inner", 0, facade_distance, shell["innerOpacity"]),
        ):
            upper = projections[tag]
            entities.append(
                {
                    **upper,
                    "entityId": prefix + "shell-" + tag,
                    "label": labels["shell"],
                    "material": {
                        "tint": shell["tint"],
                        "opacity": alpha,
                        "shading": template["rendering"]["shading"],
                    },
                    "props": {**upper.get("props", {}), "backgroundView": view(lo, hi)},
                }
            )
    changes = []
    for key, entity in existing.items():
        props = {**entity.get("props", {})}
        if key == upper_id:
            props["backgroundView"] = view(shell_distance)
        elif key in facades:
            props["backgroundView"] = view(facade_distance)
        elif key in visible:
            props.pop("backgroundView", None)
        else:
            continue
        if props != entity.get("props", {}):
            changes.append({**entity, "props": props})
    if slab_id:
        slab = existing[slab_id]
        entities.append(
            {
                **deck_model,
                "entityId": prefix + "deck",
                "label": labels["deck"],
                "material": {
                    "shading": template["rendering"]["shading"],
                    "tint": shell["deckTint"],
                    "opacity": shell["deckOpacity"],
                },
                "props": {**deck_model.get("props", {}), "backgroundView": view(0, deck_distance)},
            }
        )
        # 实景楼板在剖开楼身的过渡段承接玻璃基面。
        changes.append(
            {**slab, "props": {**slab.get("props", {}), "backgroundView": view(deck_distance, shell_distance)}}
        )
    # 显式编辑标签或距离时覆盖相应派生值，其余机位与节目始终来自当前实例。
    distances = ("distance", "shellDistance", "facadeDistance", "deckDistance")
    edited_distances = {key for key in distances if geometry[key] != DEFAULT_TEMPLATE["geometry"][key]}
    view_keys = {
        "shell-outer": ("facadeDistance", "shellDistance"),
        "shell-inner": ("facadeDistance",),
        "deck": ("deckDistance",),
        "dome": ("shellDistance",),
    }
    for entity in entities:
        previous = existing.get(entity["entityId"])
        if previous:
            part = entity["entityId"][len(prefix):]
            if part in SIDES:
                edit_label = template["sides"][part]["label"] != DEFAULT_TEMPLATE["sides"][part]["label"]
            else:
                label_key = "mirrorSuffix" if part == "mirror" else part.split("-")[0]
                edit_label = labels[label_key] != DEFAULT_TEMPLATE["labels"][label_key]
            for key, value in previous.items():
                if (key == "label" and not edit_label) or key not in entity:
                    entity[key] = value
            generated = entity["props"]
            entity["props"] = {**generated, **previous.get("props", {})}
            if moved or edited_distances.intersection(view_keys.get(part, ("distance",))):
                entity["props"]["backgroundView"] = generated["backgroundView"]
            if "座席数" in generated:
                entity["props"]["座席数"] = generated["座席数"]
            if entity["entityId"] == prefix + "mirror":
                entity["props"]["arenaBindings"] = bindings
                entity["props"]["镜像来源"] = screen["entity"]
    ops = [
        {"op": "placeEntity", "entity": e}
        for e in [*entities, *changes]
        if existing.get(e["entityId"]) != e
    ]
    _write_result(root, entities, ops)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--bindings", type=Path, help="该场景的区域、屏幕和楼体绑定 JSON")
    parser.add_argument("--template", type=Path, help="带版本号的看台模板 JSON，可仅指定覆盖项")
    parser.add_argument("--regenerate", action="store_true", help="显式重建已有看台，包括镜像和楼体投影")
    args = parser.parse_args()
    try:
        build(
            json.loads(args.snapshot.read_text()), args.output,
            json.loads(args.bindings.read_text()) if args.bindings else None,
            template_path=args.template, regenerate=args.regenerate,
        )
    except (ValueError, OSError) as exc:
        parser.error(str(exc))
