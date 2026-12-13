"""沿用滨海湾场景的水域边界与标定轴。岸线来源与署名见 reservoir-wind/shoreline.geojson。"""
import hashlib
import json
import math
from pathlib import Path

import bpy
from mathutils import Vector

BASE = Path(__file__).resolve().parents[2] / "scenes" / "marina-bay"


def local(point, geo):
    # 小范围 WGS84 切平面。项目 Z 轴对应 Blender 的 -Y。
    theta = math.radians(geo["heading"])
    lat = math.radians(geo["latitude"])
    x, h, z = geo["origin"]
    scale = 1 - .00669438 * math.sin(lat) ** 2
    east = math.radians(point[0] - geo["longitude"]) * 6378137 * math.cos(lat) / math.sqrt(scale)
    north = math.radians(point[1] - geo["latitude"]) * 6335439.33 / scale ** 1.5
    return (x - math.cos(theta)*east + math.sin(theta)*north,
            -z - math.sin(theta)*east - math.cos(theta)*north, h + .08)


def detail(name):
    record = json.loads((BASE / "build" / (name + ".json")).read_text())
    digest = record["assetHash"]
    path = BASE / "assets" / (digest + ".glb")
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError("岸线模型校验失败 " + name)
    bpy.ops.import_scene.gltf(filepath=str(path), import_pack_images=True)
    items = list(bpy.context.selected_objects)
    points = [obj.matrix_world @ Vector(v) for obj in items if obj.type == "MESH" for v in obj.bound_box]
    low = Vector(min(col) for col in zip(*points))
    high = Vector(max(col) for col in zip(*points))
    lo, hi = (record["bounds"][k] for k in ("min", "max"))
    offset = Vector(((lo[0]+hi[0])/2, -(lo[2]+hi[2])/2, lo[1]))
    offset -= Vector(((low.x+high.x)/2, (low.y+high.y)/2, low.z))
    for obj in items:
        if not obj.parent:
            obj.location += offset


def banks(scene):
    geo = json.loads((BASE / "build/environment.json").read_text())["props"]["environment"]["map"]
    survey = json.loads((BASE / "references/reservoir-wind/shoreline.geojson").read_text())
    water = scene.objects["仅用于本地渲染的海面"].active_material
    bpy.ops.mesh.primitive_circle_add(vertices=128, radius=2600, fill_type="NGON",
                                      location=(-90,-690,geo["origin"][1]))
    land = bpy.context.object
    ground = bpy.data.materials.new("岸边地表示意")
    land.data.materials.append(ground)
    ground.use_nodes = True
    nodes = ground.node_tree.nodes
    link = ground.node_tree.links.new
    noise = nodes.new("ShaderNodeTexNoise")
    noise.inputs["Scale"].default_value = .026
    noise.inputs["Detail"].default_value = 7
    link(nodes.new("ShaderNodeTexCoord").outputs["Object"], noise.inputs["Vector"])
    ramp = nodes.new("ShaderNodeValToRGB")
    a, b = ramp.color_ramp.elements
    a.position, a.color = .36, (.034,.075,.046,1)
    b.position, b.color = .68, (.15,.15,.14,1)
    link(noise.outputs["Fac"], ramp.inputs[0])
    bsdf = nodes.get("Principled BSDF")
    bsdf.inputs["Roughness"].default_value = .93
    link(ramp.outputs[0], bsdf.inputs["Base Color"])
    fade = nodes.new("ShaderNodeMapRange")
    fade.interpolation_type = "SMOOTHERSTEP"
    fade.inputs[1].default_value, fade.inputs[2].default_value = 1040, 2000
    fade.inputs[3].default_value, fade.inputs[4].default_value = 1, 0
    radius = nodes.new("ShaderNodeVectorMath")
    radius.operation = "LENGTH"
    link(noise.inputs["Vector"].links[0].from_socket, radius.inputs[0])
    link(radius.outputs["Value"], fade.inputs[0])
    link(fade.outputs[0], bsdf.inputs["Alpha"])

    for record in survey["features"]:
        ring, = record["geometry"]["coordinates"]
        points = [local(p,geo) for p in ring[:-1]]
        mesh = bpy.data.meshes.new("滨海湾水域")
        mesh.from_pydata(points, [], [tuple(range(len(points)))])
        mesh.update()
        if mesh.polygons[0].normal.z < 0:
            mesh.flip_normals()
        obj = bpy.data.objects.new(mesh.name, mesh)
        mesh.materials.append(water)
        scene.collection.objects.link(obj)
    for name in ("sheares-bridge", "south-bay-promenade-edge", "esplanade-east-quay",
                 "reservoir-crossing", "east-reservoir-bank"):
        detail(name)

    # 按摄影机距离做空气透视，前景室内不受影响。
    scene.world.mist_settings.start = 400
    scene.world.mist_settings.depth = 3100
    scene.world.mist_settings.falloff = "QUADRATIC"
    scene.view_layers[0].use_pass_mist = True
    scene.use_nodes = True
    nodes = scene.node_tree.nodes
    link = scene.node_tree.links.new
    layer = next(n for n in nodes if n.type == "R_LAYERS")
    out = next(n for n in nodes if n.type == "COMPOSITE")
    haze = nodes.new("CompositorNodeMixRGB")
    weight = nodes.new("CompositorNodeMath")
    weight.operation = "MULTIPLY"
    weight.inputs[1].default_value = .25
    link(layer.outputs["Mist"], weight.inputs[0])
    link(weight.outputs[0], haze.inputs[0])
    link(layer.outputs["Image"], haze.inputs[1])
    haze.inputs[2].default_value = (.55,.5,.43,1)
    link(haze.outputs[0], out.inputs[0])
