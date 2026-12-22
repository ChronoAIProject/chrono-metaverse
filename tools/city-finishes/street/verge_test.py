# /// script
# requires-python = ">=3.12"
# dependencies = ["numpy==2.5.5", "pillow==13.0.0", "shapely==2.2.0", "scipy==1.18.1"]
# ///
"""只读核验已交付 GLB，复建仅在内存，故障注入使用独立临时目录。"""

import copy
import json
import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import numpy as np
import shapely as sh

sys.dont_write_bytecode = True
import verge as v


def image(model, name, role="baseColorTexture"):
    mat = v.material(model, name)
    binding = mat.get(role) or mat["pbrMetallicRoughness"][role]
    return v.texture_array(model, binding)


class Verge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config = json.loads(v.CONFIG_PATH.read_bytes())
        cls.inputs, cls.entities = v.sources(cls.config)
        cls.old = {k: v.Model(raw) for k, raw in cls.inputs.items()}
        cls.paths = {
            k: (v.ROOT / path).resolve()
            for k, path in json.loads((v.OUT / "assets.json").read_bytes()).items()
        }
        cls.data = {k: path.read_bytes() for k, path in cls.paths.items()}
        cls.new = {k: v.Model(raw) for k, raw in cls.data.items()}
        cls.report = json.loads((v.OUT / "report.json").read_bytes())

    def test_manifest_and_sdk(self):
        self.assertEqual(set(self.paths), {v.ROAD, v.WALK})
        self.assertEqual(set(self.report), set(self.paths))
        measured = v.sdk(self.paths)
        for k, path in self.paths.items():
            old, new, report = self.old[k], self.new[k], self.report[k]
            self.assertEqual(path.parent, v.OUT)
            self.assertEqual(self.entities[k]["assetHash"], report["source"])
            self.assertEqual(v.sha(self.data[k]), report["result"])
            self.assertNotEqual(report["result"], report["source"])
            self.assertEqual(measured[k], report["sdk"])
            self.assertEqual(v.bounds(old), v.bounds(new))
            self.assertEqual(
                v.bounds(new), [measured[k]["box"][a] for a in ("min", "max")]
            )
            old_count = sum(len(old.read(p["indices"])) // 3 for p in old.parts)
            self.assertEqual(
                measured[k]["triangles"] - old_count, report["addedTriangles"]
            )
            self.assertLessEqual(
                report["addedTriangles"], self.config["maxAddedTriangles"]
            )
            self.assertLessEqual(
                len(self.data[k]) - len(self.inputs[k]), self.config["maxBytesIncrease"]
            )
            self.assertEqual(len(new.parts) - len(old.parts), int(k == v.ROAD))
            self.assertEqual(
                len(new.doc["images"]) - len(old.doc["images"]), int(k == v.ROAD)
            )

    def test_geometry_anchor_material_bindings(self):
        for k, src in self.old.items():
            dst = self.new[k]
            self.assertEqual(src.doc.get("scene"), dst.doc.get("scene"))
            self.assertEqual(
                src.doc["nodes"], dst.doc["nodes"][: len(src.doc["nodes"])]
            )
            self.assertEqual(
                src.doc["scenes"][0]["nodes"],
                dst.doc["scenes"][0]["nodes"][: len(src.doc["scenes"][0]["nodes"])],
            )
            self.assertEqual(
                [m["name"] for m in src.materials], [m["name"] for m in dst.materials]
            )
            for j, p in enumerate(src.parts):
                generated = copy.deepcopy(dst.parts[j])
                if src.materials[p["material"]]["name"] == v.GRASS:
                    generated["attributes"].pop("TEXCOORD_1")
                self.assertEqual(generated, p)
            for j, a in enumerate(src.doc["accessors"]):
                self.assertEqual(a, dst.doc["accessors"][j])
                i = a["bufferView"]
                self.assertEqual(src.views[i], dst.views[i])
            for mat in src.materials:
                name = mat["name"]
                if name in {"Lane paint", "Bus lane paint", "Tree beds"}:
                    self.assertEqual(mat, v.material(dst, name))
                    np.testing.assert_array_equal(image(src, name), image(dst, name))
                bindings = [mat["pbrMetallicRoughness"]["metallicRoughnessTexture"]]
                if "occlusionTexture" in mat:
                    bindings.append(mat["occlusionTexture"])
                    self.assertEqual(
                        mat["occlusionTexture"]["index"],
                        v.material(dst, name)["occlusionTexture"]["index"],
                    )
                if name not in {v.KERB, "Kerbstone"}:
                    bindings.append(mat["normalTexture"])
                for binding in bindings:
                    i = src.image(binding)["bufferView"]
                    self.assertEqual(src.views[i], dst.views[i])

    def test_litter_clearance_crease_and_winding(self):
        road, walk = self.new[v.ROAD], self.old[v.WALK]
        ground = v.faces(self.old[v.ROAD], v.GRASS)
        grass = v.footprint(ground)
        self.assertEqual(len(sh.get_parts(grass)), 6)
        part = road.parts[-1]
        count = self.config["contact"]["leafCount"]
        points = (
            road.read(part["attributes"]["POSITION"]).astype(float).reshape(count, 8, 3)
        )
        normals = road.read(part["attributes"]["NORMAL"]).reshape(count, 8, 3)
        np.testing.assert_allclose(np.linalg.norm(normals, axis=2), 1, atol=1e-5)
        np.testing.assert_array_equal(points[:, [0, 2, 3]], points[:, [4, 6, 7]])
        self.assertGreater(
            np.min(np.linalg.norm(normals[:, 3] - normals[:, 7], axis=1)), 0.05
        )
        idx = road.read(part["indices"]).reshape(-1, 3)
        tri = points.reshape(-1, 3)[idx]
        self.assertEqual(len(tri), count * 4)
        self.assertTrue(
            (np.cross(tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 0])[:, 1] > 0).all()
        )
        shapes = sh.polygons(points[:, [0, 1, 2, 5]][:, :, [0, 2]])
        self.assertTrue(sh.contains(grass, shapes).all())
        self.assertTrue(
            sh.disjoint(v.footprint(v.faces(road, "Asphalt")), shapes).all()
        )
        self.assertTrue(sh.disjoint(v.footprint(v.faces(road, v.KERB)), shapes).all())
        holes = v.reserve(walk, self.entities)
        self.assertGreaterEqual(
            sh.distance(holes, shapes).min(),
            self.config["contact"]["bedBuffer"] - 0.001,
        )
        tree = sh.STRtree(sh.polygons(ground[:, :, [0, 2]]))
        i, j = tree.query(shapes, predicate="within")
        self.assertEqual(len(np.unique(i)), count)
        src = ground[j]
        plane = np.linalg.solve(
            np.concatenate((src[:, :, [0, 2]], np.ones((len(i), 3, 1))), axis=2),
            src[:, :, 1:2],
        )
        surface = (
            np.concatenate((points[i][:, :, [0, 2]], np.ones((len(i), 8, 1))), axis=2)
            @ plane
        )
        gap = points[i, :, 1] - surface[:, :, 0]
        self.assertGreater(gap.min(), 0.001)
        self.assertLess(gap.max(), 0.015)
        self.assertGreater((gap[:, 2] - gap[:, 3]).min(), 0.007)
        print(
            "叶片距草面毫米",
            np.round([gap.min(), gap.max()], 6) * 1000,
            "最小树穴间距米",
            round(float(sh.distance(holes, shapes).min()), 3),
        )

    def test_blender_round_trip_read_only(self):
        script = """
import bpy, json, sys
from pathlib import Path
out = Path('.scene-audit/street/verge')
report = json.loads((out / 'report.json').read_bytes())
for key, rel in json.loads((out / 'assets.json').read_bytes()).items():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    status = bpy.ops.import_scene.gltf(filepath=str(Path(rel).resolve()),
                                       merge_vertices=False, import_pack_images=True)
    assert 'FINISHED' in status
    meshes = [o.data for o in bpy.data.objects if o.type == 'MESH']
    assert sum(len(m.loop_triangles) for m in meshes) == report[key]['sdk']['triangles']
    assert all(im.packed_file and min(im.size) > 0 for im in bpy.data.images if im.type == 'IMAGE')
    if 'leaves' in report[key]:
        leaf = bpy.data.objects['Verge litter'].data
        assert len(leaf.vertices) == report[key]['leaves'] * 8
        assert len(leaf.loop_triangles) == report[key]['addedTriangles']
        assert leaf.has_custom_normals and len(leaf.color_attributes) == 1
"""
        process = subprocess.run(
            [
                "uv",
                "run",
                "--offline",
                "--python",
                "3.11",
                "--with",
                "bpy==4.5.17",
                "--with",
                "numpy<2",
                "python",
                "-B",
                "-c",
                script,
            ],
            cwd=v.ROOT,
            text=True,
            check=False,
            capture_output=True,
        )
        self.assertEqual(process.returncode, 0, process.stderr)

    def test_bmesh_joints_and_material_response(self):
        for k, kerb in [(v.ROAD, v.KERB), (v.WALK, "Kerbstone")]:
            src, dst = self.old[k], self.new[k]
            self.assertTrue(self.report[k]["blender"]["version"].startswith("4.5.17"))
            before = image(src, kerb, "normalTexture")
            after = image(dst, kerb, "normalTexture")
            dy = (after - before)[:, :, 1].mean(axis=1)
            self.assertGreater(dy.max(), 10)
            self.assertLess(dy.min(), -10)
            self.assertLess(np.median(abs(dy)), 3)
            self.assertLess(
                image(dst, kerb)[0].mean(), image(dst, kerb)[12].mean() - 12
            )
            self.assertLess(
                v.material(dst, kerb)["pbrMetallicRoughness"]["baseColorFactor"][0],
                v.material(src, kerb)["pbrMetallicRoughness"]["baseColorFactor"][0],
            )
        for k, slot in [
            (v.ROAD, "Asphalt"),
            (v.ROAD, "Granite margin"),
            (v.WALK, "Coursed granite"),
        ]:
            self.assertGreater(
                image(self.new[k], slot).mean(), image(self.old[k], slot).mean() + 10
            )
        stats = self.report[v.ROAD]
        self.assertLess(stats["edgeAO"], stats["interiorAO"] - 0.15)
        self.assertEqual(
            v.material(self.new[v.ROAD], v.GRASS)["occlusionTexture"]["texCoord"], 1
        )
        self.assertLess(
            v.material(self.new[v.WALK], "Coursed granite")["occlusionTexture"][
                "strength"
            ],
            1,
        )

    def test_source_and_budget_failures(self):
        with self.assertRaisesRegex(ValueError, "摘要"):
            v.source_path({}, "0" * 64)
        with self.assertRaisesRegex(ValueError, "越过"):
            v.source_path({"bad": str(v.OUT / "bad.glb")}, "bad")
        with self.assertRaisesRegex(ValueError, "摘要不符"):
            v.source_path({"bad": ".scene-audit/upgrade/street.glb"}, "bad")
        with self.assertRaisesRegex(ValueError, "GLB"):
            v.Model(self.inputs[v.ROAD][:-1])
        for key, value, msg in [
            ("leafCount", 999, "三角"),
            ("tipCurl", 0.08, "卷曲"),
            ("seamDepth", 0.4, "接缝"),
            ("atlas", [4096, 4096], "遮蔽图"),
        ]:
            cfg = copy.deepcopy(self.config)
            cfg["contact" if key in cfg["contact"] else "blender"][key] = value
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, msg):
                v.build(cfg)
        bad = copy.deepcopy(self.config)
        bad["targets"]["bay.fullerton-street-trees"] = {}
        with self.assertRaisesRegex(ValueError, "目标"):
            v.sources(bad)
        bad = copy.deepcopy(self.config)
        bad["baseline"] = "0" * 64
        with self.assertRaisesRegex(ValueError, "基线"):
            v.sources(bad)

    def test_rebuild_in_memory(self):
        raw, report = v.build(self.config)
        self.assertEqual(
            {k: v.sha(data) for k, data in raw.items()},
            {k: r["result"] for k, r in self.report.items()},
        )
        for k in raw:
            self.assertEqual(raw[k], self.data[k])
            self.assertEqual(
                report[k], {a: b for a, b in self.report[k].items() if a != "sdk"}
            )

    def test_sdk_failure_keeps_last_manifest(self):
        with TemporaryDirectory(dir=v.OUT) as tmp:
            out = Path(tmp)
            for name in ["assets.json", "report.json"]:
                (out / name).write_bytes(b"last")
            with (
                patch.object(v, "OUT", out),
                patch.object(v, "build", return_value=(self.data, {})),
                patch.object(v, "sdk", side_effect=ValueError("SDK failed")),
                self.assertRaisesRegex(ValueError, "SDK failed"),
            ):
                v.publish_local(self.config)
            self.assertEqual(
                {p.name: p.read_bytes() for p in out.iterdir()},
                {"assets.json": b"last", "report.json": b"last"},
            )

    def test_scene_rollback(self):
        script = """
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {rehearse} from './tools/city-finishes/build.mjs';
const before=JSON.parse(readFileSync('.scene-audit/upgrade/candidate.json'));
const after=structuredClone(before);
const report=JSON.parse(readFileSync('.scene-audit/street/verge/report.json'));
for(const [id,r] of Object.entries(report)) {
  const body=after.entities.find(e=>e.id===id).body;
  assert.equal(body.assetHash,r.source);
  body.assetHash=r.result;
}
const plan=rehearse(before, after);
assert.equal(plan.changes.length,2);
assert.equal(plan.undo.length,2);
"""
        proc = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=v.ROOT,
            text=True,
            check=False,
            capture_output=True,
        )
        self.assertEqual(proc.returncode, 0, proc.stderr)


if __name__ == "__main__":
    unittest.main()
