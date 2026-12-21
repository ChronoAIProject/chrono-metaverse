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
            {"geometry": {"stand": {"samples": 10**8}}},
            {"geometry": {"stand": {"rowCenterGap": 0.6}}},
            {"geometry": {"stand": {"ringRadius": [0.3]}}},
            {"geometry": {"seatProfile": {"sections": [[0, 0, 0]]}}},
            {"geometry": {"dome": {"lightInterval": 0}}},
            {"geometry": {"dome": {"meridians": 1.2}}},
            {"screen": {"scan": {"count": 10**8}}},
            {"screen": {"corner": {"colors": [[0, 1, 2], [3, 4, 256]]}}},
            {"projection": {"arcs": [[1, 1]] * 17}},
            {"projection": {"gridWidth": 0}}, {"pbr": {"accents": ["unknown"]}},
            {"surfaces": {"beam": "unknown"}}, {"sources": {"mirror": "other"}},
            {"rendering": {"poolUnlit": 0}}, {"rendering": {"shading": "other"}},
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

    def test_stable_ids_and_conflicts(self):
        bindings = {**self.bindings, "entityPrefix": "custom.",
                    "template": {"sides": {"west": {"label": "左"}, "east": {"label": "右"}},
                                 "geometry": {"rows": 2}, "projection": {"size": 32}}}
        self.snapshot["entities"] = [{"id": "custom.extra", "body": {"entityId": "custom.extra"}}]
        build.build(self.snapshot, self.root, bindings)
        expected = ["east", "light-east", "south", "light-south", "west", "light-west",
                    "north", "light-north", "dome"]
        self.assertEqual(list(read_entities(self.root)), ["custom." + part for part in expected])
        self.snapshot["entities"].append({"id": "custom.east", "body": {"entityId": "custom.east"}})
        with self.assertRaisesRegex(ValueError, "冲突"):
            build.build(self.snapshot, self.root, {**bindings, "upperBuilding": "custom.east"})
        self.snapshot["entities"].append(self.snapshot["entities"][0])
        with self.assertRaisesRegex(ValueError, "重复"):
            build.build(self.snapshot, self.root, bindings)

    @unittest.skipUnless(os.getenv("ARENA_BASE"), "未指定第 349 版公开快照")
    def test_published_edits_and_rollback(self):
        source = Path(os.environ.get("ARENA_CANDIDATE") or os.environ["ARENA_BASE"])
        snapshot = json.loads(source.read_text())
        expected = {e["id"]: e["body"] for e in snapshot["entities"] if e["id"].startswith("tide-arena.")}
        mirror_id, east_id = "tide-arena.mirror", "tide-arena.east"
        mirror = expected[mirror_id]
        patch_file = self.root / "edit.json"
        patch_file.write_text(json.dumps({
            "version": 1,
            "geometry": {"stand": {"bridgeSteps": 5}, "rows": 6, "facadeDistance": 95},
            "shell": {"innerOpacity": 0.25},
            "screen": {"scan": {"count": 10, "color": [100, 200, 255]}, "yaw": 15},
            "sides": {"east": {"label": "东侧试验"}},
            "materials": {"seat": {"color": "0000ff"}},
        }))
        edited = self.root / "edited"
        build.build(snapshot, edited, template_path=patch_file, regenerate=True)
        actual = read_entities(edited)
        self.assertEqual(set(expected), set(actual))
        self.assertEqual(actual[east_id]["label"], "东侧试验")
        self.assertLess(actual[east_id]["props"]["座席数"], expected[east_id]["props"]["座席数"])
        self.assertEqual(actual[east_id]["props"]["landmark"], expected[east_id]["props"]["landmark"])
        for side in build.SIDES:
            self.assertNotEqual(actual["tide-arena." + side]["assetHash"], expected["tide-arena." + side]["assetHash"])
            self.assertEqual(actual["tide-arena.light-" + side], expected["tide-arena.light-" + side])
        self.assertEqual(actual["tide-arena.dome"], expected["tide-arena.dome"])
        changed_screen = actual[mirror_id]
        self.assertEqual(changed_screen["props"], mirror["props"])
        self.assertEqual(changed_screen["textures"], mirror["textures"])
        self.assertEqual(changed_screen["shape"]["children"][1]["material"]["color"], [100, 200, 255])
        self.assertEqual(len(changed_screen["shape"]["children"]), 30)
        self.assertEqual(changed_screen["shape"]["transform"]["yaw"], 15)
        self.assertNotEqual(changed_screen["bounds"], mirror["bounds"])
        inner = "tide-arena.shell-inner"
        self.assertEqual(actual[inner]["assetHash"], expected[inner]["assetHash"])
        self.assertEqual(actual[inner]["material"]["opacity"], 0.25)
        self.assertEqual(actual[inner]["props"]["backgroundView"]["maxDistance"], 95)
        self.assertEqual(actual["tide-arena.shell-outer"]["props"]["backgroundView"]["minDistance"], 95)
        ops = json.loads((edited / "ops.json").read_text())
        self.assertEqual({op["entity"]["entityId"] for op in ops},
                         {key for key in expected if expected[key] != actual[key]}
                         | set(mirror["props"]["arenaBindings"]["facades"]))
        self.assertTrue(all(op["op"] == "placeEntity" for op in ops))
        self.assertEqual(json.loads(source.read_text()), snapshot)

        # 从冻结输入撤销模板改动，并故意破坏派生值，排除复用旧实体冒充重建。
        broken = copy.deepcopy(snapshot)
        targets = {e["id"]: e["body"] for e in broken["entities"]}
        meshes = set(expected) - {inner, "tide-arena.shell-outer", "tide-arena.deck", mirror_id}
        self.assertEqual(len(meshes), 9)
        for key in meshes:
            body = targets[key]
            body.pop("assetHash")
            body.pop("bounds")
            body.pop("material")
            body["props"].pop("座席数", None)
            body["props"].pop("backgroundView")
        targets[mirror_id]["shape"]["children"][1]["points"][0][1] += 1
        targets[inner]["material"]["opacity"] = 0
        restored = self.root / "restored"
        build.build(broken, restored, regenerate=True)
        self.assertEqual(read_entities(restored), expected)
        self.assertEqual({op["entity"]["entityId"] for op in json.loads((restored / "ops.json").read_text())},
                         meshes | {mirror_id, inner})
        print(f"编辑 {len(ops)} 项，撤销模板并恢复 9 条网格、镜像和内层投影，13 条与基准完全一致")

    @unittest.skipUnless(os.getenv("ARENA_BASE"), "未指定第 349 版公开快照")
    def test_source_opt_in_and_failure(self):
        source = Path(os.environ.get("ARENA_CANDIDATE") or os.environ["ARENA_BASE"])
        snapshot = json.loads(source.read_text())
        bodies = {e["id"]: e["body"] for e in snapshot["entities"]}
        mirror, shell = "tide-arena.mirror", "tide-arena.shell-outer"
        props = bodies[mirror]["props"]
        old = bodies[mirror]["textures"]
        bodies[mirror]["textures"] = []
        with self.assertRaisesRegex(ValueError, "textures"):
            build.build(snapshot, self.root / "broken", regenerate=True)
        bodies[mirror]["textures"] = old
        previous = bodies[shell]["assetHash"]
        bodies[shell]["assetHash"] = "bad"
        with self.assertRaisesRegex(ValueError, "assetHash"):
            build.build(snapshot, self.root / "broken", regenerate=True)
        self.assertFalse((self.root / "broken").exists())
        bodies[shell]["assetHash"] = previous
        patch_file = self.root / "follow.json"
        patch_file.write_text(json.dumps({"version": 1, "sources": {"mirror": "bound", "shell": "bound"}}))
        build.build(snapshot, self.root, template_path=patch_file, regenerate=True)
        entities = read_entities(self.root)
        bound = props["arenaBindings"]
        self.assertEqual(entities[shell]["assetHash"], bodies[bound["upperBuilding"]]["assetHash"])
        self.assertNotEqual(entities[mirror]["textures"], old)
        self.assertEqual(entities[mirror]["props"]["broadcastTour"], props["broadcastTour"])
        self.assertEqual({op["entity"]["entityId"] for op in json.loads((self.root / "ops.json").read_text())},
                         {mirror, shell, "tide-arena.shell-inner"})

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
        baseline = json.loads(source.read_text())
        candidate_file = Path(os.environ.get("ARENA_CANDIDATE", source))
        snapshot = json.loads(candidate_file.read_text())
        self.assertEqual(snapshot, baseline)
        self.assertEqual((snapshot["spaceId"], snapshot["seq"]), ("chronoai-lobby", 349))
        before = copy.deepcopy(snapshot)
        existing = {e["id"]: e["body"] for e in baseline["entities"] if e["id"].startswith("tide-arena.")}
        self.assertEqual(len(existing), 13)
        safe, candidate, legacy = (self.root / name for name in ("safe", "candidate", "legacy"))
        start = time.perf_counter()
        build.build(snapshot, safe)
        safe_ms = (time.perf_counter() - start) * 1000
        self.assertEqual(read_entities(safe), existing)
        self.assertEqual((safe / "ops.json").read_text(), "[]")
        self.assertEqual(resources(safe), (0, 0, 0))
        start = time.perf_counter()
        with patch.object(build, "shape_screen", wraps=build.shape_screen) as shape, \
                patch.object(build, "write_mesh", wraps=build.write_mesh) as bake:
            build.build(snapshot, candidate, regenerate=True)
            self.assertEqual(bake.call_count, 9)
            shape.assert_called_once()
        bake_ms = (time.perf_counter() - start) * 1000
        self.assertEqual(snapshot, before)
        original = subprocess.check_output(["git", "show", LEGACY], cwd=HERE)
        subprocess.run([sys.executable, "-", source, legacy], input=original, check=True)
        self.assertEqual(sorted(p.name for p in legacy.iterdir()), sorted(p.name for p in candidate.iterdir()))
        for path in legacy.glob("*.glb"):
            self.assertTrue(path.read_bytes() == (candidate / path.name).read_bytes(), path.name)
        baked = read_entities(candidate)
        self.assertEqual(len(json.loads((candidate / "entities.json").read_text())), 13)
        self.assertEqual(baked, existing)
        self.assertEqual(json.loads((candidate / "ops.json").read_text()), [])
        seats = [baked["tide-arena." + part]["props"]["座席数"] for part in build.SIDES]
        self.assertEqual(seats, [306, 248, 306, 248])
        self.assertEqual(sum(seats), 1108)
        self.assertEqual(len(list(candidate.glob("*.glb"))), 9)
        for path in candidate.glob("*.glb"):
            key = "tide-arena." + path.stem
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            self.assertEqual(digest, baked[key]["assetHash"])
            self.assertEqual(digest, existing[key]["assetHash"])
        historical = read_entities(legacy)
        diffs = {key for key in existing if existing[key] != historical[key]}
        self.assertEqual(diffs, {"tide-arena.shell-inner", "tide-arena.shell-outer", "tide-arena.mirror"})
        self.assertEqual(len(json.loads((legacy / "ops.json").read_text())), 3)
        self.assertNotEqual(historical["tide-arena.mirror"]["textures"], existing["tide-arena.mirror"]["textures"])
        for name in ("tide-arena.shell-inner", "tide-arena.shell-outer"):
            self.assertNotEqual(historical[name]["assetHash"], existing[name]["assetHash"])
            self.assertNotEqual(historical[name]["props"], existing[name]["props"])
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
        print(f"输入 {candidate_file.name}，旧差异 {sorted(diffs)}，重建差异 0，9 个 GLB 与历史字节和发布哈希一致")


if __name__ == "__main__":
    unittest.main()
