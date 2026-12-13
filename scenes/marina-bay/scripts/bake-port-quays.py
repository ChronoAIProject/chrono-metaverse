"""Bake registered quay cranes and approximate terminal storage for distant coastal views."""

import argparse
import json
import math
import random
from pathlib import Path

import numpy as np
import trimesh
from geo_tiles import enu_frame, write_tileset
from pyproj import Transformer
from shapely.geometry import MultiPolygon, Polygon, box
from shapely.prepared import prep
from trimesh.exchange.gltf import export_glb


def linear(srgb):
    c = np.clip(np.asarray(srgb) / 255, 0, 1)
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


class PortMesh:
    def __init__(self, sun, air, air_half_distance):
        self.sun = sun
        self.air_half_distance = air_half_distance
        self.air = air
        self.positions = []
        self.colours = []
        self.faces = []

    def beam(self, start, end, width, depth, pigment):
        a, b = np.array(start), np.array(end)
        axis = (b - a) / np.linalg.norm(b - a)
        side = np.cross([0, 1, 0] if abs(axis[1]) < 0.98 else [0, 0, 1], axis)
        side /= np.linalg.norm(side)
        cross = np.cross(axis, side)
        normal_u, normal_v = self.rotation @ side, self.rotation @ cross
        u, v = width / 2 * side, depth / 2 * cross
        corners = np.array(
            [
                a - u - v,
                a + u - v,
                a + u + v,
                a - u + v,
                b - u - v,
                b + u - v,
                b + u + v,
                b - u + v,
            ]
        )
        xyz = corners @ self.rotation.T + self.origin
        normals = [
            -self.rotation @ axis,
            self.rotation @ axis,
            -normal_v,
            normal_u,
            normal_v,
            -normal_u,
        ]
        quads = [
            (0, 3, 2, 1),
            (4, 5, 6, 7),
            (0, 1, 5, 4),
            (1, 2, 6, 5),
            (2, 3, 7, 6),
            (3, 0, 4, 7),
        ]
        for order, n in zip(quads, normals):
            base = len(self.positions)
            self.positions.extend(xyz[list(order)])
            daylight = 0.53 + 0.18 * n[1] + 0.50 * max(0, n @ self.sun)
            col = (
                self.transmission * linear(pigment) * daylight
                + (1 - self.transmission) * self.air
            )
            self.colours.extend([col] * 4)
            self.faces.extend([[base, base + 1, base + 2], [base, base + 2, base + 3]])

    def crane(self, node, origin, rotation, rail_half_width, distance):
        self.origin, self.rotation = origin, rotation
        self.transmission = 2 ** (-distance / self.air_half_distance)
        rng = np.random.default_rng(node["osmNode"])
        seaward = node["quayDistanceMetres"] - 4
        # Terminal families vary in outreach and rail gauge. Positions and quay
        # direction are surveyed. The machinery dimensions and boom state are approximate.
        larger = node["terminal"] == "Keppel Terminal"
        span = (29 if larger else 25) * rng.uniform(0.96, 1.04)
        back = seaward - span
        level = (48 if larger else 43) * rng.uniform(0.96, 1.04)
        mast = level + (28 if larger else 25)
        w = rail_half_width
        paint = np.array([63, 100, 96] if larger else [76, 110, 104]) * rng.uniform(
            0.92, 1.06
        )
        light = paint * 1.12
        machinery = np.array([145, 151, 145]) * rng.uniform(0.94, 1.04)
        cable = np.array([86, 96, 92])
        beam = self.beam
        for side in [-1, 1]:
            x = side * w
            topx = side * (w - 1.4)
            for track in [back, seaward]:
                beam((x - 2, 1.1, track), (x + 2, 1.1, track), 2.2, 2.0, [66, 76, 71])
                beam((x, 2, track), (topx, level, track), 2.1, 2.5, paint)
            beam((x, 14, back), (x, 14, seaward), 1.7, 1.8, paint)
            beam((x, 14, back), (topx, level, seaward), 0.9, 1.0, paint)
            beam((x, 14, seaward), (topx, level, back), 0.9, 1.0, paint)
            beam((topx, level, back - 12), (topx, level, seaward), 1.8, 2.8, light)
            beam(
                (topx, level, back + 6),
                (side * 3.2, mast, seaward - 3),
                1.6,
                1.8,
                paint,
            )
            beam(
                (topx, level, seaward), (side * 3.2, mast, seaward - 3), 1.4, 1.6, light
            )
        for z in [back, seaward]:
            beam((-w, 15, z), (w, 15, z), 1.8, 1.8, paint)
            beam((-w + 1.4, level, z), (w - 1.4, level, z), 2.3, 2.2, light)
        beam((-3.2, mast, seaward - 3), (3.2, mast, seaward - 3), 1.7, 1.8, light)
        beam((0, level + 4, back - 13), (0, level + 4, back + 3), 11.2, 6.5, machinery)
        # Two trussed boom sides converge towards the water. The zigzag web and
        # the sky between the chords keep a long row legible against distant land.
        outreach = (53 if larger else 45) * rng.uniform(0.94, 1.08)
        angle = math.radians(
            rng.uniform(55, 74) if rng.random() < 0.29 else rng.uniform(-1, 3)
        )
        tip = seaward + outreach * math.cos(angle)
        rise = outreach * math.sin(angle)
        for side in [-1, 1]:
            foot = (side * 4.0, level, seaward)
            tip_pt = (side * 2.8, level + rise, tip)
            beam(foot, tip_pt, 1.05, 1.4, light)
            beam(
                (side * 4.0, level + 3.6, seaward),
                (side * 2.8, level + rise + 2.2, tip),
                0.72,
                0.8,
                paint,
            )
            dots = []
            for k in range(9):
                t = k / 8
                dots.append(
                    (
                        side * (4.0 - 1.2 * t),
                        level + rise * t + (3.6 - 1.4 * t) * (k % 2),
                        seaward + (tip - seaward) * t,
                    )
                )
            for a, b in zip(dots, dots[1:]):
                beam(a, b, 0.48, 0.50, paint)
            beam(
                (side * 3.2, mast, seaward - 3),
                (side * 3.4, level + rise * 0.70 + 2, seaward + (tip - seaward) * 0.70),
                0.42,
                0.46,
                cable,
            )
        if angle < 0.3:
            trolley = rng.uniform(0.34, 0.79)
            z = seaward + trolley * (tip - seaward)
            h = level + trolley * rise
            beam((-3.6, h, z), (3.6, h, z), 4.0, 2.1, machinery)
            hook = h - rng.uniform(13, 25)
            for x in [-2.5, 2.5]:
                beam((x, h, z), (x, hook, z), 0.26, 0.26, cable)
            beam((-4, hook, z), (4, hook, z), 1.8, 0.95, [188, 157, 85])


