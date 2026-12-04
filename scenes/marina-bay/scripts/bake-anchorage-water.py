"""Pack the Eastern Anchorage imagery blend into the offshore water coverage map."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from shapely.geometry import MultiPoint, Point

SCENE = Path(__file__).resolve().parents[1]
ORIGINAL = "b4d282645f0852dcb4360a215e623c7289fb0c942151463b27e6f4c843000e1d"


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
