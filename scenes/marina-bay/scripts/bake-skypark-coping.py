"""Fit a textured, rounded finish to the existing SkyPark coping beside the panorama pose."""
import argparse
import hashlib
from pathlib import Path

import numpy as np

from coastal_finishes import Model, SCANS

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "a1a067faaea09f01641859044edeb42c6ddbb73a719449b3d1aa0bd3756e8f4e"
# Browser ray picks on the pinned SLA model. Each two triangles span one section.
TOP_FACES = [10744, 11191, 11192, 11193, 11194, 11195]


def bake(raw):
    assert hashlib.sha256(raw).hexdigest() == SOURCE
    model = Model(raw)
    doc = model.doc
    mesh, shell = next((m, p) for m in doc["meshes"] for p in m["primitives"]
                       if "material" in p and doc["materials"][p["material"]]["name"] == "dc2400445")
    positions = model.read(shell["attributes"]["POSITION"], 3)
    triangles = model.read(shell["indices"], 1).reshape(-1, 3)
    upper = np.unique(positions[triangles[TOP_FACES]].reshape(-1, 3), axis=0)
    assert upper.shape == (8, 3)
    pairs = upper[np.argsort(upper[:, 2])].reshape(4, 2, 3)
    pairs = np.array([pair[np.argsort(pair[:, 0])] for pair in pairs])
    widths = np.linalg.norm(pairs[:, 1] - pairs[:, 0], axis=1)
    assert np.all((widths > .098) & (widths < .102))
    # A 4 mm estimated radius rises above the retained side faces and meets both endpoints.
    radius = .004
    up = np.array([0., 1., 0.])
    centres = pairs.mean(axis=1)
    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(centres, axis=0), axis=1))]
    vertices, normals, uv, faces = [], [], [], []
    for i, (left, right) in enumerate(pairs):
        across = (right - left) / widths[i]
        for side, origin, steps in [(-1, left, [0, 30, 60, 90]), (1, right, [90, 60, 30, 0])]:
            for angle in np.radians(steps):
                point = origin - side * across * radius * (1 - np.cos(angle)) + up * radius * np.sin(angle)
                vertices.append(point)
                normals.append(across * side * np.cos(angle) + up * np.sin(angle))
                uv.append([along[i] / .52, ((point - left) @ across) / .52])
        if i:
            for j in range(7):
                a = (i - 1) * 8 + j
                faces.extend([(a, a + 8, a + 1), (a + 1, a + 8, a + 9)])
    # Check the outward winding against the curved normals.
    verts = np.asarray(vertices, dtype="<f4")
    faces = np.array(faces, dtype="<u2")
    surface = verts[faces]
    outward = np.asarray(normals)[faces].mean(axis=1)
    assert np.all((np.cross(surface[:, 1]-surface[:, 0], surface[:, 2]-surface[:, 0]) * outward).sum(axis=1) > 0)
    material = {"name": "SkyPark parapet coping", "pbrMetallicRoughness": {
        "baseColorTexture": model.texture("render", "colour"),
        "baseColorFactor": [.402, .381, .342, 1.],
        "metallicFactor": 0., "roughnessFactor": .68,
        "metallicRoughnessTexture": model.texture("render", "surface")},
        "normalTexture": {**model.texture("render", "normal"), "scale": .36},
        "extras": {"finish": "Estimated painted finish, Poly Haven " + SCANS["render"]["asset"] + " (CC0)"}}
    position = model.attribute(verts, "VEC3", 5126)
    doc["accessors"][position].update(min=verts.min(0).tolist(), max=verts.max(0).tolist())
    existing = np.delete(triangles, TOP_FACES, axis=0)
    old_acc = doc["accessors"][shell["indices"]]
    size = existing.nbytes
    view = doc["bufferViews"][old_acc["bufferView"]]
    start = view.get("byteOffset", 0) + old_acc.get("byteOffset", 0)
    assert not view.get("byteStride") and old_acc["count"] == triangles.size
    model.data[start:start+size] = existing.tobytes()
    old_acc.update(count=existing.size, min=[int(existing.min())], max=[int(existing.max())])
    mesh["primitives"].append({"attributes": {"POSITION": position,
        "NORMAL": model.attribute(np.asarray(normals, "<f4"), "VEC3", 5126),
        "TEXCOORD_0": model.attribute(np.asarray(uv, "<f4"), "VEC2", 5126)},
        "indices": model.attribute(faces.ravel(), "SCALAR", 5123), "material": len(doc["materials"])})
    doc["materials"].append(material)
    return model.finish()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, nargs="?", default=ROOT / "assets" / (SOURCE + ".glb"))
    result = bake(parser.parse_args().source.read_bytes())
    output = hashlib.sha256(result).hexdigest()
    assets = ROOT / "assets"
    assets.mkdir(exist_ok=True)
    (assets / (output + ".glb")).write_bytes(result)
    print(output, len(result))