def add_storage_yards(geometry, areas, to_earth, origin, frame, site):
    """Add approximate stacks inside usable terminal areas, aligned to their loading lanes."""
    palette = [
        [154, 127, 114],
        [168, 136, 119],
        [137, 124, 120],
        [150, 127, 121],
        [120, 135, 138],
        [130, 144, 148],
        [137, 143, 131],
        [143, 143, 136],
        [165, 159, 147],
        [151, 154, 152],
        [148, 141, 132],
    ]

    def local(lon_lat):
        earth = np.array(to_earth.transform(*lon_lat, 3.0))
        east, north, up = (earth - origin) @ frame
        return np.array([east, up, -north])

    site_enu = (site - origin) @ frame
    viewing_site = site_enu[[0, 2, 1]] * [1, 1, -1]
    count = 0
    for terminal in areas["terminals"]:
        allowed = prep(
            MultiPolygon(
                [Polygon(shell, holes) for shell, *holes in terminal["usablePolygons"]]
            )
        )
        corner = local(terminal["origin"])
        along = local(terminal["rowHeadingPoint"]) - corner
        along[1] = 0
        along /= np.linalg.norm(along)
        across = np.array([-along[2], 0, along[0]])
        geometry.rotation = np.column_stack([along, [0, 1, 0], across])
        width, depth = terminal["sizeMeters"]
        rng = random.Random(terminal["osmWay"])
        for x in np.arange(12, width, 112):
            for z in np.arange(9, depth, 31.5):
                if rng.random() < 0.21:
                    continue
                columns = rng.randint(3, 7)
                lanes = rng.randint(2, 4)
                offset = rng.uniform(-7, 7)
                group_paint = rng.randrange(len(palette))
                for lane in range(lanes):
                    for column in range(columns):
                        if rng.random() < 0.17:
                            continue
                        u = x + offset + column * 12.48
                        v = z + lane * 2.69
                        if not allowed.contains(
                            box(u - 6.1, v - 1.25, u + 6.1, v + 1.25)
                        ):
                            continue
                        tiers = rng.choices([1, 2, 3, 4, 5], [8, 24, 36, 25, 7])[0]
                        height = 2.59 * tiers
                        paint = (
                            group_paint
                            if rng.random() < 0.39
                            else rng.randrange(len(palette))
                        )
                        geometry.origin = corner + along * u + across * v
                        distance = np.linalg.norm(geometry.origin - viewing_site)
                        geometry.transmission = 2 ** (
                            -distance / geometry.air_half_distance
                        )
                        geometry.beam(
                            (-6.08, height / 2, 0),
                            (6.08, height / 2, 0),
                            2.44,
                            height,
                            palette[paint],
                        )
                        count += 1
    return count


