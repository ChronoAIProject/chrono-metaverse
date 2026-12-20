"""Bake the local daylight variation of the park's aerial imagery into its exposure mask."""
import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter


def bake(cache, output):
    scene = Path(__file__).resolve().parents[1]
    config = json.loads((scene / 'build/environment.json').read_text())['props']['environment']['map']
    # The original Gardens survey occupies this rectangle inside the combined map.
    garden_rect = (0.7884980458201676, 0.4964270008638193, 0.7885291874166837, 0.4964557469529111)
    source = config['sources'][0]['urlTemplate']
    zoom = 17
    tiles_per_axis = 2 ** zoom
    left, top, right, bottom = np.array(garden_rect) * tiles_per_axis

    # The apron allows the luminance filter to operate across original tile boundaries.
    x0, y0 = math.floor(left) - 1, math.floor(top) - 1
    x1, y1 = math.ceil(right) + 1, math.ceil(bottom) + 1
    mosaic = Image.new('RGB', ((x1 - x0) * 256, (y1 - y0) * 256))
    for y in range(y0, y1):
        for x in range(x0, x1):
            url = source.format(z=zoom, x=x, y=y)
            path = cache / hashlib.sha256(url.encode()).hexdigest()
            with Image.open(path) as tile:
                mosaic.paste(tile.convert('RGB'), ((x - x0) * 256, (y - y0) * 256))

    rgb = np.asarray(mosaic, dtype=np.float32) / 255
    linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    luminance = linear @ np.array([.2126, .7152, .0722], dtype=np.float32)
    metres = 40075016.6856 * math.cos(math.radians(config['latitude'])) / (tiles_per_axis * 256)
    broad = gaussian_filter(luminance, 28 / (math.sqrt(12) * metres))
    contrast = np.log2((luminance + .015) / (broad + .015)).clip(-1, 1)

    coverage_path = scene / 'references/marina-south-turf/park-vegetation.png'
    with Image.open(coverage_path) as park:
        size = (park.width * 2, park.height * 2)
        coverage = np.asarray(park.convert('L').resize(size, Image.Resampling.BILINEAR), dtype=np.float32) / 255
    bounds = ((left - x0) * 256, (top - y0) * 256, (right - x0) * 256, (bottom - y0) * 256)
    detail = np.asarray(Image.fromarray(contrast).resize(size, Image.Resampling.LANCZOS, box=bounds))
    detail = detail - np.average(detail, weights=coverage)
    local_stops = np.clip(.8 * detail, -.8, .8)
    # The previous survey contributed up to -1.95 stops. Rescale to the authored range.
    encoded = coverage * (-1.95 + local_stops) / -2.75
    Image.fromarray(np.rint(255 * encoded.clip(0, 1)).astype('uint8')).save(output, optimize=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tile_cache', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    bake(args.tile_cache, args.output)
