"""把 Studio 导出的公开 GLB 按机位批量拍摄。"""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import bpy

sys.path.insert(0, str(Path(__file__).parent))
from render import COOL, WARM, bay, frame, light, meeting, style
from shots import ANGLES
from shore import banks


def load(path, key, metal):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    if metal:
        pref = bpy.context.preferences.addons["cycles"].preferences
        pref.compute_device_type = "METAL"
        devices = pref.get_devices_for_type("METAL")
        if not any(d.type == "METAL" for d in devices):
            raise RuntimeError("未发现 Metal 设备")
        for d in devices:
            d.use = d.type == "METAL"
    if "FINISHED" not in bpy.ops.import_scene.gltf(filepath=str(path), import_pack_images=True):
        raise RuntimeError("无法导入模型")
    scene = bpy.context.scene
    bpy.ops.object.camera_add()
    scene.camera = bpy.context.object
    style(scene, key)
    if key == "street-corner":
        meeting()
    if key == "marina-bay-office":
        bay(scene)
        for mesh in scene.objects:
            if mesh.name == "玻璃" and mesh.type == "MESH":
                for mat in mesh.data.materials:
                    shader = mat.node_tree.nodes.get("Principled BSDF")
                    if shader and shader.inputs["Alpha"].default_value < 1:
                        shader.inputs["Alpha"].default_value = .08
    if key in ("marina-bay", "marina-bay-office"):
        banks(scene)
    if key == "flower-town":
        light((1.97,-3.5,2.08),(1.17,-3.53,.9),84,.55,WARM)
        light((3.6,-4.54,2.5),(1,-2.6,1.06),215,1.66,COOL)
        light((4.43,-3.95,2.37),(4.12,-3.42,1.21),54,.7,WARM)
        light((4.82,-1.79,2.3),(3.83,-1.52,1.48),24,.6,WARM)
    if key in ("marina-bay-office","chronoai-lobby","street-corner"):
        light((3.18,-13.72,2.54),(2.93,-14.44,.82),143,1.8,(1,.62,.33))
        light((3.5,-9,2.45),(5,-11,.78),72,2.35,(.32,.57,1))
    if key == "street-corner":
        light((4.48,4.12,2.38),(3.85,4.8,1.12),66,1,WARM)
    scene.view_settings.exposure = -.27 if key != "marina-bay" else -.65
    scene.render.engine = "CYCLES"
    scene.cycles.device = "GPU" if metal else "CPU"
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 7
    scene.cycles.sample_clamp_indirect = 4
    scene.cycles.adaptive_threshold = .02
    scene.render.use_persistent_data = True
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.resolution_percentage = 100
    return scene


def main():
    cli = argparse.ArgumentParser()
    cli.add_argument("--models", type=Path, required=True)
    cli.add_argument("--output", type=Path, required=True)
    cli.add_argument("--width", type=int, default=3360)
    cli.add_argument("--samples", type=int, default=64)
    cli.add_argument("--metal", action="store_true")
    cli.add_argument("only", nargs="*")
    args = cli.parse_args(sys.argv[sys.argv.index("--") + 1:])
    target = args.output.resolve()
    target.mkdir(parents=True, exist_ok=True)
    requested = set(args.only)
    for key, shots in ANGLES.items():
        scene = None
        for i, (title, *shot) in enumerate(shots, 1):
            name = f"{key}-{i:02}"
            if args.only and key not in args.only and name not in args.only:
                continue
            requested.discard(key)
            requested.discard(name)
            if scene is None:
                source = (args.models / (key + ".glb")).resolve()
                meta = json.loads(source.with_suffix(".json").read_text())
                if meta["id"] != key or hashlib.sha256(source.read_bytes()).hexdigest() != meta["sha256"]:
                    raise ValueError("模型与版本记录不一致 " + key)
                scene = load(source, key, args.metal)
                scene.render.resolution_x = args.width
                scene.render.resolution_y = round(args.width * 9 / 21)
                scene.cycles.samples = args.samples
            distant = abs(shot[0][0]) > 100
            frame(scene, shot, distant)
            scene.render.filepath = str(target / (name + ".png"))
            if "FINISHED" not in bpy.ops.render.render(write_still=True):
                raise RuntimeError("渲染失败 " + name)
            info = dict(meta, title=title, shot=shot, samples=args.samples,
                        blender=bpy.app.version_string, device=scene.cycles.device)
            (target / (name + ".json")).write_text(json.dumps(info, ensure_ascii=False, indent=2))
    if requested:
        cli.error("未知机位 " + str(requested))


if __name__ == "__main__":
    main()
