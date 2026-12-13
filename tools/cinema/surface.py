"""把 Cycles 的彩色漫反射烘焙到三处室内的原生地面坐标中。"""
import hashlib
import json
from pathlib import Path
import sys

import bpy
import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from batch import load
from render import light, WARM, COOL


def pixels(image):
    rgba = np.empty(image.size[0] * image.size[1] * 4, np.float32)
    image.pixels.foreach_get(rgba)
    return rgba.reshape(image.size[1], image.size[0], 4)


def bake(scene, floor, w, h):
    vertices = [floor.matrix_world @ v.co for v in floor.data.vertices]
    top = max(p.z for p in vertices)
    faces = [list(f.vertices) for f in floor.data.polygons
             if all(abs(vertices[i].z - top) < .0001 for i in f.vertices)]
    if not faces:
        raise ValueError("地面没有水平顶面")
    mesh = bpy.data.meshes.new("承影面")
    mesh.from_pydata(vertices, [], faces)
    mesh.update()
    xz = np.array([(p.x, -p.y) for p in vertices])
    span = np.ptp(xz, axis=0)
    uv = mesh.uv_layers.new()
    coords = (xz - xz.min(axis=0)) / span
    for loop in mesh.loops:
        uv.data[loop.index].uv = coords[loop.vertex_index]
    obj = bpy.data.objects.new(mesh.name, mesh)
    scene.collection.objects.link(obj)
    floor.hide_render = True
    mat = bpy.data.materials.new("接收漫射光")
    mat.use_nodes = True
    mesh.materials.append(mat)
    image = bpy.data.images.new("照度", w//2, h//2, alpha=True, float_buffer=True)
    image.colorspace_settings.name = "Non-Color"
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = image
    mat.node_tree.nodes.active = node
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    scene.cycles.samples = 48
    scene.cycles.max_bounces = 4
    scene.cycles.use_denoising = False
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT","INDIRECT"}, margin=4)
    image.scale(w, h)
    result = pixels(image)
    mask = result[:,:,3:] > .5
    if mask.mean() < .7:
        raise ValueError("顶面覆盖不完整")
    result[:,:,:3] *= mask
    # 在有覆盖的像素内滤波，轮廓边界不引入黑边。
    for step in (1, 2, 2):
        for axis in (0, 1):
            pad = [(0,0)] * 3
            pad[axis] = (step,step)
            a = np.pad(result, pad, mode="edge").swapaxes(axis, 0)
            result = (.5 * result + .25 * (a[step*2:] + a[:-step*2]).swapaxes(0,axis))
    rgb = result[:,:,:3] / np.maximum(result[:,:,3:], .001)
    reference = np.median(rgb[mask[:,:,0]],axis=0)
    if not np.all(reference > .001):
        raise ValueError("烘焙亮度无效")
    gain = np.clip(.13 + .68 * (np.maximum(rgb,0)/reference) ** .76, .13, 1.25)
    return np.where(mask, gain, 1), span


def process(key, models, backup, dest):
    glb = models / (key + ".glb")
    meta = json.loads(glb.with_suffix(".json").read_text())
    baseline = {"chronoai-lobby":347, "chronoai-office":4, "flower-town":12}
    if meta["id"] != key or meta["seq"] != baseline[key]:
        raise ValueError("烘焙前需要重新核对地面和家具布局")
    if hashlib.sha256(glb.read_bytes()).hexdigest() != meta["sha256"]:
        raise ValueError("模型已变化")
    scene = load(glb, key, "--metal" in sys.argv)
    shop = key == "flower-town"
    if not shop:
        light((4.4,-11.2,2.65),(4,-11,0),165,1.65,WARM)
        light((6.6,-4.9,2.65),(5,-6,0),135,2.1,WARM)
        light((4.9,-8.4,2.7),(4,-8,0),92,2.1,COOL)
    floor = bpy.data.objects["橡木地板" if shop else "地面"]
    # 办公室从首次烘焙前的地面取色，避免重复乘阴影。
    rev = {"chronoai-lobby":346, "chronoai-office":3, "flower-town":11}[key]
    snap = json.loads((backup / "spaces" / key / f"snapshot__seq={rev}").read_bytes())
    material = next(e["body"]["shape"]["material"] for e in snap["entities"]
                    if e["id"] == ("floor" if shop else "rb.floor"))
    if material.get("uv") != "planar" or material.get("rotate") or material.get("offset"):
        raise ValueError("地面贴图坐标已变化")
    scene.view_settings.view_transform = "Standard"
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0
    scene.render.image_settings.file_format = "JPEG"
    scene.render.image_settings.quality = 96
    for role in (["texture","normalMap","roughnessMap"] if shop else ["texture"]):
        sha = material[role]
        path = backup / "assets" / (sha + ".bin")
        if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
            raise ValueError("原贴图校验失败")
        source = bpy.data.images.load(str(path))
        w,h = (1680,1380) if shop else tuple(source.size)
        if role == "texture":
            gain, span = bake(scene,floor,w,h)
        rgba = pixels(source)
        if shop:
            u,v = span / material["tile"]
            xx = (((np.arange(w)+.5)*u/w % 1)*source.size[0]).astype(int)
            yy = (((np.arange(h)+.5)*v/h % 1)*source.size[1]).astype(int)
            rgba = rgba[yy[:,None],xx[None,:]].copy()
        if role == "texture":
            rgba[:,:,:3] *= gain
        image = bpy.data.images.new(role,w,h,float_buffer=True)
        image.pixels.foreach_set(rgba.ravel())
        image.save_render(str(dest / f"{key}-{role}.jpg"),scene=scene)
        print(key,role,w,h,flush=True)


if __name__ == "__main__":
    models,backup,dest = [Path(x).resolve() for x in sys.argv[sys.argv.index("--")+1:][:3]]
    dest.mkdir(exist_ok=True,parents=True)
    for key in ("chronoai-lobby","chronoai-office","flower-town"):
        process(key,models,backup / "api/public",dest)
