"""A content-addressed 3D tile with a local east/north/up frame."""
import hashlib
import json

import numpy as np


def enu_frame(lon, lat):
    a, b = np.radians([lon, lat])
    east = [-np.sin(a), np.cos(a), 0]
    north = [-np.sin(b) * np.cos(a), -np.sin(b) * np.sin(a), np.cos(b)]
    return np.array([east, north, np.cross(east, north)]).T


def write_tileset(output, raw, vertices, origin, frame):
    glb_name = hashlib.sha256(raw).hexdigest() + ".glb"
    (output / glb_name).write_bytes(raw)
    enu = vertices[:, [0, 2, 1]] * [1, -1, 1]
    lo = enu.min(0)
    hi = enu.max(0)
    transform = np.eye(4)
    transform[:3, :3] = frame
    transform[:3, 3] = origin
    box = ((lo + hi) * 0.5).tolist() + np.diag((hi - lo) * 0.5 + 0.1).ravel().tolist()
    tiles = dict(
        asset={"version": "1.1"},
        geometricError=0,
        root=dict(
            boundingVolume={"box": box},
            geometricError=0,
            refine="ADD",
            transform=transform.T.ravel().tolist(),
            content={"uri": glb_name},
        ),
    )
    index = (json.dumps(tiles, indent=2) + "\n").encode()
    name = hashlib.sha256(index).hexdigest() + ".json"
    (output / name).write_bytes(index)
    return name
