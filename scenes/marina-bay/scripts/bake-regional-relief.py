"""Bake broad southern coastal landforms from the Copernicus GLO-90 tile."""
import argparse
import base64
import json
from pathlib import Path

import numpy as np
import rasterio
from scipy.ndimage import distance_transform_edt, gaussian_filter, percentile_filter


def add_river_parks(samples, bounds, patch):
    west, south, east, north = bounds
    dx = (east - west) / (samples.shape[1] - 1)
    dy = (north - south) / (samples.shape[0] - 1)
    w, s, e, n = patch["extent"]
    merged = np.zeros((round((n - s) / dy) + 1, round((e - w) / dx) + 1), dtype="uint8")
    for data, x, y in [(samples, west, north), (
        np.frombuffer(base64.b64decode(patch["metres"]), dtype="uint8").reshape(patch["height"], patch["width"]),
        patch["bounds"][0], patch["bounds"][3],
    )]:
        row, col = round((n - y) / dy), round((x - w) / dx)
        dest = merged[row:row + data.shape[0], col:col + data.shape[1]]
        np.maximum(dest, data, out=dest)
    return merged


def bake(source, output):
    with rasterio.open(source) as dataset:
        if dataset.crs.to_epsg() != 4326:
            raise ValueError("Expected the geographic GLO-90 source tile")
        top, left = dataset.index(103.755, 1.300)
        end_row, end_col = dataset.index(103.847, 1.233)
        window = rasterio.windows.Window.from_slices((top, end_row), (left, end_col))
        heights = dataset.read(1, window=window).astype("float32")
        west, north = dataset.xy(top, left)
        east, south = dataset.xy(end_row - 1, end_col - 1)

    # Suppress narrow building and canopy returns in this surface elevation model.
    broad = gaussian_filter(percentile_filter(heights, percentile=30, size=3), sigma=1)
    coast = np.clip((distance_transform_edt(heights > 2) - 1) / 3, 0, 1)
    rows, cols = np.indices(heights.shape)
    height, width = heights.shape
    border = np.minimum.reduce((rows, cols, height - 1 - rows, width - 1 - cols))
    lon = west + cols * (east - west) / (width - 1)
    lat = north - rows * (north - south) / (height - 1)

    # Taper into the surveyed downtown elevation and into the flat port decks.
    distance = np.hypot((lon - 103.856) * 111291, (lat - 1.2845) * 110575)
    transition = np.clip((distance - 3000) / 1600, 0, 1)
    grid = np.maximum(broad - 4, 0) * coast * np.clip(border / 6, 0, 1)
    grid *= transition * transition * (3 - 2 * transition)
    samples = np.rint(grid).clip(0, 255).astype("uint8")
    reference = Path(__file__).resolve().parents[1] / "references"
    parks = json.loads((reference / "river-valley-relief/heights.json").read_bytes())
    samples = add_river_parks(samples, [west, south, east, north], parks)
    height, width = samples.shape
    result = dict(bounds=parks["extent"], width=width, height=height,
                  metres=base64.b64encode(samples.tobytes()).decode("ascii"))
    template = Path(__file__).resolve().parents[1] / "references/southern-relief/entity.json"
    entity = json.loads(template.read_bytes())
    entity["props"]["regionalRelief"]["grid"] = result
    source = json.loads((reference / "river-valley-relief/source.json").read_bytes())
    entity["props"]["regionalRelief"]["credit"]["attribution"] = source["attribution"]
    output.write_text(json.dumps(entity, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    bake(args.source, args.output)
