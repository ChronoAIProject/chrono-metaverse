"""Rebuild the Bay East reservoir canopy from the registered crown and ground survey."""
import argparse
import importlib
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("small_tree", type=Path, help="Poly Haven Tree Small 02 1k glTF directory")
    parser.add_argument("island_tree", type=Path, help="Poly Haven Island Tree 01 1k glTF directory")
    args = parser.parse_args()
    survey = json.loads((ROOT / "references/east-reservoir-canopy.json").read_text())
    # The original sample determines stable species, orientation and shared colour calibration.
    # A photographed sightline can then exclude a single stem without rotating its neighbours.
    median = np.median([tree["rgb"] for tree in survey["trees"]], axis=0)
    omitted = {row["index"] for row in survey["omitted"]}
    build_file = ROOT / "build/east-reservoir-canopy.json"
    entities = json.loads(build_file.read_text())
    by_id = {record["entityId"]: record for record in entities}
    bake_species = importlib.import_module("bake-garden-lake-canopy").bake_species
    sources = [(args.small_tree, "tree_small_02"), (args.island_tree, "island_tree_01")]
    for index, (folder, species) in enumerate(sources):
        model = bake_species(folder, species, index, survey, median, omitted)
        entity = by_id[f"bay.east-reservoir-stand-{index+1}"]
        entity.update(assetHash=model["assetHash"], bounds=model["bounds"])
    build_file.write_text(json.dumps(entities, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
