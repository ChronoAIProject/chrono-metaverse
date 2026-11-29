"""Bake the waterfront palm crowns recorded beside the conservatories."""
import argparse
from importlib import import_module
import json
from pathlib import Path

import trimesh

from scanned_canopy import ROOT, write_tree_asset


def bake(source):
    filename = "conservatory-promenade-palms.json"
    survey = json.loads((ROOT / "references" / filename).read_text())
    entity_path = ROOT / "build" / filename
    entity = json.loads(entity_path.read_text())
    palms = import_module("bake-sands-waterfront-palms")
    stand = palms.palm_stand(source, survey["trees"])
    material = stand.visual.material
    material.name = "Conservatory promenade palm fronds"
    material.baseColorFactor = [171, 178, 161, 255]
    material.roughnessFactor = .97
    scene = trimesh.Scene()
    scene.add_geometry(stand, geom_name="Promenade palms")
    digest, bounds = write_tree_asset(scene, copyright=entity["props"]["attribution"])
    entity.update(assetHash=digest, bounds=bounds)
    entity_path.write_text(json.dumps(entity, indent=2, ensure_ascii=False) + "\n")
    return digest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Directory containing the pinned 0 A.D. royal-palm meshes and textures")
    print(bake(parser.parse_args().source))