def bake(source, output):
    data = json.loads(source.read_bytes())
    nodes = data["cranes"]
    ll = np.array([[v["longitude"], v["latitude"]] for v in nodes])
    to_earth = Transformer.from_crs(4979, 4978, always_xy=True)
    center = ll.mean(0)
    origin = np.array(to_earth.transform(*center, 0))
    frame = enu_frame(*center)
    locations = (
        np.array(to_earth.transform(ll[:, 0], ll[:, 1], np.full(len(nodes), 3.0))).T
        - origin
    ) @ frame
    site = np.array(to_earth.transform(103.856, 1.2845, 130))
    sun_az, sun_el = np.radians(
        [data["daylight"]["trueAzimuthDegrees"], data["daylight"]["elevationDegrees"]]
    )
    sun = np.array(
        [
            np.sin(sun_az) * np.cos(sun_el),
            np.sin(sun_el),
            -np.cos(sun_az) * np.cos(sun_el),
        ]
    )
    geometry = PortMesh(
        sun, linear([165, 178, 182]), data["daylight"]["airHalfDistanceMetres"]
    )
    for i, node in enumerate(nodes):
        b = np.radians(node["seawardDegrees"])
        rotation = np.array(
            [[-np.cos(b), 0, np.sin(b)], [0, 1, 0], [-np.sin(b), 0, -np.cos(b)]]
        )
        p = locations[i, [0, 2, 1]] * [1, 1, -1]
        spacing = np.linalg.norm(locations - locations[i], axis=1)
        spacing[i] = np.inf
        distance = np.linalg.norm(origin + frame @ locations[i] - site)
        geometry.crane(
            node, p, rotation, np.clip(spacing.min() * 0.32, 5.5, 10.5), distance
        )
    stacks = 0
    if "storageAreas" in data:
        storage = json.loads(source.with_name(data["storageAreas"]).read_bytes())
        stacks = add_storage_yards(geometry, storage, to_earth, origin, frame, site)
    mesh = trimesh.Trimesh(
        vertices=geometry.positions, faces=geometry.faces, process=False
    )
    mesh.visual.vertex_colors = np.rint(255 * np.clip(geometry.colours, 0, 1)).astype(
        "uint8"
    )

    def material(doc):
        doc["extensionsUsed"] = ["KHR_materials_unlit"]
        doc["materials"] = [
            {"name": "Daylit port machinery", "extensions": {"KHR_materials_unlit": {}}}
        ]
        doc["meshes"][0]["primitives"][0]["material"] = 0
        doc["asset"]["copyright"] = (
            "Crane positions and quay orientation: OpenStreetMap contributors, ODbL 1.0."
        )

    output.mkdir(parents=True, exist_ok=True)
    raw = export_glb(
        trimesh.Scene(mesh), tree_postprocessor=material, include_normals=False
    )
    write_tileset(output, raw, mesh.vertices, origin, frame)
    print(
        f"{len(nodes)} cranes, {stacks} stacks, {len(mesh.faces)} triangles, {len(raw)} bytes"
    )


if __name__ == "__main__":
    reference = Path(__file__).resolve().parents[1] / "references/port-quays"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", type=Path, default=reference / "survey.json")
    parser.add_argument("--output", type=Path, default=reference / "tiles")
    args = parser.parse_args()
    bake(args.survey, args.output)
