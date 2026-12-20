"""Calibrate the museum shell's baked skylight visibility for the sunny waterfront."""
import argparse
import hashlib
import io
from pathlib import Path

from PIL import Image

from facade_atlas import glb_blocks, pack_glb

SOURCE = '318c9191207f44d61a85912cc754b731606ef049b56825cb22a037535adda9c3'
SHELL = 'ArtScience Museum fibre-reinforced cladding'
ASSETS = Path(__file__).resolve().parents[1] / 'assets'


def bake(raw):
    if hashlib.sha256(raw).hexdigest() != SOURCE:
        raise ValueError('Expected the museum with its calibrated podium')
    doc, blocks = glb_blocks(raw)
    shell = next(material for material in doc['materials'] if material.get('name') == SHELL)
    occlusion = shell['occlusionTexture']
    texture = doc['textures'][occlusion['index']]
    image = doc['images'][texture['source']]
    view = image['bufferView']
    with Image.open(io.BytesIO(blocks[view])) as ramp:
        if ramp.mode != 'L' or ramp.size != (256, 1) or ramp.tobytes() != bytes(range(256)):
            raise ValueError('Expected the linear sky visibility ramp')
        # The second UV set stores how much light reaches each part of the shell.
        # Preserve full sky visibility at the tips and deepen the shaded folds.
        values = [max(0, round(255 - 1.95 * (255 - v))) for v in range(256)]
        out = io.BytesIO()
        ramp.point(values).save(out, format='PNG')
    blocks[view] = out.getvalue()
    shell['pbrMetallicRoughness']['baseColorFactor'] = [.55, .57, .59, 1]
    return pack_glb(doc, blocks)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--assets', type=Path, default=ASSETS)
    args = parser.parse_args()
    data = bake((args.assets / (SOURCE + '.glb')).read_bytes())
    digest = hashlib.sha256(data).hexdigest()
    (args.assets / (digest + '.glb')).write_bytes(data)
    print(digest)
