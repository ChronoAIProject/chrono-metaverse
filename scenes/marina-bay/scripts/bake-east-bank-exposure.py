"""Fit Marina East vegetation exposure to satellite observations and the OneMap orthophoto."""
import argparse
import hashlib
import io
import json
import math
import runpy
import urllib.request
import warnings
from pathlib import Path

import numpy as np
from PIL import Image
from rasterio.transform import from_origin
from rasterio.warp import reproject, Resampling, transform_bounds
from scipy.ndimage import binary_erosion, distance_transform_edt, gaussian_filter

SCENE = Path(__file__).resolve().parents[1]
SURVEY = runpy.run_path(str(Path(__file__).with_name("bake-turf-survey.py")))
BOUNDS = (374010, 141690, 375990, 143320)  # UTM 48N, 10 m grid
WEST, SOUTH, EAST, NORTH = BOUNDS
SIZE = ((NORTH - SOUTH) // 10, (EAST - WEST) // 10)
GRID = from_origin(WEST, NORTH, 10, 10)
WORLD = 2 * math.pi * 6378137
RGB_WEIGHTS = np.array([.2126, .7152, .0722])
GARDEN_RECT = (0.7884980458201676, 0.4964270008638193, 0.7885291874166837, 0.4964557469529111)
STOPS = -2.75


def ground_rgb(tile_cache):
    tile_cache.mkdir(parents=True, exist_ok=True)
    source = json.loads((SCENE / "build/environment.json").read_text())["props"]["environment"]["map"]["sources"][0]
    west, south, east, north = transform_bounds(32648, 3857, *BOUNDS)
    tile_width = WORLD / 2**17
    x0, y0, x1, y1 = [math.floor(v / tile_width) for v in
                      (west + WORLD / 2, WORLD / 2 - north, east + WORLD / 2, WORLD / 2 - south)]
    mosaic = Image.new("RGB", (256 * (x1 - x0 + 1), 256 * (y1 - y0 + 1)))
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            url = source["urlTemplate"].format(z=17, x=x, y=y)
            path = tile_cache / hashlib.sha256(url.encode()).hexdigest()
            if not path.exists():
                with urllib.request.urlopen(url, timeout=30) as response:
                    data = response.read()
                with Image.open(io.BytesIO(data)) as tile:
                    tile.verify()
                path.write_bytes(data)
            with Image.open(path) as tile:
                if tile.size != (256, 256):
                    raise ValueError(f"Unexpected imagery dimensions at {x}/{y}")
                mosaic.paste(tile.convert("RGB"), (256 * (x - x0), 256 * (y - y0)))
    srgb = np.asarray(mosaic, dtype=np.float32) / 255
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    src = from_origin(x0 * tile_width - WORLD / 2, WORLD / 2 - y0 * tile_width,
                      tile_width / 256, tile_width / 256)
    rgb = np.empty((*SIZE, 3), np.float32)
    for band in range(3):
        reproject(linear[:, :, band], rgb[:, :, band], src_transform=src, src_crs=3857,
                  dst_transform=GRID, dst_crs=32648, resampling=Resampling.average)
    return rgb


def smoothstep(value, low, high):
    t = np.clip((value - low) / (high - low), 0, 1)
    return t * t * (3 - 2 * t)


def observation(item, cache):
    bands = SURVEY["read_bands"](item, cache, BOUNDS, SIZE)
    if bands["red"].shape != SIZE:
        raise ValueError(f"Expected the Marina East 10 m cache for {item}")
    red, nir = bands["red"], bands["nir"]
    rgb = np.stack([bands[k] for k in ("red", "green", "blue")], axis=-1)
    luminance = rgb @ RGB_WEIGHTS
    ndvi = (nir - red) / np.maximum(.0002, nir + red)
    clear = np.isfinite(luminance) & (luminance > .005)
    vegetation = (bands["scl"] == 4) & (ndvi > .48) & clear
    stable = (bands["scl"] == 5) & (ndvi < .22) & np.isfinite(luminance)
    return luminance, vegetation, stable, (bands["scl"] == 5) & clear, rgb


def fit(cache, rgb):
    base = rgb @ RGB_WEIGHTS
    scale = np.maximum(.025, base)
    green = smoothstep((rgb[:, :, 1] - rgb[:, :, 2]) / scale, .05, .32)
    green *= smoothstep((rgb[:, :, 1] - rgb[:, :, 0]) / scale, -.20, .05)
    training = [observation(date, cache) for date in SURVEY["TRAINING"]]
    vegetation = np.sum([v for _, v, _, _, _ in training], axis=0) >= 3
    hard = np.sum([h for _, _, h, _, _ in training], axis=0) >= 3
    low, high = np.quantile(base[hard], [.2, .8])
    anchors = binary_erosion(hard) & (green < .2) & (base > low) & (base < high)

    gains = []
    colour_offsets = []
    def log_chroma(image):
        safe = np.maximum(image, .001)
        return np.log2(safe[:, :, [0, 2]] / safe[:, :, [1]])

    aerial_chroma = log_chroma(rgb)
    for luminance, valid, _, clear_hard, satellite in training:
        ref = anchors & clear_hard
        if ref.sum() < 60:
            raise ValueError("Insufficient clear reference surfaces in training observation")
        cells = vegetation & valid & (green > .5)
        difference = log_chroma(satellite) - aerial_chroma
        colour_offsets.append(np.median(difference[cells], axis=0) - np.median(difference[ref], axis=0))
        offset = np.median(np.log2(luminance[ref] / base[ref]))
        gains.append(np.where(valid, np.log2(np.maximum(.001, luminance) / np.maximum(.001, base)) - offset, np.nan))
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", "All-NaN slice encountered", RuntimeWarning)
        gain = np.nanmedian(gains, axis=0)
    weight = gaussian_filter(vegetation.astype(float), .75)
    smoothed = gaussian_filter(np.where(vegetation & np.isfinite(gain), gain, 0), .75) / np.maximum(.01, weight)
    edge = distance_transform_edt(np.pad(np.ones(SIZE, bool), 1))[1:-1, 1:-1]
    strength = np.clip(np.where(vegetation, smoothed * np.minimum(1, edge / 5), 0) / STOPS, 0, 1)

    correction = np.median(colour_offsets, axis=0)
    red, blue = (round(float(value), 3) for value in np.exp2(correction))
    print("Luminance-preserving chroma scale", json.dumps([red, 1, blue]))
    for date in ("S2C_48NUG_20261031_0_L2A", "S2A_48NUG_20261122_0_L2A"):
        luminance, valid, _, clear_hard, satellite = observation(date, cache)
        ref = anchors & clear_hard
        if ref.sum() < 60:
            print(f"{date} excluded with {ref.sum()} clear reference cells")
            continue
        cells = vegetation & valid & (green > .50)
        error = np.log2(base[cells] / luminance[cells]) + np.median(np.log2(luminance[ref] / base[ref]))
        corrected = error + STOPS * green[cells] * strength[cells]
        print(f"{date} mean absolute exposure error in {cells.sum()} cells: "
              f"{np.abs(error).mean():.3f} -> {np.abs(corrected).mean():.3f} stops")
        difference = log_chroma(satellite) - aerial_chroma
        residual = difference[cells] - np.median(difference[ref], axis=0)
        print("Mean absolute red/green and blue/green error in stops:",
              np.abs(residual).mean(axis=0).round(3), "->", np.abs(residual - correction).mean(axis=0).round(3))
    return strength, vegetation * np.minimum(1, edge / 5)


def write_coverage(strength, vegetation, output):
    with Image.open(SCENE / "references/marina-south-turf/park-vegetation-light.png") as image:
        garden = np.asarray(image.convert("L"))
    x0, y0, x1, y1 = GARDEN_RECT
    height, width = garden.shape
    dx, dy = (x1 - x0) / width, (y1 - y0) / height
    west, south, east, north = transform_bounds(32648, 3857, *BOUNDS)
    # Align to the original garden texels, with a one-texel apron on every edge.
    left = math.floor(min(0, (.5 + west / WORLD - x0) / dx)) - 1
    right = math.ceil(max(width, (.5 + east / WORLD - x0) / dx)) + 1
    top = math.floor(min(0, (.5 - north / WORLD - y0) / dy)) - 1
    bottom = math.ceil(max(height, (.5 - south / WORLD - y0) / dy)) + 1
    rect = [x0 + dx * left, y0 + dy * top, x0 + dx * right, y0 + dy * bottom]
    dst = from_origin((rect[0] - .5) * WORLD, (.5 - rect[1]) * WORLD, dx * WORLD, dy * WORLD)
    mapped = np.zeros((bottom - top, right - left), np.float32)
    channels = np.zeros((*mapped.shape, 3), np.uint8)
    for band, field in [(1, strength), (2, vegetation)]:
        reproject(field.astype(np.float32), mapped, src_transform=GRID, src_crs=32648,
                  dst_transform=dst, dst_crs=3857, resampling=Resampling.bilinear)
        channels[:, :, band] = np.rint(mapped * 255)
    channels[-top:height-top, -left:width-left, 2] = 0
    channels[-top:height-top, -left:width-left, :2] = garden[:, :, None]
    # The aerial ground already carries tree shade. Retain part of the survey
    # exposure in the eastern plant cover so shaded rows still read in daylight.
    east_cover = channels[:, :, 2].astype(np.float32) / 255
    exposure = channels[:, :, 1].astype(np.float32)
    channels[:, :, 1] = np.rint(exposure * (1 - 0.8 * east_cover)).astype(np.uint8)
    Image.fromarray(channels).save(output, optimize=True)
    print("North-up normalized Web Mercator bounds", json.dumps(rect))
    print("SHA256", hashlib.sha256(output.read_bytes()).hexdigest())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("band_cache", type=Path, help="Cache dedicated to the Marina East Sentinel grid")
    parser.add_argument("tile_cache", type=Path, help="OneMap tile cache keyed by URL hash")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    write_coverage(*fit(args.band_cache, ground_rgb(args.tile_cache)), args.output)
