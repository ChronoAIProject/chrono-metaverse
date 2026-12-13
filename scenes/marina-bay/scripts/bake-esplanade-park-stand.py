"""Build the inland Esplanade Park canopy from census trees and depth slices of a scanned broadleaf."""
import argparse
import json
from pathlib import Path

import numpy as np
import trimesh
import shapely
from scipy.spatial import ConvexHull
from PIL import Image
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

from esplanade_leaf_detail import project_crown_detail
from fullerton_shrubs import combined
from grove_occlusion import assign_occlusion, neighbouring_sky, use_occlusion_uv
from scanned_canopy import ROOT, sample_scan, slices, write_tree_asset

RAIN_TREE_HEADROOM = 1.4
# Median linear-light gain on the registered crowns after opening the foliage mask.
RAIN_TREE_MASK_GAIN = 1.045


def canopy_material(compact, spreading, east_grove):
    atlas = Image.new("RGBA", (compact.width, compact.height * 2))
    # Reserve linear tint range for the brighter surveyed crowns. Decode and re-encode
    # sRGB here because glTF vertex colours multiply the sampled texture in linear light.
    encoded = np.arange(256) / 255
    linear = np.where(encoded <= .04045, encoded / 12.92, ((encoded + .055) / 1.055)**2.4)
    boosted = np.minimum(1, linear * RAIN_TREE_HEADROOM)
    lut = np.rint(255 * np.where(boosted <= .0031308, 12.92 * boosted,
                                1.055 * boosted**(1/2.4) - .055)).astype(np.uint8)
    for tile, offset, reserve_tint_range in [(compact, 0, east_grove), (spreading, compact.height, True)]:
        if reserve_tint_range:
            pixels = np.array(tile)
            pixels[:, :, :3] = lut[pixels[:, :, :3]]
            tile = Image.fromarray(pixels)
        atlas.paste(tile, (0, offset))
    atlas.format = "PNG"
    name = "Esplanade Drive layered crowns" if east_grove else "Esplanade Park layered broadleaf canopy"
    paint = PBRMaterial(name=name, baseColorTexture=atlas,
                        metallicFactor=0, roughnessFactor=.98, alphaMode="MASK", alphaCutoff=.40)
    return paint


def fit_trunk_girth(trunk, ground_y, height, lean, girth):
    """Fit the stem at breast height. Upper branches keep their scanned connection to the crown."""
    breast = ground_y + 1.3
    segments = trimesh.intersections.mesh_plane(trunk, [0, 1, 0], [0, breast, 0])
    section = segments.reshape(-1, 3)[:, [0, 2]]
    hull = ConvexHull(section)
    ring = section[hull.vertices]
    following = np.roll(ring, -1, axis=0)
    cross = ring[:, 0] * following[:, 1] - following[:, 0] * ring[:, 1]
    centre = ((ring + following) * cross[:, None]).sum(axis=0) / (3 * cross.sum())
    # SciPy uses .area for the perimeter of a 2D hull.
    scale = girth / hull.area
    vertices = trunk.vertices.copy()
    normals = trunk.vertex_normals.copy()
    dy = vertices[:, 1] - breast
    span = max(.5, .55 * height - 1.3)
    t = np.clip(dy / span, 0, 1)
    factor = scale + (1 - scale) * t**2 * (3 - 2 * t)
    slope = (1 - scale) * 6 * t * (1 - t) / span
    axis = centre + dy[:, None] * lean
    offset = vertices[:, [0, 2]] - axis
    vertices[:, [0, 2]] = axis + factor[:, None] * offset
    normals[:, [0, 2]] /= factor[:, None]
    horizontal_derivative = slope[:, None] * offset + (1 - factor[:, None]) * lean
    normals[:, 1] -= (normals[:, [0, 2]] * horizontal_derivative).sum(axis=1)
    trunk.vertices = vertices
    trunk.vertex_normals = normals / np.linalg.norm(normals, axis=1)[:, None]


