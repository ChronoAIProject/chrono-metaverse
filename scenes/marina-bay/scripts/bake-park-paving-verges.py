"""Bake the grass, exposed earth and chipped stone lip along the Connaught Drive lawn."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SCANS = ROOT.parents[1] / "web/src/assets/geography"
REFERENCE = ROOT / "references/connaught-lawn-edges.json"


def edge_texture():
    # Each row follows one profile position. U spans four metres of ground.
    size = (2048, 256)
    soil = Image.open(ROOT / "references/straits-boulevard/earth-color.jpg").convert("RGB")
    grass = Image.open(SCANS / "turf-quilt-color.webp").convert("RGB")
    stone = Image.open(SCANS / "pavers-color.webp").convert("RGB")
    x, y = np.meshgrid(np.arange(size[0]), np.arange(size[1]))
    fraction = y / (size[1] - 1)

    def sample(image, offset):
        data = np.asarray(image, dtype=float)
        return data[(y + offset) % data.shape[0], x % data.shape[1]]

    earth = sample(soil, 12)
    turf = sample(grass, 147)
    mineral = sample(stone, 270)
    grass_light = turf.mean(axis=2)
    exposed = np.clip((fraction - .36) * 3 + (grass_light - np.median(grass_light)) / 55, 0, 1)
    color = earth * (1 - exposed[..., None]) + turf * exposed[..., None]
    wear = np.clip((.30 - fraction) * 8 + (earth.mean(axis=2) - earth.mean()) / 56, 0, 1)
    color = color * (1 - wear[..., None]) + mineral * wear[..., None]
    # Break the soil/grass boundary across U as well as down the profile.
    # Broad patches survive minification at eye level. Scan detail supplies the tips.
    knots = np.random.default_rng(74).uniform(-1, 1, 21)
    knots[-1] = knots[0]
    band = np.interp(x[0], np.linspace(0, size[0] - 1, len(knots)), knots)
    outer = .73 + .21 * band + (grass_light - np.median(grass_light)) / 310
    inner = .07 + .045 * band + (earth.mean(axis=2) - earth.mean()) / 840
    alpha = np.minimum((fraction - inner) * 11, (outer - fraction) * 9).clip(0, 1)
    alpha[(y == 0) | (y == size[1] - 1)] = 0
    return Image.fromarray(np.uint8(np.dstack((color.clip(0, 255), alpha * 255))))


def bake():
    segments = json.loads(REFERENCE.read_text())["segments"]
    points, uv, shades, faces = [], [], [], []
    blades, blade_colors = [], []
    tufts = np.random.default_rng(1167)
    random = np.random.default_rng(1015882729)
    for segment in segments:
        head, tail = np.array(segment["start"]), np.array(segment["end"])
        outward = np.array(segment["outward"])
        length = np.linalg.norm(tail - head)
        stations = np.linspace(0, length, int(np.ceil(length / .32)) + 1)
        lawn = np.interp(stations, np.linspace(0, length, len(segment["lawn"])), segment["lawn"]) / 255

        def variation(spacing):
            knots = np.arange(0, length + spacing, spacing)
            return np.interp(stations, knots, random.random(len(knots)))

        patch = .60 * variation(.75) + .40 * variation(3.2)
        chips = variation(.22)
        stretches = variation(2.8)
        # Carry the ground material across the stone lip only in patches.
        cover = np.clip((variation(1.8) - .36) / .49, 0, 1)
        phase = random.uniform(0, 6)
        for i, distance in enumerate(stations):
            if lawn[i] < .15:
                continue
            anchor = head + (tail - head) * (distance / length)
            spread = (.28 + .65 * patch[i]) * lawn[i]
            growth = np.clip((stretches[i] - .12) / .73, 0, 1)
            overlap = .052 + (cover[i] ** 1.6) * (.11 + .22 * chips[i])
            turf_height = -.23 + growth * (.16 + .075 * patch[i])
            # The crest is chipped stone in open stretches. Accumulated soil
            # carries turf and roots over the first few centimetres of paving.
            profile = [
                (-overlap, .022, .00, .92),
                (-overlap * .63, .026 + .024 * cover[i], .16 + .27 * cover[i], .87),
                (-.013, .032 + .046 * cover[i], .29 + .32 * cover[i], .72),
                (.025, turf_height, .46, .57 + .14 * patch[i]),
                (spread * .22, turf_height + .028, .60, .72),
                (spread * .50, -.13, .76, .84),
                (spread * .75, -.235, .91, .92), (spread, -.338, 1., .99),
            ]
            start = len(points)
            for lateral, height, tex_y, light in profile:
                points.append(anchor + [outward[0] * lateral, height, outward[1] * lateral])
                uv.append([phase + distance / 4, 1 - tex_y])
                shades.append([light * (.89 + .18 * patch[i])] * 3 + [lawn[i]])
            # Bent blades grow in small clusters through the crest. Gaps expose the scanned soil.
            if growth > .25 and lawn[i] > .42 and tufts.random() < .56:
                tangent = (tail - head)[[0, 2]] / length
                for _ in range(tufts.integers(3, 8)):
                    over_stone = cover[i] > .44 and tufts.random() < cover[i] * .62
                    root = anchor.copy()
                    root[[0, 2]] += tangent * tufts.uniform(-.14, .14) + outward * (tufts.uniform(-.59 * overlap, -.018) if over_stone else tufts.uniform(.025, .13))
                    root[1] += .04 + .04 * cover[i] if over_stone else turf_height + .017
                    angle = tufts.uniform(-np.pi, np.pi)
                    direction = np.array([np.cos(angle), 0, np.sin(angle)])
                    half_width = np.array([-direction[2], 0, direction[0]]) * tufts.uniform(.002, .0055)
                    tip = root + direction * tufts.uniform(.025, .095)
                    tip[1] += tufts.uniform(.024, .075)
                    mid = (root + tip) / 2 + [0, .016, 0]
                    blades.extend((root-half_width, root+half_width, mid+half_width*.7,
                                   root-half_width, mid+half_width*.7, mid-half_width*.7,
                                   mid-half_width*.7, mid+half_width*.7, tip))
                    tone = tufts.uniform(.72, 1.18)
                    for gain in (.68, .68, .95, .68, .95, .95, .95, .95, 1.18):
                        blade_colors.append(np.array([.105, .144, .039]) * tone * gain)
            if i and lawn[i - 1] >= .15:
                for j in range(len(profile) - 1):
                    a = start - len(profile) + j
                    b = start + j
                    faces.extend(((a, b, b + 1), (a, b + 1, a + 1)))

    vertices = np.array(points)
    vegetation = np.array(blades)
    low = np.minimum(vertices.min(axis=0), vegetation.min(axis=0))
    high = np.maximum(vertices.max(axis=0), vegetation.max(axis=0))
    origin = (low + high) / 2
    origin[1] = low[1]
    mesh = trimesh.Trimesh(vertices - origin, faces, process=False)
    material = trimesh.visual.material.PBRMaterial(
        name="Connaught worn grass and stone edge", baseColorTexture=edge_texture(),
        metallicFactor=0, roughnessFactor=.92, alphaMode="MASK", alphaCutoff=.28, doubleSided=True)
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
    mesh.visual.vertex_attributes["color"] = np.uint8(np.clip(shades, 0, 1) * 255)
    model = trimesh.Scene()
    model.add_geometry(mesh, geom_name="Lawn edge", node_name="Connaught Drive lawn edge")
    grass_mesh = trimesh.Trimesh(vegetation - origin, np.arange(len(vegetation)).reshape(-1, 3), process=False)
    grass_mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name="Mown grass tips", metallicFactor=0, roughnessFactor=.94, doubleSided=True))
    grass_mesh.visual.vertex_attributes["color"] = np.uint8(np.column_stack(
        (np.clip(blade_colors, 0, 1), np.ones(len(blades)))) * 255)
    model.add_geometry(grass_mesh, geom_name="Verge grasses", node_name="Grass tips")
    raw = trimesh.exchange.gltf.export_glb(model, include_normals=True)
    sha = hashlib.sha256(raw).hexdigest()
    assets = ROOT / "assets"
    assets.mkdir(exist_ok=True)
    (assets / (sha + ".glb")).write_bytes(raw)
    entity = dict(
        entityId="bay.connaught-lawn-edge", label="康乐通道 · 草坪与铺装交界", kind="structure",
        layer="ext", regionId="marina-bay-exterior", bounds=dict(min=low.tolist(), max=high.tolist()),
        assetHash=sha, material={"shading":"albedo"}, props=dict(background=True, surfaceRole="landscape",
            attribution="© OpenStreetMap contributors, pedestrian plaza 1015882729. Ground scans from the scene's existing CC0 paving, soil and turf materials.",
            survey="Mapped and rendered plaza boundary. Wear, grass encroachment and contact relief are artistic estimates."))
    (ROOT / "build/connaught-lawn-edge.json").write_text(json.dumps(entity, ensure_ascii=False, indent=2) + "\n")
    print(sha, len(raw), len(faces) + len(blades) // 3)


if __name__ == "__main__":
    bake()
