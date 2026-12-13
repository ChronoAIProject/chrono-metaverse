"""Restore shadow detail and a live sky reflection on the sloped waterfront glazing."""
import argparse
import copy
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

from facade_atlas import accessor, glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]


def glass_atlas(encoded, survey, regions):
    with Image.open(io.BytesIO(encoded)) as image:
        rgb = np.asarray(image.convert("RGB"), dtype=np.float32) / 255
        linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
        luma = linear @ np.array([.2126, .7152, .0722], dtype=np.float32)
        shadow = 1 - np.clip(luma / survey["highlightPivot"], 0, 1)
        gain = np.exp2(survey["shadowStops"] * shadow ** 2)
        # The survey photograph contains deep blue reflections. Preserve their luminance
        # and the measured mullion pattern as daylight takes over the darkest panes.
        desaturate = (survey["shadowDesaturation"] * shadow ** 2)[..., None]
        lit = gain[..., None] * (linear * (1 - desaturate) + luma[..., None] * desaturate)
        rgb = np.where(lit <= .0031308, 12.92 * lit, 1.055 * np.maximum(lit, 0) ** (1/2.4) - .055)
        out = Image.fromarray(np.uint8(np.clip(np.rint(rgb * 255), 0, 255)))
        if "A" in image.getbands():
            out.putalpha(image.getchannel("A"))
        masks = [Image.new("L", image.size), Image.new("L", image.size)]
        for selected, triangles in enumerate(regions):
            draw = ImageDraw.Draw(masks[selected])
            for uv in triangles:
                draw.polygon([tuple(point) for point in uv * image.size], fill=255)
        # Extend the glaze into its mip gutter while protecting neighbouring roof UVs.
        glass = np.asarray(masks[1].filter(ImageFilter.MaxFilter(5))) > 0
        protected = np.asarray(masks[0].filter(ImageFilter.MaxFilter(3))) > 0
        mask = Image.fromarray(np.uint8(glass & ~protected) * 255)
        merged = Image.composite(out, image, mask)
        stream = io.BytesIO()
        merged.save(stream, format="PNG", optimize=True)
        return stream.getvalue()


def bake(raw, survey):
    if hashlib.sha256(raw).hexdigest() != survey["source"]:
        raise ValueError("Expected the surveyed North Crystal Pavilion")
    doc, blocks = glb_blocks(raw)
    json_size = int.from_bytes(raw[12:16], "little")
    binary = raw[28 + json_size:]
    original = doc["materials"][0]
    assert len(doc["materials"]) == 1 and original["name"] == survey["sourceMaterial"]
    glass = copy.deepcopy(original)
    glass["name"] = survey["material"]
    finish = glass["pbrMetallicRoughness"]
    original_texture = doc["textures"][finish["baseColorTexture"]["index"]]
    photo = doc["images"][original_texture["source"]]
    regions = [[], []]
    finish.update(roughnessFactor=survey["roughness"], metallicFactor=survey["metalness"])
    doc["materials"].append(glass)

    def index_set(indices, prototype):
        view = len(blocks)
        block = indices.tobytes()
        blocks.append(block)
        doc["bufferViews"].append({"buffer": 0, "byteLength": len(block), "target": 34963})
        doc["accessors"].append({"bufferView": view, "componentType": prototype["componentType"],
                                 "count": indices.size, "type": "SCALAR",
                                 "min": [int(indices.min())], "max": [int(indices.max())]})
        return len(doc["accessors"]) - 1

    glazed = 0
    for mesh in doc["meshes"]:
        pieces = []
        for primitive in mesh["primitives"]:
            index = primitive["indices"]
            triangles = accessor(doc, binary, index).reshape(-1, 3)
            positions = accessor(doc, binary, primitive["attributes"]["POSITION"])[triangles]
            normal = np.cross(positions[:, 1] - positions[:, 0], positions[:, 2] - positions[:, 0])
            vertical = abs(normal[:, 1]) / np.maximum(np.linalg.norm(normal, axis=1), 1e-8)
            mask = (vertical < .60) & (positions[:, :, 1].mean(axis=1) > 1.0)
            if "TEXCOORD_0" in primitive["attributes"]:
                uv = accessor(doc, binary, primitive["attributes"]["TEXCOORD_0"])[triangles]
                regions[0].extend(uv[~mask])
                regions[1].extend(uv[mask])
            glazed += int(mask.sum())
            if not mask.any():
                pieces.append(primitive)
                continue
            for subset, material in [(triangles[~mask], 0), (triangles[mask], 1)]:
                if len(subset):
                    pieces.append({**primitive, "material": material,
                                   "indices": index_set(subset, doc["accessors"][index])})
        mesh["primitives"] = pieces
    if not glazed:
        raise ValueError("No sloped window belt was selected")
    view = photo["bufferView"]
    blocks[view] = glass_atlas(blocks[view], survey, regions)
    return pack_glb(doc, blocks), glazed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--survey", type=Path, required=True)
    parser.add_argument("--sources", type=Path, default=ROOT / "assets")
    parser.add_argument("--output", type=Path, default=ROOT / "assets")
    args = parser.parse_args()
    survey = json.loads(args.survey.read_text())
    raw, count = bake((args.sources / (survey["source"] + ".glb")).read_bytes(), survey)
    digest = hashlib.sha256(raw).hexdigest()
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / (digest + ".glb")).write_bytes(raw)
    print(digest, count, "glazing triangles")
