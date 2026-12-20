"""Integrate the offshore coverage along local sightlines for the map's marine-air texture."""

import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
from pyproj import Transformer
from scipy.ndimage import map_coordinates

ROOT = Path(__file__).resolve().parents[1]


def bake(map_config):
    field = map_config["marineAir"]
    offshore = map_config["offshore"]
    source = ROOT / "assets" / (offshore["texture"] + ".png")
    with Image.open(source) as image:
        coverage = np.asarray(image.convert("L"), dtype=float) / 255
    geographic = Transformer.from_crs(
        f"+proj=aeqd +lat_0={map_config['latitude']} +lon_0={map_config['longitude']} +datum=WGS84 +units=m",
        "EPSG:4326", always_xy=True,
    )
    heading = np.deg2rad(map_config["heading"])
    origin_x, _, origin_z = map_config["origin"]
    azimuth = np.arange(256)[:, None] * (2 * np.pi / 256)
    distance = np.arange(769) * (field["range"] / 768)
    # The bay and near anchorage retain the existing clear-air response.
    t = np.clip((distance - 4500) / 4000, 0, 1)
    weight = t * t * (3 - 2 * t)
    left, top, right, bottom = offshore["rect"]
    center_x, center_z = field["center"]
    strips = []
    for dx, dz in [(-1, -1), (-1, 1), (1, -1), (1, 1)]:
        x = center_x + dx * field["radius"] + np.sin(azimuth) * distance - origin_x
        z = center_z + dz * field["radius"] + np.cos(azimuth) * distance - origin_z
        east = -x * np.cos(heading) + z * np.sin(heading)
        north = x * np.sin(heading) + z * np.cos(heading)
        longitude, latitude = geographic.transform(east, north)
        u = ((longitude + 180) / 360 - left) / (right - left)
        v = ((1 - np.arcsinh(np.tan(np.radians(latitude))) / np.pi) / 2 - top) / (bottom - top)
        sea = map_coordinates(
            coverage, [v * coverage.shape[0] - 0.5, u * coverage.shape[1] - 0.5],
            order=1, mode="constant", cval=0,
        ) * weight
        path = np.zeros_like(sea)
        path[:, 1:] = np.cumsum((sea[:, :-1] + sea[:, 1:]) * 0.5 * distance[1], axis=1)
        strips.append(np.rint(path[:, ::8].T / field["range"] * 255).astype("uint8"))
    return Image.fromarray(np.concatenate(strips))


if __name__ == "__main__":
    scene = json.loads((ROOT / "build/environment.json").read_bytes())
    from io import BytesIO

    png = BytesIO()
    bake(scene["props"]["environment"]["map"]).save(png, "PNG", optimize=True)
    data = png.getvalue()
    target = ROOT / "assets" / (hashlib.sha256(data).hexdigest() + ".png")
    target.write_bytes(data)
    print(target.name)
