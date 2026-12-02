"""Bake the grass, exposed earth and chipped stone lip along the Connaught Drive lawn."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image
from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parents[1]
SCANS = ROOT.parents[1] / "web/src/assets/geography"
REFERENCE = ROOT / "references/connaught-lawn-edges.json"


def edge_textures():
    # Each row follows one profile position. U spans four metres of ground.
    size = (2048, 512)
    soil = Image.open(ROOT / "references/straits-boulevard/earth-color.jpg").convert("RGB")
    grass = Image.open(SCANS / "turf-park-color.webp").convert("RGB")
    stone = Image.open(SCANS / "pavers-color.webp").convert("RGB")
    x, y = np.meshgrid(np.arange(size[0]), np.arange(size[1]))
    fraction = y / (size[1] - 1)

    def sample(image, offset, color_size):
        data = np.asarray(image, dtype=float)
        u = (x % color_size[0]) * data.shape[1] // color_size[0]
        v = ((y + offset) % color_size[1]) * data.shape[0] // color_size[1]
        return data[v, u]

    earth = sample(soil, 12, soil.size)
    turf = sample(grass, 147, grass.size)
    mineral = sample(stone, 270, stone.size)
    grass_light = turf.mean(axis=2)
    # The grass mat and the pockets of exposed earth cross the stone in
    # irregular lobes. Both scales wrap over the four-metre atlas.
    rng = np.random.default_rng(74)

    def ridge(count):
        values = rng.uniform(-1, 1, count)
        return np.interp(x[0], np.linspace(0, size[0], count + 1), np.r_[values, values[0]])

    roots = .23 * ridge(5) + .15 * ridge(21) + .06 * ridge(71)
    grass_grain = (grass_light - np.median(grass_light)) / 180
    # Match the exposed turf to the adjacent lawn in the daylight walk.
    turf *= np.array([.99, .95, .91])
    grass_cover = np.clip((fraction - .41 + roots + grass_grain) * 9, 0, 1)
    stone_grain = (earth.mean(axis=2) - np.median(earth.mean(axis=2))) / 255
    stone_cover = np.clip((.28 - fraction - roots * .67 + stone_grain) * 8, 0, 1)
    # Turf overhangs the softer soil. Only exposed earth immediately beside
    # a clump loses ambient light; open, worn stretches stay brighter.
    root_neighbourhood = gaussian_filter(grass_cover, sigma=(5, 8), mode=("nearest", "wrap"))
    earth *= (1 - .37 * root_neighbourhood * (1 - grass_cover))[..., None]
    color = earth * (1 - stone_cover[..., None]) + mineral * stone_cover[..., None]
    color = color * (1 - grass_cover[..., None]) + turf * grass_cover[..., None]
    # Fine broken edges sit inside much larger patches that survive mipmapping.
    outer = .77 + .13 * ridge(8) + .06 * ridge(45) + grass_grain * .48
    inner = .14 - .13 * grass_cover - .12 * ridge(12) + stone_grain * .30
    # Let individual blades open holes towards the lawn. Small holes close
    # under minification while the larger irregular lobes survive.
    local_grain = grass_light - gaussian_filter(grass_light, 6, mode=("nearest", "wrap"))
    outer += .085 * ridge(17) + .10 * np.clip(local_grain / 26, -1, 1)
    alpha = np.minimum((fraction - inner) * 9, (outer - fraction) * 7).clip(0, 1)
    alpha[(y == 0) | (y == size[1] - 1)] = 0
    albedo = Image.fromarray(np.uint8(np.dstack((color.clip(0, 255), alpha * 255))))
    # The packed ground scans store tangent X/Y in R/G. Reuse the colour
    # footprints and cover masks so each stone chip and clump catches light.
    earth_surface = Image.open(ROOT / "references/straits-boulevard/earth-normal.jpg")
    stone_surface = Image.open(SCANS / "pavers-surface.webp")
    turf_surface = Image.open(SCANS / "turf-quilt-surface.webp")
    soil_xy = sample(earth_surface, 12, soil.size)[:, :, :2] / 127.5 - 1
    stone_xy = sample(stone_surface, 270, stone.size)[:, :, :2] / 127.5 - 1
    turf_xy = sample(turf_surface, 147, grass.size)[:, :, :2] / 127.5 - 1
    xy = soil_xy + (stone_xy - soil_xy) * stone_cover[..., None]
    xy = (xy + (turf_xy - xy) * grass_cover[..., None]) * .62
    # Both textures use the same clump boundary. Recessed soil and the
    # raised turf edge then respond when the sun moves across the path.
    relief = gaussian_filter(.006 * grass_cover + .002 * stone_cover, 2, mode=("nearest", "wrap"))
    dx = (np.roll(relief, -1, axis=1) - np.roll(relief, 1, axis=1)) / (2 * 4 / size[0])
    dy = np.gradient(relief, 1.4 / size[1], axis=0)
    z = np.sqrt(np.maximum(0, 1 - np.sum(xy * xy, axis=2)))
    xy -= np.stack((dx, dy), axis=2)
    length = np.sqrt(np.sum(xy * xy, axis=2) + z * z)
    xy /= length[..., None]
    z /= length
    normal = Image.fromarray(np.rint((np.dstack((xy, z)) + 1) * 127.5).astype("u1"))
    normal = normal.resize((1024, 256), Image.Resampling.BOX)
    normal.format = "PNG"
    return albedo, normal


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

        shade = np.interp(stations, np.linspace(0, length, len(segment["contactShade"])),
                          segment["contactShade"]) / 255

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
            growth = np.clip((stretches[i] - .12) / .73, 0, 1)
            # Browser cross sections put the path crown 2.7 cm above this
            # lip and the opaque lawn about 36 cm below it. Vary how the
            # shoulder climbs between them, keeping its root on the lawn.
            overlap = .07 + cover[i] * (.17 + .23 * chips[i])
            # The path bevel has its high point 5.2 cm inside the mapped edge.
            # Follow it down to the lawn. A second crest outside the bevel
            # casts a row of triangular shadows when viewed along the path.
            apron = (.68 + .88 * patch[i]) * (.86 + .32 * growth)
            toe = np.interp(overlap, [0, .052, .20, .30], [0, .029, .009, -.027]) + .004
            crest = .033 + cover[i] * (.008 + .032 * chips[i])
            profile = [
                (-overlap, toe, .96),
                (-(.052 + overlap) * .5, (crest + toe) * .5, .94),
                (-.052, crest, .91),
                (.0, .005 + .018 * cover[i], .88),
                (apron * .18, -.068 - .035 * (1 - growth), .86),
                (apron * .46, -.19 - .02 * (1 - growth), .86),
                (apron * .78, -.315, .94),
                (apron, -.364, 1.),
            ]
            # Allocate scan rows by surface distance on each side of the lip.
            # Keep its material position variable so grass can cross the stone.
            lengths = np.linalg.norm(np.diff(np.array(profile)[:, :2], axis=0), axis=1)
            arc = np.r_[0, np.cumsum(lengths)]
            crest_v = .13 + .42 * cover[i]
            rows = np.interp(arc, [0, arc[2], arc[-1]], [0, crest_v, 1])
            start = len(points)
            for (lateral, height, light), tex_y in zip(profile, rows):
                points.append(anchor + [outward[0] * lateral, height, outward[1] * lateral])
                uv.append([phase + distance / 4, 1 - tex_y])
                # Below the contact receiver the scene composites shadow
                # directly. Carry its transmittance onto the raised portion.
                above = np.clip((height + .186) / .045, 0, 1)
                shadow = 1 - above * shade[i] * .92
                shades.append([light * shadow * (.89 + .18 * patch[i])] * 3 + [lawn[i]])
            # Bent blades grow in small clusters through the crest. Gaps expose the scanned soil.
            if growth > .25 and lawn[i] > .42 and tufts.random() < .56:
                tangent = (tail - head)[[0, 2]] / length
                for _ in range(tufts.integers(3, 8)):
                    over_stone = cover[i] > .44 and tufts.random() < cover[i] * .62
                    root = anchor.copy()
                    lateral = tufts.uniform(-.80 * overlap, -.018) if over_stone else tufts.uniform(-.05, apron * .24)
                    root[[0, 2]] += tangent * tufts.uniform(-.14, .14) + outward * lateral
                    root[1] += np.interp(lateral, [row[0] for row in profile], [row[1] for row in profile])
                    angle = tufts.uniform(-np.pi, np.pi)
                    direction = np.array([np.cos(angle), 0, np.sin(angle)])
                    half_width = np.array([-direction[2], 0, direction[0]]) * tufts.uniform(.004, .011)
                    tip = root + direction * tufts.uniform(.045, .12)
                    tip[1] += tufts.uniform(.018, .056)
                    mid = (root + tip) / 2 + [0, .016, 0]
                    blades.extend((root-half_width, root+half_width, mid+half_width*.7,
                                   root-half_width, mid+half_width*.7, mid-half_width*.7,
                                   mid-half_width*.7, mid+half_width*.7, tip))
                    tone = tufts.uniform(.72, 1.18) * (1 - shade[i] * .92)
                    for gain in (.68, .68, .95, .68, .95, .95, .95, .95, 1.18):
                        blade_colors.append(np.array([.137, .165, .049]) * tone * gain)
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
    albedo, normal = edge_textures()
    # At walking height the far side of this open ground profile falls below
    # the crest. Lighting its underside draws a dark line across the lawn.
    material = trimesh.visual.material.PBRMaterial(
        name="Connaught worn grass and stone edge", baseColorTexture=albedo, normalTexture=normal,
        metallicFactor=0, roughnessFactor=.92, alphaMode="MASK", alphaCutoff=.28, doubleSided=False)
    mesh.visual = trimesh.visual.TextureVisuals(uv=uv, material=material)
    mesh.visual.vertex_attributes["color"] = np.uint8(np.clip(shades, 0, 1) * 255)
    model = trimesh.Scene()
    model.add_geometry(mesh, geom_name="Lawn edge", node_name="Connaught Drive lawn edge")
    grass_mesh = trimesh.Trimesh(vegetation - origin, np.arange(len(vegetation)).reshape(-1, 3), process=False)
    grass_mesh.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name="Mown grass tips", metallicFactor=0, roughnessFactor=.94, doubleSided=False))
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
