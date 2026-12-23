# /// script
# requires-python = ">=3.11,<3.12"
# dependencies = ["pillow==13.0.0", "numpy==1.26.4", "bpy==4.5.17"]
# ///
"""街面构件、Blender 加工和输入约束回归。"""

import copy
import json
import tempfile
import unittest
from pathlib import Path

import front
import numpy as np


class FrontTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cfg = json.loads(front.CONFIG.read_bytes())
        cls.path = front.OUT / "front"
        cls.report = json.loads((cls.path / "report.json").read_bytes())
        cls.source = json.loads((front.OLD / "files.json").read_bytes())[
            cls.cfg["source"]
        ]
        cls.old = front.unpack(
            front.checked(front.ROOT / cls.source, cls.cfg["source"])
        )
        cls.new = front.unpack(
            front.checked(cls.path / "street-front.glb", cls.report["hash"])
        )

    def test_input_unchanged(self):
        src, parts = self.old
        doc, data = self.new
        self.assertEqual(parts, data[: len(parts)])
        for key in ("nodes", "materials", "meshes", "textures", "images", "accessors"):
            self.assertEqual(src[key], doc[key][: len(src[key])])
        self.assertEqual(self.report["segments"], 18)
        self.assertEqual(self.report["bays"], 89)
        self.assertEqual(self.report["entries"], 6)
        self.assertAlmostEqual(self.report["width"], 142.75676, places=4)
        self.assertEqual(doc["meshes"][-1]["name"], "Street frontage")

    def test_blender_geometry(self):
        doc, parts = self.new
        report = self.report["blender"]
        self.assertEqual(report["edges"], 4 * report["beveled"])
        self.assertGreater(report["edges"], 2000)
        self.assertTrue(0 < report["occluded"] < report["rays"])
        total = 0
        for p in doc["meshes"][-1]["primitives"]:

            def array(name, primitive=p):
                desc = doc["accessors"][primitive["attributes"][name]]
                return np.frombuffer(parts[desc["bufferView"]], "<f4").reshape(-1, 3)

            v = array("POSITION").astype(float).reshape(-1, 3, 3)
            normals = array("NORMAL")
            self.assertTrue(np.allclose(np.linalg.norm(normals, axis=1), 1, atol=1e-5))
            face = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
            self.assertTrue(np.all(np.sum(face * normals[::3], axis=1) > 0))
            color = array("COLOR_0")
            self.assertTrue(np.all((color >= 0) & (color <= 1)))
            total += len(v)
        self.assertEqual(self.report["added"], total)
        glass = next(m for m in doc["materials"] if m.get("name") == "Street glazing")
        self.assertEqual(glass["alphaMode"], "BLEND")
        self.assertEqual(glass["extras"]["facadeProbes"]["count"], 8)

    def test_invalid_config(self):
        for key, value in [
            ("version", 0),
            ("module", 0),
            ("sill", 5),
            ("entries", {"14": [1]}),
            ("entries", {"1727": [4, 5]}),
            ("span", 2),
            ("bevel", dict(self.cfg["bevel"], rays=0)),
            ("planter", dict(self.cfg["planter"], clumps=1)),
        ]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                front.validate(dict(self.cfg, **{key: value}))
        for segments in [[1727, 1727], [-1], [99999]]:
            with self.assertRaisesRegex(ValueError, "索引"):
                list(front.wall_edges(*self.old, dict(self.cfg, segments=segments)))
        bad = copy.deepcopy(self.cfg)
        bad["entries"]["1727"] = [999]
        edge = next(e for e in front.wall_edges(*self.old, bad) if e[-1] == 1727)
        with self.assertRaisesRegex(ValueError, "门廊"):
            front.add_panels(None, edge, range(8), bad)
        with self.assertRaisesRegex(ValueError, "摘要"):
            front.checked(front.ROOT / self.source, "0" * 64)

    def test_repeat(self):
        with tempfile.TemporaryDirectory(dir=front.OUT) as folder:
            report = front.build(self.cfg, Path(folder))
            self.assertEqual(report, self.report)
            self.assertEqual(
                (Path(folder) / "street-front.glb").read_bytes(),
                (self.path / "street-front.glb").read_bytes(),
            )


if __name__ == "__main__":
    unittest.main()
