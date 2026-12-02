"""Texture the metre-scale crown envelope with the neighbouring stand's photographed clusters."""
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
from scipy.spatial import cKDTree

from coastal_finishes import Model
from east_crown_margins import append_margin_trees

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SURVEY = "c8881763fd08a5cbf70b17a2221ee4345d8c701183bd8e42a64f875568faaf65"
STAND = "1f4746b3f3ecadc4982b3fd36821c55469de2ff0037921f3450cc41f651e33c1"


def cluster_texture():
    stand = Model((ASSETS / (STAND + ".glb")).read_bytes())
    material = stand.doc["materials"][0]["pbrMetallicRoughness"]
    texture = stand.doc["textures"][material["baseColorTexture"]["index"]]
    view = stand.doc["bufferViews"][stand.doc["images"][texture["source"]]["bufferView"]]
    start = view.get("byteOffset", 0)
    atlas = Image.open(io.BytesIO(stand.data[start:start + view["byteLength"]])).convert("RGBA")

    # The nine branch photographs have transparent gutters. Distribute overlapping
    # branches across a repeatable 16 m patch, including copies that cross its sides.
    rng = np.random.default_rng(12117)
    size = 256
    level = np.full((size, size), .58)
    cover = np.zeros((size, size))
    cols = atlas.width // 3
    rows = atlas.height // 3
    for _ in range(145):
        col, row = rng.integers(0, 3, size=2)
        group = atlas.crop((col * cols, row * rows, (col + 1) * cols, (row + 1) * rows))
        group = group.rotate(rng.uniform(0, 360), resample=Image.Resampling.BICUBIC, expand=True)
        pixels = int(rng.uniform(38, 79))
        rgba = np.asarray(group.resize((pixels, pixels), Image.Resampling.LANCZOS), dtype=float) / 255
        opacity = rgba[:, :, 3]
        luminance = rgba[:, :, :3] @ [.2126, .7152, .0722]
        value = np.clip((.36 + luminance) * rng.uniform(.88, 1.15), .4, 1.)
        x, y = rng.integers(0, size, size=2)
        region = np.ix_((y + np.arange(pixels)) % size, (x + np.arange(pixels)) % size)
        level[region] += (value - level[region]) * opacity
        cover[region] += (1 - cover[region]) * opacity
    # A partly filled canopy sits behind the nearest branches. Distant mip levels
    # integrate small holes. Larger gaps survive on the thinner outside faces.
    density = .31 + .69 * (.62 * cover + .38 * gaussian_filter(cover, 2, mode="wrap"))
    pixels = np.dstack([level * .98, level, level * .96, density])
    stream = io.BytesIO()
    Image.fromarray(np.uint8(np.clip(pixels, 0, 1) * 255)).save(stream, format="PNG")
    return stream.getvalue()


def bake():
    model = Model((ASSETS / (SURVEY + ".glb")).read_bytes())
    primitive = model.doc["meshes"][0]["primitives"][0]
    attrs = primitive["attributes"]
    points = model.read(attrs["POSITION"], 3)
    colors = model.read(attrs["COLOR_0"], 4)
    # Low outward-facing cells include the space below the nearest crown.
    # Use the height of adjoining foliage to find the lower edge of each stand.
    x, y, z = points.T
    ground_positions = points[:, [0, 2]]
    neighbours = cKDTree(ground_positions).query_ball_point(ground_positions, 7.0)
    crown_height = np.array([y[indices].max() for indices in neighbours])
    relative_height = np.clip(y / np.maximum(crown_height, 1.0), 0, 1)
    cover = np.clip((relative_height - .20) / .57, 0, 1)
    cover = cover * cover * (3 - 2 * cover)
    colors[:, 3] = np.rint(255 * (.26 + .74 * cover))
    attr_index = model.attribute(colors, "VEC4", 5121)
    model.doc["accessors"][attr_index]["normalized"] = True
    attrs["COLOR_0"] = attr_index
    uv = np.column_stack((.89 * x + .46 * z + .49 * y, -.46 * x + .89 * z + .32 * y)) / 16
    attrs["TEXCOORD_0"] = model.attribute(uv.astype("<f4"), "VEC2", 5126)
    model.doc["images"] = [dict(bufferView=model.append_view(cluster_texture()), mimeType="image/png")]
    model.doc["textures"] = [dict(source=0)]
    material = model.doc["materials"][primitive["material"]]
    material.update(alphaMode="MASK", alphaCutoff=.46)
    material["pbrMetallicRoughness"]["baseColorTexture"] = dict(index=0)
    blob = append_margin_trees(model.finish(), (ASSETS / (STAND + ".glb")).read_bytes(), points, colors)
    digest = hashlib.sha256(blob).hexdigest()
    (ASSETS / (digest + ".glb")).write_bytes(blob)
    build = ROOT / "build/east-reservoir-canopy.json"
    entities = json.loads(build.read_text())
    entity = next(e for e in entities if e["entityId"] == "bay.east-reservoir-canopy-relief")
    entity["assetHash"] = digest
    entity["props"]["attribution"] = (
        "Singapore Land Authority / OneMap aerial imagery | Meta and WRI global canopy height | "
        "Copernicus Sentinel-2 L2A | Poly Haven Tree Small 02, CC0"
    )
    build.write_text(json.dumps(entities, ensure_ascii=False, indent=2) + "\n")
    print(digest, len(blob))


if __name__ == "__main__":
    bake()
