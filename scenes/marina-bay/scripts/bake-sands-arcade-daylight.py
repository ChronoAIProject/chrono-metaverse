"""Rebuild the Shoppes arcade's sunny waterfront glazing and satin sunshades."""
import argparse
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image

from facade_atlas import glb_blocks, pack_glb

ROOT = Path(__file__).resolve().parents[1]
SURVEY = ROOT / 'references/sands-daylight'


def gallery_daylight(colour, roughness, sky_colour):
    """Estimate the daylight visible through the gallery at each floor opening."""
    srgb = np.asarray(colour.convert('RGB')) / 255
    linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055) ** 2.4)
    rough = np.asarray(roughness.convert('RGB'))[:, :, 1] / 255
    pane = np.clip((.64 - rough) / .28, 0, 1)
    height = 24 * (1 - (np.arange(len(linear)) + .5) / len(linear))
    floors = np.array([0., 7.6, 13.4, 19.2, 25.])
    level = np.searchsorted(floors, height, side='right') - 1
    opening = (height - floors[level]) / (floors[level + 1] - floors[level])
    reveal = 1 - np.exp(-np.minimum(opening, 1 - opening) * 12)
    weights = np.array([.2126, .7152, .0722])
    room = np.clip((linear @ weights) / .037, .17, 1.35) * (.35 + .65 * reveal[:, None])
    tint = np.array(sky_colour)
    tint /= tint @ weights
    # Effective interior return under the canopy, estimated for this scene's daylight.
    bounce = room[..., None] * pane[..., None] * .11 * np.array([.96, .91, .82]) * (.8 + .2 * tint)
    rgb = np.clip(linear + bounce, 0, 1)
    result = np.where(rgb < .0031308, 12.92 * rgb, 1.055 * rgb ** (1 / 2.4) - .055)
    return Image.fromarray(np.uint8(np.rint(255 * result)))


def bake(source, output):
    capture = json.loads((SURVEY / 'arcade-capture.json').read_text())
    raw = source.read_bytes()
    if hashlib.sha256(raw).hexdigest() != capture['source']:
        raise ValueError('Expected the Shoppes mesh with its curved glazing and filtered canopy')
    doc, blocks = glb_blocks(raw)
    materials = {m['name']: m for m in doc['materials']}

    def image_view(reference):
        image = doc['textures'][reference['index']]['source']
        return doc['images'][image]['bufferView']

    glass = materials['North waterfront curved glazing']
    canopy = materials['Sands curved sunshade filtered blades']
    for material, filename in [(glass, 'arcade-glass-radiance.png'), (canopy, 'arcade-canopy-radiance.png')]:
        if material['extras']['reflectionLevels'] != capture['reflectionLevels']:
            raise ValueError('Reflection station heights changed')
        blocks[image_view(material['emissiveTexture'])] = (SURVEY / filename).read_bytes()
    pbr = glass['pbrMetallicRoughness']
    view = image_view(pbr['baseColorTexture'])
    with Image.open(io.BytesIO(blocks[view])) as colour, Image.open(
        io.BytesIO(blocks[image_view(pbr['metallicRoughnessTexture'])])
    ) as roughness:
        image = gallery_daylight(colour, roughness, capture['skyColor'])
    encoded = io.BytesIO()
    image.save(encoded, 'JPEG', quality=95, subsampling=0)
    blocks[view] = encoded.getvalue()
    result = pack_glb(doc, blocks)
    digest = hashlib.sha256(result).hexdigest()
    if digest != capture['output']:
        raise ValueError(f'Unexpected arcade asset {digest}')
    output.mkdir(parents=True, exist_ok=True)
    (output / (digest + '.glb')).write_bytes(result)
    print(digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--output', type=Path, default=ROOT / 'assets')
    args = parser.parse_args()
    bake(args.source, args.output)