def lift_walkway_foliage(vertices, normals, ground_y, path):
    """Lift low crown slices inside the surveyed paving, fading into adjacent verges."""
    clearance, transition_height, verge = 2.6, 7.0, 2.0
    xmin, zmin, xmax, zmax = path.bounds
    x, y, z = vertices.T
    nearby = ((y < ground_y + transition_height) & (x > xmin - verge) &
              (x < xmax + verge) & (z > zmin - verge) & (z < zmax + verge))
    if not nearby.any():
        return
    xz = vertices[nearby][:, [0, 2]]

    def path_weight(points):
        distance = shapely.distance(shapely.points(points), path)
        t = np.clip(distance / verge, 0, 1)
        return 1 - t * t * (3 - 2 * t)

    height = np.clip((y[nearby] - ground_y) / transition_height, 0, 1)
    lift = clearance * (1 - height**2 * (3 - 2 * height))
    weight = path_weight(xz)
    vertices[nearby, 1] += lift * weight
    # Inverse transpose of the vertical displacement, including the verge gradient.
    slope = -6 * clearance * height * (1 - height) / transition_height
    ny = normals[nearby, 1] / (1 + weight * slope)
    normals[nearby, 1] = ny
    for axis, direction in [(0, np.array([.02, 0])), (2, np.array([0, .02]))]:
        gradient = (path_weight(xz + direction) - path_weight(xz - direction)) / .04
        normals[nearby, axis] -= ny * lift * gradient


