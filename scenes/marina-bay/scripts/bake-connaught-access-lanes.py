"""Bake the surface driveways between the park paving and the service entrance."""
import hashlib
import json
from pathlib import Path

import numpy as np
from PIL import Image
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

from scipy.ndimage import gaussian_filter

ROOT = Path(__file__).resolve().parents[1]
OFFSETS = np.array([-2.22, -1.90, -1.65, 0., 1.65, 1.90, 2.22])
ASPHALT = ROOT / "references/marina-centre-roads"
SOIL = ROOT / "references/straits-boulevard"


def shoulder_textures():
    # A six-metre strip assembled from the asphalt and soil scans. Both maps use
    # the same irregular coverage so aggregate and ruts catch light in place.
    w, h = 1024, 128
    noise = np.random.default_rng(39).normal(size=w)

    def variation(radius):
        smooth = gaussian_filter(noise, radius, mode="wrap")
        return smooth / smooth.std()

    edge = .46 + .13 * variation(32) + .07 * variation(7)
    across = (np.arange(h)[:, None] + .5) / h

    def strip(folder, filename):
        scan = Image.open(folder / filename).convert("RGB")
        return np.asarray(scan.resize((w, w), Image.Resampling.LANCZOS), dtype=float)[400:400 + h]

    stone = strip(ASPHALT, "asphalt-color.jpg")
    earth = strip(SOIL, "earth-color.jpg")
    grain = (earth.mean(axis=2) - np.median(earth)) / 255
    cover = np.clip((across - edge + .33 * grain) * 6 + .5, 0, 1)
    # Match the inner strip to the bitumen. Leave brighter aggregate among
    # occasional shaded soil pockets where the asphalt has broken away.
    color = stone * (1 - cover[..., None]) + earth * [.86, .90, .92] * cover[..., None]
    fade = .90 + .08 * variation(20) + .17 * grain
    opacity = np.clip((fade - across) * 6, 0, 1)
    albedo = Image.fromarray(np.uint8(np.dstack((color.clip(0, 255), opacity * 255))))
    a = strip(ASPHALT, "asphalt-normal.jpg") / 127.5 - 1
    b = strip(SOIL, "earth-normal.jpg") / 127.5 - 1
    normal = a * (1 - cover[..., None]) + b * cover[..., None]
    height = -.012 * gaussian_filter(cover, 2, mode=("nearest", "wrap"))
    normal[:, :, 0] -= (np.roll(height, -1, 1) - np.roll(height, 1, 1)) / (12 / w)
    # Increasing image row follows +V in glTF and -V in the source OpenGL normal.
    normal[:, :, 1] += np.gradient(height, .57 / h, axis=0)
    normal /= np.linalg.norm(normal, axis=2, keepdims=True).clip(.01)
    normal_image = Image.fromarray(np.rint((normal + 1) * 127.5).clip(0, 255).astype("u1"))
    normal_image.format = "PNG"
    return albedo, normal_image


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
    distance = np.unique(np.r_[np.arange(0., along[-1], .42), along])
    span = np.minimum(np.searchsorted(along[1:], distance), len(lengths) - 1)
    fraction = ((distance - along[span]) / lengths[span])[:, None]
    centers = nodes[span] + fraction * spans[span]
    normal = offsets[span] + fraction * (offsets[span + 1] - offsets[span])
    phase = distance[:, None]
    rng = np.random.default_rng(601)
    width = np.tile(OFFSETS, (len(distance), 1))
    stations = np.arange(0, along[-1] + 2, 2.)
    for columns, sign in [([0, 1, 2], -1), ([6, 5, 4], 1)]:
        wear = np.interp(distance, stations, rng.uniform(-.18, .18, len(stations)))
        chips = rng.uniform(-.045, .045, len(distance))
        width[:, columns] += sign * (wear + chips)[:, None] * [1, .78, .56]
    xz = centers[:, None, :] + width[:, :, None] * normal[:, None, :]
    plane = survey["groundHeightPlane"]
    camber = [.003, .014, .030, .045, .030, .014, .003]
    y = xz @ plane[:2] + plane[2] + camber
    positions = np.stack((xz[:, :, 0], y, xz[:, :, 1]), axis=-1).reshape(-1, 3)
    u = np.broadcast_to(phase / 6, width.shape)
    road_uv = np.stack((u, 1 - width / 6), axis=-1)
    # Trimesh flips V on export. Put row zero at the inner edge on both sides.
    outer_fraction = np.broadcast_to([1., .42, 0., 0., 0., .42, 1.], width.shape)
    side_u = u + np.where(width < 0, .37, 0.)
    shoulder_uv = np.stack((side_u, 1 - outer_fraction), axis=-1)
    return positions, road_uv.reshape(-1, 2), shoulder_uv.reshape(-1, 2)


def bake():
    survey = json.loads((ROOT / "references/connaught-access-lanes.json").read_text())
    asphalt_maps = (Image.open(ASPHALT / "asphalt-color.jpg"), Image.open(ASPHALT / "asphalt-normal.jpg"))
    shoulder_maps = shoulder_textures()
    positions, road_uv, shoulder_uv = surveyed_surface(survey)
    low, high = positions.min(axis=0), positions.max(axis=0)
    origin = (low + high) * .5
    origin[1] = low[1]
    scene = trimesh.Scene()
    starts = np.arange(0, len(positions) - len(OFFSETS), len(OFFSETS))
    for name, columns, mode, maps, uv in [
        ("Access lane asphalt", [2, 3], "OPAQUE", asphalt_maps, road_uv),
        ("Access lane soil and aggregate", [0, 1, 4, 5], "BLEND", shoulder_maps, shoulder_uv),
    ]:
        albedo, normal = maps
        a = (starts[:, None] + columns).ravel()
        faces = np.vstack((np.column_stack((a, a + 8, a + 7)),
                           np.column_stack((a, a + 1, a + 8))))
        used, indices = np.unique(faces, return_inverse=True)
        mesh = trimesh.Trimesh(positions[used] - origin, indices.reshape(-1, 3), process=False)
        assert np.all(mesh.face_normals[:, 1] > .7)
        material = PBRMaterial(name=name, baseColorTexture=albedo, normalTexture=normal,
                               baseColorFactor=[245, 242, 237, 255], metallicFactor=0,
                               roughnessFactor=.96, alphaMode=mode, doubleSided=False)
        mesh.visual = TextureVisuals(uv=uv[used], material=material)
        scene.add_geometry(mesh, geom_name=name, node_name=name)
    blob = scene.export(file_type="glb")
    digest = hashlib.sha256(blob).hexdigest()
    (ROOT / "assets" / (digest + ".glb")).write_bytes(blob)
    entity = dict(entityId="bay.connaught-access-lanes", label="康乐通道 · 公园车道",
                  kind="structure", layer="ext", regionId="marina-bay-exterior",
                  bounds={"min": low.tolist(), "max": high.tolist()}, assetHash=digest,
                  material={"shading": "albedo"},
                  props={"background": True, "surfaceRole": "landscape",
                         "attribution": "© OpenStreetMap contributors. Poly Haven Asphalt 01 and the scene’s CC0 soil scan.",
                         "survey": survey["source"]})
    (ROOT / "build/connaught-access-lanes.json").write_text(
        json.dumps(entity, ensure_ascii=False, indent=2) + "\n")
    print(digest, len(blob))


if __name__ == "__main__":
    bake()
