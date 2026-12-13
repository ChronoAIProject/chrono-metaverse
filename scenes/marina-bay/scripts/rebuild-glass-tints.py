"""Set the calibrated daylight response of facade glazing."""
import argparse
import hashlib
import json
from pathlib import Path
import struct

ROOT = Path(__file__).resolve().parents[1]


def tint_glass(raw, row):
    if hashlib.sha256(raw).hexdigest() != row['source']:
        raise ValueError(f"Unexpected source for {row['label']}")
    size = struct.unpack_from('<I', raw, 12)[0]
    doc = json.loads(raw[20:20 + size])
    [material] = [m for m in doc['materials'] if m.get('name') == row['material']]
    pbr = material['pbrMetallicRoughness']
    before, after = row['before'], row['after']
    # Earlier surveys store the linear tint directly.
    if isinstance(before, list):
        before, after = {'baseColorFactor': before}, {'baseColorFactor': after}
    if before.keys() != after.keys() or any(pbr.get(key) != value for key, value in before.items()):
        raise ValueError(f"Unexpected glass finish for {row['label']}")
    pbr.update(after)
    header = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode()
    header += b' ' * (-len(header) % 4)
    # Preserve the binary chunk, including the calibrated reflection atlas.
    binary = raw[20 + size:]
    total = 20 + len(header) + len(binary)
    return struct.pack('<4sIII4s', b'glTF', 2, total, len(header), b'JSON') + header + binary


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--assets', type=Path, default=ROOT / 'assets')
    parser.add_argument('--survey', type=Path, default=ROOT / 'references/financial-glass-tints.json')
    args = parser.parse_args()
    for row in json.loads(args.survey.read_bytes())['buildings']:
        raw = (args.assets / (row['source'] + '.glb')).read_bytes()
        result = tint_glass(raw, row)
        digest = hashlib.sha256(result).hexdigest()
        if digest != row['output']:
            raise ValueError(f"Unexpected output for {row['label']}")
        (args.assets / (digest + '.glb')).write_bytes(result)
