"""Clip and simplify source polygons in parent tile units for the far skyline."""
import json
import sys

from shapely.geometry import Polygon, box
from shapely.geometry.polygon import orient

payload = json.load(sys.stdin)
features = []
for record in payload["features"]:
    rings = record["rings"]
    geometry = Polygon(rings[0], rings[1:])
    if not geometry.is_valid:
        geometry = geometry.buffer(0)
    # Parent-tile buffers overlap at the child boundaries.
    geometry = geometry.intersection(box(*record["bounds"]))
    geometry = geometry.simplify(payload["tolerance"], preserve_topology=True)
    for polygon in getattr(geometry, "geoms", [geometry]):
        if polygon.geom_type != "Polygon" or polygon.area < 7:
            continue
        polygon = orient(polygon, sign=1)
        paths = []
        for ring in [polygon.exterior, *polygon.interiors]:
            points = [(round(x), round(y)) for x, y in list(ring.coords)[:-1]]
            points = [p for i, p in enumerate(points) if p != points[i - 1]]
            area = sum(a[0] * b[1] - a[1] * b[0] for a, b in zip(points, points[1:] + points[:1]))
            if abs(area) < 2:
                if ring == polygon.exterior:
                    break
                continue
            paths.append(points)
        if paths:
            features.append({"attributes": record["attributes"], "rings": paths})
json.dump(features, sys.stdout, separators=(",", ":"))
