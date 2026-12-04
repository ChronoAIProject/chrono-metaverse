"""Pack the Eastern Anchorage imagery blend into the offshore water coverage map."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from rasterio.features import rasterize
from rasterio.transform import from_bounds
from rasterio.warp import transform_bounds, transform_geom
from shapely import distance, points as sample_points
from shapely.geometry import MultiPoint, Point, shape

SCENE = Path(__file__).resolve().parents[1]
ORIGINAL = "b4d282645f0852dcb4360a215e623c7289fb0c942151463b27e6f4c843000e1d"



def extend_coastal_water(image, rect, hull, shoreline):
    # The regional mask has a 250 m coastal transition. At oblique angles it
    # exposes a long dark band of imagery beside the higher-resolution coast.
    height, width = image.shape[:2]
    left, top, right, bottom = rect
    world = 2 * np.pi * 6378137
    west, north = (left - .5) * world, (.5 - top) * world
    dx, dy = (right - left) * world / width, (bottom - top) * world / height
    ocean = shape(transform_geom('EPSG:4326', 'EPSG:3857', shoreline['geometry']))
    x0, y0, x1, y1 = ocean.bounds
    c0, c1 = max(0, int(np.floor((x0 - west) / dx))), min(width, int(np.ceil((x1 - west) / dx)))
    r0, r1 = max(0, int(np.floor((north - y1) / dy))), min(height, int(np.ceil((north - y0) / dy)))
    if c0 >= c1 or r0 >= r1:
        return
    rows, cols = r1 - r0, c1 - c0
    samples = 8
    grid = from_bounds(west + c0 * dx, north - r1 * dy, west + c1 * dx, north - r0 * dy,
                       cols * samples, rows * samples)
    wet = rasterize([(ocean, 1)], out_shape=(rows * samples, cols * samples), transform=grid)
    coverage = wet.reshape(rows, samples, cols, samples).mean(axis=(1, 3))
    iy, ix = np.mgrid[r0:r1,c0:c1]
    mx, my = west + (ix + .5) * dx, north - (iy + .5) * dy
    xmin, ymin, xmax, ymax = transform_bounds('EPSG:4326', 'EPSG:3857', *shoreline['properties']['coverageBounds'])
    margin = np.minimum.reduce([mx - xmin, xmax - mx, my - ymin, ymax - my])
    patch = image[r0:r1, c0:c1]
    previous = patch.astype(float) / 255
    gain = np.maximum(0, coverage - previous[:, :, 0]) * np.clip(margin / 180, 0, 1)
    # Preserve the photograph suppression around the surveyed vessel group in
    # the green channel while adding ocean coverage right up to the mapped bank.
    distance_m = distance(sample_points(ix + .5, iy + .5), hull) * dx
    photo = np.clip((distance_m - 1000) / 800, 0, 1)
    previous[:, :, 0] += gain
    previous[:, :, 1] += gain * photo**2 * (3 - 2 * photo)
    previous[:, :, 2] += gain
    patch[:] = np.rint(previous * 255).astype(np.uint8)


def bake(scene, output):
    environment = json.loads((scene / "build/environment.json").read_text())
    left, top, right, bottom = environment["props"]["environment"]["map"]["offshore"]["rect"]
    mask = np.asarray(Image.open(scene / "assets" / (ORIGINAL + ".png")).convert("L"))
    height, width = mask.shape
    reference = scene / "references/eastern-anchorage/survey.json"
    vessels = json.loads(reference.read_text())["vessels"]
    points = []
    for vessel in vessels:
        x = (vessel["longitude"] + 180) / 360
        y = (1 - np.arcsinh(np.tan(np.radians(vessel["latitude"]))) / np.pi) / 2
        points.append(((x - left) * width / (right - left), (y - top) * height / (bottom - top)))
    hull = MultiPoint(points).convex_hull
    # The aerial mosaic and model survey record different moorings. Include nearby
    # water and feather the boundary so the transition survives changes in map LOD.
    metres_per_pixel = (right - left) * 40075016.686 * np.cos(np.radians(vessels[0]["latitude"])) / width
    inner = 1000 / metres_per_pixel
    outer = 1800 / metres_per_pixel
    xmin, ymin, xmax, ymax = hull.buffer(outer).bounds
    image = np.repeat(mask[:, :, None], 3, axis=2)
    for y in range(max(0, int(np.floor(ymin))), min(height, int(np.ceil(ymax)))):
        for x in range(max(0, int(np.floor(xmin))), min(width, int(np.ceil(xmax)))):
            distance = hull.distance(Point(x + 0.5, y + 0.5))
            t = np.clip((distance - inner) / (outer - inner), 0, 1)
            # Red is sea coverage. Its excess over green is the modeled water area.
            image[y, x, 1] = round(mask[y, x] * t * t * (3 - 2 * t))
    shoreline = json.loads((reference.parent / "east-shore.geojson").read_text())
    extend_coastal_water(image, (left, top, right, bottom), hull, shoreline)
    output.mkdir(parents=True, exist_ok=True)
    encoded = io.BytesIO()
    Image.fromarray(image).save(encoded, format="PNG", optimize=True)
    data = encoded.getvalue()
    path = output / (hashlib.sha256(data).hexdigest() + ".png")
    path.write_bytes(data)
    return path


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scene", type=Path, default=SCENE)
    parser.add_argument("--output", type=Path, default=SCENE / "assets")
    args = parser.parse_args()
    print(bake(args.scene, args.output))
