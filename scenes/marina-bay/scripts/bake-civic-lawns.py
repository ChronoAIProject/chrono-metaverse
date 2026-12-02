"""Combine the civic vegetation survey and mapped grass boundaries in Web Mercator."""

import json
import math
from pathlib import Path

from PIL import Image, ImageChops, ImageDraw

scene = Path(__file__).resolve().parents[1]
assets = scene / 'references/marina-south-turf'
environment = json.loads((scene / 'build/environment.json').read_text())
region = environment['props']['environment']['map']['turfDetailCoverage']
left, top, right, bottom = region['rect']
size = 1024
parcels = Image.new('L', (size * 2, size * 2))
draw = ImageDraw.Draw(parcels)


def project(lon, lat):
    x = (lon + 180) / 360
    y = (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2
    return (x - left) * parcels.width / (right - left), (y - top) * parcels.height / (bottom - top)


for feature in json.loads((assets / 'civic-lawns.geojson').read_text())['features']:
    for i, ring in enumerate(feature['geometry']['coordinates']):
        draw.polygon([project(*position) for position in ring], fill=255 if i == 0 else 0)

lawns = parcels.resize((size, size), Image.Resampling.LANCZOS)
# Stronger evidence in either layer keeps its original coverage.
for layer in ('esplanade-open-grass.png', 'esplanade-lawn-verges.png', 'connaught-shaded-verges.png'):
    with Image.open(assets / layer) as coverage:
        lawns = ImageChops.lighter(lawns, coverage)

with Image.open(assets / 'civic-vegetation.png') as vegetation:
    survey = vegetation.convert('L').resize(lawns.size, Image.Resampling.BILINEAR)
    Image.merge('RGB', (survey, lawns, Image.new('L', lawns.size))).save(assets / 'civic-turf.png')
