"""Bake the public coastal tree census into a distant, georeferenced canopy."""
import csv
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from pyproj import Transformer
from trimesh.exchange.gltf import export_glb

from canopy_geometry import build_crowns
from geo_tiles import enu_frame, write_tileset

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "references/east-coast-canopy"


def main():
    survey = json.loads((REFERENCE / "source.json").read_text())
    with gzip.open(REFERENCE / "stems.csv.gz", "rt", newline="") as stream:
        stems = list(csv.DictReader(stream))
    lon, lat, heights = np.array([
        [float(row[key]) for key in ("longitude", "latitude", "height")] for row in stems
    ]).T
    genera = np.array([row["genus"] for row in stems])
    earth = Transformer.from_crs(4979, 4978, always_xy=True)
    center = [lon.mean(), lat.mean()]
    frame = enu_frame(*center)
    origin = np.array(earth.transform(*center, 0))
    ecef = np.array(earth.transform(lon, lat, np.zeros_like(lon))).T
    enu = (ecef - origin) @ frame
    positions = enu[:, [0, 2, 1]] * [1, 1, -1]
    observer = np.array(earth.transform(*survey["observerWgs84"]))
    bay_xz = ((observer - origin) @ frame)[[0, 1]] * [1, -1]

    bands = np.floor((lon - lon.min()) / survey["longitudeBandDegrees"]).astype(int)
    scene = trimesh.Scene()
    for band in survey["sectors"]:
        sector = band["sector"]
        inside = bands == sector
        if inside.sum() != band["count"]:
            raise ValueError(f"Coastal survey count changed in band {sector}")
        mesh, bounds = build_crowns(positions[inside], heights[inside], genera[inside], bay_xz,
                                    np.random.default_rng(3103198 + sector), atlas=None)
        low, high = np.array(bounds["min"]), np.array(bounds["max"])
        center = (low + high) / 2
        center[1] = low[1]
        mesh.apply_translation(center)
        transmission = band["transmission"]
        material = mesh.visual.material
        material.name = f"Coastal broadleaf crowns {sector}"
        material.baseColorFactor = [transmission, transmission, transmission, 1.]
        material.emissiveFactor = np.array(band["horizonLinear"]) * (1 - transmission)
        scene.add_geometry(mesh, node_name=f"coast-{sector}")

    # The geographic loader resolves relative dependencies before it opens the GLB.
    # Give every band the same external atlas, with a cache key tied to its bytes.
    output = REFERENCE / "tiles"
    output.mkdir(exist_ok=True)
    atlas = (ROOT / "references/inland-public-trees/crowns.png").read_bytes()
    atlas_name = hashlib.sha256(atlas).hexdigest() + ".png"
    (output / atlas_name).write_bytes(atlas)

    def attach_atlas(document):
        document["asset"]["copyright"] = "Tree inventory: Singapore NParks via sgtreesdata. Crown scans: Poly Haven, CC0."
        document["images"] = [{"uri": atlas_name}]
        document["textures"] = [{"source": 0}]
        for material in document["materials"]:
            material["pbrMetallicRoughness"]["baseColorTexture"] = {"index": 0}

    raw = export_glb(scene, tree_postprocessor=attach_atlas)
    vertices = np.concatenate([mesh.vertices for mesh in scene.geometry.values()])
    name = write_tileset(output, raw, vertices, origin, frame)
    print(f"{len(stems)} broadleaf crowns in {name}")


if __name__ == "__main__":
    main()
