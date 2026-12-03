"""Surveyed distant tree crowns oriented towards the playable bay."""
import numpy as np
import trimesh
from trimesh.visual.material import PBRMaterial
from trimesh.visual.texture import TextureVisuals

def build_crowns(positions, heights, genera, bay_center, rng, atlas):
    count = len(heights)
    broad = np.isin(genera, ['Samanea', 'Pterocarpus', 'Ficus', 'Terminalia',
                             'Albizia', 'Peltophorum', 'Delonix'])
    narrow = np.isin(genera, ['Sindora', 'Khaya', 'Millettia', 'Dalbergia'])
    atlas_row = np.where(broad, 2, np.where(narrow, 0, 1))
    width_ratio = np.where(broad, rng.uniform(.86, 1.16, count), rng.uniform(.5, .86, count))
    widths = np.minimum(26, heights * width_ratio)
    angle = rng.integers(0, 4, size=count)

    # All sampled trees lie outside the playable bay. Orient their atlas planes
    # towards the bay, with curved normals to retain a crown's sunlight gradient.
    radial = positions[:, [0, 2]] - np.array(bay_center)
    radial /= np.linalg.norm(radial, axis=1)[:, None]
    side = np.column_stack((radial[:, 1], np.zeros(count), -radial[:, 0]))
    facing = np.column_stack((-radial[:, 0], np.zeros(count), -radial[:, 1]))
    up = np.array([0, 1, 0])
    half_span = side * widths[:, None] / 2
    top = heights[:, None] * up
    corners = np.stack([positions-half_span, positions+half_span,
                        positions+half_span+top, positions-half_span+top], axis=1)
    faces = (np.arange(count)[:, None, None] * 4 + [[0, 2, 1], [0, 3, 2]]).reshape(-1, 3)
    u = angle[:, None] + [.01, .99, .99, .01]
    v = 4 - atlas_row[:, None] - [.99, .99, .01, .01]
    uv = np.stack((u, v), axis=-1).reshape(-1, 2) / 4
    normals = []
    for across, vertical in [(-.57, .16), (.57, .16), (.4, .88), (-.4, .88)]:
        normal = facing * (1 - vertical*.51) + side*across + vertical*up
        normals.append(normal / np.linalg.norm(normal, axis=1)[:, None])

    material = PBRMaterial(name='Regional broadleaf crowns', baseColorTexture=atlas,
                           metallicFactor=0, roughnessFactor=1, alphaMode='MASK', alphaCutoff=.30, doubleSided=True)
    lower = corners.min(axis=(0, 1))
    upper = corners.max(axis=(0, 1))
    origin = (lower + upper) / 2
    origin[1] = lower[1]
    mesh = trimesh.Trimesh(vertices=corners.reshape(-1, 3)-origin, faces=faces,
                            vertex_normals=np.stack(normals, axis=1).reshape(-1, 3),
                            visual=TextureVisuals(uv=uv, material=material), process=False)
    gain = rng.uniform(.70, 1, count)
    tint = np.column_stack([gain*rng.uniform(.94, 1, count), gain,
                            gain*rng.uniform(.96, 1.08, count), np.ones(count)])
    mesh.visual.vertex_attributes['color'] = np.repeat(np.rint(255*np.clip(tint, 0, 1)).astype('uint8'), 4, axis=0)
    return mesh, {'min': lower.tolist(), 'max': upper.tolist()}
