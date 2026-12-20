"""Rebuild the scanned branch junctions for the two Esplanade rain-tree stands."""
import hashlib
import json

import numpy as np
import trimesh
from PIL import Image
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

from facade_atlas import glb_blocks, pack_glb
from fullerton_shrubs import combined
from scanned_canopy import ROOT, write_tree_asset

SURVEY = ROOT / "references/park-lateral-branches"


def apply_junction_shading(raw, colors, sky_uv, registration):
    """Apply the registered stem samples to gltfpack's indexed vertex order."""
    doc, blocks = glb_blocks(raw)
    mesh, = doc["meshes"]
    primitive, = mesh["primitives"]
    # Tint and visibility samples are indexed by the placed vertex and its bark UV.
    packed = hashlib.sha256()
    for name in ("POSITION", "TEXCOORD_0"):
        field = doc["accessors"][primitive["attributes"][name]]
        packed.update(blocks[field["bufferView"]])
    if packed.hexdigest() != registration:
        raise ValueError("Branch vertex order or UV changed. Resample the trunk tint and sky visibility.")
    material = doc["materials"][primitive["material"]]
    field = doc["accessors"][primitive["attributes"]["COLOR_0"]]
    if field["componentType"] != 5121 or colors.shape != (field["count"], 4):
        raise ValueError("The bark tint samples must match the packed branch vertices")
    view = doc["bufferViews"][field["bufferView"]]
    buffer = bytearray(blocks[field["bufferView"]])
    np.ndarray(colors.shape, np.uint8, buffer, offset=field.get("byteOffset", 0),
               strides=(view.get("byteStride", 4), 1))[:] = colors
    blocks[field["bufferView"]] = bytes(buffer)

    ramp_view = len(blocks)
    ramp = (SURVEY / "visibility.png").read_bytes()
    doc["bufferViews"].append(dict(buffer=0, byteLength=len(ramp)))
    blocks.append(ramp)
    texture = len(doc["textures"])
    doc["textures"].append({"source": len(doc["images"])})
    doc["images"].append(dict(bufferView=ramp_view, mimeType="image/png"))

    if sky_uv.shape != (field["count"], 2):
        raise ValueError("Each branch vertex needs a sky visibility sample")
    uv_view = len(blocks)
    blocks.append(sky_uv.astype("<u2", copy=False).tobytes())
    doc["bufferViews"].append(dict(buffer=0, byteLength=sky_uv.nbytes, target=34962))
    primitive["attributes"]["TEXCOORD_1"] = len(doc["accessors"])
    doc["accessors"].append(dict(bufferView=uv_view, componentType=5123, normalized=True,
                                 count=len(sky_uv), type="VEC2"))
    material["occlusionTexture"] = {"index": texture, "texCoord": 1}
    return pack_glb(doc, blocks)


def bake_stand(data, stand, paint):
    group = stand["group"]
    branches = []
    source_position, source_normal = data["positions"], data["normals"]
    faces, uv = data["faces"], data["uv"]
    for transform, ground in zip(data[group + "_transforms"], data[group + "_ground"], strict=True):
        positions = source_position @ transform.T + ground
        normals = source_normal @ np.linalg.inv(transform)
        normals /= np.linalg.norm(normals, axis=1, keepdims=True)
        mesh = trimesh.Trimesh(positions, faces, vertex_normals=normals,
                               visual=TextureVisuals(uv=uv, material=paint), process=False)
        mesh.visual.vertex_attributes["color"] = np.tile([175, 175, 175, 255], (len(positions), 1)).astype(np.uint8)
        branches.append(mesh)

    batch = combined(branches)
    batch.visual.material.name = stand["material"]
    batch.visual.vertex_attributes["color"] = np.concatenate(
        [mesh.visual.vertex_attributes["color"] for mesh in branches])
    digest, bounds = write_tree_asset(trimesh.Scene(batch), copyright="Poly Haven · Jacaranda Tree · CC0")
    assets = ROOT / "assets"
    raw = apply_junction_shading((assets / (digest + ".glb")).read_bytes(),
                                 data[group + "_color"], data[group + "_sky_uv"], stand["vertexRegistration"])
    digest = hashlib.sha256(raw).hexdigest()
    (assets / (digest + ".glb")).write_bytes(raw)
    return dict(entityId=stand["entityId"], label=stand["label"], kind="structure",
                regionId="marina-bay-exterior", layer="ext", assetHash=digest, bounds=bounds,
                material={"shading": "albedo"}, props={
                    "background": True, "surfaceRole": "landscape",
                    "树形素材": "Poly Haven · Jacaranda Tree · CC0。按园区树位、冠幅和朝向配准原扫描的侧枝。"})


def bake():
    survey = json.loads((SURVEY / "source.json").read_text())
    with Image.open(SURVEY / "bark.png") as image:
        bark = image.convert("RGB")
    bark.format = "PNG"
    paint = PBRMaterial(name="Rain tree lateral branch bark", baseColorTexture=bark,
                        roughnessFactor=.96, metallicFactor=0)
    (ROOT / "assets").mkdir(exist_ok=True)
    with np.load(SURVEY / "branches.npz") as data:
        entries = [bake_stand(data, stand, paint) for stand in survey["stands"]]
    catalog = ROOT / "build/streetscape.json"
    records = {entry["entityId"]: entry for entry in json.loads(catalog.read_text())}
    for entry in entries:
        records[entry["entityId"]] = entry
        print(entry["assetHash"])
    catalog.write_text(json.dumps(list(records.values()), ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    bake()
