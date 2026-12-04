"""Recover the diffuse daylight response of the two rectified civic tower facades."""
import argparse
import hashlib
import io
from pathlib import Path

import numpy as np
from PIL import Image

from facade_atlas import glb_blocks, pack_glb

MODELS = {
    'high-street': '4a4957410d0fdf7184c1d5d7023abfbaca2218c2a30b9a1d75e59ed9270883dc',
    'peninsula': 'df86fc11fde06908fe7fe698b1dadc4073b72668e45e9ef7119d9168fa69fcd3',
}


def glass_colour(raw):
    with Image.open(io.BytesIO(raw)) as image:
        rgb = np.asarray(image.convert('RGB'), dtype=np.float64) / 255
    linear = np.where(rgb <= .04045, rgb / 12.92, ((rgb + .055) / 1.055) ** 2.4)
    # Fade the captured blue sky out of the diffuse response of the glass.
    # Straight neutral joints and the variation among panes come from the original atlas.
    blue = np.clip((rgb[:, :, 2] - rgb[:, :, 0] - .025) / .13, 0, 1)
    coverage = (blue * blue * (3 - 2 * blue))[..., None]
    linear *= .80 + coverage * (np.array([.38, .31, .30]) - .80)
    encoded = np.where(linear <= .0031308, 12.92 * linear, 1.055 * linear ** (1 / 2.4) - .055)
    out = io.BytesIO()
    Image.fromarray(np.uint8(np.rint(255 * encoded))).save(out, 'PNG', optimize=True)
    return out.getvalue()


def bake(name, source_dir, output):
    digest = MODELS[name]
    raw = (source_dir / (digest + '.glb')).read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f'Unexpected {name} tower asset')
    doc, blocks = glb_blocks(raw)
    materials = {m['name']: m for m in doc['materials']}
    facade = materials['Photographed facade']['pbrMetallicRoughness']
    if name == 'high-street':
        texture = doc['textures'][facade['baseColorTexture']['index']]
        image = doc['images'][texture['source']]
        view = image['bufferView']
        blocks[view] = glass_colour(blocks[view])
        image['mimeType'] = 'image/png'
    else:
        # The warm concrete facade includes dark recesses in its colour texture.
        facade['baseColorFactor'] = [.68, .68, .68, 1.]
    piers = materials['Perimeter piers']['pbrMetallicRoughness']
    piers['baseColorFactor'] = [.62, .615, .595, 1.]
    result = pack_glb(doc, blocks)
    digest = hashlib.sha256(result).hexdigest()
    (output / (digest + '.glb')).write_bytes(result)
    print(name, digest)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    assets = Path(__file__).resolve().parents[1] / 'assets'
    parser.add_argument('--sources', type=Path, default=assets)
    parser.add_argument('--output', type=Path, default=assets)
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    for building in MODELS:
        bake(building, args.sources, args.output)
