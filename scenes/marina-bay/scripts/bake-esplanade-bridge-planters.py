"""Fit the flowering troughs to the sloping Esplanade Bridge footways."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from shapely.geometry import MultiPoint
from shapely.geometry.polygon import orient

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
DTYPES = {5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4", 5126: "<f4"}
WIDTH = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}


def attribute(doc, blocks, index):
    field = doc["accessors"][index]
    view = doc["bufferViews"][field["bufferView"]]
    dtype = np.dtype(DTYPES[field["componentType"]])
    width = WIDTH[field["type"]]
    return np.ndarray((field["count"], width), dtype, blocks[field["bufferView"]],
                      offset=field.get("byteOffset", 0),
                      strides=(view.get("byteStride", dtype.itemsize * width), dtype.itemsize))


def append_attribute(doc, blocks, values, component, kind, normalized=False, extrema=False):
    array = np.ascontiguousarray(values, dtype=DTYPES[component])
    field = dict(bufferView=len(blocks), componentType=component, type=kind, count=len(array))
    if normalized:
        field["normalized"] = True
    if extrema:
        field.update(min=array.min(axis=0).tolist(), max=array.max(axis=0).tolist())
    doc["bufferViews"].append({"buffer": 0, "target": 34963 if kind == "SCALAR" else 34962})
    blocks.append(array.tobytes())
    doc["accessors"].append(field)
    return len(doc["accessors"]) - 1


def footway_mesh(doc, blocks):
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        primitive = doc["meshes"][node["mesh"]]["primitives"][0]
        if doc["materials"][primitive["material"]]["name"] == "Esplanade footways":
            positions = attribute(doc, blocks, primitive["attributes"]["POSITION"])
            vertices = positions * node["scale"] + node["translation"]
            indices = attribute(doc, blocks, primitive["indices"])
            return trimesh.Trimesh(vertices, indices.reshape(-1, 3), process=False)
    raise ValueError("Missing surveyed Esplanade Bridge footways")


def add_mesh(doc, blocks, name, rings, coords, colours, material, cap_ends=True):
    vertices, triangles = [], []
    for strip in rings:
        offset = len(vertices)
        rows, width = strip.shape[:2]
        first = np.arange((rows - 1) * width).reshape(rows - 1, width)[:, :-1].ravel()
        triangles.extend(offset + first[:, None] + [0, 1, width])
        triangles.extend(offset + first[:, None] + [1, width + 1, width])
        for j in range(1, width - 1) if cap_ends else ():
            triangles.append([offset, offset + j, offset + j + 1])
            last = offset + (rows - 1) * width
            triangles.append([last, last + j + 1, last + j])
        vertices.extend(strip.reshape(-1, 3))
    mesh = trimesh.Trimesh(vertices, triangles, process=False)
    index = len(doc["meshes"])
    attrs = {}
    for semantic, values, component, kind in [
        ("POSITION", vertices, 5126, "VEC3"), ("NORMAL", mesh.vertex_normals, 5126, "VEC3"),
        ("TEXCOORD_0", np.vstack(coords), 5126, "VEC2"),
        ("COLOR_0", np.rint(255 * np.vstack(colours)).clip(0, 255), 5121, "VEC3"),
    ]:
        attrs[semantic] = append_attribute(doc, blocks, values, component, kind,
            normalized=semantic == "COLOR_0", extrema=semantic == "POSITION")
    faces = append_attribute(doc, blocks, np.asarray(triangles).ravel(), 5123, "SCALAR")
    doc["meshes"].append({"name": name, "primitives": [{"material": material, "attributes": attrs, "indices": faces}]})
    doc["scenes"][doc.get("scene", 0)]["nodes"].append(len(doc["nodes"]))
    doc["nodes"].append({"name": name, "mesh": index})


def add_plantings(doc, blocks, survey):
    walk = footway_mesh(doc, blocks)
    xz = walk.vertices[:, [0, 2]]
    _, _, axes = np.linalg.svd(xz - xz.mean(axis=0), full_matrices=False)
    direction = axes[0] * np.sign(axes[0, 1])
    along = np.array([direction[0], 0, direction[1]])
    across = np.array([-direction[1], 0, direction[0]])
    stations = np.arange(-140., 146., .34)
    # Capture the inner edge and local elevation on both sidewalks, including the approach grades.
    edges = {-1: [], 1: []}
    for station in stations:
        hits = trimesh.intersections.mesh_plane(walk, along, station * along).reshape(-1, 3)
        offsets = hits @ across
        for side in edges:
            side_hits = hits[offsets * side > 0]
            edges[side].append(side_hits[np.argmin(side_hits @ across * side)])
    troughs, shrubs = [], []
    concrete_uv, flower_uv, concrete_colours, flower_colours = [], [], [], []
    rng = np.random.default_rng(1859)
    for side, points in edges.items():
        # The outermost 2.4 m of the 3.5 m sidewalk remains available to pedestrians.
        centre = np.asarray(points) + .57 * side * across
        start = 0
        while start < len(centre) - 4:
            count = min(int(rng.integers(48, 76)), len(centre) - start)
            if count < 3:
                break
            base = centre[start:start + count]
            s = stations[start:start + count]
            trough_profile = np.array([[-.49, .03], [-.52, .40], [-.55, .46], [-.55, .51],
                                       [.55, .51], [.55, .46], [.52, .40], [.49, .03]])
            troughs.append(base[:, None] + trough_profile[None, :, :1] * across +
                           trough_profile[None, :, 1:] * np.array([0, 1, 0]))
            concrete_uv.append(np.stack(np.broadcast_arrays(s[:, None] / 3,
                                           np.linspace(0, 1, len(trough_profile))[None, :]), axis=-1).reshape(-1, 2))
            concrete_colours.append(np.tile(np.array([.67, .86, .84, 1, 1, .84, .86, .67])[:, None],
                                            (count, 3)))
            def variation(step):
                knots = np.arange(0, count + step, step)
                return np.interp(np.arange(count), knots, rng.uniform(-1, 1, len(knots)))
            width = .54 + .085 * variation(4) + .05 * variation(16)
            height = .57 + .14 * variation(3) + .11 * variation(12)
            end = np.minimum(np.arange(count), np.arange(count)[::-1])
            taper = np.clip(end / 2, 0, 1)
            width *= .70 + .30 * taper
            height *= .48 + .52 * taper
            shape = np.array([[-.73,.02],[-1,.28],[-.92,.68],[-.53,.91],[0,1],[.50,.95],[.93,.70],[1,.28],[.74,.02]])
            lateral = width[:, None] * shape[None, :, 0] + .045 * variation(6)[:, None]
            top = .46 + height[:, None] * shape[None, :, 1] + rng.uniform(-.035, .035, (count, len(shape)))
            shrubs.append(base[:, None] + lateral[:, :, None] * across + top[:, :, None] * [0,1,0])
            u = rng.random() + (s - s[0]) / 2.9
            flower_uv.append(np.stack(np.broadcast_arrays(u[:, None],np.linspace(1.7, -.45, len(shape))[None,:]), axis=-1).reshape(-1,2))
            density = .5 + .5 * variation(9)
            tint = np.stack([.72 + .28*density, .78+.17*density, .68+.28*density], axis=1)
            shade = .62 + .38 * shape[:, 1]
            flower_colours.append((tint[:, None, :] * shade[None, :, None]).reshape(-1,3))
            start += count + 1

    credit = {k: survey[k] for k in ("photograph","author","url","license","licenseUrl","modifications")}
    image_bytes = (ROOT / "references/esplanade-bridge-bougainvillea.jpg").read_bytes()
    doc["images"].append({"name":"Flowering bridge bed", "mimeType":"image/jpeg", "bufferView":len(blocks),"extras":credit})
    doc["bufferViews"].append({"buffer":0}); blocks.append(image_bytes)
    doc["textures"].append({"source":len(doc["images"])-1})
    stone = next(m for m in doc["materials"] if m["name"] == "Esplanade pier caps and parapet edge")
    stone_map = stone["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    for name, colour, texture, strips, uv, colours in [
        ("Esplanade planting troughs", [.38,.29,.25,1], stone_map, troughs, concrete_uv, concrete_colours),
        ("Esplanade flowering bougainvillea", [.89,.90,.88,1], len(doc["textures"])-1, shrubs, flower_uv, flower_colours),
    ]:
        doc["materials"].append({"name":name, "doubleSided":True, "pbrMetallicRoughness":{
            "baseColorFactor":colour, "baseColorTexture":{"index":texture}, "metallicFactor":0, "roughnessFactor":.93}})
        add_mesh(doc, blocks, name, strips, uv, colours, len(doc["materials"])-1)


def add_pier_bases(doc, blocks, survey):
    stone = next(i for i, m in enumerate(doc["materials"])
                 if m["name"] == "Esplanade pier caps and parapet edge")
    node = next(n for n in doc["nodes"] if "mesh" in n and
                doc["meshes"][n["mesh"]]["primitives"][0]["material"] == stone)
    attrs = doc["meshes"][node["mesh"]]["primitives"][0]["attributes"]
    raw = attribute(doc, blocks, attrs["POSITION"]).astype(float)
    scale, translation = np.array(node["scale"]), np.array(node["translation"])
    plane = np.asarray(survey["surfaceHeightCoefficients"])
    height = raw @ plane[:3] + plane[3]
    station = raw @ survey["channelAxis"] + survey["offset"]
    lo, hi = survey["channelSpan"]
    base = np.flatnonzero((height < -.50) & (station > lo) & (station < hi))
    base = base[np.argsort(station[base])]
    piers = np.split(base, np.flatnonzero(np.diff(station[base]) > 8) + 1)
    if len(piers) != 6:
        raise ValueError("Expected six separate immersed piers")

    rings, coords, colours = [], [], []
    for indices in piers:
        source = raw[indices] * scale + translation
        footprint = orient(MultiPoint(source[:, [0, 2]]).convex_hull, sign=1)
        # Use the same corner angles for each level so the eased noses line up.
        outline = np.array(footprint.exterior.coords[:-1])
        directions = np.roll(outline, -1, axis=0) - outline
        outward = directions[:, [1, 0]] * [1, -1]
        outward /= np.linalg.norm(outward, axis=1, keepdims=True)
        origins, normals = [], []
        for j, point in enumerate(outline):
            first = np.arctan2(*outward[j - 1, ::-1])
            sweep = (np.arctan2(*outward[j, ::-1]) - first) % (2 * np.pi)
            angles = np.linspace(first, first + sweep, max(2, int(np.ceil(sweep / .24)) + 1))
            origins.extend([point] * len(angles))
            normals.extend(np.column_stack([np.cos(angles), np.sin(angles)]))
        origins = np.array(origins + origins[:1])
        normals = np.array(normals + normals[:1])
        # The rounded toe is partly submerged. Above the water the pale
        # aggregate bevels back into the shaft, catching daylight on its ledge.
        levels = [(-.27, .60), (.05, .60), (.18, .60), (.38, .57),
                  (.54, .51), (.64, .41), (.69, .27), (.70, .01)]
        strip, uv, tint = [], [], []
        edge = origins + .60 * normals
        distance = np.r_[0., np.cumsum(np.linalg.norm(np.diff(edge, axis=0), axis=1))]
        phase = 2 * np.pi * distance / distance[-1]
        for above_water, width in levels:
            xz = origins + width * normals
            survey_xz = (xz - translation[[0, 2]]) / scale[[0, 2]]
            y = (above_water - plane[3] - survey_xz @ plane[[0, 2]]) / plane[1]
            strip.append(np.column_stack([xz[:, 0], y * scale[1] + translation[1], xz[:, 1]]))
            uv.append(np.column_stack([distance / 3., np.full(len(xz), (above_water + .6 - width) / 3.)]))
            wet = np.clip((.27 - above_water + .035*np.sin(11*phase) + .02*np.sin(19*phase)) / .22, 0, 1)
            tint.append(1 - wet[:, None] * np.array([.66, .63, .59]))
        rings.append(np.stack(strip, axis=1))
        coords.append(np.stack(uv, axis=1).reshape(-1, 2))
        colours.append(np.stack(tint, axis=1).reshape(-1, 3))
    name = "Esplanade rounded waterline plinths"
    original = doc["materials"][stone]
    doc["materials"].append({
        "name": name, "normalTexture": original["normalTexture"],
        "occlusionTexture": original["occlusionTexture"],
        "pbrMetallicRoughness": {**original["pbrMetallicRoughness"],
                                 "baseColorFactor": [.63, .57, .46, 1]},
    })
    add_mesh(doc, blocks, name, rings, coords, colours, len(doc["materials"])-1, cap_ends=False)

    # The source AO measures sky occlusion below each of the two carriageways.
    # Transfer the closest point on the original pier to the adjacent plinth.
    original_primitive = doc["meshes"][node["mesh"]]["primitives"][0]
    faces = attribute(doc, blocks, original_primitive["indices"]).reshape(-1, 3)
    ao_index = attrs["TEXCOORD_1"]
    ao = attribute(doc, blocks, ao_index).astype(float)
    if doc["accessors"][ao_index].get("normalized"):
        ao /= np.iinfo(DTYPES[doc["accessors"][ao_index]["componentType"]]).max
    physical = raw * scale + translation
    values = []
    for indices, strip in zip(piers, rings):
        keep = ((station[faces].mean(axis=1) >= station[indices].min() - .1) &
                (station[faces].mean(axis=1) <= station[indices].max() + .1) &
                (height[faces].min(axis=1) < 1.2))
        section = trimesh.Trimesh(physical, faces[keep], process=False)
        section.update_faces(section.nondegenerate_faces())
        nearest, _, face_ids = trimesh.proximity.closest_point_naive(section, strip.reshape(-1, 3))
        weight = trimesh.triangles.points_to_barycentric(section.triangles[face_ids], nearest)
        values.append(np.einsum("ni,nij->nj", weight, ao[section.faces[face_ids]]))
    primitive = doc["meshes"][-1]["primitives"][0]
    primitive["attributes"]["TEXCOORD_1"] = append_attribute(doc, blocks, np.vstack(values), 5126, "VEC2")


def bake():
    survey = json.loads((ROOT / "references/esplanade-bridge-planters.json").read_text())
    source = survey["sourceModel"]
    original = ROOT / "assets" / (source + ".glb")
    # The checked-in bridge already carries the flowering troughs. A full
    # source archive can also regenerate them from the original crossings.
    existing = original if original.is_file() else ROOT / "assets" / (survey["previousModel"] + ".glb")
    data = existing.read_bytes()
    if hashlib.sha256(data).hexdigest() != existing.stem:
        raise ValueError("Bridge source hash mismatch")
    doc, blocks = glb_blocks(data)
    if existing == original:
        add_plantings(doc, blocks, survey)
    add_pier_bases(doc, blocks, survey["pierBases"])
    raw = pack_glb(doc, blocks)
    digest = hashlib.sha256(raw).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(raw)
    catalog = ROOT / "build/streetscape.json"
    entities = json.loads(catalog.read_text())
    bridge = next(e for e in entities if e["entityId"] == "bay.esplanade-road-bridge")
    if bridge["assetHash"] not in (source, survey["previousModel"], digest):
        raise ValueError("The bridge catalog points to a different source model")
    bridge["assetHash"] = digest
    bridge["props"]["花带影像"] = "Esplanade Bridge 2016 4.jpg · Orderinchaos · CC BY-SA 4.0. Cropped and blended flower texture. " + survey["url"] + " · " + survey["licenseUrl"]
    catalog.write_text(json.dumps(entities, ensure_ascii=False, indent=2) + "\n")
    print(digest, len(raw))


if __name__ == "__main__":
    bake()
