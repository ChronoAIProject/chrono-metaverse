# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "scipy==1.18.1"]
# ///
"""检查地面批次的输出，故障注入仅使用内存副本。"""

import io
import json
import sys
import unittest
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image

sys.dont_write_bytecode = True
from ground import AUDIT, OUT, ROAD, ROOT, Model, bounds, build_one, sha, verify


class GroundTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.assets = json.loads((OUT / "assets.json").read_bytes())
        cls.report = json.loads((OUT / "report.json").read_bytes())
        cls.config = json.loads(Path(__file__).with_name("ground.v1.json").read_bytes())
        manifest = json.loads((AUDIT / "manifest.json").read_bytes())
        cls.files = {a["hash"]: ROOT / a["path"] for a in manifest["assets"]}
        snap = json.loads((AUDIT / "base.json").read_bytes())
        cls.base = {item["id"]: item["body"] for item in snap["entities"]}

    def original(self, key):
        return self.files[self.base[key]["assetHash"]].read_bytes()

    def test_alignment_and_images(self):
        self.assertEqual(set(self.assets), set(self.config["models"]))
        self.assertEqual(set(self.assets), set(self.report))
        counts = Counter()
        for key, path in self.assets.items():
            with self.subTest(key=key):
                self.assertEqual((ROOT / path).resolve().parent, OUT.resolve())
                original = self.original(key)
                candidate = (ROOT / path).read_bytes()
                record = self.report[key]
                self.assertEqual(sha(original), record["source"])
                self.assertEqual(sha(candidate), record["result"])
                self.assertEqual(record["bounds"], self.base[key]["bounds"])
                old, new = Model(original), Model(candidate)
                verify(old, new)
                self.assertEqual(bounds(old), bounds(new))
                self.assertEqual(bounds(new), record["modelBounds"])
                self.assertEqual(
                    [m.get("name") for m in old.doc["meshes"]],
                    [m.get("name") for m in new.doc["meshes"]],
                )
                counts["accessors"] += len(old.doc["accessors"])
                for image in new.doc["images"]:
                    with Image.open(io.BytesIO(new.views[image["bufferView"]])) as im:
                        self.assertEqual(im.get_format_mimetype(), image["mimeType"])
                        im.load()
                for i, (before, after) in enumerate(zip(old.materials, new.materials)):
                    if before["name"] not in record["slots"]:
                        self.assertEqual(before, after)
                        continue
                    self.assertNotEqual(before, after)
                    counts["slots"] += 1
                    counts["AO"] += int("occlusionTexture" in before)
                    for mat, sign in ((after, 1), (before, -1)):
                        counts["newNormal"] += sign * ("normalTexture" in mat)
                        counts["newMR"] += sign * (
                            "metallicRoughnessTexture" in mat["pbrMetallicRoughness"]
                        )
                    pbr = after["pbrMetallicRoughness"]
                    self.assertTrue(all(0 <= v <= 1 for v in pbr["baseColorFactor"]))
                    self.assertEqual(before.get("alphaMode"), after.get("alphaMode"))
                    self.assertEqual(
                        before.get("alphaCutoff"), after.get("alphaCutoff")
                    )
                    self.assertEqual(
                        before["pbrMetallicRoughness"].get("metallicFactor"),
                        pbr.get("metallicFactor"),
                    )
                    for binding in [
                        pbr["baseColorTexture"],
                        pbr["metallicRoughnessTexture"],
                        after["normalTexture"],
                    ]:
                        new.image(binding)
                        uv = "TEXCOORD_" + str(binding.get("texCoord", 0))
                        for part in new.parts:
                            if part.get("material") != i:
                                continue
                            data = new.read(part["attributes"][uv])
                            self.assertTrue(
                                np.isfinite(data).all()
                                and np.ptp(data.astype(float), axis=0).min() > 0
                            )
                            counts["bindings"] += 1
                for part in new.parts:
                    accessor = part.get("indices", part["attributes"]["POSITION"])
                    counts["triangles"] += new.doc["accessors"][accessor]["count"] // 3
        print(len(self.assets), dict(counts))

    def test_fullerton_alignment(self):
        road = Model((ROOT / self.assets[ROAD]).read_bytes())
        pilot = Model(self.original(ROAD))
        for i in (1, 2):
            self.assertEqual(
                pilot.materials[i]["pbrMetallicRoughness"]["baseColorFactor"],
                road.materials[i]["pbrMetallicRoughness"]["baseColorFactor"],
            )
        part = road.parts[0]
        uv = road.read(part["attributes"]["TEXCOORD_1"])
        pos = road.read(part["attributes"]["POSITION"])[:, [0, 2]]
        np.testing.assert_allclose(
            uv * [80, 320] - [40, 160], pos, atol=0.00002, rtol=0
        )
        self.assertEqual(road.materials[0]["occlusionTexture"]["texCoord"], 1)
        walk = Model((ROOT / self.assets["bay.fullerton-road-sidewalk"]).read_bytes())
        self.assertEqual(walk.materials[2]["name"], "Tree beds")
        self.assertEqual(
            [m["occlusionTexture"]["texCoord"] for m in walk.materials], [1, 1, 1]
        )

    def test_rejects_vegetation(self):
        for key in (
            "bay.esplanade-road-bridge",
            "bay.sands-skypark-gardens",
            "bay.artscience-palm-court",
            "bay.fullerton-entrance-shrubs",
        ):
            self.assertNotIn(key, self.assets)
            raw = self.original(key)
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "含植被"):
                build_one(key, raw, sha(raw), self.config)

    def test_rejects_corrupt_inputs(self):
        raw = self.original(ROAD)
        with self.assertRaisesRegex(ValueError, "摘要"):
            build_one(ROAD, raw, "0" * 64, self.config)
        with self.assertRaisesRegex(ValueError, "GLB"):
            Model(raw[:-1])
        bad = Model(raw)
        bad.materials[0]["name"] = "wrong surface"
        changed = bad.encode()
        with self.assertRaisesRegex(ValueError, "绑定变化"):
            build_one(ROAD, changed, sha(changed), self.config)
        bad = Model(raw)
        bad.doc["nodes"][0]["translation"] = [1, 0, 0]
        with self.assertRaisesRegex(ValueError, "nodes"):
            verify(Model(raw), bad)
        pavement = self.original("bay.fullerton-road-sidewalk")
        bad = Model(pavement)
        bad.materials[2]["occlusionTexture"]["texCoord"] = 0
        with self.assertRaisesRegex(ValueError, "遮蔽"):
            verify(Model(pavement), bad)


if __name__ == "__main__":
    unittest.main()
