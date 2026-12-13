"""用原始工程和真实几何计算局部反射。渲染期间只操作内存副本。"""

import math
from pathlib import Path
import sys

import bpy
from mathutils import Vector


def blender(x, y, z):
    return Vector((x, -z, y))


def panel(scene, key, origin, focus, color, watts, size):
    data = bpy.data.lights.new(key, 'AREA')
    data.energy = watts
    data.color = color
    data.shape = 'RECTANGLE'
    data.size, data.size_y = size
    obj = bpy.data.objects.new(key, data)
    scene.collection.objects.link(obj)
    obj.location = blender(*origin)
    obj.rotation_euler = (blender(*focus) - obj.location).to_track_quat('-Z', 'Y').to_euler()


def render():
    key, path = sys.argv[sys.argv.index('--') + 1:]
    scene = bpy.context.scene
    for obj in list(scene.objects):
        if obj.type == 'LIGHT':
            bpy.data.objects.remove(obj, do_unlink=True)
    warm, cool = (1, .57, .28), (.53, .76, 1)
    if key == 'flower-town':
        eye = (3.1, 1.45, 2.7)
        panel(scene, '南窗', (2.95, 1.75, 4.87), (3, .8, 1), cool, 110, (3.8, 2.1))
        panel(scene, '花台', (2.35, 2.45, 3.1), (2.4, .9, 3), warm, 36, (.52, .5))
        panel(scene, '收银台', (4.53, 2.58, 1.68), (4.6, 1, 1.33), warm, 54, (.6, .4))
    elif key == 'chronoai-office':
        eye = (4.8, 1.45, 8.95)
        panel(scene, '窗光', (4.7, 1.8, 15.03), (4, .8, 7.2), cool, 480, (5.2, 2.45))
        panel(scene, '洽谈', (4.35, 2.86, 10.9), (4.2, .75, 11), warm, 165, (3.4, .35))
        panel(scene, '前台', (5.9, 2.75, 5.5), (6.2, .94, 5.6), warm, 134, (.5, 2.8))
    else:
        raise ValueError(key)
    scene.camera.data.type = 'PANO'
    scene.camera.data.panorama_type = 'EQUIRECTANGULAR'
    scene.camera.location = blender(*eye)
    scene.camera.rotation_euler = (math.pi / 2, 0, 0)
    scene.camera.data.dof.use_dof = False
    scene.world = bpy.data.worlds.new('天光')
    scene.world.use_nodes = True
    bg = scene.world.node_tree.nodes.get('Background')
    bg.inputs[0].default_value = (*cool, 1)
    bg.inputs[1].default_value = .55
    scene.render.engine = 'CYCLES'
    scene.cycles.samples = 28
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 1024
    scene.render.resolution_y = 512
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = 'JPEG'
    scene.render.image_settings.quality = 94
    scene.view_settings.view_transform = 'AgX'
    scene.render.filepath = str(Path(path).resolve())
    bpy.ops.render.render(write_still=True)


render()
