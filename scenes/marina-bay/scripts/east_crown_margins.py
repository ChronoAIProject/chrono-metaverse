"""Fit the neighbouring park's scanned tree to exposed peaks of the Bay East survey."""
from copy import deepcopy

import numpy as np
from scipy.spatial import cKDTree

from facade_atlas import glb_blocks, pack_glb


def margin_trees(points, colors):
    xz = points[:, [0, 2]]
    elevations = points[:, 1]
    samples = cKDTree(xz)
    rim = cKDTree(xz[elevations <= 1.7])
    edge_distance, _ = rim.query(xz)
    occupied = np.zeros(len(points), dtype=bool)
    trees = []
    for i in np.argsort(-elevations, kind="stable"):
        top = elevations[i]
        if top < 5.5:
            break
        if occupied[i]:
            continue
        radius = max(3.0, .44 * top)
        occupied[samples.query_ball_point(xz[i], 2.05 * radius)] = True
        if edge_distance[i] > 1.55 * radius:
            continue
        nearby = samples.query_ball_point(xz[i], .9 * top)
        # Estimate the foot from the bottom of the adjacent survey skirt.
        ground = max(0., max(.4, min(elevations[nearby])) - .5)
        crown_cells = np.count_nonzero(elevations[nearby] > .55 * top)
        radius = np.clip(np.sqrt(crown_cells * 1.95**2 / np.pi), .28 * top, .66 * top)
        trees.append((float(xz[i, 0]), float(xz[i, 1]), float(top - ground),
                      float(radius), float(ground), colors[i, :3].tolist()))
    return trees


def scanned_tree(stand, buffers, mesh_index):
    primitive = stand["meshes"][mesh_index]["primitives"][0]
    node = next(n for n in stand["nodes"] if n.get("mesh") == mesh_index)

    def read(index, width):
        accessor = stand["accessors"][index]
        view = stand["bufferViews"][accessor["bufferView"]]
        dtype = np.dtype({5121: "u1", 5122: "<i2", 5123: "<u2", 5125: "<u4",
                          5126: "<f4"}[accessor["componentType"]])
        data = np.ndarray((accessor["count"], width), dtype, buffers[accessor["bufferView"]],
                          accessor.get("byteOffset", 0),
                          strides=(view.get("byteStride", width * dtype.itemsize), dtype.itemsize))
        if accessor.get("normalized"):
            return np.maximum(-1, data.astype(float) / np.iinfo(dtype).max)
        return data

    attrs = primitive["attributes"]
    pos = read(attrs["POSITION"], 3) * node["scale"] + node["translation"]
    return (pos, read(attrs["NORMAL"], 3), read(attrs["TEXCOORD_0"], 2),
            read(attrs["COLOR_0"], 4), read(primitive["indices"], 1).ravel(), primitive["material"])


def append_margin_trees(envelope_bytes, stand_bytes, points, colors):
    doc, buffers = glb_blocks(envelope_bytes)
    stand, source_buffers = glb_blocks(stand_bytes)
    # In this content-addressed stand, primitives 6 and 7 form one complete tree.
    tree = [scanned_tree(stand, source_buffers, index) for index in (6, 7)]
    span = np.vstack([part[0] for part in tree])
    low, high = span.min(0), span.max(0)
    foot = (high + low) * .5
    foot[1] = low[1]
    trees = margin_trees(points, colors)
    if not trees:
        return envelope_bytes
    median = np.median([t[-1] for t in trees], axis=0)
    extent = doc["accessors"][doc["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
    xmin, _, zmin = extent["min"]
    xmax, _, zmax = extent["max"]

    def add_view(data):
        buffers.append(data)
        doc["bufferViews"].append(dict(buffer=0, byteLength=len(data)))
        return len(buffers) - 1

    def attribute(values, kind, component, dtype):
        field = dict(bufferView=add_view(np.ascontiguousarray(values, dtype).tobytes()),
                     componentType=component, count=len(values), type=kind)
        if kind == "VEC3":
            field.update(min=values.min(0).tolist(), max=values.max(0).tolist())
        if dtype == "u1":
            field["normalized"] = True
        doc["accessors"].append(field)
        return len(doc["accessors"]) - 1

    for positions, normals, uv, tint, faces, mat_id in tree:
        material = deepcopy(stand["materials"][mat_id])
        color_map = material["pbrMetallicRoughness"]["baseColorTexture"]
        maps = [color_map]
        if "occlusionTexture" in material:
            maps.append(material["occlusionTexture"])
        transform = color_map["extensions"]["KHR_texture_transform"]
        for texture in maps:
            image = stand["images"][stand["textures"][texture["index"]]["source"]]
            doc["images"].append(dict(mimeType=image["mimeType"],
                                      bufferView=add_view(source_buffers[image["bufferView"]])))
            doc["textures"].append(dict(source=len(doc["images"]) - 1))
            texture["index"] = len(doc["textures"]) - 1
            assert texture.pop("extensions")["KHR_texture_transform"] == transform
        uv = uv * transform.get("scale", [1, 1]) + transform.get("offset", [0, 0])
        vertices, directions, shades, triangles = [], [], [], []
        for i, (x, z, height, radius, ground, tone) in enumerate(trees):
            if x - radius < xmin or x + radius > xmax or z - radius < zmin or z + radius > zmax:
                continue
            yaw = i * 2.399963
            c, s = np.cos(yaw), np.sin(yaw)
            rotation = np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])
            scale = np.array([2 * radius, height, 2 * radius]) / (high - low)
            triangles.append(faces.astype("u4") + len(vertices) * len(positions))
            vertices.append(((positions - foot) * scale) @ rotation.T + [x, ground, z])
            normal = (normals / scale) @ rotation.T
            directions.append(normal / np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9))
            color = tint.copy()
            if mat_id == 0:
                color[:, :3] *= np.clip((np.array(tone) / median)**.65, .70, 1.22)
            shades.append(color)
        if not vertices:
            continue
        attrs = dict(POSITION=attribute(np.concatenate(vertices), "VEC3", 5126, "<f4"),
                     NORMAL=attribute(np.concatenate(directions), "VEC3", 5126, "<f4"),
                     TEXCOORD_0=attribute(np.tile(uv, (len(vertices), 1)), "VEC2", 5126, "<f4"),
                     COLOR_0=attribute(np.rint(np.clip(np.concatenate(shades), 0, 1) * 255), "VEC4", 5121, "u1"))
        idx = np.concatenate(triangles)
        component, dtype = (5123, "<u2") if idx.max() < 65535 else (5125, "<u4")
        doc["materials"].append(material)
        doc["meshes"][0]["primitives"].append(dict(attributes=attrs, indices=attribute(idx, "SCALAR", component, dtype),
                                                   material=len(doc["materials"]) - 1))
    return pack_glb(doc, buffers)
