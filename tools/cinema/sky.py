"""生成黄昏天空，三维环境与 Web 日光使用同一太阳高度。"""
import bpy
import math
import sys
from pathlib import Path

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.engine = "CYCLES"
sunset = "--sunset" in sys.argv[sys.argv.index("--")+1:]
scene.cycles.samples = 8 if sunset else 4
scene.world = bpy.data.worlds.new("薄暮")
scene.world.use_nodes = True
tree = scene.world.node_tree
sky = tree.nodes.new("ShaderNodeTexSky")
sky.sky_type = "NISHITA"
sky.sun_elevation = math.radians(12)
sky.sun_rotation = math.radians(32)
sky.sun_size = math.radians(1.4)
sky.dust_density = 3.1
sky.air_density = 1.1
bg = tree.nodes.get("Background")
bg.inputs[1].default_value = 0.22
tree.links.new(sky.outputs[0], bg.inputs[0])
if sunset:
    sky.sun_elevation = math.radians(4.7)
    sky.sun_rotation = math.radians(42)
    sky.sun_size = math.radians(1.25)
    sky.dust_density = 1.8
    sky.air_density = 1
    bg.inputs[1].default_value = .1
    scene.view_settings.look = "AgX - Medium High Contrast"
    scene.view_settings.exposure = -.65
bpy.ops.object.camera_add(rotation=(math.pi/2,0,0))
scene.camera = bpy.context.object
scene.camera.data.type = "PANO"
scene.camera.data.panorama_type = "EQUIRECTANGULAR"
scene.render.resolution_x = 2048
scene.render.resolution_y = 1024
scene.render.resolution_percentage = 100
scene.render.image_settings.file_format = "JPEG"
scene.render.image_settings.quality = 96
scene.render.filepath = str(Path(sys.argv[-1]).resolve())
bpy.ops.render.render(write_still=True)
