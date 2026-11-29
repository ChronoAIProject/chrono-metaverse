"""Rebuild the two surveyed colour atlases calibrated against waterfront photographs."""

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image

from facade_atlas import replace_atlas

ROOT = Path(__file__).resolve().parents[1]
SOURCES = {
    "Republic Plaza": "2dcea3d7e077475031a5ba69ec168039d59ce855aa1bbc048fe08cbd2ac9feac",
    "The Fullerton Hotel": "085910d20bc63cd29d264987c92a5d53454884efe07d88bcfb38412f1cdfa75d",
}


def adjust_contrast(image):
    srgb = np.asarray(image.convert("RGB"), dtype=np.float32) / 255
    linear = np.where(srgb <= 0.04045, srgb / 12.92, ((srgb + 0.055) / 1.055) ** 2.4)
    luminance = linear @ np.array([0.2126, 0.7152, 0.0722], dtype=np.float32)
    pivot = np.median(luminance[(luminance > 0.01) & (luminance < 0.90)])
    offset = np.log2(np.maximum(luminance, 0.0004) / pivot)
    # Limit the correction near black window frames and specular highlights.
    linear *= np.exp2(np.clip(-0.20 * offset, -0.55, 0.55))[:, :, None]
    encoded = np.where(linear <= 0.0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - 0.055)
    return Image.fromarray(np.uint8(np.rint(255 * np.clip(encoded, 0, 1))))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, default=ROOT / "assets")
    parser.add_argument("--output", type=Path, default=ROOT / "assets")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for building, source_hash in SOURCES.items():
        raw = (args.sources / (source_hash + ".glb")).read_bytes()
        if hashlib.sha256(raw).hexdigest() != source_hash:
            raise ValueError(f"Unexpected source model for {building}")
        result = replace_atlas(raw, adjust_contrast, keep_encoding=True)
        digest = hashlib.sha256(result).hexdigest()
        (args.output / (digest + ".glb")).write_bytes(result)
        print(building, digest)
