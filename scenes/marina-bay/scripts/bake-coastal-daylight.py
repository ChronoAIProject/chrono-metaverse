"""Rebake the bay's elevation-calibrated daylight from its archived waterfront sky."""
import argparse
from importlib import import_module
import json
from pathlib import Path

import numpy as np
from PIL import Image

clouds = import_module("bake-cloudy-morning")
SCENE = Path(__file__).resolve().parents[1]
# Half the median cross-altitude slope in seven registered daytime views.
ELEVATION_GAIN_EV = 0.26844623520523797


def linear(rgb):
    value = rgb.astype(float) / 255
    return np.where(value <= .04045, value / 12.92, ((value + .055) / 1.055) ** 2.4)


def encode(rgb):
    value = np.where(rgb <= .0031308, 12.92 * rgb, 1.055 * np.maximum(rgb, 0) ** (1 / 2.4) - .055)
    return np.uint8(np.rint(255 * np.clip(value, 0, 1)))


def altitudes(height):
    return 90 - (np.arange(height) + .5) * 180 / height


def elevation_profile(angle):
    return clouds.smooth_step((angle - 1) / 30)


def bake(assets, output):
    sky = json.loads((SCENE / "references/qwantani-waterfront-sky.json").read_text())
    output.mkdir(parents=True, exist_ok=True)
    scale = sky["radiance"]["scale"]
    source = assets / (sky["radiance"]["texture"] + ".png")
    incident = linear(np.asarray(Image.open(source).convert("RGB"))) * scale
    latitude = altitudes(incident.shape[0])
    radians = np.radians(latitude)
    weights = np.cos(radians) * np.maximum(0, np.sin(radians))

    def horizontal(field):
        return ((field @ clouds.LUMA).mean(axis=1) * weights).sum()

    shaped = incident * np.exp2(ELEVATION_GAIN_EV * elevation_profile(latitude)[:, None, None])
    normalization = np.log2(horizontal(shaped) / horizontal(incident))

    def gain(angle):
        return (ELEVATION_GAIN_EV * elevation_profile(angle) - normalization) * clouds.smooth_step((angle + 14) / 10)

    calibrated = incident * np.exp2(gain(latitude)[:, None, None])
    Image.fromarray(encode(calibrated / scale)).save(output / "radiance.png")

    display = np.array(Image.open(assets / (sky["texture"] + ".jpeg")).convert("RGB"))
    stops = gain(altitudes(display.shape[0]))
    for row in range(0, len(display), 64):
        rgb = linear(display[row:row + 64])
        protect_sun = 1 - clouds.smooth_step((rgb @ clouds.LUMA - .85) / .14)
        display[row:row + 64] = encode(rgb * np.exp2(stops[row:row + 64, None] * protect_sun)[:, :, None])
    Image.fromarray(display).save(output / "sky.jpeg", quality=94, subsampling=0)
    clouds.water_reflection_sky(output / "sky.jpeg", output / "radiance.png", scale, output / "water.png")

    irradiance = 2 * np.pi ** 2 * horizontal(incident) / len(latitude)
    delta = np.array(clouds.diffuse_probe(calibrated / irradiance)) - np.array(clouds.diffuse_probe(incident / irradiance))
    updated = (np.array(sky["daylight"]["diffuseProbe"]) + delta).round(7).tolist()
    (output / "diffuse-probe.json").write_text(json.dumps(updated, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--assets", type=Path, default=SCENE / "assets")
    args = parser.parse_args()
    bake(args.assets, args.output)
