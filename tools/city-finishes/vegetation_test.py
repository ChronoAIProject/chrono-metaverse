# /// script
# requires-python = ">=3.12"
# dependencies = ["pillow==13.0.0", "numpy==2.5.5"]
# ///
"""运行前先生成 assets.json。校验完整产物与损坏输入，不对原文件写入。"""

import json
import sys
import unittest
from collections import Counter
from io import BytesIO

import numpy as np
from PIL import Image

sys.dont_write_bytecode = True
import vegetation as v


def read_map(doc, parts, ref):
    src = doc["textures"][ref["index"]]["source"]
    img = doc["images"][src]
    with Image.open(BytesIO(parts[img["bufferView"]])) as tex:
        return tex.convert("RGBA")


class VegetationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.samples = {id_: raw for id_, _, raw in v.sources() if id_ in v.FOCUS}

    def test_batch(self):
        assets = json.loads((v.OUTPUT / "assets.json").read_text())
        report = json.loads((v.OUTPUT / "report.json").read_text())
        self.assertEqual(set(assets), set(report["records"]))
        self.assertEqual(len(assets), 72)
        self.assertTrue(v.FOCUS <= assets.keys())
        self.assertEqual(sum(id_.startswith("landscape.canopy") for id_ in assets), 14)
        seen = Counter()
        totals = Counter()
        for entity, body, raw in v.sources():
            with self.subTest(entity=entity):
                record = report["records"][entity]
                path = v.OUTPUT / (record["sha256"] + ".glb")
                self.assertEqual(
                    assets.pop(entity), path.relative_to(v.ROOT).as_posix()
                )
                output = v.checked(path, record["sha256"])
                self.assertEqual(record["source"], body["assetHash"])
                before, old = v.unpack(raw)
                after, new = v.unpack(output)
                totals.update(
                    inputBytes=len(raw),
                    outputBytes=len(output),
                    inputPixels=v.pixels(before, old),
                    outputPixels=v.pixels(after, new),
                )
                self.check_model(before, old, after, new, seen)
        self.assertEqual(assets, {})
        self.assertEqual(set(seen) - {"unchanged", "normalKept"}, set(v.ROLE))
        self.assertEqual(seen.pop("unchanged"), 14)
        self.assertEqual(seen.pop("normalKept"), 13)
        self.assertEqual(seen.total(), 204)
        for key, n in totals.items():
            self.assertEqual(n, report["summary"][key])
        self.assertLessEqual(totals["outputBytes"], totals["inputBytes"])
        self.assertLessEqual(totals["outputPixels"], totals["inputPixels"] * 1.06)

    def check_model(self, before, old, after, new, seen):
        # 原访问器、场景、节点、变换、材质以外的所有顶层属性必须完全相同。
        for key in before.keys() - {
            "materials",
            "buffers",
            "bufferViews",
            "images",
            "textures",
        }:
            self.assertEqual(before[key], after[key], key)
        base_views = set()
        self.assertEqual(
            before["textures"], after["textures"][: len(before["textures"])]
        )
        for a, b in zip(before["materials"], after["materials"], strict=True):
            name = a["name"]
            if name not in v.ROLE:
                self.assertEqual(a, b)
                seen["unchanged"] += 1
                continue
            seen[name] += 1
            pbr = b["pbrMetallicRoughness"]
            base = pbr["baseColorTexture"]
            src = before["textures"][base["index"]]["source"]
            base_views.add(before["images"][src]["bufferView"])
            original = read_map(before, old, base)
            updated = read_map(after, new, base)
            self.assertEqual(original.size, updated.size)
            self.assertEqual(
                original.getchannel("A").tobytes(), updated.getchannel("A").tobytes()
            )
            self.assertNotEqual(
                original.convert("RGB").tobytes(), updated.convert("RGB").tobytes()
            )
            # 每张新图使用原始 UV 变换及采样器，通道数据有效。
            mr = pbr.pop("metallicRoughnessTexture")
            refs = [mr]
            if "normalTexture" in a:
                seen["normalKept"] += 1
            else:
                normals = b.pop("normalTexture")
                refs.append(normals)
                rgb = np.asarray(read_map(after, new, normals), dtype=np.float32)[
                    :, :, :3
                ]
                vec = rgb / 127.5 - 1
                self.assertLess(np.abs(np.linalg.norm(vec, axis=2) - 1).max(), 0.008)
                self.assertTrue((vec[:, :, 2] > 0).all())
                self.assertGreater(np.ptp(rgb[:, :, 0]), 2)
            for ref in refs:
                self.assertEqual(dict(ref, index=base["index"]), base)
                tex = after["textures"][ref["index"]]
                self.assertEqual(
                    dict(tex, source=src), before["textures"][base["index"]]
                )
                self.assertGreaterEqual(tex["source"], len(before["images"]))
            minimum, maximum = read_map(after, new, mr).getchannel("G").getextrema()
            self.assertTrue(128 <= minimum < maximum <= 246)
            self.assertEqual(pbr["roughnessFactor"], 1)
            old_pbr = a["pbrMetallicRoughness"]
            if "roughnessFactor" in old_pbr:
                pbr["roughnessFactor"] = old_pbr["roughnessFactor"]
            else:
                del pbr["roughnessFactor"]
            self.assertEqual(b, a, name)
        # 新纹理之外仅允许替换目标底图。其它图片、顶点色、UV、法线与索引按字节比较。
        for i, data in enumerate(old):
            if i not in base_views:
                self.assertTrue(data == new[i], f"缓冲视图 {i} 被修改")
            expected = dict(
                before["bufferViews"][i],
                byteOffset=after["bufferViews"][i]["byteOffset"],
                byteLength=len(new[i]),
            )
            self.assertEqual(expected, after["bufferViews"][i])
        for i, image in enumerate(before["images"]):
            if image["bufferView"] not in base_views:
                self.assertEqual(image, after["images"][i])

    def test_focus_rebuild(self):
        index = json.loads((v.OUTPUT / "assets.json").read_text())
        for entity, raw in self.samples.items():
            result, _ = v.upgrade(entity, raw)
            self.assertEqual(v.digest(result), (v.ROOT / index[entity]).stem)

    def test_reject_bad_glb(self):
        raw = self.samples["bay.fullerton-street-trees"]
        for damaged in (b"", b"xxx!" + raw[4:], raw[:-4]):
            with self.assertRaisesRegex(ValueError, "GLB"):
                v.unpack(damaged)
        doc, parts = v.unpack(raw)
        doc["images"][0]["uri"] = "external.png"
        with self.assertRaisesRegex(ValueError, "内嵌"):
            v.upgrade("test", v.pack(doc, parts))
        del doc["images"][0]["uri"]
        parts[doc["images"][0]["bufferView"]] = v.encode(Image.new("RGB", (2049, 64)))
        with self.assertRaisesRegex(ValueError, "边长"):
            v.upgrade("test", v.pack(doc, parts))

    def test_reject_shared_texture_missing_uv_and_existing_roughness(self):
        raw = self.samples["bay.beach-road-street-canopy"]
        doc, parts = v.unpack(raw)
        doc["materials"][1]["pbrMetallicRoughness"]["baseColorTexture"]["index"] = 0
        with self.assertRaisesRegex(ValueError, "跨材质"):
            v.upgrade("test", v.pack(doc, parts))
        doc, parts = v.unpack(raw)
        for m in doc["meshes"]:
            for p in m["primitives"]:
                del p["attributes"]["TEXCOORD_0"]
        with self.assertRaisesRegex(ValueError, "UV"):
            v.upgrade("test", v.pack(doc, parts))
        doc, parts = v.unpack(raw)
        doc["materials"][0]["pbrMetallicRoughness"]["metallicRoughnessTexture"] = {
            "index": 1
        }
        with self.assertRaisesRegex(ValueError, "粗糙度"):
            v.upgrade("test", v.pack(doc, parts))


if __name__ == "__main__":
    unittest.main(verbosity=2)
