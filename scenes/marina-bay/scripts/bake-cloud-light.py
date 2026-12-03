"""Bake the bay sky's direct-light variation into its registered cloud plane."""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import math

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter, map_coordinates


def cloud_coverage(panorama):
    image = panorama.convert("RGB").resize((512, 256), Image.Resampling.BOX)
    rgb = np.asarray(image, dtype=float) / 255
    chroma = (rgb[:, :, 2] - rgb[:, :, 0]) / np.maximum(.09, rgb[:, :, 2])
    # Use the bluest patches at each elevation as its clear-sky reference.
    clear = gaussian_filter(np.percentile(chroma, 94, axis=1), 2)
    white = gaussian_filter(np.percentile(chroma, 10, axis=1), 2)
    coverage = np.clip((clear[:, None] - chroma) / np.maximum(.085, clear - white)[:, None], 0, 1)
    coverage = gaussian_filter(coverage, (1.5, 2.5), mode=("nearest", "wrap"))
    elevation = 90 - (np.arange(image.height) + .5) * 180 / image.height
    coverage *= np.clip((elevation - 4) / 10, 0, 1)[:, None]
    return np.rint(255 * coverage[::-1]) / 255


def bake(mask, sky, cloud_height, width, resolution=1024):
    rows, columns = mask.shape
    sun_height = math.sin(math.radians(sky["daylight"]["elevation"]))
    # Effective vertical optical depth for the authored partly cloudy daylight.
    optical_depth = 1.45 / sun_height
    angle = ((np.arange(rows) + .5) / rows - .5) * math.pi
    weights = np.maximum(0, np.sin(angle)) * np.cos(angle)
    reference = np.average(np.exp(-mask * optical_depth).mean(axis=1), weights=weights)

    axis = ((np.arange(resolution) + .5) / resolution - .5) * width
    z, x = np.meshgrid(axis, axis, indexing="ij")
    yaw = math.radians(sky["yaw"])
    c, s = math.cos(yaw), math.sin(yaw)
    u = np.mod(.5 + np.arctan2(s*x + c*z, c*x - s*z) / math.tau, 1.)
    v = .5 + np.arctan2(cloud_height, np.hypot(x, z)) / math.pi
    padded = np.pad(mask, ((0, 0), (1, 1)), mode="wrap")
    coverage = map_coordinates(padded, [v*rows - .5, u*columns + .5], order=1, mode="nearest")
    sunlight = np.clip(np.exp(-coverage*optical_depth) / reference, .24, 1.80)
    edge = np.clip((.5 - np.maximum(abs(x), abs(z))/width) / .08, 0, 1)
    gain = 1 + (sunlight - 1) * edge**2 * (3 - 2*edge)
    return Image.fromarray(np.uint8(np.rint(gain * 128))[::-1])


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    config = json.loads((root / "build/environment.json").read_bytes())["props"]["environment"]
    sky = config["sky"]
    layer = json.loads((root / "build/regional-cloud-light.json").read_bytes())["props"]["cloudLayer"]
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--sky", type=Path, default=root / "assets" / (sky["texture"] + ".jpeg"))
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if sha256(args.sky.read_bytes()).hexdigest() != sky["texture"]:
        parser.error("The source panorama differs from the authored sky texture")
    height = layer["center"][1] - config["cameraArea"]["floor"]
    with Image.open(args.sky) as panorama:
        sheet = bake(cloud_coverage(panorama), sky, height, layer["width"])
    sheet.save(args.output, format="PNG", optimize=True)
    print(sha256(args.output.read_bytes()).hexdigest())
