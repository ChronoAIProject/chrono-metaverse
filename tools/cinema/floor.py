"""在 Blender 中打开 chronoai-office v3 后执行。-- 后传入备份目录和输出目录。"""
import hashlib
import json
import sys
from pathlib import Path

import bpy
import numpy as np
from mathutils import Vector


def array(image):
    rgba = np.empty(image.size[0] * image.size[1] * 4, np.float32)
    image.pixels.foreach_get(rgba)
    return rgba.reshape(image.size[1], image.size[0], 4)


def source_data(root):
    public = root / "api/public"
    snapshot = json.loads((public / "spaces/chronoai-office/snapshot__seq=3").read_bytes())
    def entities(value):
        if isinstance(value, dict):
            if value.get("id") == "rb.floor" and "body" in value:
                yield value["body"]
            for sub in value.values():
                yield from entities(sub)
        elif isinstance(value, list):
            for sub in value:
                yield from entities(sub)
    shape = next(entities(snapshot))["shape"]
    assert shape["material"]["uv"] == "planar"
    digest = shape["material"]["texture"]
    path = public / "assets" / (digest + ".bin")
    assert hashlib.sha256(path.read_bytes()).hexdigest() == digest
    return shape, bpy.data.images.load(str(path))


def light(eye, target, size, energy, color):
    data = bpy.data.lights.new("地面柔光", "AREA")
    data.energy, data.size, data.color = energy, size, color
    obj = bpy.data.objects.new(data.name, data)
    bpy.context.scene.collection.objects.link(obj)
    obj.location = eye
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def bake(shape, width, height):
    original = bpy.data.objects["地面"]
    x0, y0, z0 = shape["transform"]["position"]
    outline = np.asarray(shape["outline"]["points"])
    origin = outline.min(axis=0) + (x0, z0)
    span = np.ptp(outline, axis=0)
    assert np.allclose(span, [width / 100, height / 100])
    vertices = [original.matrix_world @ v.co for v in original.data.vertices]
    top = y0 + shape["height"]
    faces = [list(f.vertices) for f in original.data.polygons
             if all(abs(vertices[i].z - top) < .0001 for i in f.vertices)]
    assert faces
    mesh = bpy.data.meshes.new("地面有效顶面")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    x, z = outline.T
    area = abs(x @ np.roll(z, 1) - z @ np.roll(x, 1)) / 2
    assert abs(sum(p.area for p in mesh.polygons) - area) < .01
    uv = mesh.uv_layers.new()
    for loop in mesh.loops:
        point = vertices[loop.vertex_index]
        # Web 的 v 随 Z 增大，Blender 的像素缓冲从底行起算。
        uv.data[loop.index].uv = ((point.x, -point.y) - origin) / span
    obj = bpy.data.objects.new(mesh.name, mesh)
    scene = bpy.context.scene
    scene.collection.objects.link(obj)
    original.hide_render = True
    for old in scene.objects:
        if old.type == "LIGHT":
            old.hide_render = True
    light((3.6,-14.1,3.8),(4,-10,0),5.0,370,(.54,.78,1))
    light((6.5,-4.9,3.2),(5,-6,0),4.1,245,(1,.72,.42))
    light((4.5,-1.8,1.9),(4,-5,0),3.4,95,(.32,.58,1))
    light((5,-9.5,3.4),(5,-10,0),4,150,(1,.88,.7))
    image = bpy.data.images.new("漫射光",width//2,height//2,alpha=True,float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    mat = bpy.data.materials.new("地面漫反射")
    mat.use_nodes = True
    mesh.materials.append(mat)
    target = mat.node_tree.nodes.new("ShaderNodeTexImage")
    target.image = image
    mat.node_tree.nodes.active = target
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 48
    scene.cycles.max_bounces = 4
    scene.cycles.diffuse_bounces = 3
    scene.cycles.use_denoising = False
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT","INDIRECT"},margin=2)
    image.scale(width,height)
    return array(image)


def main():
    backup, out = [Path(p).resolve() for p in sys.argv[sys.argv.index("--")+1:]]
    shape, photo = source_data(backup)
    w,h = photo.size
    source = array(photo)
    irradiance = bake(shape,w,h)
    mask = irradiance[:,:,3:4] > .5
    assert .7 < mask.mean() < .83
    filtered = irradiance.copy()
    filtered[:,:,:3] *= mask
    for _ in range(3):
        for axis in [0,1]:
            padded = np.pad(filtered, ((2,2),(0,0),(0,0)) if axis == 0 else ((0,0),(2,2),(0,0)),mode="edge")
            sides = padded[4:] + padded[:-4] if axis == 0 else padded[:,4:] + padded[:,:-4]
            filtered = (sides + 2 * filtered) / 4
    rgb = filtered[:,:,:3] / np.maximum(filtered[:,:,3:4],.001)
    reference = np.median(rgb[mask[:,:,0]],axis=0)
    assert np.all(reference > 0)
    gain = np.clip(.36 + .58 * (np.maximum(rgb,0)/reference) ** .76, .36, 1.12)
    gain = np.minimum(gain, 1 / np.maximum(source[:,:,:3].max(axis=2,keepdims=True), .01))
    result = source.copy()
    result[:,:,:3] *= np.where(mask,gain,1.)
    scene = bpy.context.scene
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 96
    def save(name, pixels):
        image = bpy.data.images.new(name,pixels.shape[1],pixels.shape[0],float_buffer=True)
        image.pixels.foreach_set(pixels.ravel())
        image.save_render(str(out / name),scene=scene)
    save("office-floor.jpg",result)
    save("office-floor-compare.jpg",np.concatenate([source,result],axis=1))
    print("覆盖率",mask.mean(),"亮度倍率",np.percentile(gain[mask[:,:,0]],[5,50,95]))


if __name__ == "__main__":
    main()
