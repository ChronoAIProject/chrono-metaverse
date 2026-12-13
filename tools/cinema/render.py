"""Blender 4.5 后台渲染。参数置于 -- 后，每个输入为 空间编号=工程.blend。"""
import argparse
import math
import sys
from pathlib import Path

import bpy
from mathutils import Vector


# Blender 世界坐标，单位为米。分别为机位、对焦点、全画幅焦距、光圈。
SHOTS = {
    "chronoai-lobby": ((7.67, -7.91, 1.38), (4.05, -11.15, 1.0), 28, 1.4),
    "flower-town": ((2.41, -4.76, 1.48), (4.17, -1.83, 1.34), 32, 1.15),
    "chronoai-office": ((3.18, -8.36, 1.31), (6.1, -4.6, .97), 31, 1.5),
    "street-corner": ((2.45, 3.27, 1.42), (2.64, 4.80, .98), 35, 1.8),
    "marina-bay": ((-1075, -1150, 114), (46, -315, 5), 31, 5.6),
    "marina-bay-office": ((2.11, -13.82, 1.23), (5.21, -10.95, .95), 33, 1.15),
}
WARM = (1.0, 0.49, 0.18)
COOL = (0.28, 0.61, 1.0)


def aim(obj, point):
    obj.rotation_euler = (Vector(point) - obj.location).to_track_quat("-Z", "Y").to_euler()


def light(eye, target, power, size, color, kind="AREA"):
    lamp = bpy.data.lights.new("布光", kind)
    lamp.energy, lamp.color = power, color
    obj = bpy.data.objects.new(lamp.name, lamp)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = eye
    aim(obj, target)
    if kind == "SUN":
        lamp.angle = math.radians(size)
    elif kind == "POINT":
        lamp.shadow_soft_size = size
    else:
        lamp.shape = "DISK"
        lamp.size = size
    return obj


def florist(offset):
    def p(x, y, z):
        return x + offset[0], y + offset[1], z
    light(p(1.25, -4.7, 2.54), p(4.5, -1, 1), 45, 1.1, (1, .66, .28))
    light(p(5.76, -2.2, 2.6), p(2.3, -2.8, 1.2), 145, 1.5, COOL)
    light(p(3.95, -.94, 2.18), p(4, -1.7, 1.1), 48, .43, WARM)
    for x, y in [(2, -3.6), (4.2, -2), (1.9, -6.2), (4.3, -6.2)]:
        light(p(x, y, 1.90), p(x, y, 1.0), 24, .12, WARM, "POINT")
    for ob in bpy.context.scene.objects:
        if ob.type != "MESH" or not ob.active_material or not ob.active_material.use_nodes:
            continue
        owner = ob.parent
        while owner and not owner.name.startswith(("Hanging Industrial Lamp", "Lantern Chandelier")):
            owner = owner.parent
        if not owner:
            continue
        shader = ob.active_material.node_tree.nodes.get("Principled BSDF")
        if not shader:
            continue
        if owner.name.startswith("Hanging Industrial Lamp"):
            bulb = abs(shader.inputs["Roughness"].default_value - .34) < .001
        else:
            bulb = shader.inputs["Alpha"].is_linked
        if bulb:
            shader.inputs["Emission Color"].default_value=(1,.48,.1,1)
            shader.inputs["Emission Strength"].default_value=5


def meeting():
    light((4.4,-10.75,2.72), (4.3,-11.2,.85), 180, 1.7, (1,.63,.31))
    light((7.65,-14.4,2.8), (4.35,-11,1), 520, 1.6, COOL)
    light((1.72,-12,2.6), (.72,-10,1.2), 65, 1.4, WARM)
    light((6.3,-8.1,2.46), (3.7,-10,.64), 65, 1.8, COOL)
    light((3.7,-14.55,2.0), (4.1,-11.3,1.27), 160, 1.65, (.14,.56,1))