def bake_stands(folder, spreading_tree, stands):
    ref = json.loads((ROOT / "references/esplanade-park-stand.json").read_text())
    reflectance = json.loads((ROOT / "references/esplanade-crown-reflectance.json").read_text())

    def finish_materials(doc):
        use_occlusion_uv(doc)
        for material in doc["materials"]:
            if material["name"] in reflectance["materials"]:
                material["occlusionTexture"]["strength"] = reflectance["occlusionStrength"]
                surface = material["pbrMetallicRoughness"]
                rgba = surface.get("baseColorFactor", [1, 1, 1, 1])
                surface["baseColorFactor"] = [
                    value * reflectance["linearReflectanceScale"] for value in rgba[:3]
                ] + [rgba[3]]

    with Image.open(ROOT / "references/esplanade-layered-crown-opacity.png") as source:
        silhouette = source.copy()
    if silhouette.mode != "L" or silhouette.height % 2:
        raise ValueError("Expected the stacked Esplanade Park crown opacity atlas")
    compact_alpha, spreading_alpha = np.split(np.asarray(silhouette), 2)
    # Branch junctions in the spreading scan need more triangles to keep stems connected.
    points, colors, canopy, compact_bark_mesh = sample_scan(folder, "island_tree_01", bark_triangles=700, bark_error=.12)
    girth_survey = ROOT / "references/esplanade-trunk-girth.json"
    girths = json.loads(girth_survey.read_text())["girth"]
    compact_xyz, uv, compact_normals, faces, compact = slices(
        points, colors, canopy, fit_opacity=True, depth_opacity=compact_alpha,
    )
    points, colors, canopy, spreading_bark_mesh = sample_scan(spreading_tree, "jacaranda_tree", bark_triangles=778, bark_error=.12, prioritize_stem=True)
    spreading_xyz, _, spreading_normals, _, spreading = slices(
        points, colors, canopy, fit_opacity=True, depth_opacity=spreading_alpha,
    )
    widths = {"Samanea saman":1.38,"Tabebuia rosea":.69,"Pterocarpus indicus":1.05,
              "Peltophorum pterocarpum":1.12}
    aerial_median = np.median([t["aerialRGB"] for t in ref["trees"]],axis=0)
    avenue = json.loads((ROOT / "references/connaught-drive-rain-trees.json").read_text())
    along = np.array(avenue["crownSurvey"]["alongLocalXZ"])
    along /= np.linalg.norm(along)
    road_axes = np.array([along, [-along[1], along[0]]])
    park = ref["trees"] + avenue["trees"] + ref["southernTrees"]
    east = json.loads((ROOT / "references/esplanade-drive-grove.json").read_text())["trees"]
    path_ref = json.loads((ROOT / "references/connaught-pedestrian-area.json").read_text())
    path = shapely.Polygon(path_ref["localXZMetres"])
    trees = park + east
    vertices, shading, texcoords, tones, trunks, bark_tiles = [], [], [], [], [], []
    for i, tree in enumerate(trees):
        # Both source volumes use the same slice grid. Select its UV region for each crown.
        measured_diameter = tree.get("crownDiameterMetres")
        spreading_form = (tree["species"] == "Samanea saman" or
                          (measured_diameter is not None and tree["species"] == "Peltophorum pterocarpum"))
        if spreading_form:
            xyz, normals, bark, atlas_offset = spreading_xyz, spreading_normals, spreading_bark_mesh, 0
        else:
            xyz, normals, bark, atlas_offset = compact_xyz, compact_normals, compact_bark_mesh, 1
        tree_uv = uv.copy()
        tree_uv[:, 1] = (tree_uv[:, 1] + atlas_offset) / 2
        texcoords.append(tree_uv)
        rng = np.random.default_rng(int(tree["treeId"]))
        height = tree["heightUpper"] - rng.uniform(.5,2.5)
        width = widths[tree["species"]] * height
        axes = np.array([width*rng.uniform(.86,1.07),height,width*rng.uniform(.84,1.04)])
        if measured_diameter is not None:
            axes[[0, 2]] = measured_diameter
        angle = rng.uniform(-np.pi,np.pi)
        basis = trimesh.transformations.rotation_matrix(angle,[0,1,0])[:3,:3]
        transform = basis @ np.diag(axes)
        fit = tree.get("crownFit")
        if fit:
            warp = np.eye(3)
            horizontal = np.ix_([0, 2], [0, 2])
            if "shapeLocalXZ" in fit:
                warp[horizontal] = fit["shapeLocalXZ"]
            else:
                warp[horizontal] = road_axes.T @ np.diag(fit["scaleAlongAcross"]) @ road_axes
            # Shear from ground level so the visible crown can lean beyond the stem.
            warp[[0, 2], 1] = (fit["offsetAlongAcrossMetres"] @ road_axes) / (.70 * height)
            transform = warp @ transform
        x,z = tree["localXZ"]
        ground = np.array([x, tree["groundY"] - .04, z])
        normal_transform = np.linalg.inv(transform)
        mapped = (xyz - [.5, 0, .5]) @ transform.T + ground
        n = normals @ normal_transform
        if i < len(park):
            lift_walkway_foliage(mapped, n, ground[1], path)
        vertices.append(mapped)
        girth = girths.get(tree["treeId"])
        trunk = bark.copy()
        trunk.vertices = (bark.vertices - [.5, 0, .5]) @ transform.T + ground
        trunk_normals = bark.vertex_normals @ normal_transform
        trunk.vertex_normals = trunk_normals / np.linalg.norm(trunk_normals, axis=1)[:, None]
        if girth is not None:
            fit_trunk_girth(trunk, ground[1], height, transform[[0, 2], 1] / height, girth)
        trunk.visual.vertex_attributes["color"] = bark.visual.vertex_attributes["color"].copy()
        bark_tiles.append(atlas_offset)
        trunks.append(trunk)
        shading.append(n/np.linalg.norm(n,axis=1)[:,None])
        tint = np.clip((np.array(tree["aerialRGB"])/aerial_median)**.65,.70,1.13)
        color = np.minimum(255, 231*tint)
        if i >= len(park):
            color = color * np.array(tree.get("foliageGainLinear", [1, 1, 1])) / RAIN_TREE_HEADROOM
        elif tree["species"] == "Samanea saman":
            color = (color * np.array(tree.get("foliageGainLinear", [1, 1, 1]))
                     * RAIN_TREE_MASK_GAIN / RAIN_TREE_HEADROOM)
        color = np.uint8(np.clip(np.rint(color), 0, 255)).tolist()
        tones.append(np.tile([*color, 255], (len(xyz), 1)))
    # Both atlases carry identical alpha masks. Every tree participates in one
    # depth pass so crowns on opposite sides of the asset boundary can interact.
    park_paint = canopy_material(compact, spreading, False)
    visibility = neighbouring_sky(vertices, shading, trunks, texcoords, faces[::2],
                                  park_paint.baseColorTexture, park_paint.alphaCutoff)
    entries = []
    for east_grove in stands:
        group = slice(len(park), None) if east_grove else slice(0, len(park))
        paint = canopy_material(compact, spreading, True) if east_grove else park_paint
        # Both park stands use the same original branch and leaf silhouettes.
        atlas = paint.baseColorTexture
        if silhouette.size != atlas.size:
            raise ValueError("Crown opacity and colour atlases must have the same size")
        atlas.putalpha(silhouette)
        paint.baseColorTexture = project_crown_detail(atlas, ROOT / "references")
        scene = trimesh.Scene()
        indices = list(range(*group.indices(len(trees))))
        tree_count = len(indices)
        # Keep a strip of park behind the camera out of the main view and its reflections.
        sections = {}
        for i in indices:
            section = int(np.floor(trees[i]["localXZ"][1] / 80))
            sections.setdefault(section, []).append(i)
        for section, members in sorted(sections.items()):
            visual = TextureVisuals(uv=np.vstack([texcoords[i] for i in members]), material=paint)
            visual.vertex_attributes["color"] = np.vstack([tones[i] for i in members])
            canopy = trimesh.Trimesh(
                vertices=np.vstack([vertices[i] for i in members]),
                faces=np.vstack([faces + j * len(xyz) for j in range(len(members))]),
                vertex_normals=np.vstack([shading[i] for i in members]),
                visual=visual, process=False,
            )
            assign_occlusion(canopy, np.concatenate([visibility[i][0] for i in members]))
            scene.add_geometry(canopy, geom_name=f"{paint.name} {section}")
            for tile, source in enumerate([spreading_bark_mesh, compact_bark_mesh]):
                stems = [i for i in members if bark_tiles[i] == tile]
                if not stems:
                    continue
                trunk_mesh = combined([trunks[i] for i in stems])
                if east_grove:
                    trunk_mesh.visual.material.name = source.visual.material.name.replace("park bark", "Esplanade Drive bark")
                assign_occlusion(trunk_mesh, np.concatenate([visibility[i][1] for i in stems]))
                trunk_mesh.visual.vertex_attributes["color"] = np.concatenate([trunks[i].visual.vertex_attributes["color"] for i in stems])
                scene.add_geometry(trunk_mesh, geom_name=f"{trunk_mesh.visual.material.name} {section}")
        digest, bounds = write_tree_asset(scene, finish_materials)
        entry = stand_entry(east_grove, tree_count, digest, bounds, ref, avenue)
        entry["props"]["crownNormalMoments"] = reflectance["crownNormalMoments"]
        entries.append(entry)
    return entries


