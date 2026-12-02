"""Bake the surface driveways between the park paving and the service entrance."""
import hashlib
import io
import json
from pathlib import Path

import numpy as np
from PIL import Image
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

from facade_atlas import glb_blocks

ROOT = Path(__file__).resolve().parents[1]
OFFSETS = np.array([-2.12, -1.84, -1.67, 0., 1.67, 1.84, 2.12])


def surveyed_surface(survey):
    nodes = np.array(survey["localXZ"])
    spans = np.diff(nodes, axis=0)
    lengths = np.linalg.norm(spans, axis=1)
    along = np.r_[0, np.cumsum(lengths)]
    perpendicular = spans[:, [1, 0]] * [-1, 1] / lengths[:, None]
    # Miter the sections at mapped corners so the shoulders share an edge.
    bisectors = perpendicular[:-1] + perpendicular[1:]
    corners = bisectors / (bisectors * perpendicular[:-1]).sum(axis=1)[:, None]
    offsets = np.vstack((perpendicular[0], corners, perpendicular[-1]))
    distance = np.unique(np.r_[np.arange(0., along[-1], .72), along])
    span = np.minimum(np.searchsorted(along[1:], distance), len(lengths) - 1)
    fraction = ((distance - along[span]) / lengths[span])[:, None]
    centers = nodes[span] + fraction * spans[span]
    normal = offsets[span] + fraction * (offsets[span + 1] - offsets[span])
    phase = distance[:, None]
    wear = .047 * np.sin(phase * .56 + OFFSETS) + .034 * np.cos(phase * .29 - OFFSETS)
    width = OFFSETS + np.clip(OFFSETS, -1, 1) * wear
    xz = centers[:, None, :] + width[:, :, None] * normal[:, None, :]
    plane = survey["groundHeightPlane"]
    camber = np.where(abs(width) < 1.7, .032, np.where(abs(width) < 1.95, .012, .003))
    y = xz @ plane[:2] + plane[2] + camber
    positions = np.stack((xz[:, :, 0], y, xz[:, :, 1]), axis=-1).reshape(-1, 3)
    uv = np.stack((np.broadcast_to(phase / 5, width.shape), 1 - width / 5), axis=-1)
    tones = [[.84, .78, .57, 0], [.85, .83, .67, .7], [.96, .96, .96, 1]]
    color = np.array([tones[i] for i in (0, 1, 2, 2, 2, 1, 0)])
    colors = np.tile(np.rint(255 * color).astype("u1"), (len(distance), 1))
    return positions, uv.reshape(-1, 2), colors


def bake():
    survey = json.loads((ROOT / "references/connaught-access-lanes.json").read_text())
    asset = survey["asphaltSource"]
    raw = (ROOT / "assets" / (asset + ".glb")).read_bytes()
    assert hashlib.sha256(raw).hexdigest() == asset
    doc, blocks = glb_blocks(raw)
    source = next(m for m in doc["materials"] if m["name"] == "South court asphalt")

    def photograph(texture):
        index = doc["textures"][texture["index"]]["source"]
        return Image.open(io.BytesIO(blocks[doc["images"][index]["bufferView"]]))

    albedo = photograph(source["pbrMetallicRoughness"]["baseColorTexture"])
    normal = photograph(source["normalTexture"])
    positions, uv, colors = surveyed_surface(survey)
    low, high = positions.min(axis=0), positions.max(axis=0)
    origin = (low + high) * .5
    origin[1] = low[1]
    scene = trimesh.Scene()
    starts = np.arange(0, len(positions) - len(OFFSETS), len(OFFSETS))
    for name, columns, mode in [("Access lane asphalt", [2, 3], "OPAQUE"),
                                ("Access lane grass shoulder", [0, 1, 4, 5], "BLEND")]:
        a = (starts[:, None] + columns).ravel()
        faces = np.vstack((np.column_stack((a, a + 8, a + 7)),
                           np.column_stack((a, a + 1, a + 8))))
        used, indices = np.unique(faces, return_inverse=True)
        mesh = trimesh.Trimesh(positions[used] - origin, indices.reshape(-1, 3), process=False)
        assert np.all(mesh.face_normals[:, 1] > .7)
        material = PBRMaterial(name=name, baseColorTexture=albedo, normalTexture=normal,
                               baseColorFactor=[47, 46, 43, 255], metallicFactor=0,
                               roughnessFactor=.96, alphaMode=mode, doubleSided=False)
        mesh.visual = TextureVisuals(uv=uv[used], material=material)
        mesh.visual.vertex_attributes["color"] = colors[used]
        scene.add_geometry(mesh, geom_name=name, node_name=name)
    blob = scene.export(file_type="glb")
    digest = hashlib.sha256(blob).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(blob)
    entity = dict(entityId="bay.connaught-access-lanes", label="康乐通道 · 公园车道",
                  kind="structure", layer="ext", regionId="marina-bay-exterior",
                  bounds={"min": low.tolist(), "max": high.tolist()}, assetHash=digest,
                  material={"shading": "albedo"},
                  props={"background": True, "surfaceRole": "landscape",
                         "attribution": "© OpenStreetMap contributors. Existing South court asphalt scans.",
                         "survey": survey["source"]})
    (ROOT / "build/connaught-access-lanes.json").write_text(
        json.dumps(entity, ensure_ascii=False, indent=2) + "\n")
    print(digest, len(blob))


if __name__ == "__main__":
    bake()
