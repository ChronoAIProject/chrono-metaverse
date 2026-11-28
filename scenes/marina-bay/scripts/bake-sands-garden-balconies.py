"""Calibrate the three garden-facing balcony facades in the existing SLA colour atlas."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, JpegImagePlugin

from facade_atlas import accessor, glb_blocks, pack_glb


ROOT = Path(__file__).resolve().parents[1]
SURVEY = ROOT / "references/sands-daylight/garden-balconies.json"


def bake(source, record, response):
    if hashlib.sha256(source).hexdigest() != record["source"]:
        raise ValueError(f"Unexpected source for {record['entityId']}")
    doc, blocks = glb_blocks(source)
    # GLB binary chunks may have up to three bytes of trailing alignment.
    binary = source[28 + int.from_bytes(source[12:16], "little"):]
    material_id, = [i for i, material in enumerate(doc["materials"]) if material["name"] == record["shellMaterial"]]
    texture_id = doc["materials"][material_id]["pbrMetallicRoughness"]["baseColorTexture"]["index"]
    image_id = doc["textures"][texture_id]["source"]
    view = doc["images"][image_id]["bufferView"]
    image = Image.open(io.BytesIO(blocks[view]))
    target = Image.new("L", image.size)
    protected = Image.new("L", image.size)
    paint, protect = ImageDraw.Draw(target), ImageDraw.Draw(protected)
    for mesh in doc["meshes"]:
        for primitive in mesh["primitives"]:
            material = primitive.get("material")
            if material is None:
                continue
            texture = doc["materials"][material].get("pbrMetallicRoughness", {}).get("baseColorTexture")
            if not texture or doc["textures"][texture["index"]]["source"] != image_id:
                continue
            attributes = primitive["attributes"]
            coords = accessor(doc, binary, attributes["TEXCOORD_0"]) * image.size
            indices = accessor(doc, binary, primitive["indices"]).reshape(-1, 3)
            selected = np.zeros(len(indices), dtype=bool)
            if material == material_id:
                positions = accessor(doc, binary, attributes["POSITION"])[indices]
                normals = accessor(doc, binary, attributes["NORMAL"])[indices].mean(axis=1)
                normals /= np.maximum(np.linalg.norm(normals, axis=1)[:, None], 1e-9)
                center = positions.mean(axis=1)
                # The SLA models share local orientation. Use each tower's measured balcony span.
                z_min, z_max = record["localBalconyZ"]
                selected = ((normals[:, 0] < -.68) & (abs(normals[:, 1]) < .6)
                            & (center[:, 1] < record["localBalconyTop"])
                            & (center[:, 2] >= z_min) & (center[:, 2] <= z_max))
            for face, balcony in zip(indices, selected, strict=True):
                drawer = paint if balcony else protect
                drawer.polygon([tuple(p) for p in coords[face]], fill=255)
    selected = (np.asarray(target.filter(ImageFilter.MaxFilter(3))) > 0) & (np.asarray(protected) == 0)
    if not selected.any():
        raise ValueError(f"Empty balcony atlas region for {record['entityId']}")
    pixels = np.asarray(image.convert("RGB")).copy()
    srgb = pixels[selected] / 255.0
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    low, high = response["luminanceRange"]
    t = np.clip((linear @ [.2126, .7152, .0722] - low) / (high - low), 0, 1)
    dark, light = response["reflectanceScale"]
    linear *= (dark + (light - dark) * t * t * (3 - 2 * t))[:, None]
    corrected = np.where(linear <= .0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - .055)
    pixels[selected] = np.uint8(np.rint(255 * np.clip(corrected, 0, 1)))
    encoded = io.BytesIO()
    settings = {"qtables": image.quantization, "subsampling": JpegImagePlugin.get_sampling(image)} if image.format == "JPEG" else {}
    Image.fromarray(pixels).save(encoded, image.format, optimize=True, **settings)
    blocks[view] = encoded.getvalue()
    return pack_glb(doc, blocks)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sources", type=Path, default=ROOT / "assets")
    parser.add_argument("--output", type=Path, default=ROOT / "assets")
    args = parser.parse_args()
    args.output.mkdir(exist_ok=True, parents=True)
    survey = json.loads(SURVEY.read_bytes())
    for building in survey["buildings"]:
        raw = (args.sources / (building["source"] + ".glb")).read_bytes()
        result = bake(raw, building, survey["response"])
        digest = hashlib.sha256(result).hexdigest()
        (args.output / (digest + ".glb")).write_bytes(result)
        print(building["entityId"], digest)
