"""Bake registered quay cranes into one WGS84 3D Tiles mesh for distant coastal views."""

import argparse
import hashlib
import json
import math
from pathlib import Path
import numpy as np
import trimesh
from pyproj import Transformer
from trimesh.exchange.gltf import export_glb


def enu_frame(lon, lat):
    a, b = np.radians([lon, lat])
    east = [-np.sin(a), np.cos(a), 0]
    north = [-np.sin(b) * np.cos(a), -np.sin(b) * np.sin(a), np.cos(b)]
    return np.array([east, north, np.cross(east, north)]).T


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
    glb_name = hashlib.sha256(raw).hexdigest() + ".glb"
    (output / glb_name).write_bytes(raw)
    enu = mesh.vertices[:, [0, 2, 1]] * [1, -1, 1]
    lo = enu.min(0)
    hi = enu.max(0)
    transform = np.eye(4)
    transform[:3, :3] = frame
    transform[:3, 3] = origin
    box = ((lo + hi) * 0.5).tolist() + np.diag((hi - lo) * 0.5 + 0.1).ravel().tolist()
    tiles = dict(
        asset={"version": "1.1"},
        geometricError=0,
        root=dict(
            boundingVolume={"box": box},
            geometricError=0,
            refine="ADD",
            transform=transform.T.ravel().tolist(),
            content={"uri": glb_name},
        ),
    )
    index = (json.dumps(tiles, indent=2) + "\n").encode()
    (output / (hashlib.sha256(index).hexdigest() + ".json")).write_bytes(index)
    print(len(nodes), len(mesh.faces), len(raw))


if __name__ == "__main__":
    reference = Path(__file__).resolve().parents[1] / "references/port-quays"
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", type=Path, default=reference / "survey.json")
    parser.add_argument("--output", type=Path, default=reference / "tiles")
    args = parser.parse_args()
    bake(args.survey, args.output)
