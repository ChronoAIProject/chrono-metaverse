"""Print cosine-sampled ray weights for bakeGroundSkylight's fourth argument."""
import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image


def weights(image, yaw_degrees, half_samples):
    # Angular shape is independent of the radiance map's uniform intensity scale.
    rgb = np.asarray(image.convert("RGB"), dtype=float) / 255
    linear = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    luminance = linear @ [0.2126, 0.7152, 0.0722]
    height, width = luminance.shape
    elevation = (0.5 - (np.arange(height // 2) + 0.5) / height) * np.pi
    longitude = ((np.arange(width) + 0.5) / width - 0.5) * 2 * np.pi
    azimuth = longitude - np.radians(yaw_degrees)
    order = np.arange(half_samples)
    mu = np.sqrt((order + np.array([[0.25], [0.75]])) / half_samples)
    phi = 2.39996323 * order + np.array([[0], [2.06]])
    horizontal = np.sqrt(1 - mu * mu)
    rays = np.stack([horizontal * np.cos(phi), mu, horizontal * np.sin(phi)], axis=-1).reshape(-1, 3)

    # Average the hemisphere texels nearest each ray, integrating horizontal
    # illuminance. Process a latitude at a time to bound memory on large inputs.
    area = np.zeros(len(rays))
    flux = np.zeros(len(rays))
    for row, angle in enumerate(elevation):
        cosine = np.cos(angle)
        directions = np.column_stack([cosine * np.cos(azimuth), np.full(width, np.sin(angle)),
                                      cosine * np.sin(azimuth)])
        nearest = np.argmax(directions @ rays.T, axis=1)
        measure = cosine * np.sin(angle)
        area += np.bincount(nearest, minlength=len(rays)) * measure
        flux += np.bincount(nearest, weights=luminance[row], minlength=len(rays)) * measure
    if np.any(area == 0) or flux.sum() <= 0:
        raise ValueError("The panorama must illuminate the hemisphere and resolve every ray")
    radiance = flux / area
    return radiance / radiance.mean()


if __name__ == "__main__":
    scene = Path(__file__).resolve().parents[1]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--environment", type=Path, default=scene / "build/environment.json")
    parser.add_argument("--assets", type=Path, default=scene / "assets")
    parser.add_argument("--half-samples", type=int, default=192)
    args = parser.parse_args()
    if args.half_samples < 1:
        parser.error("--half-samples must be positive")
    sky = json.loads(args.environment.read_bytes())["props"]["environment"]["sky"]
    digest = sky["radiance"]["texture"]
    path = args.assets / (digest + ".png")
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("Radiance texture hash mismatch")
    with Image.open(path) as image:
        print(json.dumps(weights(image, sky["yaw"], args.half_samples).tolist()))
