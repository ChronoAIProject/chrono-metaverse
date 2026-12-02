"""Bake the grass, exposed earth and chipped stone lip along the Connaught Drive lawn."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image
from scipy.ndimage import gaussian_filter
from shapely.geometry import LineString, Point, Polygon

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
    # The path-side turf is shaded by the raised lip. Across the shoulder
    # its exposed blades meet the open lawn in the walking panorama.
    lawn = np.clip((fraction - .34) / .25, 0, 1)
    lawn = lawn * lawn * (3 - 2 * lawn)
    turf *= np.array([.76, .79, .85]) + lawn[..., None] * np.array([.27, .22, .13])
    earth *= np.array([.83, .89, .97])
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


# Offsets are relative to the outer lip, 27 mm above the
# plaza surface. Register soil to both ends of the inward bevel.
def stone_height(inset):
    return np.interp(inset, [0, .052, .34, .35], [0, .029, -.009, -.027])



def exposed_root_soil(segments):
    paving = Polygon([[s["start"][0], s["start"][2]] for s in segments])
    ends = np.array([[s["start"], s["end"]] for s in segments])
    directions = ends[:, 1] - ends[:, 0]
    survey = json.loads((ROOT / "references/connaught-tree-feet.json").read_text())
    vertices, colours, opacity, faces = [], [], [], []

    def grade(xz):
        # Meet the high beveled stone 5 cm inside the mapped lip. On the outside
        # the grass shoulder descends to the aerial ground, about 36 cm lower.
        along = ((xz - ends[:, 0, [0, 2]]) * directions[:, [0, 2]]).sum(axis=1)
        along /= np.square(directions[:, [0, 2]]).sum(axis=1)
        closest = ends[:, 0] + np.clip(along, 0, 1)[:, None] * directions
        distances = np.linalg.norm(closest[:, [0, 2]] - xz, axis=1)
        i = distances.argmin()
        height, inset = closest[i, 1], distances[i]
        if paving.covers(Point(xz)):
            return height + stone_height(inset)
        return height - min(.36, inset * .58)

    count = 40
    for outline in survey["footprints"]:
        root = Polygon(outline)
        centre = np.asarray(root.centroid.coords[0])
        first = len(vertices)
        vertices.append([centre[0], grade(centre) + .115, centre[1]])
        colours.append(.58)
        opacity.append(1.)
        for i in range(count):
            theta = 2 * np.pi * i / count
            axis = np.array([np.cos(theta), np.sin(theta)])
            ray = LineString([centre, centre + axis * 10])
            reach = ray.intersection(root).length
            # The soil rises between buttresses, then thins across the outside
            # of the flare. Give each root its own offset in the repeating scan.
            shape = .5 + .5 * np.sin(theta * 3 + centre[0]) * np.cos(theta * 2 + centre[1])
            for distance, rise, shade, cover in [
                (reach * .65, .105, .63, 1.), (reach + .025, .071, .77, 1.),
                (reach + .09 + .09 * shape, .025, .90, .93), (reach + .19 + .16 * shape, .005, 1., 0.),
            ]:
                xz = centre + axis * distance
                vertices.append([xz[0], grade(xz) + rise, xz[1]])
                colours.append(shade)
                opacity.append(cover)
        for i in range(count):
            a = first + 1 + 4 * i
            b = first + 1 + 4 * ((i + 1) % count)
            faces.append([first, b, a])
            for j in range(3):
                faces.extend([[a+j, b+j, a+j+1], [a+j+1, b+j, b+j+1]])

    points = np.asarray(vertices)
    earth = ROOT / "references/straits-boulevard"
    colour = np.asarray(Image.open(earth / "earth-color.jpg").convert("RGB"))
    grain = colour.mean(axis=2)
    # Break up the last few centimetres with the same grain visible in the soil.
    alpha = np.clip(218 + 1.6 * (grain - np.median(grain)), 140, 255)
    albedo = Image.fromarray(np.dstack((colour, alpha.astype("u1"))))
    material = trimesh.visual.material.PBRMaterial(
        name="Connaught root soil", baseColorTexture=albedo, alphaMode="MASK", alphaCutoff=.43,
        baseColorFactor=[83, 125, 166, 255],
        normalTexture=Image.open(earth / "earth-normal.jpg"), metallicFactor=0., roughnessFactor=.95)
    soil = trimesh.Trimesh(points, faces, process=False)
    soil.visual = trimesh.visual.TextureVisuals(uv=points[:, [0, 2]] / .85, material=material)
    rgb = np.asarray(colours)[:, None] * [.83, .81, .74]
    soil.visual.vertex_attributes["color"] = np.rint(255 * np.column_stack((rgb, opacity))).astype("u1")
    return soil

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
            # The outward slope is hidden behind the stone in a grazing view.
            # Carry soil onto the stone top where there is established turf.
            mat = lawn[i] * (.23 + .77 * cover[i])
            overlap = .09 + mat * (.29 + .32 * chips[i])
            # The path bevel has its high point 5.2 cm inside the mapped edge.
            # Follow it down to the lawn. A second crest outside the bevel
            # casts a row of triangular shadows when viewed along the path.
            apron = (.68 + .88 * patch[i]) * (.86 + .32 * growth)
            clearance = .004 + .005 * chips[i]
            toe = stone_height(overlap) + clearance
            crest = .029 + clearance + .034 * mat
            mid_inset = (.052 + overlap) * .5
            # Tuck the earth below the bevel where feet have worn the grass.
            # Keep root clumps at the lip in the overgrown stretches.
            fall = apron * (.30 + .16 * growth)
            soil_top = -.021 + mat * .066
            profile = [
                (-overlap, toe, .97),
                (-mid_inset, stone_height(mid_inset) + clearance, .96),
                (-.052, crest, .94),
                (.0, soil_top, .89),
                (fall * .22, -.094, .87),
                (fall * .52, -.229, .94),
                (fall * .81, -.327, .98),
                (fall, -.364, 1.),
            ]
            lengths = np.linalg.norm(np.diff(np.array(profile)[:, :2], axis=0), axis=1)
            arc = np.r_[0, np.cumsum(lengths)]
            # Expose whole patches of turf or worn mineral at the high point.
            # This is the part of the slope seen at a grazing angle.
            # Keep the crest inside the solid part of the atlas. Its outer
            # cutout belongs down on the lawn, below the stone silhouette.
            crest_v = .35 + .30 * mat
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
            if growth > .25 and lawn[i] > .42 and tufts.random() < .65:
                tangent = (tail - head)[[0, 2]] / length
                # A tuft shares a rooted patch. Lean its fine tapered blades
                # over the edge, with an occasional clump on encroaching turf.
                lateral = tufts.uniform(-.75 * overlap, -.052) if mat > .40 else tufts.uniform(-.052, fall * .10)
                along = tufts.uniform(-.13, .13)
                heading = tufts.uniform(-np.pi, np.pi)
                for _ in range(tufts.integers(6, 13)):
                    across = lateral + tufts.uniform(-.014, .014)
                    root = anchor.copy()
                    root[[0, 2]] += tangent * (along + tufts.uniform(-.022, .022)) + outward * across
                    root[1] += np.interp(across, [row[0] for row in profile], [row[1] for row in profile]) - .004
                    angle = heading + tufts.uniform(-1.25, 1.25)
                    direction = np.array([np.cos(angle), 0, np.sin(angle)])
                    half_width = np.array([-direction[2], 0, direction[0]]) * tufts.uniform(.0014, .0037)
                    tip = root + direction * tufts.uniform(.027, .084)
                    tip[1] += tufts.uniform(.025, .065)
                    mid = root + .43 * (tip - root) + [0, .012, 0]
                    blades.extend((root-half_width, root+half_width, mid+half_width*.7,
                                   root-half_width, mid+half_width*.7, mid-half_width*.7,
                                   mid-half_width*.7, mid+half_width*.7, tip))
                    tone = tufts.uniform(.83, 1.22) * (1 - shade[i] * .84)
                    for gain in (.62, .62, .96, .62, .96, .96, .96, .96, 1.22):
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
    soil = exposed_root_soil(segments)
    low = np.minimum(low, soil.bounds[0])
    high = np.maximum(high, soil.bounds[1])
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
    soil.apply_translation(-origin)
    model.add_geometry(soil, geom_name="Soil between exposed roots")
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
    print(sha, len(raw), len(faces) + len(blades) // 3 + len(soil.faces))


if __name__ == "__main__":
    bake()
