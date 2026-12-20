"""Bake sun and sky transmission for neighbouring crowns on the Fort Canning slopes."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from coastal_finishes import Model

SCENE = Path(__file__).resolve().parents[1]
HILL = "bay.fort-canning-hillside-canopy"
TILE = "bay.inland-public-trees.0.0"


def crowns(entity, model):
    primitive = model.doc["meshes"][0]["primitives"][0]
    attr = primitive["attributes"]
    vertices = model.read(attr["POSITION"], 3).astype(float)
    node = next(n for n in model.doc["nodes"] if n.get("mesh") == 0)
    vertices *= node.get("scale", [1, 1, 1])
    vertices += np.asarray(entity["bounds"]["min"]) - vertices.min(axis=0)
    faces = model.read(primitive["indices"], 1).reshape(-1, 3)
    edges = coo_matrix((np.ones(faces.size, bool), (faces.ravel(), np.roll(faces, 1, axis=1).ravel())),
                       shape=(len(vertices), len(vertices)))
    count, groups = connected_components(edges, directed=False)
    if not np.all(np.bincount(groups) == 4):
        raise ValueError("Expected individually surveyed crown cards")
    positions = vertices[np.argsort(groups)].reshape(count, 4, 3)
    low = positions.min(axis=1)
    high = positions.max(axis=1)
    centers = (high + low) / 2
    height = high[:, 1] - low[:, 1]
    centers[:, 1] = low[:, 1] + .65 * height
    width = np.linalg.norm((high - low)[:, [0, 2]], axis=1)
    radii = np.column_stack([width * .50, height * .35, width * .50])
    return vertices, groups, centers, radii


def exposure(vertices, groups, centers, radii, hill_weight, sky):
    # Visibility over the full upper hemisphere and towards the registered sun.
    index = np.arange(48) + .5
    up = np.sqrt(index / len(index))
    angle = index * np.pi * (3 - np.sqrt(5))
    horizontal = np.sqrt(1 - up**2)
    diffuse = np.column_stack([np.cos(angle) * horizontal, up, np.sin(angle) * horizontal])
    daylight = sky["daylight"]
    azimuth, elevation = np.radians([daylight["azimuth"] - sky["yaw"], daylight["elevation"]])
    sun = np.array([np.cos(elevation) * np.cos(azimuth), np.sin(elevation),
                    np.cos(elevation) * np.sin(azimuth)])
    rays = np.vstack([diffuse, sun])
    tree = cKDTree(centers[:, [0, 2]])
    visibility = np.ones((len(vertices), 2))
    for i in np.flatnonzero(hill_weight[groups] > 0):
        group = groups[i]
        center = centers[group]
        p = center + .7 * (vertices[i] - center)
        neighbours = np.asarray(tree.query_ball_point(p[[0, 2]], 44), dtype=int)
        if not len(neighbours):
            continue
        delta = (p - centers[neighbours]) / radii[neighbours]
        dirs = rays[:, None, :] / radii[neighbours]
        a = np.sum(dirs * dirs, axis=2)
        b = np.sum(dirs * delta, axis=2)
        c = np.sum(delta * delta, axis=1) - 1
        discriminant = b * b - a * c
        root = np.sqrt(np.maximum(discriminant, 0))
        lengths = np.maximum(0, (-b + root) / a - np.maximum(0, (-b - root) / a))
        lengths[discriminant < 0] = 0
        transmission = np.exp(-.14 * lengths.sum(axis=1))
        through = np.array([transmission[:-1].mean(), transmission[-1]])
        visibility[i] = 1 - hill_weight[group] * (1 - through)
    return visibility


def bake(scene, assets, output):
    hill = json.loads((scene / "build/fort-canning-hillside-canopy.json").read_text())
    tile = next(e for e in json.loads((scene / "build/inland-public-trees.json").read_text())
                if e["entityId"] == TILE)
    # Sample the public trees in the same elevated geometry used by placeParkModels.
    relief = json.loads((scene / "references/river-valley-relief/models.json").read_text())
    raised = next(row for row in relief if row["entityId"] == TILE)
    if tile["assetHash"] != raised["source"] or tile["bounds"] != raised["bounds"]:
        raise ValueError("The public tree tile does not match the park relief survey")
    tile["assetHash"] = raised["output"]
    tile["bounds"]["max"][1] = raised["top"]
    models, vertices, groups, centers, radii = [], [], [], [], []
    for e in (hill, tile):
        h = e["assetHash"]
        p = assets / (h + ".glb")
        if not p.exists():
            p = assets / h
        data = p.read_bytes()
        if hashlib.sha256(data).hexdigest() != h:
            raise ValueError("Unexpected source tree asset")
        m = Model(data)
        v, g, c, r = crowns(e, m)
        models.append(m)
        vertices.append(v)
        groups.append(g + sum(len(x) for x in centers))
        centers.append(c)
        radii.append(r)
    c = np.vstack(centers)
    distance, _ = cKDTree(centers[0][:, [0, 2]]).query(c[:, [0, 2]])
    t = np.clip((distance - 24) / 38, 0, 1)
    weight = 1 - t * t * (3 - 2 * t)
    sky = json.loads((scene / "references/fort-canning-hillside-canopy/crown-daylight.json").read_text())
    visibility = exposure(np.vstack(vertices), np.concatenate(groups), c, np.vstack(radii), weight, sky)
    output.mkdir(parents=True, exist_ok=True)
    rows = []
    day = sky["daylight"]
    direct = day["directFraction"] * np.array(day["sunColor"])
    indirect = (1 - day["directFraction"]) * np.array(day["skyColor"])
    for entity, model, light in zip((hill, tile), models, np.split(visibility, [len(vertices[0])]), strict=True):
        # Apply measured crown transmission to the original linear vertex colour.
        # The bright sky remains visible between crowns. A shaded crown receives
        # more of the blue sky fill than warm direct sunlight.
        sky_vis, sun_vis = light.T
        gain = (indirect * sky_vis[:, None] + direct * sun_vis[:, None]) / (indirect + direct)
        part = model.doc["meshes"][0]["primitives"][0]
        index = part["attributes"]["COLOR_0"]
        attr = model.doc["accessors"][index]
        if attr["componentType"] != 5121 or not attr["normalized"]:
            raise ValueError("Expected normalised byte crown colours")
        width = {"VEC3": 3, "VEC4": 4}[attr["type"]]
        colours = model.read(index, width)
        colours[:, :3] = np.rint(colours[:, :3] * gain)
        # gltfpack colours can be interleaved with other attributes.
        view = model.doc["bufferViews"][attr["bufferView"]]
        target = np.ndarray(colours.shape, np.uint8, buffer=model.data,
                            offset=view.get("byteOffset", 0) + attr.get("byteOffset", 0),
                            strides=(view.get("byteStride", width), 1))
        target[:] = colours
        del target
        local_vis = gain.mean(axis=1)
        data = model.finish()
        h = hashlib.sha256(data).hexdigest()
        (output / (h + ".glb")).write_bytes(data)
        rows.append(dict(entityId=entity["entityId"], source=entity["assetHash"], output=h,
                         affectedVertices=int(np.sum(local_vis < .995)),
                         visibility=np.quantile(local_vis[local_vis < .995], [.1, .5, .9]).round(4).tolist()))
    (output / "changes.json").write_text(json.dumps(rows, indent=2) + "\n")
    return rows


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scene", default=SCENE, type=Path)
    parser.add_argument("--assets", default=SCENE / "assets", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    print(bake(args.scene, args.assets, args.output))
