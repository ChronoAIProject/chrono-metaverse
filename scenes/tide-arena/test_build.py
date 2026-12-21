# /// script
# requires-python = ">=3.11"
# dependencies = ["numpy", "pillow", "trimesh>=4.6,<5"]
# ///
"""离线测试。设置 ARENA_BASE 可对第 349 版与原生成器做完整回归。"""

import copy
import hashlib
import json
import os
import resource
import struct
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import build


HERE = Path(__file__).resolve().parent
LEGACY = "1f610ff2d3071fd6f046f74fefd75b8fa33acca1:scenes/tide-arena/build.py"


def read_entities(root):
    return {e["entityId"]: e for e in json.loads((root / "entities.json").read_text())}


def resources(root):
    triangles = primitives = size = 0
    for file in root.glob("*.glb"):
        data = file.read_bytes()
        size += len(data)
        length = struct.unpack_from("<I", data, 12)[0]
        doc = json.loads(data[20:20 + length])
        for mesh in doc["meshes"]:
            for primitive in mesh["primitives"]:
                primitives += 1
                triangles += doc["accessors"][primitive["indices"]]["count"] // 3
    return triangles, primitives, size


class ArenaTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(dir=HERE)
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.snapshot = {"regions": [{"id": "hall", "boxes": [[0, 0, 0, 120, 60, 180]]}],
                         "entities": []}
        self.bindings = {"infieldRegion": "hall", "outputRegion": "hall"}

    def test_bad_config_before_baking(self):
        for override in (
            [], {"version": 2}, {"version": True}, {"geometry": None},
            {"geometry": {"rows": 1}}, {"geometry": {"rows": 999999}},
            {"geometry": {"row": 6}}, {"geometry": {"rx": float("inf")}},
            {"geometry": {"seatPitch": 0}}, {"geometry": {"arenaScale": 1e9}},
            {"geometry": {"shellDistance": 80}}, {"projection": {"size": 8192}},
            {"projection": {"seed": -1}}, {"sides": {"west": {"rail": "missing"}}},
            {"screen": {"scale": True}}, {"screen": {"yaw": float("nan")}},
            {"screen": {"offset": [1]}}, {"materials": {"seat": {"color": "red"}}},
            {"materials": {"seat": {"opacity": -1}}}, {"shell": {"tint": [256, 0, 0]}},
        ):
            with self.subTest(override=override), self.assertRaises(ValueError):
                build.build(self.snapshot, self.root / "bad", {**self.bindings, "template": override})
        for extra in ({"screen": {"entity": "absent"}}, {"infieldRegion": "absent"},
                      {"floorY": float("nan")}, {"entityPrefix": ""}):
            with self.subTest(extra=extra), self.assertRaises(ValueError):
                build.build(self.snapshot, self.root / "bad", {**self.bindings, **extra})
        self.assertFalse((self.root / "bad").exists())

    def test_instance_override(self):
        path = self.root / "template.json"
        path.write_text(json.dumps({"version": 1, "geometry": {"rows": 4},
                                    "projection": {"size": 64}, "materials": {"edge": {"opacity": 1}}}))
        overrides = {"geometry": {"rows": 2}, "sides": {"east": {"label": "东区"}}}
        config = build.load_template(path, overrides)
        self.assertEqual(config["geometry"]["rows"], 2)
        self.assertEqual(build.load_template()["geometry"]["rows"], 8)
        self.assertEqual(build.material("edge", template=config).alphaMode, "OPAQUE")
        self.assertEqual(build.material("edge").alphaMode, "BLEND")
        self.assertEqual(build.projection_image(config).size, (64, 64))
        build.build(self.snapshot, self.root, {**self.bindings, "template": overrides}, template_path=path)
        entities = read_entities(self.root)
        self.assertEqual(len(entities), 9)
        self.assertEqual(entities["arena.east"]["label"], "东区")
        self.assertLess(entities["arena.east"]["props"]["座席数"], 306)
        self.assertLess(resources(self.root)[0], 78752)

    def test_retains_manual_changes_and_deletions(self):
        body = {"entityId": "arena.east", "assetHash": "e" * 64, "label": "自定义",
                "material": {"unlit": True}, "props": {"座席数": 3, "备注": "保留"}}
        self.snapshot["entities"] = [{"id": body["entityId"], "body": body},
                                     {"id": "arena.extra", "body": {"entityId": "arena.extra"}}]
        with patch.object(build, "projection_image", side_effect=AssertionError):
            build.build(self.snapshot, self.root, self.bindings)
        self.assertEqual(read_entities(self.root), {"arena.east": body})
        self.assertEqual((self.root / "ops.json").read_text(), "[]")
        self.assertFalse(list(self.root.glob("*.glb")))

    def test_rebuild_updates_derived_values_only(self):
        screen = {"entityId": "display", "shape": {
            "type": "plate", "points": [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]],
            "material": {"texture": "1" * 64},
        }}
        bindings = {**self.bindings, "screen": {"entity": "display", "facePath": []},
                    "template": {"geometry": {"rows": 2}, "projection": {"size": 64},
                                 "screen": {"yaw": 135, "offset": [1, 2, 3]}}}
        props = {"arenaBindings": bindings, "liveScreen": {"plate": [0]},
                 "broadcastTour": {"initial": "manual"}, "备注": "保留"}
        mirror = {"entityId": "arena.mirror", "props": props}
        east = {"entityId": "arena.east", "label": "自定义", "props": {"座席数": 306}}
        self.snapshot["entities"] = [{"id": item["entityId"], "body": item}
                                     for item in (screen, mirror, east)]
        with self.assertRaisesRegex(ValueError, "facePath"):
            build.build(self.snapshot, self.root, {**bindings, "screen": {
                "entity": "display", "facePath": [-1],
            }}, regenerate=True)
        build.build(self.snapshot, self.root, regenerate=True)
        entities = read_entities(self.root)
        self.assertEqual(entities["arena.east"]["label"], "自定义")
        self.assertTrue(0 < entities["arena.east"]["props"]["座席数"] < 306)
        rebuilt = entities["arena.mirror"]
        self.assertEqual(rebuilt["shape"]["transform"], {"position": [2, 2.5, 3], "yaw": 135})
        self.assertTrue(all(lo < hi for lo, hi in zip(rebuilt["bounds"]["min"], rebuilt["bounds"]["max"])))
        for key, value in props.items():
            self.assertEqual(rebuilt["props"][key], value)

    @unittest.skipUnless(os.getenv("ARENA_BASE"), "未指定第 349 版公开快照")
    def test_published_and_original(self):
        source = Path(os.environ["ARENA_BASE"]).resolve()
        snapshot = json.loads(source.read_text())
        self.assertEqual((snapshot["spaceId"], snapshot["seq"]), ("chronoai-lobby", 349))
        before = copy.deepcopy(snapshot)
        existing = {e["id"]: e["body"] for e in snapshot["entities"] if e["id"].startswith("tide-arena.")}
        self.assertEqual(len(existing), 13)
        safe, candidate, legacy = (self.root / name for name in ("safe", "candidate", "legacy"))
        start = time.perf_counter()
        build.build(snapshot, safe)
        safe_ms = (time.perf_counter() - start) * 1000
        self.assertEqual(read_entities(safe), existing)
        self.assertEqual((safe / "ops.json").read_text(), "[]")
        self.assertEqual(resources(safe), (0, 0, 0))
        start = time.perf_counter()
        build.build(snapshot, candidate, regenerate=True)
        bake_ms = (time.perf_counter() - start) * 1000
        self.assertEqual(snapshot, before)
        original = subprocess.check_output(["git", "show", LEGACY], cwd=HERE)
        subprocess.run([sys.executable, "-", source, legacy], input=original, check=True)
        self.assertEqual(sorted(p.name for p in legacy.iterdir()), sorted(p.name for p in candidate.iterdir()))
        for path in legacy.iterdir():
            self.assertTrue(path.read_bytes() == (candidate / path.name).read_bytes(), path.name)
        baked = read_entities(candidate)
        seats = [baked["tide-arena." + part]["props"]["座席数"] for part in build.SIDES]
        self.assertEqual(seats, [306, 248, 306, 248])
        self.assertEqual(sum(seats), 1108)
        self.assertEqual(len(list(candidate.glob("*.glb"))), 9)
        for path in candidate.glob("*.glb"):
            key = "tide-arena." + path.stem
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(digest, baked[key]["assetHash"])
            self.assertEqual(digest, existing[key]["assetHash"])
        diffs = {key for key in existing if existing[key] != baked[key]}
        self.assertEqual(diffs, {"tide-arena.shell-inner", "tide-arena.shell-outer", "tide-arena.mirror"})
        for key, body in existing.items():
            self.assertEqual(body["label"], baked[key]["label"])
            for prop in ("landmark", "liveScreen", "broadcastTour", "arenaBindings", "backgroundView"):
                self.assertEqual(body["props"].get(prop), baked[key]["props"].get(prop))
        counts = resources(candidate)
        self.assertEqual(counts[:2], (78752, 71))
        self.assertLess(counts[2], 8 * 1024**2)
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        peak = rss / (1024**2 if sys.platform == "darwin" else 1024)
        print(f"复用 {safe_ms:.2f} ms，重建 {bake_ms:.2f} ms，三角形/图元/字节 {counts}，测试进程峰值 {peak:.1f} MiB")


if __name__ == "__main__":
    unittest.main()
