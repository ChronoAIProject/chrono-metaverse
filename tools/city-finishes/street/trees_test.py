# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""仅用 CPU 验证单个街树 GLB。先运行 trees.py。"""

import json
import sys
import unittest
from copy import deepcopy
from io import BytesIO

import numpy as np
from PIL import Image

sys.dont_write_bytecode = True
import trees as t


def silhouette(positions, uv, faces, visible, entity, view):
    """静风下按叶片三角形计算几何覆盖，不叠加其它实体、MSAA 或 mip。"""
    eye, target = np.array(view)
    forward = t.unit(target - eye)
    right = t.unit(np.cross(forward, [0, 1, 0]))
    camera = np.stack([right, np.cross(right, forward), forward])
    bounds = entity["bounds"]
    base = 0.5 * (np.array(bounds["min"]) + bounds["max"])
    base[1] = bounds["min"][1]
    yaw = np.deg2rad(entity["transform"]["yaw"])
    c, s = np.cos(yaw), np.sin(yaw)
    xyz = (positions @ [[c, 0, -s], [0, 1, 0], [s, 0, c]] + base - eye) @ camera.T
    width, height = 1280, 720
    xy = xyz[:, :2] / xyz[:, 2:] * (height / 2 / np.tan(np.deg2rad(25))) * [1, -1]
    xy += [width / 2, height / 2]
    mask = np.zeros((height, width), bool)
    faces = faces.reshape(-1, 3)
    faces = faces[np.all(xyz[faces, 2] > 0.05, axis=1)]
    lo = np.maximum(np.floor(xy[faces].min(1)), 0).astype(int)
    hi = np.minimum(np.ceil(xy[faces].max(1)), [width, height]).astype(int)
    sizes = hi - lo
    ids = np.flatnonzero((sizes > 0).all(1))
    for chunk in range(0, len(ids), 256):
        batch = ids[chunk : chunk + 256]
        counts = np.prod(sizes[batch], axis=1)
        idx = np.repeat(batch, counts)
        offsets = np.arange(len(idx)) - np.repeat(np.cumsum(counts) - counts, counts)
        x = lo[idx, 0] + offsets % sizes[idx, 0]
        y = lo[idx, 1] + offsets // sizes[idx, 0]
        tri = faces[idx]
        a, b, d = xy[tri].transpose(1, 0, 2)
        e, f = b - a, d - a
        q = np.column_stack((x + 0.5, y + 0.5)) - a

        def cross(u, v):
            return u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]

        det = cross(e, f)
        good = np.abs(det) > 1.0e-10
        det[~good] = 1
        u, v = cross(q, f) / det, cross(e, q) / det
        inside = good & (u >= 0) & (v >= 0) & (u + v <= 1)
        tri = tri[inside]
        weights = np.stack([1 - u - v, u, v], axis=1)[inside] / xyz[tri, 2]
        weights /= weights.sum(1, keepdims=True)
        source = np.einsum("ij,ijk->ik", weights, uv[tri])
        tx, ty = (source * visible.shape[::-1]).astype(int).T
        opaque = visible[ty, tx]
        mask[y[inside][opaque], x[inside][opaque]] = True
    return mask


class StreetTreesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = json.loads(t.CONFIG.read_bytes())
        cls.entity, cls.raw, cls.src_path = t.source(cls.cfg)
        mapping = json.loads((t.OUT / "assets.json").read_bytes())
        if set(mapping) != {t.ID}:
            raise ValueError("非目标实体")
        cls.path = t.ROOT / mapping[t.ID]
        cls.stats = json.loads((t.OUT / "report.json").read_bytes())
        cls.output = t.checked(cls.path, cls.stats["sha256"])
        cls.before = t.unpack(cls.raw)
        cls.after = t.unpack(cls.output)

    def test_scope_fits_and_rebuild(self):
        self.assertEqual(self.path.parent, t.OUT)
        self.assertEqual(self.stats["recipe"], t.digest(t.CONFIG.read_bytes()))
        original, upgraded = (
            t.sdk(self.src_path, self.entity),
            t.sdk(self.path, self.entity),
        )
        self.assertEqual(original["bounds"], upgraded["bounds"])
        self.assertEqual(upgraded["images"], original["images"])
        self.assertEqual(
            upgraded["triangles"] - original["triangles"], 4 * self.stats["newSprays"]
        )
        self.assertTrue(t.bake(self.raw, self.cfg)[0] == self.output)

    def test_blender_changes_only_new_leaf_cards(self):
        # 从固定基线重建弯曲前网格，干净工作区无需第一版 GLB。
        wood = t.read(*self.after, 1)
        original = [t.read(*self.before, i) for i in (5, 6, 7, 4)]
        previous, uv, normals, faces, boxes = t.sprays(
            wood, *original, self.cfg["sprays"]
        )
        report = self.stats["blender"]
        self.assertEqual(report["version"], "4.5.17 LTS")
        self.assertEqual(report["sprays"], len(boxes))
        self.assertEqual(report["sprays"], self.stats["newSprays"])
        self.assertTrue(np.array_equal(uv, t.read(*self.after, 6)))
        self.assertTrue(np.array_equal(faces, t.read(*self.after, 4)))
        pos, n = (t.read(*self.after, i) for i in (5, 7))
        start = len(original[0])
        self.assertTrue(np.array_equal(previous[:start], pos[:start]))
        self.assertTrue(np.array_equal(normals[:start], n[:start]))
        self.assertEqual(t.digest(previous[start:].tobytes()), report["input"])
        self.assertEqual(t.digest(pos[start:].tobytes()), report["output"])
        self.assertEqual(t.digest(n[start:].tobytes()), report["normals"])
        cards = pos[start:].reshape(-1, 6, 3)
        before = previous[start:].reshape(-1, 6, 3)
        np.testing.assert_array_equal(before[:, :2], cards[:, :2])
        offsets = np.linalg.norm(cards - before, axis=2)
        self.assertTrue(np.all(offsets[:, 2:] > 1e-5))
        self.assertAlmostEqual(report["maxMeters"], float(offsets.max()))
        self.assertLess(report["maxMeters"], 0.2)
        self.assertGreater(report["meanTipMeters"], 0.02)
        lo, hi = np.asarray(boxes).transpose(1, 0, 2)
        self.assertTrue(np.all(cards >= lo[:, None]) and np.all(cards <= hi[:, None]))
        idx = faces[len(original[3]) :].reshape(-1, 3)

        def face_normal(vertices):
            p, q, r = vertices[idx].transpose(1, 0, 2)
            return t.unit(np.cross(q - p, r - p))

        # 弯折不得翻面，平滑法线要跟随弯折后的相邻三角形。
        self.assertGreater(
            (face_normal(pos) * face_normal(previous)).sum(-1).min(), 0.9
        )
        self.assertGreater((face_normal(pos)[:, None] * n[idx]).sum(-1).min(), 0.7)

    def test_roots(self):
        old, new = [
            t.read(*model, 1).reshape(14, t.WOOD, 3)
            for model in (self.before, self.after)
        ]
        np.testing.assert_array_equal(old[:, :21, ::2], new[:, :21, ::2])
        np.testing.assert_array_equal(old[:, 84:], new[:, 84:])
        self.assertLess(np.max(np.linalg.norm(old - new, axis=2)), 0.04)
        normals = t.read(*self.after, 3).reshape(old.shape)
        np.testing.assert_allclose(normals[:, :84:21], normals[:, 20:84:21])
        faces = t.read(*self.after, 0).reshape(-1, 3)

        def orientation(points):
            a, b, c = points.reshape(-1, 3)[faces].transpose(1, 0, 2)
            return t.unit(np.cross(b - a, c - a))

        self.assertGreater((orientation(old) * orientation(new)).sum(1).min(), 0.95)
        litter = t.read(*self.after, 9)
        for tree in new:
            center = tree[:20].mean(0)
            ground = litter[np.linalg.norm(litter - center, axis=1) < 1.3, 1]
            self.assertLess(tree[:21, 1].max(), ground.min() - 0.015)
            self.assertGreater(tree[42:63, 1].min(), ground.max())

    def test_materials_uv_and_wind(self):
        src, old = self.before
        result, parts = self.after
        for key in ("nodes", "scenes", "scene", "images", "textures"):
            self.assertEqual(src[key], result[key])
        for img in src["images"]:
            view = img["bufferView"]
            self.assertTrue(old[view] == parts[view])
        self.assertEqual(src["meshes"][2], result["meshes"][2])
        for i in (0, 2, 4, 5, 6, 7, 8, 9, 10, 11):
            view = src["accessors"][i]["bufferView"]
            self.assertTrue(parts[view].startswith(old[view]))
        expected = deepcopy(src["materials"])
        for slot in (0, 1):
            expected[slot]["pbrMetallicRoughness"]["baseColorFactor"][:3] = [1, 1, 1]
            ref = result["meshes"][slot]["primitives"][0]["attributes"]["COLOR_0"]
            self.assertTrue(result["accessors"][ref]["normalized"])
            self.assertTrue(np.all(t.read(*self.after, ref)[:, 3] == 255))
        self.assertEqual(result["materials"], expected)
        self.assertEqual(
            self.entity["props"]["foliageMaterials"], [result["materials"][1]["name"]]
        )
        self.assertEqual(self.entity["props"]["canopyWindHeading"], 106.6)
        # canopyWind.ts 以地面以上 1 m 为零弯曲区，原顶点的风场输入保持不变。
        for i in (1, 5, 9):
            a = t.read(*self.before, i)
            b = t.read(*self.after, i)[: len(a)]
            moved = np.any(a != b, axis=1)
            self.assertTrue(np.all(a[moved, 1] < 1) and np.all(b[moved, 1] < 1))
        self.assertLess((t.read(*self.after, 5)[:, 1].max() - 1) * 0.0085, 0.081)

    def test_sprays_and_light(self):
        wood = t.read(*self.after, 1).reshape(14, t.WOOD, 3)
        forks = wood[:, 126:].reshape(-1, 98, 3)
        anchors = np.vstack([forks[:, 20:25].mean(1), forks[:, 62:67].mean(1)])
        pos = t.read(*self.after, 5)
        added = pos[len(t.read(*self.before, 5)) :].reshape(-1, 6, 3)
        self.assertEqual(len(added), self.stats["newSprays"])
        delta = np.linalg.norm(added[:, :2].mean(1)[:, None] - anchors[None], axis=-1)
        self.assertLess(delta.min(1).max(), 1e-5)
        normals = t.read(*self.after, 7)
        np.testing.assert_allclose(np.linalg.norm(normals, axis=1), 1, atol=1e-5)
        ref = self.after[0]["meshes"][1]["primitives"][0]["attributes"]["COLOR_0"]
        green = t.read(*self.after, ref)[:, 1] / 216
        self.assertGreater(green.mean(), 0.86)
        self.assertGreater(np.percentile(green, 90), 1.02)
        self.assertLess(np.percentile(green, 10), 0.85)
        self.assertGreater(green[pos[:, 1] > 8.7].mean(), green[pos[:, 1] < 5].mean())

    def test_projection(self):
        views = json.loads(t.CONFIG.with_name("views.json").read_bytes())
        doc, parts = self.after
        m = doc["materials"][1]
        ref = m["pbrMetallicRoughness"]["baseColorTexture"]["index"]
        index = doc["images"][doc["textures"][ref]["source"]]["bufferView"]
        alpha = np.asarray(Image.open(BytesIO(parts[index])).getchannel("A"))
        visible = alpha >= m["alphaCutoff"] * 255
        pos, uv, faces = (t.read(*self.after, i) for i in (5, 6, 4))
        pivot = len(t.read(*self.before, 4))
        for name in ("arcade", "avenue"):
            before = silhouette(
                pos, uv, faces[:pivot], visible, self.entity, views[name]
            )
            extra = silhouette(
                pos, uv, faces[pivot:], visible, self.entity, views[name]
            )
            changed = int((extra & ~before).sum())
            print(name, "原叶片像素", before.sum(), "新增", changed)
            self.assertGreater(before.sum(), 1000)
            self.assertGreater(changed, 0)
            self.assertLess(changed / before.sum(), 0.10)

    def test_inputs_and_limits(self):
        bad = deepcopy(self.cfg)
        bad["source"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "版本"):
            t.source(bad)
        with self.assertRaisesRegex(ValueError, "摘要"):
            t.bake(self.raw[:-1], self.cfg)
        for key, field, x in (
            ("sky", "cellMeters", 0),
            ("sprays", "perFork", 50),
            ("root", "ridgeMeters", 1),
            ("blender", "tipDegrees", 40),
        ):
            bad = deepcopy(self.cfg)
            bad[key][field] = x
            with self.assertRaisesRegex(ValueError, "参数"):
                t.validate(bad)
        bad = deepcopy(self.cfg)
        bad["sky"]["directions"] = 1
        bad["budget"]["extraTriangles"] = 0
        with self.assertRaisesRegex(ValueError, "增量"):
            t.bake(self.raw, bad)


if __name__ == "__main__":
    unittest.main(verbosity=2)