def bay(scene):
    # 模型只包含孤立的实景建筑。海面和霞光是本地渲染的示意背景。
    bpy.ops.mesh.primitive_plane_add(size=70000, location=(0,0,-60.35))
    surface = bpy.context.object
    surface.name = "仅用于本地渲染的海面"
    material = bpy.data.materials.new(surface.name)
    surface.data.materials.append(material)
    material.use_nodes = True
    nodes = material.node_tree.nodes
    wire = material.node_tree.links.new
    shader = nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value=(.011,.11,.13,1)
    shader.inputs["Metallic"].default_value=.65
    shader.inputs["Roughness"].default_value=.19
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value=.53
    noise.inputs["Detail"].default_value=4
    bump = nodes.new("ShaderNodeBump")
    bump.inputs["Strength"].default_value=.42
    bump.inputs["Distance"].default_value=.29
    wire(nodes.new("ShaderNodeTexCoord").outputs["Object"], noise.inputs["Vector"])
    wire(noise.outputs["Fac"], bump.inputs["Height"])
    wire(bump.outputs["Normal"], shader.inputs["Normal"])
    sky = scene.world.node_tree.nodes.new("ShaderNodeTexSky")
    sky.sky_type = "NISHITA"
    sky.sun_elevation = math.radians(4.7)
    sky.sun_rotation = math.radians(42)
    sky.sun_size = math.radians(1.25)
    sky.dust_density = 1.8
    background = scene.world.node_tree.nodes.get("Background")
    scene.world.node_tree.links.new(sky.outputs["Color"], background.inputs["Color"])
    background.inputs["Strength"].default_value = .1
    light((720,730,215),(0,0,0),4.8,2.1,(1,.52,.22),"SUN")


def frame(scene, shot, distant=False):
    eye, target, lens, aperture = shot
    camera = scene.camera
    camera.location = eye
    aim(camera, target)
    data = camera.data
    data.sensor_fit = "HORIZONTAL"
    data.sensor_width = 36
    data.lens = lens
    data.clip_start = 2 if distant else .025
    data.clip_end = 60000
    data.dof.use_dof = True
    data.dof.focus_distance = (camera.location - Vector(target)).length
    data.dof.aperture_fstop = aperture
    data.dof.aperture_blades = 9


def style(scene, key):
    for obj in scene.objects:
        if obj.type == "LIGHT":
            obj.hide_render = True
    frame(scene, SHOTS[key], key == "marina-bay")
    scene.world = bpy.data.worlds.new("冷色天光")
    scene.world.use_nodes = True
    background = scene.world.node_tree.nodes.get("Background")
    background.inputs["Color"].default_value=(.23,.44,.77,1)
    background.inputs["Strength"].default_value=.11
    if key == "marina-bay":
        bay(scene)
    elif key == "flower-town":
        florist((0,0))
    elif key == "street-corner":
        florist((-.8,10.4))
        light((5.2,2.2,3.1),(2.8,4.8,.2),340,2,COOL)
        light((2.5,4.45,2.2),(2.45,5.2,1.0),52,.82,WARM)
    elif key == "chronoai-office":
        light((6.85,-5.95,2.68),(6.14,-4.53,1),270,1.4,WARM)
        light((4.3,-1.7,1.85),(4.1,-7.8,1.26),440,2.4,COOL)
        light((1.23,-6.89,2.86),(3.67,-3.4,0),180,1.2,(1,.68,.34))
        light((6.9,-3.0,2.7),(6.23,-2.5,1),82,1.35,WARM)
    else:
        meeting()
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -.65


def render(source, key, args):
    bpy.ops.wm.open_mainfile(filepath=str(source), load_ui=False, use_scripts=False)
    scene = bpy.context.scene
    style(scene, key)
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = args.samples
    scene.cycles.use_denoising = True
    scene.cycles.max_bounces = 6
    scene.cycles.sample_clamp_indirect = 4
    scene.render.resolution_x = args.width
    scene.render.resolution_y = round(args.width * 9 / 21)
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGB"
    scene.render.filepath = str(args.output / (key + ".png"))
    if "FINISHED" not in bpy.ops.render.render(write_still=True):
        raise RuntimeError("渲染失败")


def main():
    parser = argparse.ArgumentParser(description="后台生成 21:9 宽银幕静帧")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--width", type=int, default=2016)
    parser.add_argument("--samples", type=int, default=32)
    parser.add_argument("inputs", nargs="+", metavar="空间编号=工程.blend")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    args.output = args.output.resolve()
    args.output.mkdir(parents=True, exist_ok=True)
    for item in args.inputs:
        key, path = item.split("=", 1)
        if key not in SHOTS:
            parser.error("未知空间编号 " + key)
        render(Path(path).resolve(), key, args)


if __name__ == "__main__":
    main()
