"""Dress the six surveyed Waterside towers using their four-wing plans and 27 storeys."""
import hashlib
import json
from pathlib import Path

import numpy as np
import trimesh
from PIL import Image, ImageDraw
from trimesh.visual import TextureVisuals
from trimesh.visual.material import PBRMaterial

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = ROOT / "references/waterside-towers"


def windows(curved):
    # Scale one cell to a single dwelling bay and floor. The curved ends
    # have blue spandrels below their windows and the recessed rooms have pale frames.
    rng = np.random.default_rng(672 if curved else 366)
    size = 64
    atlas = Image.new("RGB", (8 * size, 8 * size), (114, 146, 158) if curved else (192, 192, 181))
    pen = ImageDraw.Draw(atlas)
    for row in range(8):
        for col in range(8):
            x, y = col * size, row * size
            left, top, right, bottom = (3, 7, 61, 42) if curved else (6, 9, 58, 47)
            pen.rectangle((x+left-1, y+top-2, x+right+1, y+bottom+1), fill=(107, 118, 119))
            for pane in range(3):
                a = x + left + (right - left) * pane // 3
                b = x + left + (right - left) * (pane + 1) // 3
                gain = rng.uniform(.82, 1.14)
                colour = np.array([82, 115, 131] if curved else [72, 89, 92]) * gain
                pen.rectangle((a+1, y+top, b-1, y+bottom), fill=tuple(colour.astype(int)))
                if rng.random() < .25:
                    pen.rectangle((a+1, y+top, b-1, y+top+int(rng.uniform(10, 28))), fill=(146, 150, 143))
            pen.line((x+left, y+bottom+2, x+right, y+bottom+2), fill=(175, 182, 177))
    atlas.format = "JPEG"
    return atlas


def bake():
    survey = np.load(REFERENCE / "geometry.npz")
    positions, faces = survey["positions"], survey["faces"]
    low, high = positions.min(0), positions.max(0)
    origin = (low + high) / 2
    origin[1] = low[1]
    materials = [
        PBRMaterial(metallicFactor=0., name="Waterside aerial roofs", baseColorTexture=Image.open(REFERENCE / "aerial.jpg"), roughnessFactor=.87),
        PBRMaterial(metallicFactor=0., name="Waterside painted fins", baseColorTexture=Image.open(ROOT / "references/coastal-finishes/render-colour.jpg"), baseColorFactor=[202, 203, 197, 255], roughnessFactor=.83),
        PBRMaterial(metallicFactor=0., name="Waterside recessed apartments", baseColorTexture=windows(False), roughnessFactor=.72),
        PBRMaterial(metallicFactor=0., name="Waterside curved window bays", baseColorTexture=windows(True), roughnessFactor=.49),
    ]
    groups = [[] for _ in materials]
    floors = [int(row["floors"]) for row in json.loads((REFERENCE / "sources.json").read_text())["towers"]]
    for i, count in enumerate(floors):
        selected = faces[survey["tower"] == i]
        tri = positions[selected]
        cross = np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])
        area2 = np.linalg.norm(cross, axis=1)
        valid = area2 > .001
        ids, tri, normal = selected[valid], tri[valid], cross[valid] / area2[valid, None]
        footprint = tri[:, :, [0, 2]].reshape(-1, 2)
        centre = (footprint.max(0) + footprint.min(0)) * .5
        xz = tri[:, :, [0, 2]] - centre
        # The fourth angular moment aligns the four radiating wings, including
        # rotated towers. Each wall uses one continuous metre-based projection.
        plan = np.unique(np.round(footprint - centre, 2), axis=0)
        angle = np.angle(np.sum((plan[:, 0] + 1j * plan[:, 1]) ** 4)) / 4
        axes = np.stack((np.cos(angle + np.arange(4)*np.pi/2), np.sin(angle + np.arange(4)*np.pi/2)), axis=1)
        axis = axes[(xz.mean(axis=1) @ axes.T).argmax(axis=1)]
        side = np.column_stack((-axis[:, 1], axis[:, 0]))
        reach = np.einsum("nki,ni->nk", xz, axis)
        across = np.einsum("nki,ni->nk", xz, side)
        front = np.abs(np.einsum("ni,ni->n", normal[:, [0, 2]], axis)) > .63
        u = np.where(front[:, None], across, reach)
        base = tri[:, :, 1].min()
        storey = (tri[:, :, 1].max()-base) / count
        uv = np.stack((u / (2.8*8), (tri[:, :, 1]-base) / (storey*8)), axis=2)
        outer = reach.mean(1) > .67 * reach.max()
        width = np.abs(across.mean(1))
        kind = np.full(len(tri), 2)
        kind[outer & (width > 3.1) & (front | (width < 5.5))] = 1
        kind[outer & front & (width <= 3.1)] = 3
        kind[normal[:, 1] > .48] = 0
        kind[normal[:, 1] < -.48] = 1
        for k, group in enumerate(groups):
            sel = kind == k
            if not sel.any():
                continue
            mapping = uv[sel]
            if k == 0:
                mapping = survey["roof_uv"][ids[sel]]
            if k == 1:
                mapping = np.stack((u[sel], tri[sel, :, 1]), axis=2) / 2.3
            group.append((tri[sel] - origin, normal[sel], mapping))

    scene = trimesh.Scene()
    for material, pieces in zip(materials, groups):
        tris, normals, uv = (np.concatenate(values) for values in zip(*pieces))
        mesh = trimesh.Trimesh(tris.reshape(-1, 3), np.arange(tris.size//3).reshape(-1, 3),
                               vertex_normals=np.repeat(normals, 3, axis=0), process=False)
        mesh.visual = TextureVisuals(uv=uv.reshape(-1, 2), material=material)
        mesh.merge_vertices()
        scene.add_geometry(mesh, geom_name=material.name)
    raw = trimesh.exchange.gltf.export_glb(scene, include_normals=True)
    digest = hashlib.sha256(raw).hexdigest()
    assets = ROOT / "assets"
    assets.mkdir(exist_ok=True)
    (assets / (digest + ".glb")).write_bytes(raw)
    entity = dict(entityId="bay.waterside-towers", label="丹戎禺 · The Waterside 六座住宅塔楼",
                  kind="structure", layer="ext", regionId="marina-bay-exterior",
                  bounds=dict(min=low.tolist(), max=high.tolist()), assetHash=digest,
                  material={"shading": "albedo"}, props=dict(background=True,
                  attribution="OneMap 3D and OrthoJPG, Singapore Land Authority. Painted Plaster Wall by Poly Haven (CC0).",
                  survey="Six surveyed buildings. Bay windows, finishes and daylight colour estimated from courtyard photographs."))
    (ROOT / "build/waterside-towers.json").write_text(json.dumps(entity, indent=2, ensure_ascii=False)+"\n")
    print(digest, len(raw), sum(len(m.faces) for m in scene.geometry.values()))


if __name__ == "__main__":
    bake()