def stand_entry(east_grove, tree_count, digest, bounds, ref, avenue):
    if east_grove:
        return dict(entityId="bay.esplanade-drive-grove", regionId="marina-bay-exterior", layer="ext",
                    kind="structure", label="滨海公园 · 东侧林带", assetHash=digest, bounds=bounds,
                    material={"shading": "albedo"}, props={
                        "background": True, "surfaceRole": "landscape", "树木名录": ref["source"],
                        "crownSkylightMaterial": "Esplanade Drive layered crowns",
                        "树木依据": f"靠 Esplanade Drive 的 {tree_count} 株双翼豆与洋红风铃木。树位、树种和高度档取自 NParks 2021 名录，根部按地面定位，冠幅与偏向按 OneMap 航拍估读。",
                        "树形素材": "Poly Haven · CC0。双翼豆借用 Jacaranda Tree 的分枝，洋红风铃木借用 Island Tree 01。"})
    return dict(entityId="bay.esplanade-park-stand",regionId="marina-bay-exterior",layer="ext",kind="structure",
                label="滨海公园 · 步道与康乐通道林冠",assetHash=digest,bounds=bounds,
                material={"shading":"albedo"},props={"background":True,"surfaceRole":"landscape","树木名录":ref["source"],
                "crownSkylightMaterial":"Esplanade Park layered broadleaf canopy",
                "树木依据":"树位、树种与树高档来自 NParks 2021 名录。航拍参考树冠色差。各树枝形、冠径与档内高度为估值。",
                "林荫道":"康乐通道两侧额外 41 株雨树，树根高度取自浏览器地表。33 株树冠按 OneMap 航拍估读纵横冠幅及偏向。",
                "南侧草坪":"另有六株雨树与一株印度紫檀，树位及高度档取自名录。树冠相接的部分按航拍估读。",
                "道路位置":avenue["road"],
                "树形素材":"Poly Haven · Island Tree 01、Jacaranda Tree · CC0。雨树借用蓝花楹展开的分枝形态，按名录高度和估计冠宽拟合；其余树使用 Island Tree 01。"})


if __name__ == "__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tree",type=Path)
    parser.add_argument("spreading_tree", type=Path, help="Directory containing the 1k Jacaranda Tree glTF")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--both", action="store_true", help="Bake both neighbouring stands together")
    group.add_argument("--east-grove", action="store_true", help="Bake the separate Esplanade Drive stand")
    args = parser.parse_args()
    entries = bake_stands(args.tree, args.spreading_tree, [False, True] if args.both else [args.east_grove])
    path=ROOT/"build/streetscape.json"
    records={r["entityId"]:r for r in json.loads(path.read_text())}
    for entry in entries:
        records[entry["entityId"]] = entry
        print(entry["assetHash"])
    path.write_text(json.dumps(list(records.values()),ensure_ascii=False,indent=2)+"\n")
