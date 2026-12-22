"""本地工作室固定脚本，由宿主通过 Blender 后台进程执行。"""

import json
import math
from pathlib import Path

import bpy
from mathutils import Matrix, Vector


def to_blender(point):
    # 与 Blender 的 glTF 导入器一致，右手坐标系从 Y 向上转到 Z 向上。
    x, y, z = point
    return Vector((x, -z, y))


def link(scene, data, position):
    obj = bpy.data.objects.new(data.name, data)
    scene.collection.objects.link(obj)
    obj.location = position
    return obj


def compose(scene, camera):
    eye = to_blender(camera["position"])
    direction = to_blender(camera["target"]) - eye
    distance = direction.length
    forward = direction.normalized()
    right = forward.cross(Vector((0, 0, 1)))
    if right.length < 1e-8:
        right = Vector((1, 0, 0))
    right.normalize()
    up = right.cross(forward)
    data = bpy.data.cameras.new("取景")
    data.sensor_fit = "VERTICAL"
    data.lens = data.sensor_height / (2 * math.tan(math.radians(camera["fov"]) / 2))
    data.clip_start = max(0.000001, distance / 10000)
    data.clip_end = max(1000, distance * 1000)
    scene.camera = link(scene, data, eye)
    scene.camera.rotation_euler = Matrix((right, up, -forward)).transposed().to_euler()

    world = bpy.data.worlds.new("漫射天光")
    world.use_nodes = True
    # 摄影机背景与天光分开，保持物体表面的反射和暗部层次。
    nodes = world.node_tree.nodes
    sky = next(node for node in nodes if node.type == "BACKGROUND")
    light_path = nodes.new("ShaderNodeLightPath")
    color = nodes.new("ShaderNodeMixRGB")
    color.inputs[1].default_value = (0.68, 0.79, 1.0, 1)
    color.inputs[2].default_value = (0.052, 0.061, 0.076, 1)
    world.node_tree.links.new(light_path.outputs["Is Camera Ray"], color.inputs[0])
    world.node_tree.links.new(color.outputs[0], sky.inputs["Color"])
    sky.inputs["Strength"].default_value = 0.34
    scene.world = world
    sun = bpy.data.lights.new("日光", "SUN")
    sun.energy = 3.4
    sun.color = (1, 0.86, 0.71)
    sun.angle = math.radians(8)
    source = to_blender((-0.92, 1.0, 0.63))
    link(scene, sun, source).rotation_euler = (-source).to_track_quat("-Z", "Y").to_euler()

    # 封闭室内可能完全挡住日光，随摄影机放一盏柔光灯。能量按距离平方缩放。
    fill = bpy.data.lights.new("柔光", "AREA")
    fill.shape = "DISK"
    fill.size = distance * 0.5
    fill.energy = distance**2 * 6
    lamp = link(scene, fill, eye + up * (distance * 0.1))
    lamp.rotation_euler = scene.camera.rotation_euler


def main():
    request = Path(__file__).with_name("request.json")
    job = json.loads(request.read_text(encoding="utf-8"))
    output = Path(job["output"])
    print("CHRONO_IMPORT", flush=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    result = bpy.ops.import_scene.gltf(filepath=job["model"], import_pack_images=True)
    scene = bpy.context.scene
    if "FINISHED" not in result or not any(
        obj.type == "MESH" and obj.data.polygons for obj in scene.objects
    ):
        raise ValueError("GLB 中没有可渲染的网格")
    compose(scene, job["camera"])

    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = job["samples"]
    scene.cycles.use_denoising = True
    scene.render.resolution_x = job["width"]
    scene.render.resolution_y = job["height"]
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(output / "render.png")
    print("CHRONO_RENDER", flush=True)
    if "FINISHED" not in bpy.ops.render.render(write_still=True):
        raise RuntimeError("图片渲染中断")

    # 发布时宿主会移动整个目录。贴图打包进工程，图片路径相对工程保存。
    print("CHRONO_SAVE", flush=True)
    bpy.ops.file.pack_all()
    scene.render.filepath = "//render.png"
    bpy.ops.wm.save_as_mainfile(
        filepath=str(output / "scene.blend"), compress=False, relative_remap=False
    )


main()
