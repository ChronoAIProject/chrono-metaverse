"""Give the surveyed exterior arches their paint while preserving the indexed OneMap mesh."""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt, gaussian_filter

from facade_atlas import accessor, glb_blocks, replace_atlas

ROOT = Path(__file__).resolve().parents[1]


def balance_glazing(image, exposure):
    # Daylight photos show a warmer middle tone on both roofs. Preserve the atlas endpoints.
    srgb = np.asarray(image.convert("RGB"), dtype=np.float64) / 255
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    gain = np.array([2.0, 1.48, 1.0])
    adjusted = gain * linear / (1 + (gain - 1) * linear)
    # The aerial atlases cover both roofs in the same geographic orientation.
    # Attenuate the exposed bank-facing side before mip generation.
    u = (np.arange(image.width, dtype=np.float64) + 0.5) / image.width
    t = np.clip((u - exposure["startU"]) / (exposure["endU"] - exposure["startU"]), 0, 1)
    adjusted *= np.exp2(exposure["eastSideEV"] * t * t * (3 - 2 * t))[None, :, None]
    encoded = np.where(adjusted <= .0031308, adjusted * 12.92, 1.055 * adjusted ** (1 / 2.4) - .055)
    return Image.fromarray(np.rint(encoded * 255).astype(np.uint8))



def roof_detail(base, photograph, arch_uv):
    """Restore native pane detail and let the surveyed steel draw its own silhouette."""
    width, height = photograph.size
    if (width, height) != (4 * base.width, 4 * base.height):
        raise ValueError("The roof photograph must cover the original UV extent at zoom 20")
    photo = np.asarray(photograph.convert("RGB"), dtype=np.float32)
    enlarged = base.convert("RGB").resize(photograph.size, Image.Resampling.BICUBIC)
    old = np.asarray(enlarged, dtype=np.float32)
    # Transfer the existing broad exposure and retain detail within that spatial band.
    radius = (9, 9, 0)
    photo = (photo + 4) * (gaussian_filter(old, radius) + 4) / (gaussian_filter(photo, radius) + 4) - 4

    footprint = Image.new("L", photograph.size)
    draw = ImageDraw.Draw(footprint)
    for triangle in arch_uv * [width, height]:
        draw.polygon([tuple(vertex) for vertex in triangle], fill=255)
    distance = distance_transform_edt(np.asarray(footprint) == 0)
    nearest = distance_transform_edt(distance < 5, return_indices=True, return_distances=False)
    glass = gaussian_filter(photo[tuple(nearest)], (1.5, 1.5, 0))
    excess = (photo - glass) @ np.array([.2126, .7152, .0722])
    # Feather only the bright photographed arch; dark glass is still valid at its edge.
    weight = np.clip((excess - 3) / 24, 0, 1) * np.clip(1 - distance / 5, 0, 1)
    return Image.fromarray(np.rint(photo + weight[:, :, None] * (glass - photo)).clip(0, 255).astype(np.uint8))

def bake():
    survey = json.loads((ROOT / "references/garden-conservatory-arches.json").read_text())
    source = survey["sourceAssetHash"]
    raw = (ROOT / "assets" / f"{source}.glb").read_bytes()
    if hashlib.sha256(raw).hexdigest() != source:
        raise ValueError("Survey face ranges require the recorded source model")
    # Repack images before splitting the index buffer into overlapping views for steel and glass.
    # The two original measured meshes each have one colour atlas.
    def edit_glass(image):
        return balance_glazing(image, survey["glazingExposure"])

    for image_index in (0, 1):
        raw = replace_atlas(raw, edit_glass, image_index=image_index, keep_encoding=True)
    # Read the original tightly packed geometry before splitting its index views.
    doc, _ = glb_blocks(raw)
    binary = raw[28 + struct.unpack_from("<I", raw, 12)[0]:]
    for mesh in doc["meshes"]:
        name = mesh["name"]
        primitive, = mesh["primitives"]
        surface = doc["materials"][primitive["material"]]["pbrMetallicRoughness"]
        image_index = doc["textures"][surface["baseColorTexture"]["index"]]["source"]
        uv = accessor(doc, binary, primitive["attributes"]["TEXCOORD_0"])
        faces = accessor(doc, binary, primitive["indices"]).reshape(-1, 3)
        arches = np.concatenate([faces[start:start+count] for start, count in survey["faceRanges"][name]])
        photograph = ROOT / "references/conservatory-roofs" / survey["roofOrthophotos"][name]["image"]
        with Image.open(photograph) as image:
            def restore_detail(base):
                return roof_detail(base, image, uv[arches])
            raw = replace_atlas(raw, restore_detail, image_index=image_index, jpeg_quality=93)
    header_size = struct.unpack_from("<I", raw, 12)[0]
    model = json.loads(raw[20:20 + header_size])
    binary = bytearray(raw[28 + header_size:])
    coating = dict(survey["coating"])
    material = {"name": coating.pop("name"), "doubleSided": True, "pbrMetallicRoughness": coating}
    # The aerial photographs already include reflected daylight on the glass.
    glass_gain = round(2 ** survey["glazingExposure"]["baseColorEV"], 8)
    for glazing in model["materials"]:
        glazing["pbrMetallicRoughness"]["baseColorFactor"] = [glass_gain] * 3 + [1.0]

    paint = len(model["materials"])
    model["materials"].append(material)

    for mesh in model["meshes"]:
        primitive, = mesh["primitives"]
        index_accessor = model["accessors"][primitive["indices"]]
        view = model["bufferViews"][index_accessor["bufferView"]]
        if index_accessor["componentType"] != 5125 or index_accessor["count"] % 3 or "byteStride" in view:
            raise ValueError("Expected tightly packed indexed triangles")
        offset = view.get("byteOffset", 0) + index_accessor.get("byteOffset", 0)
        count = index_accessor["count"] // 3
        faces = list(struct.iter_unpack("<3I", binary[offset:offset + count * 12]))
        arch = bytearray(count)
        for start, length in survey["faceRanges"][mesh["name"]]:
            if start < 0 or length <= 0 or start + length > count or any(arch[start:start + length]):
                raise ValueError("Invalid arch range")
            arch[start:start + length] = bytes([1]) * length
        mesh["primitives"] = []
        for kind, index in enumerate((primitive["material"], paint)):
            subset = [face for face, selection in zip(faces, arch) if selection == kind]
            payload = b"".join(struct.pack("<3I", *face) for face in subset)
            model["bufferViews"].append({"buffer": 0, "byteOffset": offset,
                                         "byteLength": len(payload), "target": 34963})
            binary[offset:offset + len(payload)] = payload
            offset += len(payload)
            model["accessors"].append({"componentType": 5125, "type": "SCALAR",
                                       "bufferView": len(model["bufferViews"]) - 1, "count": 3 * len(subset),
                                       "min": [min(map(min, subset))], "max": [max(map(max, subset))]})
            mesh["primitives"].append({**primitive, "indices": len(model["accessors"]) - 1, "material": index})

    header = json.dumps(model, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    result = (struct.pack("<4sII", b"glTF", 2, 28 + len(header) + len(binary)) +
              struct.pack("<I4s", len(header), b"JSON") + header +
              struct.pack("<I4s", len(binary), b"BIN\0") + binary)
    digest = hashlib.sha256(result).hexdigest()
    (ROOT / "assets" / f"{digest}.glb").write_bytes(result)
    return digest


if __name__ == "__main__":
    print(bake())
